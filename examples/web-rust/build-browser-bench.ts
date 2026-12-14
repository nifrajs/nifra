/**
 * Embeds the compiled `nifra_web_rust_counter.wasm` binary (base64) into
 * `examples/web-rust/browser-bench.html` so the real Rust `.wasm` + 3-lane bridge
 * benchmark runs directly over `file://` in Chrome/Safari with zero server or CORS issues.
 *
 * Run with:
 *   node examples/web-rust/build-browser-bench.ts
 */
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"

const wasmPath = resolve(
  import.meta.dirname,
  "counter-crate/target/wasm32-unknown-unknown/release/nifra_web_rust_counter.wasm",
)
const outPath = resolve(import.meta.dirname, "browser-bench.html")

const wasmBytes = readFileSync(wasmPath)
const wasmBase64 = wasmBytes.toString("base64")

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>@nifrajs/web-rust Real WASM vs Vanilla JS — Browser Benchmark</title>
  <style>
    body { font-family: system-ui, -apple-system, sans-serif; max-width: 960px; margin: 24px auto; padding: 0 16px; color: #111; }
    h1 { font-size: 1.3rem; margin-bottom: 6px; }
    h2 { font-size: 1.05rem; margin: 20px 0 8px; }
    p.sub { color: #555; font-size: 0.9rem; margin-top: 0; margin-bottom: 14px; }
    .controls { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; margin-bottom: 16px; }
    button { padding: 8px 14px; font-size: 0.9rem; cursor: pointer; border: 1px solid #222; background: #111; color: #fff; border-radius: 6px; }
    button:disabled { opacity: 0.5; cursor: default; }
    .badge { display: inline-block; padding: 3px 8px; font-size: 0.8rem; background: #eef2ff; color: #1e3a8a; border-radius: 999px; font-weight: 600; }
    table.results { width: 100%; border-collapse: collapse; margin-bottom: 18px; font-variant-numeric: tabular-nums; }
    table.results th, table.results td { border: 1px solid #ddd; padding: 8px 10px; text-align: right; }
    table.results th:first-child, table.results td:first-child { text-align: left; }
    table.results th { background: #f6f7f9; }
    .win { color: #15803d; font-weight: 600; }
    .stage-wrap { max-height: 240px; overflow: auto; border: 1px solid #e5e7eb; border-radius: 6px; margin-top: 8px; }
    table.stage { width: 100%; border-collapse: collapse; font-size: 12px; font-variant-numeric: tabular-nums; }
    table.stage td { border-bottom: 1px solid #eee; padding: 3px 8px; }
  </style>
</head>
<body>
  <h1>@nifrajs/web-rust (Real Compiled Rust <code>.wasm</code> + 3-Lane Bridge) vs Vanilla JS</h1>
  <p class="sub">
    Runs the real <code>nifra_web_rust_counter.wasm</code> binary (${(wasmBytes.byteLength / 1024).toFixed(1)} KB raw, embedded for zero-CORS <code>file://</code> execution)
    directly in this browser, measuring both <strong>Script-only</strong> and <strong>Script + Real Layout &amp; Paint</strong> (<code>requestAnimationFrame</code>).
  </p>
  <div class="controls">
    <button id="run-btn" type="button">Run Full Benchmark Suite</button>
    <span class="badge" id="wasm-badge">WASM: loading...</span>
    <span id="status">Ready</span>
  </div>

  <h2>1. Real Rust <code>.wasm</code> vs Vanilla JS — 50,000-Row Filter + Sort + Top-1,000 Mount</h2>
  <table class="results" aria-label="50k Filter and Sort Benchmark">
    <thead>
      <tr>
        <th>Metric (median of 15 runs)</th>
        <th>Vanilla JS (ms)</th>
        <th>Rust .wasm + 3-Lane (ms)</th>
        <th>Speedup</th>
      </tr>
    </thead>
    <tbody id="wasm-results-body">
      <tr><td colspan="4" style="text-align:center;color:#777">Click "Run Full Benchmark Suite" to measure in this browser</td></tr>
    </tbody>
  </table>

  <h2>2. 100,000-Row <code>VirtualList</code> O(1) Scroll Step (Real Rust <code>.wasm</code>)</h2>
  <table class="results" aria-label="100k VirtualList Scroll Benchmark">
    <thead>
      <tr>
        <th>Metric (median of 120 scroll steps)</th>
        <th>Measured</th>
        <th>DOM Pool Size</th>
        <th>Share of 120 fps (8.33 ms)</th>
      </tr>
    </thead>
    <tbody id="vl-results-body">
      <tr><td colspan="4" style="text-align:center;color:#777">Click "Run Full Benchmark Suite" to measure in this browser</td></tr>
    </tbody>
  </table>

  <h2>3. Pure 1,000-Row DOM Operations (Script + Browser Layout &amp; Paint)</h2>
  <table class="results" aria-label="1k DOM Operations Benchmark">
    <thead>
      <tr>
        <th>Operation (1,000 rows, median of 15 runs)</th>
        <th>Vanilla JS (ms)</th>
        <th>@nifrajs/web-rust (ms)</th>
        <th>Ratio (web-rust / Vanilla)</th>
      </tr>
    </thead>
    <tbody id="dom-results-body">
      <tr><td colspan="4" style="text-align:center;color:#777">Click "Run Full Benchmark Suite" to measure in this browser</td></tr>
    </tbody>
  </table>

  <div class="stage-wrap">
    <table class="stage" aria-label="Live Benchmark Stage">
      <tbody id="stage-body"></tbody>
    </table>
  </div>

  <script>
    const WASM_BASE64 = "${wasmBase64}"

    function decodeBase64(b64) {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return bytes
    }

    // Exact constants & 3-lane bridge from packages/web-rust/src/{opcodes,bridge}.ts
    const OP_MASK = 31
    const OP_SHIFT = 5
    const OP_REG_TPL = 1
    const OP_CLONE_1 = 2
    const OP_CLONE_N = 3
    const OP_SET_TEXT_D = 5
    const OP_SET_TEXT_S = 6
    const OP_SET_TEXT_I32 = 7
    const OP_SET_TEXT_U32 = 8
    const OP_SET_ATTR_D = 10
    const OP_SET_ATTR_S = 11
    const OP_REMOVE_ATTR = 12
    const OP_SET_STYLE_D = 18
    const OP_INSERT_BEFORE = 19
    const OP_REMOVE = 20
    const OP_CLEAR_CHILDREN = 21
    const OP_BIND_EVENT = 22
    const PATH_FIRST_CHILD = 0
    const PATH_NEXT_SIBLING = 1
    const PATH_PARENT = 2
    const NODE_NULL = 0
    const NODE_ROOT = 1
    const packHeader = (arg0, op) => ((arg0 << OP_SHIFT) | (op & OP_MASK)) >>> 0

    const TD = new TextDecoder()
    const TE = new TextEncoder()

    function createBridge(root, memory) {
      const nodes = [null, root]
      const tpls = []
      const paths = []
      const strings = [""]
      let buf = memory.buffer
      let u8 = new Uint8Array(buf)
      let u32 = new Uint32Array(buf)

      const syncViews = () => {
        if (memory.buffer !== buf) {
          buf = memory.buffer
          u8 = new Uint8Array(buf)
          u32 = new Uint32Array(buf)
        }
      }

      let sp = 0
      const readStr = (len) => {
        const start = sp
        sp += len
        if (len <= 48) {
          let out = ""
          for (let i = start; i < sp; i++) {
            const b = u8[i]
            if (b & 128) return TD.decode(u8.subarray(start, sp))
            out += String.fromCharCode(b)
          }
          return out
        }
        return TD.decode(u8.subarray(start, sp))
      }

      const walk = (startNode, path, base) => {
        let cur = startNode
        let slot = 0
        for (let i = 0; i < path.length; i++) {
          const cmd = path[i]
          if (cmd === PATH_FIRST_CHILD) cur = cur.firstChild
          else if (cmd === PATH_NEXT_SIBLING) cur = cur.nextSibling
          else if (cmd === PATH_PARENT) cur = cur.parentNode
          else nodes[base + slot++] = cur
        }
      }

      return {
        initStrings(ptr, len) {
          syncViews()
          strings.length = 1
          let i = ptr
          const end = ptr + len
          while (i < end) {
            const n = u8[i] | (u8[i + 1] << 8)
            i += 2
            strings.push(TD.decode(u8.subarray(i, i + n)))
            i += n
          }
        },
        flush(opsPtr, opsLen, strPtr) {
          syncViews()
          let p = opsPtr >>> 2
          const end = p + opsLen
          sp = strPtr
          while (p < end) {
            const w = u32[p++]
            const op = w & OP_MASK
            const id = w >>> OP_SHIFT
            switch (op) {
              case OP_REG_TPL: {
                const hLen = u32[p++]
                const pLen = u32[p++]
                const tpl = document.createElement("template")
                tpl.innerHTML = readStr(hLen)
                tpls[id] = tpl
                paths[id] = u8.slice(sp, sp + pLen)
                sp += pLen
                break
              }
              case OP_CLONE_1: {
                const tplId = u32[p++]
                const anchor = u32[p++]
                const base = u32[p++]
                const frag = tpls[tplId].content.cloneNode(true)
                walk(frag, paths[tplId], base)
                nodes[id].insertBefore(frag, anchor ? nodes[anchor] : null)
                break
              }
              case OP_CLONE_N: {
                const meta = u32[p++]
                const anchor = u32[p++]
                const base = u32[p++]
                const count = u32[p++]
                const tplId = meta >>> 16
                const stride = meta & 65535
                const tpl = tpls[tplId].content
                const path = paths[tplId]
                const frag = document.createDocumentFragment()
                for (let i = 0; i < count; i++) {
                  const row = tpl.cloneNode(true)
                  walk(row, path, base + i * stride)
                  frag.appendChild(row)
                }
                nodes[id].insertBefore(frag, anchor ? nodes[anchor] : null)
                break
              }
              case OP_SET_TEXT_D:
                nodes[id].data = readStr(u32[p++])
                break
              case OP_SET_TEXT_S:
                nodes[id].data = strings[u32[p++]]
                break
              case OP_SET_TEXT_I32:
                nodes[id].data = String(u32[p++] | 0)
                break
              case OP_SET_TEXT_U32:
                nodes[id].data = String(u32[p++] >>> 0)
                break
              case OP_SET_ATTR_D: {
                const m = u32[p++]
                nodes[id].setAttribute(strings[m >>> 16], readStr(m & 65535))
                break
              }
              case OP_SET_ATTR_S: {
                const m = u32[p++]
                nodes[id].setAttribute(strings[m >>> 16], strings[m & 65535])
                break
              }
              case OP_REMOVE_ATTR:
                nodes[id].removeAttribute(strings[u32[p++]])
                break
              case OP_SET_STYLE_D: {
                const m = u32[p++]
                nodes[id].style.setProperty(strings[m >>> 16], readStr(m & 65535))
                break
              }
              case OP_INSERT_BEFORE: {
                const nodeId = u32[p++]
                const anchorId = u32[p++]
                nodes[id].insertBefore(nodes[nodeId], anchorId ? nodes[anchorId] : null)
                break
              }
              case OP_REMOVE:
                nodes[id].remove()
                break
              case OP_CLEAR_CHILDREN:
                nodes[id].textContent = ""
                break
              case OP_BIND_EVENT:
                p++
                break
            }
          }
        },
      }
    }

    const nextPaint = () =>
      new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

    const median = (arr) => {
      const sorted = [...arr].sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    }

    let wasmExports = null
    const wasmBytes = decodeBase64(WASM_BASE64)
    WebAssembly.instantiate(wasmBytes, {}).then(({ instance }) => {
      wasmExports = instance.exports
      document.getElementById("wasm-badge").textContent =
        \`WASM ready: \${(wasmBytes.byteLength / 1024).toFixed(1)} KB raw\`
    })

    function runVanillaFilterSort50k(threshold, tbody, tpl) {
      const t0 = performance.now()
      const matched = []
      for (let id = 0; id < 50_000; id++) {
        const score = (Math.imul(id, 2654435761) >>> 16) & 0x7fff
        if (score >= threshold) matched.push({ id, score })
      }
      matched.sort((a, b) => b.score - a.score)
      const top = Math.min(matched.length, 1000)
      const t1 = performance.now()

      const frag = document.createDocumentFragment()
      for (let i = 0; i < top; i++) {
        const clone = tpl.content.cloneNode(true)
        const tr = clone.firstChild
        tr.firstChild.firstChild.data = String(matched[i].id)
        tr.firstChild.nextSibling.firstChild.data = String(matched[i].score)
        frag.appendChild(clone)
      }
      tbody.textContent = ""
      tbody.appendChild(frag)
      const t2 = performance.now()
      return { computeMs: t1 - t0, scriptMs: t2 - t0 }
    }

    async function bench50kFilterSort(tbody) {
      const threshold = 16384
      const tpl = document.createElement("template")
      tpl.innerHTML = '<tr><td class="col-id"> </td><td class="col-label"> </td></tr>'
      const bridge = createBridge(tbody, wasmExports.memory)
      const runs = 15

      // Warmup
      for (let i = 0; i < 3; i++) {
        runVanillaFilterSort50k(threshold, tbody, tpl)
        await nextPaint()
        tbody.textContent = ""
        wasmExports.nifra_bench_filter_sort_50k(threshold)
        bridge.flush(wasmExports.nifra_ops_ptr(), wasmExports.nifra_ops_len(), wasmExports.nifra_strs_ptr())
        await nextPaint()
      }

      const jsCompute = [], jsScript = [], jsPaint = []
      const rsCompute = [], rsScript = [], rsPaint = []

      for (let i = 0; i < runs; i++) {
        tbody.textContent = ""
        await nextPaint()
        const tJsStart = performance.now()
        const rJs = runVanillaFilterSort50k(threshold, tbody, tpl)
        await nextPaint()
        const tJsPaint = performance.now() - tJsStart
        jsCompute.push(rJs.computeMs)
        jsScript.push(rJs.scriptMs)
        jsPaint.push(tJsPaint)

        tbody.textContent = ""
        await nextPaint()
        const t0 = performance.now()
        wasmExports.nifra_bench_filter_sort_50k(threshold)
        const t1 = performance.now()
        bridge.flush(wasmExports.nifra_ops_ptr(), wasmExports.nifra_ops_len(), wasmExports.nifra_strs_ptr())
        const t2 = performance.now()
        await nextPaint()
        const t3 = performance.now()
        rsCompute.push(t1 - t0)
        rsScript.push(t2 - t0)
        rsPaint.push(t3 - t0)
      }

      return {
        jsCompute: median(jsCompute),
        rsCompute: median(rsCompute),
        jsScript: median(jsScript),
        rsScript: median(rsScript),
        jsPaint: median(jsPaint),
        rsPaint: median(rsPaint),
      }
    }

    async function benchVirtualList100k(tbody) {
      tbody.textContent = ""
      const bridge = createBridge(tbody, wasmExports.memory)
      const poolSize = wasmExports.nifra_bench_virtual_mount_100k()
      bridge.initStrings(wasmExports.nifra_strings_ptr(), wasmExports.nifra_strings_len())
      bridge.flush(wasmExports.nifra_ops_ptr(), wasmExports.nifra_ops_len(), wasmExports.nifra_strs_ptr())
      await nextPaint()

      const wasmUs = []
      const e2eUs = []
      for (let step = 1; step <= 120; step++) {
        const scrollTop = step * 72
        const t0 = performance.now()
        wasmExports.nifra_bench_virtual_scroll_100k(scrollTop)
        const t1 = performance.now()
        bridge.flush(wasmExports.nifra_ops_ptr(), wasmExports.nifra_ops_len(), wasmExports.nifra_strs_ptr())
        const t2 = performance.now()
        wasmUs.push((t1 - t0) * 1000)
        e2eUs.push((t2 - t0) * 1000)
      }
      await nextPaint()
      return {
        poolSize,
        liveNodes: tbody.children.length,
        wasmMedUs: median(wasmUs),
        e2eMedUs: median(e2eUs),
      }
    }

    const ROW_COUNT = 1000
    const LABELS = Array.from({ length: ROW_COUNT }, (_, i) => \`item-row-\${i}-benchmark\`)
    const UPDATED_LABELS = Array.from({ length: ROW_COUNT }, (_, i) => \`item-row-\${i}-benchmark !!!\`)

    function makeVanillaDomRunner(tbody) {
      const tpl = document.createElement("template")
      tpl.innerHTML = '<tr><td class="id"> </td><td class="lbl"> </td></tr>'
      let rows = [], labelTextNodes = []
      return {
        create1k() {
          const frag = document.createDocumentFragment()
          rows = new Array(ROW_COUNT)
          labelTextNodes = new Array(ROW_COUNT)
          for (let i = 0; i < ROW_COUNT; i++) {
            const clone = tpl.content.cloneNode(true)
            const tr = clone.firstChild
            const td0 = tr.firstChild
            const td1 = td0.nextSibling
            td0.firstChild.data = String(i)
            const lblText = td1.firstChild
            lblText.data = LABELS[i]
            rows[i] = tr
            labelTextNodes[i] = lblText
            frag.appendChild(clone)
          }
          tbody.appendChild(frag)
        },
        updateEvery10th() {
          for (let i = 0; i < ROW_COUNT; i += 10) labelTextNodes[i].data = UPDATED_LABELS[i]
        },
        swapRows() {
          const r1 = rows[1], r2 = rows[2], r998 = rows[ROW_COUNT - 2], r999 = rows[ROW_COUNT - 1]
          tbody.insertBefore(r1, r999)
          tbody.insertBefore(r998, r2)
          rows[1] = r998
          rows[ROW_COUNT - 2] = r1
        },
        clear() {
          tbody.textContent = ""
          rows = []
          labelTextNodes = []
        },
      }
    }

    function makeWebRustDomRunner(tbody) {
      const mem = new WebAssembly.Memory({ initial: 16 })
      const u8 = new Uint8Array(mem.buffer)
      const u32 = new Uint32Array(mem.buffer)
      const bridge = createBridge(tbody, mem)

      const htmlBytes = TE.encode('<tr><td class="id"> </td><td class="lbl"> </td></tr>')
      const pathBytes = [0, 3, 0, 0, 3, 2, 1, 0, 3]
      const stride = 3
      u8.set(htmlBytes, 0)
      u8.set(pathBytes, htmlBytes.length)

      const regOpsWord = 16384
      u32[regOpsWord] = packHeader(0, OP_REG_TPL)
      u32[regOpsWord + 1] = htmlBytes.length
      u32[regOpsWord + 2] = pathBytes.length
      bridge.flush(regOpsWord * 4, 3, 0)

      let sp = 1024
      const createStrBase = sp
      const createOpsWord = 17000
      let w = createOpsWord
      u32[w++] = packHeader(NODE_ROOT, OP_CLONE_N)
      u32[w++] = (0 << 16) | stride
      u32[w++] = NODE_NULL
      u32[w++] = 2
      u32[w++] = ROW_COUNT
      for (let i = 0; i < ROW_COUNT; i++) {
        const base = 2 + i * stride
        u32[w++] = packHeader(base + 1, OP_SET_TEXT_I32)
        u32[w++] = i
        const b = TE.encode(LABELS[i])
        u8.set(b, sp)
        sp += b.length
        u32[w++] = packHeader(base + 2, OP_SET_TEXT_D)
        u32[w++] = b.length
      }
      const createOpsLen = w - createOpsWord

      const updateStrBase = sp
      const updateOpsWord = w + 16
      w = updateOpsWord
      for (let i = 0; i < ROW_COUNT; i += 10) {
        const base = 2 + i * stride
        const b = TE.encode(UPDATED_LABELS[i])
        u8.set(b, sp)
        sp += b.length
        u32[w++] = packHeader(base + 2, OP_SET_TEXT_D)
        u32[w++] = b.length
      }
      const updateOpsLen = w - updateOpsWord

      const swapOpsWord = w + 16
      w = swapOpsWord
      u32[w++] = packHeader(NODE_ROOT, OP_INSERT_BEFORE)
      u32[w++] = 2 + 1 * stride
      u32[w++] = 2 + (ROW_COUNT - 1) * stride
      u32[w++] = packHeader(NODE_ROOT, OP_INSERT_BEFORE)
      u32[w++] = 2 + (ROW_COUNT - 2) * stride
      u32[w++] = 2 + 2 * stride
      const swapOpsLen = w - swapOpsWord

      const clearOpsWord = w + 16
      u32[clearOpsWord] = packHeader(NODE_ROOT, OP_CLEAR_CHILDREN)

      return {
        create1k() { bridge.flush(createOpsWord * 4, createOpsLen, createStrBase) },
        updateEvery10th() { bridge.flush(updateOpsWord * 4, updateOpsLen, updateStrBase) },
        swapRows() { bridge.flush(swapOpsWord * 4, swapOpsLen, 0) },
        clear() { bridge.flush(clearOpsWord * 4, 1, 0) },
      }
    }

    async function measureDomSuite(runner, runs) {
      const timings = { create1k: [], updateEvery10th: [], swapRows: [], clear: [] }
      for (let i = 0; i < 3; i++) {
        runner.create1k(); runner.updateEvery10th(); runner.swapRows(); runner.clear()
        await nextPaint()
      }
      for (let i = 0; i < runs; i++) {
        let t0 = performance.now(); runner.create1k(); await nextPaint()
        timings.create1k.push(performance.now() - t0)
        t0 = performance.now(); runner.updateEvery10th(); await nextPaint()
        timings.updateEvery10th.push(performance.now() - t0)
        t0 = performance.now(); runner.swapRows(); await nextPaint()
        timings.swapRows.push(performance.now() - t0)
        t0 = performance.now(); runner.clear(); await nextPaint()
        timings.clear.push(performance.now() - t0)
      }
      return {
        create1k: median(timings.create1k),
        updateEvery10th: median(timings.updateEvery10th),
        swapRows: median(timings.swapRows),
        clear: median(timings.clear),
      }
    }

    const runBtn = document.getElementById("run-btn")
    runBtn.addEventListener("click", async () => {
      if (!wasmExports) return
      runBtn.disabled = true
      const status = document.getElementById("status")
      const tbody = document.getElementById("stage-body")
      try {
        status.textContent = "1/3: Running 50k filter + sort + top-1k mount (WASM vs Vanilla JS)..."
        const r50k = await bench50kFilterSort(tbody)
        document.getElementById("wasm-results-body").innerHTML = [
          ["50k filter + sort (compute + encode only)", r50k.jsCompute, r50k.rsCompute],
          ["50k filter + sort + 1,000-row DOM mount (script)", r50k.jsScript, r50k.rsScript],
          ["50k filter + sort + 1,000-row DOM mount (script + paint)", r50k.jsPaint, r50k.rsPaint],
        ].map(([label, v, r]) => {
          const speedup = v / r
          const cls = speedup >= 1.05 ? "win" : ""
          return \`<tr><td>\${label}</td><td>\${v.toFixed(2)}</td><td>\${r.toFixed(2)}</td><td class="\${cls}">\${speedup.toFixed(2)}x</td></tr>\`
        }).join("")

        status.textContent = "2/3: Running 100k-row VirtualList scroll step (WASM)..."
        const vl = await benchVirtualList100k(tbody)
        document.getElementById("vl-results-body").innerHTML = [
          ["WASM scroll update only", \`\${vl.wasmMedUs.toFixed(1)} µs\`, \`\${vl.poolSize} rows (\${vl.liveNodes} DOM nodes)\`, \`\${((vl.wasmMedUs / 8333) * 100).toFixed(2)}%\`],
          ["WASM + 3-lane DOM bridge E2E", \`\${vl.e2eMedUs.toFixed(1)} µs\`, \`\${vl.poolSize} rows (\${vl.liveNodes} DOM nodes)\`, \`\${((vl.e2eMedUs / 8333) * 100).toFixed(2)}%\`],
        ].map(([a, b, c, d]) => \`<tr><td>\${a}</td><td class="win">\${b}</td><td>\${c}</td><td>\${d}</td></tr>\`).join("")

        status.textContent = "3/3: Running 1,000-row pure DOM operations (Vanilla JS vs web-rust)..."
        const vanillaDom = await measureDomSuite(makeVanillaDomRunner(tbody), 15)
        const webRustDom = await measureDomSuite(makeWebRustDomRunner(tbody), 15)
        document.getElementById("dom-results-body").innerHTML = [
          ["Create 1,000 rows (script + paint)", vanillaDom.create1k, webRustDom.create1k],
          ["Update every 10th row (script + paint)", vanillaDom.updateEvery10th, webRustDom.updateEvery10th],
          ["Swap rows 1 & 998 (script + paint)", vanillaDom.swapRows, webRustDom.swapRows],
          ["Clear 1,000 rows (script + paint)", vanillaDom.clear, webRustDom.clear],
        ].map(([label, v, r]) =>
          \`<tr><td>\${label}</td><td>\${v.toFixed(2)}</td><td>\${r.toFixed(2)}</td><td>\${(r / v).toFixed(2)}x</td></tr>\`
        ).join("")

        status.textContent = "All 3 suites complete!"
      } finally {
        runBtn.disabled = false
      }
    })
  </script>
</body>
</html>
`

writeFileSync(outPath, html, "utf8")
console.log(
  `Generated ${outPath} with embedded ${wasmBytes.byteLength}-byte WASM (${html.length} bytes HTML).`,
)
