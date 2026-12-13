/**
 * Ultra-lean (~1.5 KB gzipped) 3-lane binary DOM bridge for `@nifrajs/web-rust`.
 *
 * Reads naturally-aligned `Uint32Array` (`ops`), `Uint8Array` (`strs`), and `Float64Array`
 * (`f64s`) views directly from WASM linear memory and applies native HTML DOM mutations in a
 * single synchronous flush loop—zero `web-sys` per-node FFI calls, zero `eval`, CSP-safe.
 */

import {
  EVT_CHANGE,
  EVT_INPUT,
  EVT_NAMES,
  OP_BIND_EVENT,
  OP_CLEAR_CHILDREN,
  OP_CLONE_1,
  OP_CLONE_N,
  OP_FOCUS,
  OP_HYDRATE,
  OP_INSERT_BEFORE,
  OP_MASK,
  OP_REG_TPL,
  OP_REMOVE,
  OP_REMOVE_ATTR,
  OP_SET_ATTR_D,
  OP_SET_ATTR_S,
  OP_SET_BOOL_PROP,
  OP_SET_CLASS_D,
  OP_SET_CLASS_S,
  OP_SET_STYLE_D,
  OP_SET_TEXT_D,
  OP_SET_TEXT_F64,
  OP_SET_TEXT_I32,
  OP_SET_TEXT_S,
  OP_SET_TEXT_U32,
  OP_SET_VALUE_D,
  OP_SHIFT,
  OP_TOGGLE_CLASS,
  PATH_FIRST_CHILD,
  PATH_NEXT_SIBLING,
  PATH_PARENT,
} from "./opcodes.ts"

/** Minimal WASM exports required by the root event delegation dispatcher. */
export interface WasmBridgeExports {
  /** Returns a writable byte offset in WASM linear memory for incoming JS string payloads. */
  scratch_ptr(byteLen: number): number
  /** Dispatches a scalar delegated event. Returns `1` to call `e.preventDefault()`. */
  on_evt(evtType: number, handlerId: number, keyCode: number, mods: number): number
  /** Dispatches an input/change event whose UTF-8 value was written to `scratch_ptr`. */
  on_str_evt(evtType: number, handlerId: number, byteLen: number): number
}

/** Minimal Document factory surface (defaults to browser `document`; injectable for tests). */
export interface BridgeDocument {
  createElement(tag: "template"): HTMLTemplateElement
  createDocumentFragment(): DocumentFragment
}

export interface DomBridge {
  /** Direct access to the dense node table (`nodes[1]` is the mounted root). */
  readonly nodes: (Node | null)[]
  /** Interned static string table (`strings[0] === ""`). */
  readonly strings: string[]
  /** Decodes the startup `[u16 len_le, utf8...]` string intern blob from WASM linear memory. */
  initStrings(ptr: number, len: number): void
  /** Executes all queued 3-lane opcodes in one tight synchronous loop. */
  flush(opsPtr: number, opsLen: number, strPtr: number, f64Ptr: number): void
  /** Removes all delegated root event listeners installed by this bridge instance. */
  dispose(): void
}

const TD = new TextDecoder("utf-8", { ignoreBOM: true })
const TE = new TextEncoder()

/** Narrow helper to read an optional string/number/boolean property without type assertions. */
function propOf(obj: object, key: string): unknown {
  return Reflect.get(obj, key)
}

function setProp(obj: object, key: string, value: unknown): void {
  Reflect.set(obj, key, value)
}

function callMethod(obj: object, method: string, ...args: unknown[]): void {
  const fn = Reflect.get(obj, method)
  if (typeof fn === "function") {
    Reflect.apply(fn, obj, args)
  }
}

