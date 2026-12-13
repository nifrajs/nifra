import { describe, expect, test } from "bun:test"
import { type BridgeDocument, createBridge, type WasmBridgeExports } from "../src/bridge.ts"
import {
  EVT_CLICK,
  EVT_INPUT,
  NODE_NULL,
  NODE_ROOT,
  OP_BIND_EVENT,
  OP_CLEAR_CHILDREN,
  OP_CLONE_1,
  OP_CLONE_N,
  OP_FOCUS,
  OP_HYDRATE,
  OP_INSERT_BEFORE,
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
  OP_TOGGLE_CLASS,
  PATH_FIRST_CHILD,
  PATH_NEXT_SIBLING,
  PATH_PARENT,
  PATH_SAVE_SLOT,
  packHeader,
} from "../src/opcodes.ts"

// ---------------------------------------------------------------------------
// Minimal spec-faithful mock DOM (zero external dependencies)
// ---------------------------------------------------------------------------

class MockNode {
  parentNode: MockNode | null = null
  childNodes: MockNode[] = []

  get firstChild(): MockNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): MockNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }

  appendChild(child: MockNode): MockNode {
    return this.insertBefore(child, null)
  }

  insertBefore(child: MockNode, anchor: MockNode | null): MockNode {
    if (child instanceof MockFragment) {
      const items = [...child.childNodes]
      child.childNodes.length = 0
      for (const item of items) {
        this.insertBefore(item, anchor)
      }
      return child
    }
    if (child.parentNode) {
      const oldIdx = child.parentNode.childNodes.indexOf(child)
      if (oldIdx >= 0) child.parentNode.childNodes.splice(oldIdx, 1)
    }
    child.parentNode = this
    if (anchor === null) {
      this.childNodes.push(child)
    } else {
      const idx = this.childNodes.indexOf(anchor)
      if (idx >= 0) this.childNodes.splice(idx, 0, child)
      else this.childNodes.push(child)
    }
    return child
  }

  remove(): void {
    if (!this.parentNode) return
    const idx = this.parentNode.childNodes.indexOf(this)
    if (idx >= 0) this.parentNode.childNodes.splice(idx, 1)
    this.parentNode = null
  }

  set textContent(v: string) {
    for (const c of this.childNodes) c.parentNode = null
    this.childNodes.length = 0
    if (v.length > 0) this.appendChild(new MockText(v))
  }

  cloneNode(_deep?: boolean): MockNode {
    throw new Error("override")
  }
}

class MockText extends MockNode {
  data: string
  constructor(data = "") {
    super()
    this.data = data
  }
  override cloneNode(): MockText {
    return new MockText(this.data)
  }
}

class MockFragment extends MockNode {
  override cloneNode(deep = true): MockFragment {
    const f = new MockFragment()
    if (deep) {
      for (const c of this.childNodes) f.appendChild(c.cloneNode(true))
    }
    return f
  }
}

class MockElement extends MockNode {
  readonly tagName: string
  attrs = new Map<string, string>()
  styles = new Map<string, string>()
  listeners = new Map<string, Array<(e: unknown) => void>>()
  value = ""
  disabled = false
  checked = false
  focused = false

  constructor(tagName: string) {
    super()
    this.tagName = tagName.toLowerCase()
  }

  get className(): string {
    return this.attrs.get("class") ?? ""
  }
  set className(v: string) {
    this.attrs.set("class", v)
  }

  readonly classList = {
    toggle: (cls: string, force?: boolean): boolean => {
      const set = new Set(this.className.split(/\s+/).filter(Boolean))
      const next = force ?? !set.has(cls)
      if (next) set.add(cls)
      else set.delete(cls)
      this.className = [...set].join(" ")
      return next
    },
  }

  readonly style = {
    setProperty: (prop: string, val: string): void => {
      this.styles.set(prop, val)
    },
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val)
  }
  removeAttribute(name: string): void {
    this.attrs.delete(name)
  }
  focus(): void {
    this.focused = true
  }

  addEventListener(type: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(fn)
    this.listeners.set(type, arr)
  }

  dispatch(type: string, event: Record<string, unknown>): void {
    for (const fn of this.listeners.get(type) ?? []) fn(event)
  }

  override cloneNode(deep = true): MockElement {
    const el = new MockElement(this.tagName)
    for (const [k, v] of this.attrs) el.attrs.set(k, v)
    if (deep) {
      for (const c of this.childNodes) el.appendChild(c.cloneNode(true))
    }
    return el
  }
}

