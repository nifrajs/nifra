/**
 * Generates `examples/web-rust/live-app.html`: a real, interactive 100,000-row
 * Market & Telemetry Explorer webpage powered by the compiled Rust `.wasm` binary
 * + `@nifrajs/web-rust` 3-lane binary DOM bridge + O(1) `VirtualList`
 * + 10,000-cell zero-copy Canvas Heatmap Island + live Rust WASM vs Vanilla JS Race.
 *
 * Works over `file://` in Chrome/Safari with zero server or CORS issues.
 *
 * Run with:
 *   node examples/web-rust/build-live-app.ts
 */
import { readFileSync, writeFileSync } from "node:fs"
import { resolve } from "node:path"
import { gzipSync } from "node:zlib"

const wasmPath = resolve(
  import.meta.dirname,
  "counter-crate/target/wasm32-unknown-unknown/release/nifra_web_rust_counter.wasm",
)
const outPath = resolve(import.meta.dirname, "live-app.html")

const wasmBytes = readFileSync(wasmPath)
const wasmGzKb = (gzipSync(wasmBytes).byteLength / 1024).toFixed(1)
const wasmBase64 = wasmBytes.toString("base64")

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Nifra Pulse — 100k-Row Rust WASM + 10k-Cell Heatmap + Live Comparison</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0b0f17;
      --panel: #121826;
      --border: #1f2937;
      --text: #e5e7eb;
      --muted: #9ca3af;
      --accent: #38bdf8;
      --green: #34d399;
      --red: #f87171;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--text);
      padding: 20px;
    }
    .shell { max-width: 1120px; margin: 0 auto; }
    header { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: baseline; gap: 12px; margin-bottom: 14px; }
    h1 { font-size: 1.25rem; margin: 0; letter-spacing: -0.01em; }
    h1 span { color: var(--accent); }
    h2 { font-size: 0.95rem; margin: 0 0 8px; color: var(--text); display: flex; justify-content: space-between; align-items: center; }
    .sub { color: var(--muted); font-size: 0.84rem; margin: 4px 0 0; }
    .hud {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
      margin-bottom: 14px;
    }
    .stat {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
    }
    .stat .k { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
    .stat .v { font-size: 1.08rem; font-weight: 700; font-variant-numeric: tabular-nums; margin-top: 2px; }
    .stat .v.accent { color: var(--accent); }
    .stat .v.green { color: var(--green); }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
      margin-bottom: 12px;
    }
    .heatmap-wrap {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    canvas#heatmap {
      width: 100%;
      height: 150px;
      border-radius: 6px;
      border: 1px solid #1e293b;
      image-rendering: pixelated;
      background: #090d14;
      display: block;
    }
    .legend {
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
      font-size: 0.76rem;
      color: var(--muted);
      font-variant-numeric: tabular-nums;
    }
    .toolbar {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      align-items: center;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 14px;
      margin-bottom: 12px;
      font-size: 0.85rem;
    }
    label { display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
    select, input[type="range"], button {
      font: inherit;
      color: var(--text);
      background: #0f172a;
      border: 1px solid #334155;
      border-radius: 6px;
      padding: 5px 10px;
    }
    input[type="range"] { padding: 0; width: 140px; accent-color: var(--accent); }
    button { cursor: pointer; font-weight: 600; }
    button:disabled { opacity: 0.5; cursor: default; }
    button.primary { background: #0284c7; border-color: #0284c7; color: #fff; }
    button.active { background: #059669; border-color: #059669; color: #fff; }
    button.race { background: #7c3aed; border-color: #7c3aed; color: #fff; }
    table.cmp {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.82rem;
      font-variant-numeric: tabular-nums;
    }
    table.cmp th, table.cmp td {
      border-bottom: 1px solid var(--border);
      padding: 7px 8px;
      text-align: right;
    }
    table.cmp th:first-child, table.cmp td:first-child { text-align: left; }
    table.cmp th { color: var(--muted); font-weight: 600; font-size: 0.75rem; text-transform: uppercase; letter-spacing: 0.04em; }
    .win { color: var(--green); font-weight: 700; }
    .grid-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: hidden;
      margin-bottom: 14px;
    }
    .grid-head {
      display: grid;
      grid-template-columns: 110px 120px 1fr 1fr 1fr;
      padding: 0 14px;
      height: 38px;
      align-items: center;
      background: #0f1623;
      border-bottom: 1px solid var(--border);
      font-size: 0.78rem;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--muted);
    }
    .grid-head button {
      background: transparent;
      border: none;
      padding: 4px 0;
      text-align: left;
      color: inherit;
      font-weight: 600;
    }
    .grid-head button:hover { color: var(--text); }
    .grid-head button.num { text-align: right; }
    .viewport {
      height: 440px;
      overflow-y: auto;
      position: relative;
      contain: strict;
    }
    .spacer { position: relative; width: 100%; }
    .vrow {
      position: absolute;
      top: 0; left: 0; right: 0;
      height: 36px;
      display: grid;
      grid-template-columns: 110px 120px 1fr 1fr 1fr;
      align-items: center;
      padding: 0 14px;
      border-bottom: 1px solid #1a2232;
      font-size: 0.86rem;
      font-variant-numeric: tabular-nums;
      will-change: transform;
      contain: layout style paint;
    }
    .vrow:hover { background: #182235; }
    .c-id { color: var(--muted); }
    .c-sym { font-weight: 700; color: var(--accent); }
    .c-price, .c-chg, .c-vol { text-align: right; }
    .two-col {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 12px;
      margin-bottom: 14px;
    }
    @media (max-width: 820px) { .two-col { grid-template-columns: 1fr; } }
    footer {
      font-size: 0.78rem;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
  </style>
</head>
<body>
  <div class="shell">
    <header>
      <div>
        <h1>Nifra <span>Pulse</span> — 100k-Row Native HTML Grid + 10k-Cell WASM Canvas Heatmap</h1>
        <p class="sub">Hybrid architecture: native HTML + WAI-ARIA for the UI &amp; 100k virtualized grid, plus a zero-copy Rust WASM Canvas island for 10,000 live heatmap cells (${wasmGzKb} KB gz total).</p>
      </div>
    </header>

    <section class="hud" aria-label="Live Performance Telemetry">
      <div class="stat"><div class="k">Matched Rows</div><div class="v accent" id="hud-rows">100,000</div></div>
      <div class="stat"><div class="k">Live DOM Nodes</div><div class="v green" id="hud-dom">0</div></div>
      <div class="stat"><div class="k">Last 100k WASM Query</div><div class="v" id="hud-query">0.0 ms</div></div>
      <div class="stat"><div class="k">10k-Cell Heatmap</div><div class="v accent" id="hud-heat">0.0 ms</div></div>
      <div class="stat"><div class="k">Live FPS</div><div class="v green" id="hud-fps">--</div></div>
      <div class="stat"><div class="k">WASM Binary</div><div class="v">${wasmGzKb} KB gz</div></div>
    </section>

    <section class="card heatmap-wrap" aria-label="10,000-Cell Live Market Heatmap Island">
      <h2>
        <span>Hybrid Canvas Island — 10,000 Live Heatmap Cells (Aggregating all 100,000 Orders in Rust Linear Memory)</span>
        <span style="font-size:0.75rem;color:var(--muted);font-weight:500">Zero-copy RGBA Uint8ClampedArray</span>
      </h2>
      <canvas id="heatmap" width="200" height="50" aria-label="Market momentum heatmap across 100,000 orders"></canvas>
      <div class="legend">
        <span>Each pixel = 10 aggregated orders (200 × 50 = 10,000 cells) • Green = positive momentum • Red = negative momentum</span>
        <span id="heat-meta">Updated directly from WASM memory</span>
      </div>
    </section>

    <section class="toolbar" aria-label="Filters and Controls">
      <label>
        Symbol:
        <select id="sym-select">
          <option value="-1">All 16 Tickers</option>
          <option value="0">NVDA</option><option value="1">AAPL</option>
          <option value="2">MSFT</option><option value="3">GOOG</option>
          <option value="4">AMZN</option><option value="5">META</option>
          <option value="6">TSLA</option><option value="7">AMD</option>
          <option value="8">TSM</option><option value="9">AVGO</option>
          <option value="10">NFLX</option><option value="11">ORCL</option>
          <option value="12">PLTR</option><option value="13">ARM</option>
          <option value="14">ASML</option><option value="15">INTC</option>
        </select>
      </label>
      <label>
        Min Price: <strong id="price-val">$0</strong>
        <input id="price-slider" type="range" min="0" max="950" step="10" value="0" />
      </label>
      <button id="stream-btn" class="primary" type="button">Start Live Stream (Grid + Heatmap)</button>
      <button id="jump-btn" type="button">Jump to #50,000</button>
      <button id="race-btn" class="race" type="button">Run Live Race: Rust WASM vs Vanilla JS</button>
    </section>

    <div class="two-col">
      <section class="card" aria-label="Live Head-to-Head Engine Race">
        <h2>
          <span>Live In-Browser Race: Rust <code>.wasm</code> vs Vanilla JS</span>
          <span id="race-status" style="font-size:0.75rem;color:var(--muted);font-weight:500">Click purple button</span>
        </h2>
        <table class="cmp">
          <thead>
            <tr>
              <th>Workload (measured live here)</th>
              <th>Vanilla JS</th>
              <th>Rust .wasm</th>
              <th>Speedup</th>
            </tr>
          </thead>
          <tbody id="race-body">
            <tr><td colspan="4" style="text-align:center;color:var(--muted)">Click "Run Live Race" to benchmark 100k filter+sort, 10k heatmap, and 1,000 batched virtual scroll steps</td></tr>
          </tbody>
        </table>
      </section>

      <section class="card" aria-label="Rust UI Framework Architecture Comparison">
        <h2><span>All-Rust Framework Comparison</span></h2>
        <table class="cmp">
          <thead>
            <tr>
              <th>Framework</th>
              <th>Renderer</th>
              <th>Web Size</th>
              <th>Native HTML/A11y</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td class="win">@nifrajs/web-rust</td>
              <td>HTML + Canvas island</td>
              <td class="win">${wasmGzKb} KB gz</td>
              <td class="win">100% Native</td>
            </tr>
            <tr>
              <td>GPUI (Zed)</td>
              <td>WebGPU Canvas</td>
              <td>Heavy (GPU+Text)</td>
              <td>AccessKit only</td>
            </tr>
            <tr>
              <td>egui / eframe</td>
              <td>WebGL Canvas</td>
              <td>1.1–2.5 MB</td>
              <td>Plugin / Shims</td>
            </tr>
            <tr>
              <td>Leptos</td>
              <td>HTML DOM</td>
              <td>25–280 KB gz</td>
              <td>100% Native</td>
            </tr>
            <tr>
              <td>Dioxus</td>
              <td>HTML / Native</td>
              <td>45–300 KB gz</td>
              <td>Native on web</td>
            </tr>
          </tbody>
        </table>
      </section>
    </div>

    <div class="grid-card" role="grid" aria-label="100,000 Market Orders">
      <div class="grid-head" role="row">
        <button type="button" data-col="0">Order ID ↕</button>
        <span>Symbol</span>
        <button type="button" class="num" data-col="1">Price ↕</button>
        <button type="button" class="num" data-col="2">24h Chg ↕</button>
        <button type="button" class="num" data-col="3">Volume ↕</button>
      </div>
      <div class="viewport" id="viewport" tabindex="0">
        <div class="spacer" id="spacer" role="rowgroup"></div>
      </div>
    </div>

    <footer>
      <span>Native HTML grid (selectable text, WAI-ARIA, Tab focus) + Zero-copy 10,000-cell Rust WASM Canvas island on the same page.</span>
      <span>Zero VDOM • Zero GC churn on scroll</span>
    </footer>
  </div>

  <script>
    const WASM_BASE64 = "${wasmBase64}"
    function decodeBase64(b64) {
      const bin = atob(b64)
      const bytes = new Uint8Array(bin.length)
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
      return bytes
    }

    const OP_MASK = 31, OP_SHIFT = 5
    const OP_REG_TPL = 1, OP_CLONE_1 = 2, OP_CLONE_N = 3
    const OP_SET_TEXT_D = 5, OP_SET_TEXT_S = 6, OP_SET_TEXT_I32 = 7, OP_SET_TEXT_U32 = 8
    const OP_SET_ATTR_D = 10, OP_SET_ATTR_S = 11, OP_REMOVE_ATTR = 12
    const OP_SET_STYLE_D = 18, OP_INSERT_BEFORE = 19, OP_REMOVE = 20, OP_CLEAR_CHILDREN = 21, OP_BIND_EVENT = 22
    const PATH_FIRST_CHILD = 0, PATH_NEXT_SIBLING = 1, PATH_PARENT = 2
    const TD = new TextDecoder()

    function createBridge(root, memory) {
      const nodes = [null, root], tpls = [], paths = [], strings = [""]
      let buf = memory.buffer, u8 = new Uint8Array(buf), u32 = new Uint32Array(buf)
      const sync = () => {
        if (memory.buffer !== buf) {
          buf = memory.buffer
          u8 = new Uint8Array(buf)
          u32 = new Uint32Array(buf)
        }
      }
      let sp = 0
      const readStr = (len) => {
        const start = sp; sp += len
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
        let cur = startNode, slot = 0
        for (let i = 0; i < path.length; i++) {
          const c = path[i]
          if (c === PATH_FIRST_CHILD) cur = cur.firstChild
          else if (c === PATH_NEXT_SIBLING) cur = cur.nextSibling
          else if (c === PATH_PARENT) cur = cur.parentNode
          else nodes[base + slot++] = cur
        }
      }
      return {
        initStrings(ptr, len) {
          sync(); strings.length = 1
          let i = ptr, end = ptr + len
          while (i < end) {
            const n = u8[i] | (u8[i + 1] << 8); i += 2
            strings.push(TD.decode(u8.subarray(i, i + n))); i += n
          }
        },
        flush(opsPtr, opsLen, strPtr) {
          sync()
          let p = opsPtr >>> 2, end = p + opsLen
          sp = strPtr
          while (p < end) {
            const w = u32[p++], op = w & OP_MASK, id = w >>> OP_SHIFT
            switch (op) {
              case OP_REG_TPL: {
                const hLen = u32[p++], pLen = u32[p++]
                const tpl = document.createElement("template")
                tpl.innerHTML = readStr(hLen)
                tpls[id] = tpl; paths[id] = u8.slice(sp, sp + pLen); sp += pLen
                break
              }
              case OP_CLONE_1: {
                const tplId = u32[p++], anchor = u32[p++], base = u32[p++]
                const frag = tpls[tplId].content.cloneNode(true)
                walk(frag, paths[tplId], base)
                nodes[id].insertBefore(frag, anchor ? nodes[anchor] : null)
                break
              }
              case OP_CLONE_N: {
                const meta = u32[p++], anchor = u32[p++], base = u32[p++], count = u32[p++]
                const tpl = tpls[meta >>> 16].content, path = paths[meta >>> 16], stride = meta & 65535
                const frag = document.createDocumentFragment()
                for (let i = 0; i < count; i++) {
                  const row = tpl.cloneNode(true)
                  walk(row, path, base + i * stride)
                  frag.appendChild(row)
                }
                nodes[id].insertBefore(frag, anchor ? nodes[anchor] : null)
                break
              }
              case OP_SET_TEXT_D: nodes[id].data = readStr(u32[p++]); break
              case OP_SET_TEXT_S: nodes[id].data = strings[u32[p++]]; break
              case OP_SET_TEXT_I32: nodes[id].data = String(u32[p++] | 0); break
              case OP_SET_TEXT_U32: nodes[id].data = String(u32[p++] >>> 0); break
              case OP_SET_ATTR_D: { const m = u32[p++]; nodes[id].setAttribute(strings[m >>> 16], readStr(m & 65535)); break }
              case OP_SET_ATTR_S: { const m = u32[p++]; nodes[id].setAttribute(strings[m >>> 16], strings[m & 65535]); break }
              case OP_REMOVE_ATTR: nodes[id].removeAttribute(strings[u32[p++]]); break
              case OP_SET_STYLE_D: { const m = u32[p++]; nodes[id].style.setProperty(strings[m >>> 16], readStr(m & 65535)); break }
              case OP_INSERT_BEFORE: { const n = u32[p++], a = u32[p++]; nodes[id].insertBefore(nodes[n], a ? nodes[a] : null); break }
              case OP_REMOVE: nodes[id].remove(); break
              case OP_CLEAR_CHILDREN: nodes[id].textContent = ""; break
              case OP_BIND_EVENT: p++; break
            }
          }
        },
      }
    }

    // Matching Vanilla JS dataset for honest head-to-head race inside the same browser
    function buildJsMarketRows() {
      const rows = new Array(100_000)
      for (let id = 0; id < 100_000; id++) {
        const h = Math.imul(id, 2654435761) >>> 0
        const sym = (h >>> 24) & 15
        const priceCents = 1500 + (((h >>> 8) & 0xffff) % 98500)
        const changeBps = (((h >>> 12) & 0xfff) % 1600) - 800
        const vol = 1000 + (((h << 7) | (h >>> 25)) >>> 0) % 950000
        rows[id] = { id: id + 1, sym, priceCents, changeBps, vol }
      }
      return rows
    }

    function jsHeatmapAggregate(rows, rgba, frame) {
      const phase = Math.imul(frame, 17) >>> 0
      for (let cell = 0; cell < 10_000; cell++) {
        const base = cell * 10
        let sumBps = 0, sumVol = 0
        for (let k = 0; k < 10; k++) {
          const r = rows[base + k]
          const jitter = frame === 0 ? 0 : ((Math.imul((base + k + phase) >>> 0, 2654435761) >>> 22) - 512)
          sumBps += r.changeBps + jitter
          sumVol += r.vol
        }
        const avgBps = (sumBps / 10) | 0
        const absBps = avgBps < 0 ? -avgBps : avgBps
        const clamped = absBps > 800 ? 800 : absBps
        const intensity = ((clamped * 215) / 800) | 0
        const vb = Math.min(40, ((sumVol / 10) >>> 15))
        const p = cell * 4
        if (avgBps >= 0) {
          rgba[p] = 14 + (vb >> 1)
          rgba[p + 1] = Math.min(255, 42 + intensity + vb)
          rgba[p + 2] = 68 + (vb >> 1)
          rgba[p + 3] = 255
        } else {
          rgba[p] = Math.min(255, 48 + intensity + vb)
          rgba[p + 1] = 20 + (vb >> 2)
          rgba[p + 2] = 34 + (vb >> 2)
          rgba[p + 3] = 255
        }
      }
    }

    async function boot() {
      const { instance } = await WebAssembly.instantiate(decodeBase64(WASM_BASE64), {})
      const wasm = instance.exports
      const viewport = document.getElementById("viewport")
      const spacer = document.getElementById("spacer")
      const canvas = document.getElementById("heatmap")
      const ctx = canvas.getContext("2d", { alpha: false })
      const hudRows = document.getElementById("hud-rows")
      const hudDom = document.getElementById("hud-dom")
      const hudQuery = document.getElementById("hud-query")
      const hudHeat = document.getElementById("hud-heat")
      const hudFps = document.getElementById("hud-fps")
      const symSelect = document.getElementById("sym-select")
      const priceSlider = document.getElementById("price-slider")
      const priceVal = document.getElementById("price-val")
      const streamBtn = document.getElementById("stream-btn")
      const jumpBtn = document.getElementById("jump-btn")
      const raceBtn = document.getElementById("race-btn")
      const raceStatus = document.getElementById("race-status")
      const raceBody = document.getElementById("race-body")

      const bridge = createBridge(spacer, wasm.memory)
      const tInit0 = performance.now()
      const total = wasm.nifra_app_init(viewport.clientHeight || 440)
      bridge.initStrings(wasm.nifra_app_strings_ptr(), wasm.nifra_app_strings_len())
      bridge.flush(wasm.nifra_app_ops_ptr(), wasm.nifra_app_ops_len(), wasm.nifra_app_strs_ptr())
      const tInit1 = performance.now()

      function paintHeatmap(frameNum) {
        const t0 = performance.now()
        wasm.nifra_app_heatmap_update(frameNum)
        const ptr = wasm.nifra_app_heatmap_ptr()
        const len = wasm.nifra_app_heatmap_len()
        // Zero-copy view into WASM linear memory (note: ImageData copies into GPU texture on putImageData)
        const view = new Uint8ClampedArray(wasm.memory.buffer, ptr, len)
        const img = new ImageData(view, 200, 50)
        ctx.putImageData(img, 0, 0)
        const t1 = performance.now()
        return t1 - t0
      }

      const initHeatMs = paintHeatmap(0)
      hudRows.textContent = total.toLocaleString()
      hudDom.textContent = \`\${spacer.children.length} rows\`
      hudQuery.textContent = \`\${(tInit1 - tInit0).toFixed(1)} ms (init)\`
      hudHeat.textContent = \`\${initHeatMs.toFixed(1)} ms\`

      let sortCol = 0, sortDesc = 0
      function runQuery() {
        const minCents = Number(priceSlider.value) * 100
        const sym = Number(symSelect.value)
        const t0 = performance.now()
        const matched = wasm.nifra_app_query(minCents, sym, sortCol, sortDesc, viewport.scrollTop, viewport.clientHeight || 440)
        bridge.flush(wasm.nifra_app_ops_ptr(), wasm.nifra_app_ops_len(), wasm.nifra_app_strs_ptr())
        const t1 = performance.now()
        hudRows.textContent = matched.toLocaleString()
        hudDom.textContent = \`\${spacer.children.length} rows\`
        hudQuery.textContent = \`\${(t1 - t0).toFixed(2)} ms\`
      }

      symSelect.addEventListener("change", () => { viewport.scrollTop = 0; runQuery() })
      priceSlider.addEventListener("input", () => {
        priceVal.textContent = \`$\${priceSlider.value}\`
        viewport.scrollTop = 0
        runQuery()
      })
      document.querySelectorAll(".grid-head button[data-col]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const col = Number(btn.dataset.col)
          if (sortCol === col) sortDesc = sortDesc ? 0 : 1
          else { sortCol = col; sortDesc = 1 }
          runQuery()
        })
      })

      viewport.addEventListener("scroll", () => {
        wasm.nifra_app_scroll(viewport.scrollTop, viewport.clientHeight || 440)
        bridge.flush(wasm.nifra_app_ops_ptr(), wasm.nifra_app_ops_len(), wasm.nifra_app_strs_ptr())
      }, { passive: true })

      jumpBtn.addEventListener("click", () => { viewport.scrollTop = 50_000 * 36 })

      let streaming = false, frame = 0, fpsFrames = 0, fpsLast = performance.now()
      streamBtn.addEventListener("click", () => {
        streaming = !streaming
        streamBtn.textContent = streaming ? "Pause Live Stream" : "Start Live Stream (Grid + Heatmap)"
        streamBtn.classList.toggle("active", streaming)
      })

      function loop(now) {
        fpsFrames++
        if (now - fpsLast >= 500) {
          hudFps.textContent = \`\${Math.round((fpsFrames * 1000) / (now - fpsLast))} fps\`
          fpsFrames = 0
          fpsLast = now
        }
        if (streaming) {
          frame++
          wasm.nifra_app_tick(frame, viewport.scrollTop, viewport.clientHeight || 440)
          bridge.flush(wasm.nifra_app_ops_ptr(), wasm.nifra_app_ops_len(), wasm.nifra_app_strs_ptr())
          const hMs = paintHeatmap(frame)
          if ((frame & 15) === 0) hudHeat.textContent = \`\${hMs.toFixed(1)} ms\`
        }
        requestAnimationFrame(loop)
      }
      requestAnimationFrame(loop)

      // Live Head-to-Head Race: Rust WASM vs Vanilla JS inside this browser
      let jsRows = null
      raceBtn.addEventListener("click", async () => {
        raceBtn.disabled = true
        raceStatus.textContent = "Racing..."
        await new Promise((r) => setTimeout(r, 20))
        try {
          if (!jsRows) jsRows = buildJsMarketRows()

          // 1. 100,000-row Filter (price >= $500) + Sort descending by Price (10 iterations)
          const qRuns = 10
          const tJsQ0 = performance.now()
          for (let i = 0; i < qRuns; i++) {
            const matched = []
            for (let j = 0; j < jsRows.length; j++) {
              if (jsRows[j].priceCents >= 50000) matched.push(jsRows[j])
            }
            matched.sort((a, b) => b.priceCents - a.priceCents)
          }
          const jsQueryMs = (performance.now() - tJsQ0) / qRuns

          const tRsQ0 = performance.now()
          for (let i = 0; i < qRuns; i++) {
            wasm.nifra_app_query(50000, -1, 1, 1, 0, 440)
          }
          const rsQueryMs = (performance.now() - tRsQ0) / qRuns
          // Restore user's current view
          runQuery()

          // 2. 10,000-cell Heatmap Aggregation from 100,000 rows (30 iterations)
          const hRuns = 30
          const jsRgba = new Uint8ClampedArray(10_000 * 4)
          const tJsH0 = performance.now()
          for (let i = 1; i <= hRuns; i++) jsHeatmapAggregate(jsRows, jsRgba, i)
          const jsHeatMs = (performance.now() - tJsH0) / hRuns

          const tRsH0 = performance.now()
          for (let i = 1; i <= hRuns; i++) wasm.nifra_app_heatmap_update(i)
          const rsHeatMs = (performance.now() - tRsH0) / hRuns

          // 3. 100,000-row VirtualList Scroll (1,000 batched steps for sub-ms precision)
          // Reset to the unfiltered 100k-row view so the scroll benchmark always measures all 100k rows.
          wasm.nifra_app_query(0, -1, 0, 0, 0, 440)
          const sSteps = 1000
          const tScroll0 = performance.now()
          for (let s = 1; s <= sSteps; s++) {
            wasm.nifra_app_scroll(s * 72, 440)
          }
          const rsScrollUs = ((performance.now() - tScroll0) * 1000) / sSteps
          // Restore the user's active filter, sort, and scroll position.
          runQuery()

          const qSpeedup = jsQueryMs / Math.max(rsQueryMs, 0.001)
          const hSpeedup = jsHeatMs / Math.max(rsHeatMs, 0.001)

          raceBody.innerHTML = [
            ["100k Filter + Sort (avg of 10)", \`\${jsQueryMs.toFixed(2)} ms\`, \`\${rsQueryMs.toFixed(2)} ms\`, \`\${qSpeedup.toFixed(2)}x\`],
            ["10k-Cell Heatmap from 100k rows (avg of 30)", \`\${jsHeatMs.toFixed(2)} ms\`, \`\${rsHeatMs.toFixed(2)} ms\`, \`\${hSpeedup.toFixed(2)}x\`],
            ["100k VirtualList Scroll (1,000-step batch)", "—", \`\${rsScrollUs.toFixed(1)} µs/step\`, "O(1) pool"],
          ].map(([label, v, r, sp]) =>
            \`<tr><td>\${label}</td><td>\${v}</td><td class="win">\${r}</td><td class="win">\${sp}</td></tr>\`
          ).join("")

          raceStatus.textContent = "Complete (verified live)"
        } finally {
          raceBtn.disabled = false
        }
      })
    }

    boot()
  </script>
</body>
</html>
`

writeFileSync(outPath, html, "utf8")
console.log(
  `Generated ${outPath} with embedded ${wasmBytes.byteLength}-byte WASM (${wasmGzKb} KB gz, ${html.length} bytes HTML).`,
)
