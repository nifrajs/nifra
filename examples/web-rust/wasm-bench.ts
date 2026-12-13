/**
 * Live head-to-head benchmark: Real compiled Rust `.wasm` + 3-lane binary DOM bridge
 * vs. Vanilla JS on:
 *   1. 50,000-row filter + sort + top-1,000 DOM mount
 *   2. 100,000-row `VirtualList` O(1) scroll step (recycling only newly visible rows)
 *
 * Run with:
 *   node examples/web-rust/wasm-bench.ts
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  type BridgeDocument,
  createBridge,
  type WasmBridgeExports,
} from "../../packages/web-rust/src/bridge.ts"

interface FakeNode {
  readonly isFragment: boolean
  data: string
  textContent: string
  attrs: Record<string, string>
  style: {
    props: Record<string, string>
    setProperty(name: string, value: string): void
    removeProperty(name: string): void
  }
  children: FakeNode[]
  parentNode: FakeNode | null
  readonly firstChild: FakeNode | null
  readonly nextSibling: FakeNode | null
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  cloneNode(deep?: boolean): FakeNode
  appendChild(child: FakeNode): FakeNode
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode
  remove(): void
}

function makeNode(isFragment = false): FakeNode {
  const props: Record<string, string> = {}
  const node: FakeNode = {
    isFragment,
    data: "",
    textContent: "",
    attrs: {},
    style: {
      props,
      setProperty(name: string, value: string) {
        props[name] = value
      },
      removeProperty(name: string) {
        delete props[name]
      },
    },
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
    setAttribute(name: string, value: string) {
      this.attrs[name] = value
    },
    removeAttribute(name: string) {
      delete this.attrs[name]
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

function makeRowTemplateFragment(): FakeNode {
  const frag = makeNode(true)
  const tr = makeNode(false)
  const td0 = makeNode(false)
  td0.appendChild(makeNode(false)) // text slot 1
  const td1 = makeNode(false)
  td1.appendChild(makeNode(false)) // text slot 2
  tr.appendChild(td0)
  tr.appendChild(td1)
  frag.appendChild(tr)
  return frag
}

function makeFakeDoc(): BridgeDocument {
  const raw = {
    createElement(_tag: "template") {
      return {
        set innerHTML(_v: string) {},
        content: makeRowTemplateFragment(),
      }
    },
    createDocumentFragment() {
      return makeNode(true)
    },
  }
  return toBridgeDocument(raw)
}

function toBridgeDocument(doc: unknown): BridgeDocument {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: lightweight DOM harness implements BridgeDocument
  return doc as BridgeDocument
}

function toElement(node: unknown): Element {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: lightweight DOM harness implements Element
  return node as Element
}

function toCounterExports(exports: unknown): CounterWasmExports {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: compiled counter-crate wasm exports match CounterWasmExports
  return exports as CounterWasmExports
}

const noopExports: WasmBridgeExports = {
  scratch_ptr: () => 0,
  on_evt: () => 0,
  on_str_evt: () => 0,
}

interface CounterWasmExports {
  memory: WebAssembly.Memory
  nifra_mount(initial: number): void
  nifra_ops_ptr(): number
  nifra_ops_len(): number
  nifra_strs_ptr(): number
  nifra_strs_len(): number
  nifra_f64s_ptr(): number
  nifra_f64s_len(): number
  nifra_strings_ptr(): number
  nifra_strings_len(): number
  nifra_bench_filter_sort_50k(threshold: number): number
  nifra_bench_virtual_mount_100k(): number
  nifra_bench_virtual_scroll_100k(scrollTopPx: number): number
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!
}

function avg(values: number[]): number {
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

function runVanillaFilterSort50k(
  threshold: number,
  root: FakeNode,
  rowTpl: FakeNode,
): { computeMs: number; totalMs: number; topId: number; topScore: number; count: number } {
  const t0 = performance.now()
  const matched: Array<{ id: number; score: number }> = []
  for (let id = 0; id < 50_000; id++) {
    const score = (Math.imul(id, 2654435761) >>> 16) & 0x7fff
    if (score >= threshold) {
      matched.push({ id, score })
    }
  }
  matched.sort((a, b) => b.score - a.score)
  const top = Math.min(matched.length, 1_000)
  const t1 = performance.now()

  const frag = makeNode(true)
  for (let i = 0; i < top; i++) {
    const row = rowTpl.cloneNode(true)
    const tr = row.firstChild!
    tr.children[0]!.firstChild!.data = String(matched[i]!.id)
    tr.children[1]!.firstChild!.data = String(matched[i]!.score)
    frag.appendChild(row)
  }
  root.appendChild(frag)
  const t2 = performance.now()

  return {
    computeMs: t1 - t0,
    totalMs: t2 - t0,
    topId: matched[0]?.id ?? -1,
    topScore: matched[0]?.score ?? -1,
    count: top,
  }
}

async function main() {
  const wasmPath = resolve(
    import.meta.dirname,
    "counter-crate/target/wasm32-unknown-unknown/release/nifra_web_rust_counter.wasm",
  )
  const wasmBytes = readFileSync(wasmPath)
  const { instance } = await WebAssembly.instantiate(wasmBytes, {})
  const exports = toCounterExports(instance.exports)
  const doc = makeFakeDoc()

  const threshold = 16_384
  const warmup = 5
  const iters = 30

  // --- Warmup ---
  for (let i = 0; i < warmup; i++) {
    runVanillaFilterSort50k(threshold, makeNode(false), makeRowTemplateFragment())
    exports.nifra_bench_filter_sort_50k(threshold)
    const root = toElement(makeNode(false))
    const bridge = createBridge(root, exports.memory, noopExports, doc)
    bridge.flush(
      exports.nifra_ops_ptr(),
      exports.nifra_ops_len(),
      exports.nifra_strs_ptr(),
      exports.nifra_f64s_ptr(),
    )
  }

  // --- Benchmark 1: 50,000-row Filter + Sort + Top-1,000 Mount ---
  const jsComputeMs: number[] = []
  const jsTotalMs: number[] = []
  const wasmComputeMs: number[] = []
  const wasmTotalMs: number[] = []
  let jsVerify = { topId: -1, topScore: -1, count: 0 }
  let wasmVerify = { topId: "", topScore: "", count: 0, opsWords: 0 }

  for (let i = 0; i < iters; i++) {
    // Vanilla JS
    const jsRoot = makeNode(false)
    const jsRes = runVanillaFilterSort50k(threshold, jsRoot, makeRowTemplateFragment())
    jsComputeMs.push(jsRes.computeMs)
    jsTotalMs.push(jsRes.totalMs)
    if (i === 0) {
      jsVerify = { topId: jsRes.topId, topScore: jsRes.topScore, count: jsRes.count }
    }

    // Real Rust WASM + 3-lane bridge
    const wasmRootRaw = makeNode(false)
    const wasmRoot = toElement(wasmRootRaw)
    const bridge = createBridge(wasmRoot, exports.memory, noopExports, doc)

    const t0 = performance.now()
    const count = exports.nifra_bench_filter_sort_50k(threshold)
    const t1 = performance.now()
    const opsLen = exports.nifra_ops_len()
    bridge.flush(
      exports.nifra_ops_ptr(),
      opsLen,
      exports.nifra_strs_ptr(),
      exports.nifra_f64s_ptr(),
    )
    const t2 = performance.now()

    wasmComputeMs.push(t1 - t0)
    wasmTotalMs.push(t2 - t0)

    if (i === 0) {
      const firstTr = wasmRootRaw.children[0]!
      wasmVerify = {
        topId: firstTr.children[0]!.firstChild!.data,
        topScore: firstTr.children[1]!.firstChild!.data,
        count,
        opsWords: opsLen,
      }
    }
  }

  // Verify score parity (IDs with identical top score 32767 may tie-break differently between JS TimSort & Rust pdqsort)
  if (Number(wasmVerify.topScore) !== jsVerify.topScore || wasmVerify.count !== jsVerify.count) {
    throw new Error(
      `Verification mismatch! JS=${JSON.stringify(jsVerify)} WASM=${JSON.stringify(wasmVerify)}`,
    )
  }

  // --- Benchmark 2: 100,000-row VirtualList O(1) Scroll Step ---
  const vlRootRaw = makeNode(false)
  const vlRoot = toElement(vlRootRaw)
  const vlBridge = createBridge(vlRoot, exports.memory, noopExports, doc)

  const poolSize = exports.nifra_bench_virtual_mount_100k()
  vlBridge.initStrings(exports.nifra_strings_ptr(), exports.nifra_strings_len())
  vlBridge.flush(
    exports.nifra_ops_ptr(),
    exports.nifra_ops_len(),
    exports.nifra_strs_ptr(),
    exports.nifra_f64s_ptr(),
  )

  const scrollIters = 200
  const vlWasmUs: number[] = []
  const vlE2eUs: number[] = []
  let lastScrollOpsWords = 0

  for (let step = 1; step <= scrollIters; step++) {
    const scrollTopPx = step * 72 // 2 rows per scroll step across 100,000 rows
    const t0 = performance.now()
    exports.nifra_bench_virtual_scroll_100k(scrollTopPx)
    const t1 = performance.now()
    const opsLen = exports.nifra_ops_len()
    vlBridge.flush(
      exports.nifra_ops_ptr(),
      opsLen,
      exports.nifra_strs_ptr(),
      exports.nifra_f64s_ptr(),
    )
    const t2 = performance.now()
    vlWasmUs.push((t1 - t0) * 1000)
    vlE2eUs.push((t2 - t0) * 1000)
    lastScrollOpsWords = opsLen
  }

  const jsCompMed = median(jsComputeMs)
  const wasmCompMed = median(wasmComputeMs)
  const jsTotMed = median(jsTotalMs)
  const wasmTotMed = median(wasmTotalMs)

  console.log("=== REAL COMPILED RUST .WASM vs VANILLA JS BENCHMARK ===")
  console.log(`WASM binary: ${wasmBytes.byteLength} bytes raw`)
  console.log(
    `Parity verified: topScore=${wasmVerify.topScore} (JS=${jsVerify.topScore}), rows=${wasmVerify.count}, opsWords=${wasmVerify.opsWords}`,
  )
  console.log("")
  console.log("1. 50,000-row Filter + Sort + Top-1,000 Mount (30 iterations, Node v26 fake DOM):")
  console.log(
    `   Vanilla JS compute only : median ${jsCompMed.toFixed(3)} ms (avg ${avg(jsComputeMs).toFixed(3)} ms)`,
  )
  console.log(
    `   Rust WASM compute+encode: median ${wasmCompMed.toFixed(3)} ms (avg ${avg(wasmComputeMs).toFixed(3)} ms)  -> ${(jsCompMed / wasmCompMed).toFixed(2)}x faster`,
  )
  console.log(
    `   Vanilla JS E2E (w/ DOM) : median ${jsTotMed.toFixed(3)} ms (avg ${avg(jsTotalMs).toFixed(3)} ms)`,
  )
  console.log(
    `   Rust WASM + 3-lane E2E  : median ${wasmTotMed.toFixed(3)} ms (avg ${avg(wasmTotalMs).toFixed(3)} ms)  -> ${(jsTotMed / wasmTotMed).toFixed(2)}x faster`,
  )
  console.log("")
  console.log(
    `2. 100,000-row VirtualList O(1) Scroll Step (${scrollIters} steps, DOM pool = ${poolSize} rows, ${vlRootRaw.children.length} live nodes, ${lastScrollOpsWords} u32 words/frame):`,
  )
  console.log(
    `   Rust WASM scroll update : median ${median(vlWasmUs).toFixed(2)} us (avg ${avg(vlWasmUs).toFixed(2)} us)`,
  )
  console.log(
    `   Rust WASM + 3-lane E2E  : median ${median(vlE2eUs).toFixed(2)} us (avg ${avg(vlE2eUs).toFixed(2)} us)`,
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