/** Tiny template parser supporting nested tags + text placeholders for tests. */
function parseSimpleHtml(html: string): MockFragment {
  const frag = new MockFragment()
  const stack: MockNode[] = [frag]
  const tokenRe = /<\/([a-z0-9-]+)>|<([a-z0-9-]+)([^>]*)>|([^<]+)/gi
  for (const m of html.matchAll(tokenRe)) {
    const [, closeTag, openTag, rawAttrs, text] = m
    if (closeTag) {
      stack.pop()
    } else if (openTag) {
      const el = new MockElement(openTag)
      for (const am of (rawAttrs ?? "").matchAll(/([a-z0-9-]+)="([^"]*)"/gi)) {
        el.setAttribute(am[1]!, am[2]!)
      }
      stack[stack.length - 1]!.appendChild(el)
      if (!rawAttrs?.trimEnd().endsWith("/") && openTag.toLowerCase() !== "input") {
        stack.push(el)
      }
    } else if (text !== undefined) {
      stack[stack.length - 1]!.appendChild(new MockText(text))
    }
  }
  return frag
}

class MockTemplate extends MockElement {
  content = new MockFragment()
  constructor() {
    super("template")
  }
  set innerHTML(html: string) {
    this.content = parseSimpleHtml(html)
  }
}

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: mock DOM node/document in bridge unit tests
  return value as T
}

const mockDoc: BridgeDocument = {
  createElement(_tag: "template"): HTMLTemplateElement {
    return testCast<HTMLTemplateElement>(new MockTemplate())
  },
  createDocumentFragment(): DocumentFragment {
    return testCast<DocumentFragment>(new MockFragment())
  },
}

// ---------------------------------------------------------------------------
// Test helper writing 3 lanes into WebAssembly.Memory
// ---------------------------------------------------------------------------

class WireHarness {
  readonly memory = new WebAssembly.Memory({ initial: 2 })
  readonly root = new MockElement("div")
  readonly events: Array<unknown> = []
  readonly scratchOffset = 4096
  preventNext = 0
  readonly bridge: ReturnType<typeof createBridge>

  constructor() {
    const exports: WasmBridgeExports = {
      scratch_ptr: () => this.scratchOffset,
      on_evt: (evtType, handlerId, keyCode, mods) => {
        this.events.push({ kind: "evt", evtType, handlerId, keyCode, mods })
        return this.preventNext
      },
      on_str_evt: (evtType, handlerId, byteLen) => {
        const bytes = new Uint8Array(this.memory.buffer, this.scratchOffset, byteLen)
        const text = new TextDecoder().decode(bytes)
        this.events.push({ kind: "str", evtType, handlerId, text })
        return this.preventNext
      },
    }
    this.bridge = createBridge(testCast<Element>(this.root), this.memory, exports, mockDoc)
  }

  initStrings(list: string[]): void {
    const enc = new TextEncoder()
    const chunks = list.map((s) => enc.encode(s))
    const total = chunks.reduce((a, b) => a + 2 + b.length, 0)
    const ptr = 8192
    const u8 = new Uint8Array(this.memory.buffer)
    let i = ptr
    for (const c of chunks) {
      u8[i++] = c.length & 255
      u8[i++] = c.length >>> 8
      u8.set(c, i)
      i += c.length
    }
    this.bridge.initStrings(ptr, total)
  }

