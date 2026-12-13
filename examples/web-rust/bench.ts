/**
 * 1,000-row `OP_CLONE_N` + numeric text binding + keyed swap benchmark for
 * `@nifrajs/web-rust`'s 3-lane binary DOM bridge.
 */
import {
  type BridgeDocument,
  createBridge,
  type WasmBridgeExports,
} from "../../packages/web-rust/src/bridge.ts"
import {
  NODE_NULL,
  NODE_ROOT,
  OP_CLONE_N,
  OP_INSERT_BEFORE,
  OP_REG_TPL,
  OP_SET_TEXT_I32,
  packHeader,
} from "../../packages/web-rust/src/opcodes.ts"

interface FakeNode {
  readonly isFragment: boolean
  data: string
  textContent: string
  children: FakeNode[]
  parentNode: FakeNode | null
  readonly firstChild: FakeNode | null
  readonly nextSibling: FakeNode | null
  cloneNode(deep?: boolean): FakeNode
  appendChild(child: FakeNode): FakeNode
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode
  remove(): void
}

function makeNode(isFragment = false): FakeNode {
  const node: FakeNode = {
    isFragment,
    data: "",
    textContent: "",
    children: [],
    parentNode: null,
    get firstChild() {
      return this.children[0] ?? null
    },
    get nextSibling() {
      if (!this.parentNode) return null
      const idx = this.parentNode.children.indexOf(this)
      return idx >= 0 ? (this.parentNode.children[idx + 1] ?? null) : null
    },
    cloneNode(deep = false) {
      const copy = makeNode(this.isFragment)
      copy.data = this.data
      if (deep) {
        for (const ch of this.children) copy.appendChild(ch.cloneNode(true))
      }
      return copy
    },
    appendChild(child) {
      return this.insertBefore(child, null)
    },
    insertBefore(child, ref) {
      if (child.isFragment) {
        const items = child.children.splice(0)
        for (const item of items) {
          item.parentNode = null
          this.insertBefore(item, ref)
        }
        return child
      }
      if (child.parentNode) {
        const i = child.parentNode.children.indexOf(child)
        if (i >= 0) child.parentNode.children.splice(i, 1)
      }
      child.parentNode = this
      if (ref === null) {
        this.children.push(child)
      } else {
        const idx = this.children.indexOf(ref)
        if (idx < 0) this.children.push(child)
        else this.children.splice(idx, 0, child)
      }
      return child
    },
    remove() {
      if (!this.parentNode) return
      const i = this.parentNode.children.indexOf(this)
      if (i >= 0) this.parentNode.children.splice(i, 1)
      this.parentNode = null
    },
  }
  return node
}

function toBridgeDocument(doc: unknown): BridgeDocument {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: lightweight DOM harness implements BridgeDocument
  return doc as BridgeDocument
}

function toElement(node: unknown): Element {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: lightweight DOM harness implements Element
  return node as Element
}

function makeFakeDoc(): BridgeDocument {
  const raw = {
    createElement(_tag: "template") {
      const frag = makeNode(true)
      const tr = makeNode(false)
      tr.appendChild(makeNode(false))
      tr.appendChild(makeNode(false))
      frag.appendChild(tr)
      return {
        set innerHTML(_v: string) {},
        content: frag,
      }
    },
    createDocumentFragment() {
      return makeNode(true)
    },
  }
  return toBridgeDocument(raw)
}

const noopExports: WasmBridgeExports = {
  scratch_ptr: () => 0,
  on_evt: () => 0,
  on_str_evt: () => 0,
}

export function runJsBridgeBenchmark(rowCount = 1000, iterations = 100) {
  const mem = new WebAssembly.Memory({ initial: 16 })
  const u8 = new Uint8Array(mem.buffer)
  const u32 = new Uint32Array(mem.buffer)

  // Write template HTML + path bytecode into strs lane (byte offset 0).
  const htmlBytes = new TextEncoder().encode("<tr><td></td><td></td></tr>")
  u8.set(htmlBytes, 0)
  // Path: [0 (firstChild -> tr), 3 (SAVE_SLOT), 0 (firstChild -> td0), 3 (SAVE_SLOT), 1 (nextSibling -> td1), 3 (SAVE_SLOT)]
  const pathBytes = [0, 3, 0, 3, 1, 3]
  u8.set(pathBytes, htmlBytes.length)

  const stride = 3
  const opsWordBase = 1024 // byte offset 4096
  let w = opsWordBase

  u32[w++] = packHeader(0, OP_REG_TPL)
  u32[w++] = htmlBytes.length
  u32[w++] = pathBytes.length

  u32[w++] = packHeader(NODE_ROOT, OP_CLONE_N)
  u32[w++] = (0 << 16) | stride
  u32[w++] = NODE_NULL
  u32[w++] = 2
  u32[w++] = rowCount

  for (let i = 0; i < rowCount; i++) {
    const idCell = 2 + i * stride + 1
    u32[w++] = packHeader(idCell, OP_SET_TEXT_I32)
    u32[w++] = i
  }
  const mountOpsLen = w - opsWordBase

  const swapWordBase = w
  const row1 = 2 + 1 * stride
  const row2 = 2 + 2 * stride
  const rowSecondLast = 2 + (rowCount - 2) * stride
  const rowLast = 2 + (rowCount - 1) * stride
  u32[w++] = packHeader(NODE_ROOT, OP_INSERT_BEFORE)
  u32[w++] = row1
  u32[w++] = rowLast
  u32[w++] = packHeader(NODE_ROOT, OP_INSERT_BEFORE)
  u32[w++] = rowSecondLast
  u32[w++] = row2
  const swapOpsLen = w - swapWordBase

  const doc = makeFakeDoc()
  let mountTotalMs = 0
  let swapTotalMs = 0

  for (let iter = 0; iter < iterations; iter++) {
    const rootNode = makeNode(false)
    const root = toElement(rootNode)
    const bridge = createBridge(root, mem, noopExports, doc)

    const t0 = performance.now()
    bridge.flush(opsWordBase * 4, mountOpsLen, 0, 0)
    const t1 = performance.now()
    bridge.flush(swapWordBase * 4, swapOpsLen, 0, 0)
    const t2 = performance.now()

    mountTotalMs += t1 - t0
    swapTotalMs += t2 - t1
  }

  return {
    rowCount,
    iterations,
    avgMountUs: (mountTotalMs * 1000) / iterations,
    avgSwapUs: (swapTotalMs * 1000) / iterations,
    mountOpsWords: mountOpsLen,
    swapOpsWords: swapOpsLen,
  }
}