export function createBridge(
  root: Element,
  memory: WebAssembly.Memory,
  exports: WasmBridgeExports,
  doc: BridgeDocument = document,
): DomBridge {
  const nodes: (Node | null)[] = [null, root]
  const nodeToId = new WeakMap<Node, number>([[root, 1]])
  const strings: string[] = [""]
  const tpls: HTMLTemplateElement[] = []
  const paths: Uint8Array[] = []
  const boundEvts = new Uint8Array(EVT_NAMES.length)
  const evtHandlers: Array<WeakMap<object, number> | undefined> = []
  const listeners: Array<readonly [string, (e: Event) => void]> = []

  let buf = memory.buffer
  let u8 = new Uint8Array(buf)
  let u32 = new Uint32Array(buf)
  let f64 = new Float64Array(buf)

  const syncViews = (): void => {
    if (memory.buffer !== buf) {
      buf = memory.buffer
      u8 = new Uint8Array(buf)
      u32 = new Uint32Array(buf)
      f64 = new Float64Array(buf)
    }
  }

  let sp = 0
  const readStr = (len: number): string => {
    const start = sp
    sp += len
    if (len <= 48) {
      let out = ""
      for (let i = start; i < sp; i++) {
        const b = u8[i]!
        if (b & 128) return TD.decode(u8.subarray(start, sp))
        out += String.fromCharCode(b)
      }
      return out
    }
    return TD.decode(u8.subarray(start, sp))
  }

  const walk = (startNode: Node, path: Uint8Array, base: number): void => {
    let cur = startNode
    let slot = 0
    for (let i = 0; i < path.length; i++) {
      const cmd = path[i]!
      if (cmd === PATH_FIRST_CHILD) cur = cur.firstChild!
      else if (cmd === PATH_NEXT_SIBLING) cur = cur.nextSibling!
      else if (cmd === PATH_PARENT) cur = cur.parentNode!
      else {
        const slotId = base + slot++
        nodes[slotId] = cur
        if (cur) nodeToId.set(cur, slotId)
      }
    }
  }

  const releaseSubtree = (node: Node | null | undefined, includeSelf: boolean): void => {
    if (!node) return
    const stack: Node[] = []
    if (includeSelf) {
      stack.push(node)
    } else {
      let child = node.firstChild
      while (child) {
        stack.push(child)
        child = child.nextSibling
      }
    }
    while (stack.length > 0) {
      const cur = stack.pop()!
      const savedId = nodeToId.get(cur)
      if (savedId !== undefined) {
        if (nodes[savedId] === cur) nodes[savedId] = null
        nodeToId.delete(cur)
      }
      let child = cur.firstChild
      while (child) {
        stack.push(child)
        child = child.nextSibling
      }
    }
  }

  const ensureEvt = (t: number): WeakMap<object, number> => {
    let map = evtHandlers[t]
    if (boundEvts[t] && map !== undefined) return map
    boundEvts[t] = 1
    map = new WeakMap<object, number>()
    evtHandlers[t] = map
    const evtMap = map
    const listener = (e: Event) => {
      let el: object | null = e.target
      while (el) {
        const hid = evtMap.get(el)
        if (typeof hid === "number") {
          let prevent = 0
          if (t === EVT_INPUT || t === EVT_CHANGE) {
            const rawVal = propOf(el, "value")
            const bytes = TE.encode(typeof rawVal === "string" ? rawVal : "")
            const ptr = exports.scratch_ptr(bytes.length)
            syncViews()
            u8.set(bytes, ptr)
            prevent = exports.on_str_evt(t, hid, bytes.length)
          } else {
            const mods =
              (propOf(e, "shiftKey") ? 1 : 0) |
              (propOf(e, "ctrlKey") ? 2 : 0) |
              (propOf(e, "altKey") ? 4 : 0) |
              (propOf(e, "metaKey") ? 8 : 0)
            const rawKeyCode = propOf(e, "keyCode")
            const keyCode = typeof rawKeyCode === "number" ? rawKeyCode | 0 : 0
            prevent = exports.on_evt(t, hid, keyCode, mods)
          }
          if (prevent) e.preventDefault()
          return
        }
        if (el === root) break
        const parent = propOf(el, "parentNode")
        el = parent && typeof parent === "object" ? parent : null
      }
    }
    const evtName = EVT_NAMES[t]!
    root.addEventListener(evtName, listener)
    listeners.push([evtName, listener])
    return evtMap
  }

  return {
    nodes,
    strings,
    initStrings(ptr: number, len: number): void {
      syncViews()
      let i = ptr
      const end = ptr + len
      while (i < end) {
        const n = u8[i++]! | (u8[i++]! << 8)
        strings.push(TD.decode(u8.subarray(i, i + n)))
        i += n
      }
    },
    flush(opsPtr: number, opsLen: number, strPtr: number, f64Ptr: number): void {
      syncViews()
      let p = opsPtr >>> 2
      const end = p + opsLen
      sp = strPtr
      let fp = f64Ptr >>> 3

      while (p < end) {
        const w = u32[p++]!
        const op = w & OP_MASK
        const id = w >>> OP_SHIFT
        switch (op) {
          case OP_REG_TPL: {
            const hLen = u32[p++]!
            const pLen = u32[p++]!
            const tpl = doc.createElement("template")
            tpl.innerHTML = readStr(hLen)
            tpls[id] = tpl
            paths[id] = u8.slice(sp, sp + pLen)
            sp += pLen
            break
          }
          case OP_CLONE_1: {
            const tplId = u32[p++]!
            const anchor = u32[p++]!
            const base = u32[p++]!
            const frag = tpls[tplId]!.content.cloneNode(true)
            walk(frag, paths[tplId]!, base)
            nodes[id]!.insertBefore(frag, anchor ? nodes[anchor]! : null)
            break
          }
          case OP_CLONE_N: {
            const meta = u32[p++]!
            const anchor = u32[p++]!
            const base = u32[p++]!
            const count = u32[p++]!
            const tplId = meta >>> 16
            const stride = meta & 65535
            const tpl = tpls[tplId]!.content
            const path = paths[tplId]!
            const frag = doc.createDocumentFragment()
            for (let i = 0; i < count; i++) {
              const row = tpl.cloneNode(true)
              walk(row, path, base + i * stride)
              frag.appendChild(row)
            }
            nodes[id]!.insertBefore(frag, anchor ? nodes[anchor]! : null)
            break
          }
          case OP_HYDRATE: {
            const tplId = u32[p++]!
            const base = u32[p++]!
            walk(nodes[id]!, paths[tplId]!, base)
            break
          }
          case OP_SET_TEXT_D:
            setProp(nodes[id]!, "data", readStr(u32[p++]!))
            break
          case OP_SET_TEXT_S:
            setProp(nodes[id]!, "data", strings[u32[p++]!]!)
            break
          case OP_SET_TEXT_I32:
            setProp(nodes[id]!, "data", String(u32[p++]! | 0))
            break
          case OP_SET_TEXT_U32:
            setProp(nodes[id]!, "data", String(u32[p++]! >>> 0))
            break
          case OP_SET_TEXT_F64:
            setProp(nodes[id]!, "data", String(f64[fp++]!))
            break
          case OP_SET_ATTR_D: {
            const m = u32[p++]!
            callMethod(nodes[id]!, "setAttribute", strings[m >>> 16]!, readStr(m & 65535))
            break
          }
          case OP_SET_ATTR_S: {
            const m = u32[p++]!
            callMethod(nodes[id]!, "setAttribute", strings[m >>> 16]!, strings[m & 65535]!)
            break
          }
          case OP_REMOVE_ATTR:
            callMethod(nodes[id]!, "removeAttribute", strings[u32[p++]!]!)
            break
          case OP_SET_BOOL_PROP: {
            const m = u32[p++]!
            setProp(nodes[id]!, strings[m & 65535]!, m >>> 16 !== 0)
            break
          }
          case OP_SET_VALUE_D:
            setProp(nodes[id]!, "value", readStr(u32[p++]!))
            break
          case OP_SET_CLASS_D:
            setProp(nodes[id]!, "className", readStr(u32[p++]!))
            break
          case OP_SET_CLASS_S:
            setProp(nodes[id]!, "className", strings[u32[p++]!]!)
            break
          case OP_TOGGLE_CLASS: {
            const m = u32[p++]!
            const classList = propOf(nodes[id]!, "classList")
            if (classList && typeof classList === "object") {
              callMethod(classList, "toggle", strings[m & 65535]!, m >>> 16 !== 0)
            }
            break
          }
          case OP_SET_STYLE_D: {
            const m = u32[p++]!
            const propName = strings[m >>> 16]!
            const val = readStr(m & 65535)
            const style = propOf(nodes[id]!, "style")
            if (style && typeof style === "object") {
              callMethod(style, "setProperty", propName, val)
            }
            break
          }
          case OP_INSERT_BEFORE: {
            const nodeId = u32[p++]!
            const anchorId = u32[p++]!
            nodes[id]!.insertBefore(nodes[nodeId]!, anchorId ? nodes[anchorId]! : null)
            break
          }
          case OP_REMOVE: {
            const target = nodes[id]
            if (target) {
              releaseSubtree(target, true)
              callMethod(target, "remove")
            }
            nodes[id] = null
            break
          }
          case OP_CLEAR_CHILDREN: {
            const parent = nodes[id]
            if (parent) {
              releaseSubtree(parent, false)
              parent.textContent = ""
            }
            break
          }
          case OP_BIND_EVENT: {
            const m = u32[p++]!
            const t = m >>> 24
            const evtMap = ensureEvt(t)
            const target = nodes[id]
            if (target) evtMap.set(target, m & 0xffffff)
            break
          }
          case OP_FOCUS:
            callMethod(nodes[id]!, "focus")
            break
        }
      }
    },
    dispose(): void {
      for (let i = 0; i < listeners.length; i++) {
        const [evtName, listener] = listeners[i]!
        root.removeEventListener(evtName, listener)
      }
      listeners.length = 0
      boundEvts.fill(0)
      evtHandlers.length = 0
    },
  }
}