  flush(ops: number[], strs: Uint8Array = new Uint8Array(), f64s: number[] = []): void {
    const opsPtr = 16384 // 4-byte aligned
    const f64Ptr = 32768 // 8-byte aligned
    const strPtr = 49152
    new Uint32Array(this.memory.buffer, opsPtr, ops.length).set(ops)
    new Float64Array(this.memory.buffer, f64Ptr, f64s.length).set(f64s)
    new Uint8Array(this.memory.buffer, strPtr, strs.length).set(strs)
    this.bridge.flush(opsPtr, ops.length, strPtr, f64Ptr)
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("@nifrajs/web-rust 3-lane binary DOM bridge", () => {
  test("initStrings decodes ASCII and multi-byte UTF-8 intern table", () => {
    const h = new WireHarness()
    h.initStrings(["class", "aria-selected", "नमस्ते 🚀"])
    expect(h.bridge.strings).toEqual(["", "class", "aria-selected", "नमस्ते 🚀"])
  })

  test("OP_REG_TPL + OP_CLONE_N stamps 1,000 rows and binds numeric + string text", () => {
    const h = new WireHarness()
    h.initStrings(["row", "active"])

    const te = new TextEncoder()
    // Template: <tr><td> </td><td> </td></tr>
    // Path from DocumentFragment:
    //   firstChild (tr) -> SAVE_SLOT (slot 0: tr)
    //   firstChild (td1) -> firstChild (text1) -> SAVE_SLOT (slot 1: id text)
    //   parent (td1) -> nextSibling (td2) -> firstChild (text2) -> SAVE_SLOT (slot 2: label text)
    const html = te.encode("<tr><td> </td><td> </td></tr>")
    const path = new Uint8Array([
      PATH_FIRST_CHILD,
      PATH_SAVE_SLOT,
      PATH_FIRST_CHILD,
      PATH_FIRST_CHILD,
      PATH_SAVE_SLOT,
      PATH_PARENT,
      PATH_NEXT_SIBLING,
      PATH_FIRST_CHILD,
      PATH_SAVE_SLOT,
    ])
    const strBuf = new Uint8Array(html.length + path.length)
    strBuf.set(html, 0)
    strBuf.set(path, html.length)

    const count = 1000
    const stride = 3
    const base = 10

    // Register template + bulk clone 1,000 rows in one flush.
    h.flush(
      [
        packHeader(0, OP_REG_TPL),
        html.length,
        path.length,
        packHeader(NODE_ROOT, OP_CLONE_N),
        (0 << 16) | stride,
        NODE_NULL,
        base,
        count,
      ],
      strBuf,
    )

    expect(h.root.childNodes.length).toBe(1000)

    // Mutate row 0 and row 999 using fast-path opcodes.
    const utf8Label = te.encode("Row #999 — 🚀")
    const longAscii = te.encode("A".repeat(60))
    const dynStrs = new Uint8Array(utf8Label.length + longAscii.length)
    dynStrs.set(utf8Label, 0)
    dynStrs.set(longAscii, utf8Label.length)

    h.flush(
      [
        packHeader(base + 1, OP_SET_TEXT_I32),
        -7 >>> 0,
        packHeader(base + 2, OP_SET_TEXT_S),
        2, // "active"
        packHeader(base + 999 * stride + 1, OP_SET_TEXT_U32),
        999,
        packHeader(base + 999 * stride + 2, OP_SET_TEXT_D),
        utf8Label.length,
        packHeader(base + 2 * stride + 1, OP_SET_TEXT_F64),
        packHeader(base + 2 * stride + 2, OP_SET_TEXT_D),
        longAscii.length,
      ],
      dynStrs,
      [3.5],
    )

    expect(testCast<MockText>(h.bridge.nodes[base + 1]).data).toBe("-7")
    expect(testCast<MockText>(h.bridge.nodes[base + 2]).data).toBe("active")
    expect(testCast<MockText>(h.bridge.nodes[base + 999 * stride + 1]).data).toBe("999")
    expect(testCast<MockText>(h.bridge.nodes[base + 999 * stride + 2]).data).toBe("Row #999 — 🚀")
    expect(testCast<MockText>(h.bridge.nodes[base + 2 * stride + 1]).data).toBe("3.5")
    expect(testCast<MockText>(h.bridge.nodes[base + 2 * stride + 2]).data).toBe("A".repeat(60))
  })

  test("OP_HYDRATE binds existing SSR DOM nodes without recreating them", () => {
    const h = new WireHarness()
    const te = new TextEncoder()
    const html = te.encode("<button>0</button>")
    const path = new Uint8Array([
      PATH_FIRST_CHILD,
      PATH_SAVE_SLOT, // slot 0: button
      PATH_FIRST_CHILD,
      PATH_SAVE_SLOT, // slot 1: text node
    ])
    const strBuf = new Uint8Array(html.length + path.length)
    strBuf.set(html, 0)
    strBuf.set(path, html.length)

    // Simulate pre-existing SSR DOM inside root.
    const ssrBtn = new MockElement("button")
    const ssrText = new MockText("0")
    ssrBtn.appendChild(ssrText)
    h.root.appendChild(ssrBtn)

    h.flush(
      [
        packHeader(0, OP_REG_TPL),
        html.length,
        path.length,
        packHeader(NODE_ROOT, OP_HYDRATE),
        0,
        2,
        packHeader(3, OP_SET_TEXT_I32),
        1,
      ],
      strBuf,
    )

    // Must point to the exact original SSR DOM instances.
    expect(h.bridge.nodes[2]).toBe(testCast<Node>(ssrBtn))
    expect(h.bridge.nodes[3]).toBe(testCast<Node>(ssrText))
    expect(ssrText.data).toBe("1")
  })

  test("attributes, classes, bool props, styles, focus, insert, remove, and clear", () => {
    const h = new WireHarness()
    h.initStrings(["aria-expanded", "true", "disabled", "danger", "color", "btn-primary"])
    const te = new TextEncoder()

    const html = te.encode("<button>Click</button>")
    const path = new Uint8Array([PATH_FIRST_CHILD, PATH_SAVE_SLOT])
    const regBuf = new Uint8Array(html.length + path.length)
    regBuf.set(html, 0)
    regBuf.set(path, html.length)

    h.flush(
      [
        packHeader(0, OP_REG_TPL),
        html.length,
        path.length,
        packHeader(NODE_ROOT, OP_CLONE_1),
        0,
        NODE_NULL,
        2,
        packHeader(NODE_ROOT, OP_CLONE_1),
        0,
        NODE_NULL,
        3,
      ],
      regBuf,
    )

    const dynVal = te.encode("dialog-1")
    const dynColor = te.encode("red")
    const dynCls = te.encode("custom-btn")
    const dynInputVal = te.encode("typed")
    const dynBuf = new Uint8Array(
      dynVal.length + dynColor.length + dynCls.length + dynInputVal.length,
    )
    let o = 0
    dynBuf.set(dynVal, o)
    o += dynVal.length
    dynBuf.set(dynColor, o)
    o += dynColor.length
    dynBuf.set(dynCls, o)
    o += dynCls.length
    dynBuf.set(dynInputVal, o)

    h.flush(
      [
        packHeader(2, OP_SET_ATTR_S),
        (1 << 16) | 2, // aria-expanded="true"
        packHeader(2, OP_SET_ATTR_D),
        (1 << 16) | dynVal.length, // aria-expanded="dialog-1"
        packHeader(2, OP_SET_STYLE_D),
        (5 << 16) | dynColor.length, // color: red
        packHeader(2, OP_SET_CLASS_D),
        dynCls.length, // class="custom-btn"
        packHeader(2, OP_SET_VALUE_D),
        dynInputVal.length,
        packHeader(2, OP_SET_BOOL_PROP),
        (1 << 16) | 3, // disabled = true
        packHeader(2, OP_TOGGLE_CLASS),
        (1 << 16) | 4, // +danger
        packHeader(2, OP_FOCUS),
        packHeader(3, OP_SET_CLASS_S),
        6, // "btn-primary"
        packHeader(NODE_ROOT, OP_INSERT_BEFORE),
        3,
        2, // move node 3 before node 2
      ],
      dynBuf,
    )

    const b2 = testCast<MockElement>(h.bridge.nodes[2])
    const b3 = testCast<MockElement>(h.bridge.nodes[3])
    expect(b2.attrs.get("aria-expanded")).toBe("dialog-1")
    expect(b2.styles.get("color")).toBe("red")
    expect(b2.className).toBe("custom-btn danger")
    expect(b2.value).toBe("typed")
    expect(b2.disabled).toBe(true)
    expect(b2.focused).toBe(true)
    expect(b3.className).toBe("btn-primary")
    expect(h.root.childNodes).toEqual([b3, b2])

    // Remove attr + remove node 3 + clear root
    h.flush([packHeader(2, OP_REMOVE_ATTR), 1, packHeader(3, OP_REMOVE)])
    expect(b2.attrs.has("aria-expanded")).toBe(false)
    expect(h.bridge.nodes[3]).toBeNull()
    expect(h.root.childNodes).toEqual([b2])

    h.flush([packHeader(NODE_ROOT, OP_CLEAR_CHILDREN)])
    expect(h.root.childNodes.length).toBe(0)
  })

  test("OP_BIND_EVENT delegates click and input events at root and supports preventDefault", () => {
    const h = new WireHarness()
    const input = new MockElement("input")
    const span = new MockElement("span")
    input.appendChild(span)
    h.root.appendChild(input)
    h.bridge.nodes[2] = testCast<Node>(input)

    h.flush([
      packHeader(2, OP_BIND_EVENT),
      (EVT_CLICK << 24) | 42,
      packHeader(2, OP_BIND_EVENT),
      (EVT_INPUT << 24) | 99,
    ])

    let prevented = false
    h.preventNext = 1
    // Event targets inner child `span`; delegation bubbles up to `input`!
    h.root.dispatch("click", {
      target: span,
      shiftKey: true,
      ctrlKey: false,
      altKey: false,
      metaKey: true,
      keyCode: 13,
      preventDefault: () => {
        prevented = true
      },
    })
    expect(prevented).toBe(true)
    expect(h.events[0]).toEqual({
      kind: "evt",
      evtType: EVT_CLICK,
      handlerId: 42,
      keyCode: 13,
      mods: 1 | 8,
    })

    input.value = "hello nifra"
    h.preventNext = 0
    h.root.dispatch("input", { target: input, preventDefault: () => {} })
    expect(h.events[1]).toEqual({
      kind: "str",
      evtType: EVT_INPUT,
      handlerId: 99,
      text: "hello nifra",
    })
  })

  test("recovers cleanly after WebAssembly.Memory.grow() detaches ArrayBuffer", () => {
    const h = new WireHarness()
    const t = new MockText("old")
    h.root.appendChild(t)
    h.bridge.nodes[2] = testCast<Node>(t)

    // Detach underlying ArrayBuffer by growing WASM memory.
    h.memory.grow(1)

    const next = new TextEncoder().encode("after-grow")
    h.flush([packHeader(2, OP_SET_TEXT_D), next.length], next)
    expect(t.data).toBe("after-grow")
  })
})
