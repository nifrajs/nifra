# `@nifrajs/web-rust`

High-speed, native-HTML Rust/WASM frontend engine and 3-lane binary DOM bridge for `@nifrajs/web`.

`@nifrajs/web-rust` targets **real native HTML**—preserving native accessibility (screen readers, Tab focus, semantics), CSS, forms, autofill, SEO, SSR, and Nifra's `keepAlive`, PPR, `x-nifra-swap`, and `@nifrajs/island-trigger` islands—while giving you **1.00× Vanilla JS DOM speed**, **2×–5× faster Rust `.wasm` compute**, O(1) `VirtualList` recycling for 100,000+ rows, and an optional zero-copy GPU/Canvas island (`@nifrajs/web-rust/canvas`) when a widget needs 10,000+ simultaneous primitives.

## Architecture

- **Intrusive `#![no_std]` reactive signals (`nifra-ui-reactive`):** Push-pull glitch-free signal arena with O(1) dependency tracking and LIFO owner disposal.
- **3-lane aligned binary DOM bridge (`nifra-ui-dom` + `@nifrajs/web-rust/bridge`):** Encodes DOM mutations into three zero-copy WASM linear memory lanes (`ops: Uint32Array`, `strs: Uint8Array`, `f64s: Float64Array`) with 5-bit opcodes (`0..23`), `OP_CLONE_N`, path-walk bytecode, LIS keyed reconciliation, and O(1) `VirtualList` DOM recycling.
- **Compile-time RSX macros with WAI-ARIA validation (`nifra-ui-macro`):** `template!` and `view!` (including `if`/`else` and `for` blocks) split static HTML + path bytecode at compile time and fail the build on missing `alt`, unlabeled icon buttons, clickable `<div>` without role/tabindex, nested interactive elements, or invalid ARIA attributes.
- **Zero-allocation UTF-8 SSR (`nifra-ui-ssr` + `rustAdapter`):** Full `RenderAdapter` conformance for `@nifrajs/web` (`renderPage`, layout chains, `keepAlive`, PPR hydration keys, `x-nifra-swap`).
- **Schema → Rust contract sync (`@nifrajs/web-rust/contracts`):** Generates Rust `serde` structs directly from `@nifrajs/schema` route loaders and actions, wired into `nifra check`.
- **Hybrid GPU/Canvas islands (`@nifrajs/web-rust/canvas`):** Optional `<nifra-rust-canvas>` escape hatch (WebGPU → WebGL2 → Canvas 2D fallback) for heatmaps, charts, and 10k+ primitive viewports without giving up native HTML for the rest of the page.

## Measured Performance

Measured on the real compiled `examples/web-rust/counter-crate` `.wasm` binary (**~11 KB gzipped** minimal counter; **21.4 KB gzipped** full 100k-row market app + 10k-cell heatmap, before `wasm-opt`):

| Workload | Vanilla JS | `@nifrajs/web-rust` (Real `.wasm`) | Result |
| --- | --- | --- | --- |
| **Pure 1,000-row DOM (create / update / swap / clear, browser paint)** | 14 / 6 / 7 / 6 ms | 14 / 6 / 7 / 6 ms | **1.00× parity** |
| **50,000-row filter + sort (Node v26 compute+encode)** | 2.79 ms | 0.64 ms | **4.39× faster** |
| **100,000-row filter + sort (in-browser live race)** | 3.33 ms | 1.67 ms | **2.00× faster** |
| **10,000-cell heatmap from 100k rows (Node v26)** | 0.56 ms | 0.11 ms | **~5× faster** |
| **100,000-row `VirtualList` scroll step (25-row DOM pool)** | — | **2.17 µs** E2E (`< 1 µs` WASM) | **0.026% of 120 fps** |

## Subpath Exports

| Import | Purpose |
| --- | --- |
| `@nifrajs/web-rust` | `rustAdapter`, `createRustAdapter`, `html`, `raw`, `slot`, plus re-exports |
| `@nifrajs/web-rust/bridge` | `createBridge` 3-lane binary DOM flusher |
| `@nifrajs/web-rust/opcodes` | Binary opcode & path-walk constants (`OP_CLONE_N`, `OP_SET_TEXT_I32`, ...) |
| `@nifrajs/web-rust/islands` | `rustIsland` SSR helper + `hydrateRustIslands` lazy `@nifrajs/island-trigger` loader |
| `@nifrajs/web-rust/canvas` | `rustCanvasIsland` + `mountRustCanvas` / `hydrateRustCanvases` (WebGPU/WebGL2/2D) |
| `@nifrajs/web-rust/contracts` | `generateRouteContracts` + `schemaToRust` (`@nifrajs/schema` → Rust `serde`) |
| `@nifrajs/web-rust/plugin` | `rustBunPlugin` / `rustVitePlugin` build plugins for `.wasm` bundling |
| `@nifrajs/web-rust/client` | Browser entry helpers (`hydrate`, `mountRouter`, `loadWasmBridge`) |

## Quick Start

```ts
import { server } from "@nifrajs/core/server"
import { renderPage } from "@nifrajs/web"
import { html, type RustRenderResult, rustAdapter } from "@nifrajs/web-rust"
import { rustCanvasIsland } from "@nifrajs/web-rust/canvas"
import { rustIsland } from "@nifrajs/web-rust/islands"

const Layout = ({ children }: { children?: RustRenderResult }) => html`
  <main id="main-content">${children}</main>
`

const Page = ({ data }: { data: { totalRows: number } }) => html`
  <section>
    ${rustCanvasIsland({
      name: "market-heatmap",
      wasmUrl: "/assets/app.wasm",
      width: 200,
      height: 50,
      strategy: "visible",
      ariaLabel: "Market momentum heatmap",
    })}
    ${rustIsland({
      name: "market-grid",
      wasmUrl: "/assets/app.wasm",
      strategy: "load",
      props: { totalRows: data.totalRows },
      children: html`<div role="grid" aria-rowcount="${data.totalRows}">Loading...</div>`,
    })}
  </section>
`

const app = server().get("/", () =>
  renderPage({
    adapter: rustAdapter,
    chain: [Layout, Page],
    data: { totalRows: 100_000 },
    clientEntry: "/client.js",
    title: "Nifra + @nifrajs/web-rust",
  }),
)
```

In `client.ts`:

```ts
import { hydrateRustCanvases } from "@nifrajs/web-rust/canvas"
import { hydrateRustIslands } from "@nifrajs/web-rust/islands"

hydrateRustIslands(document)
hydrateRustCanvases(document)
```

## License

MIT

## For AI agents

Start with [`LLM.md`](./LLM.md) - this package's contract card (the exports you call + its footguns),
one cheap read instead of the whole corpus. For the wider framework: the repo's
[`AGENTS.md`](../../AGENTS.md) is the copy-paste quick reference, and
[`llms-full.txt`](../../llms-full.txt) is the full machine-readable corpus. Run `nifra check` as the
done-gate, or `nifra mcp` to give the agent live project tools.
