/**
 * Full-stack Nifra + `@nifrajs/web-rust` server:
 * - Zero-JS-fallback SSR using `renderPage` + `rustAdapter`
 * - Shared `Layout` chain across `/` (Counter Island) and `/market` (100k-Row Market Explorer)
 * - Lazy-hydrated native-HTML Rust/WASM islands (`rustIsland`) + hybrid GPU/Canvas heatmap (`rustCanvasIsland`)
 * - Real compiled `.wasm` binary served at `/assets/nifra_web_rust_counter.wasm`
 * - Live `@nifrajs/schema` -> Rust `serde` contract output at `/api/contracts.rs`
 *
 *   bun examples/web-rust/server.ts
 */
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { server } from "@nifrajs/core/server"
import { renderPage } from "@nifrajs/web"
import { html, type RustComponent, rustAdapter } from "@nifrajs/web-rust"
import { rustCanvasIsland } from "@nifrajs/web-rust/canvas"
import { rustIsland } from "@nifrajs/web-rust/islands"
import { rustContractsSource } from "./contracts.ts"

const WASM_PATH = resolve(
  import.meta.dirname,
  "counter-crate/target/wasm32-unknown-unknown/release/nifra_web_rust_counter.wasm",
)

const SYMBOLS = [
  "NVDA",
  "AAPL",
  "MSFT",
  "GOOG",
  "AMZN",
  "META",
  "TSLA",
  "AMD",
  "TSM",
  "AVGO",
  "NFLX",
  "ORCL",
  "PLTR",
  "ARM",
  "ASML",
  "INTC",
] as const

interface HomeData {
  readonly title: string
  readonly initialCount: number
  readonly features: readonly string[]
}

interface MarketData {
  readonly title: string
  readonly totalRows: number
  readonly heatmapCells: number
  readonly symbols: readonly string[]
  readonly defaultMinPriceCents: number
}

export const Layout: RustComponent = ({ children }) => html`
  <div class="shell">
    <header>
      <nav aria-label="Primary">
        <a href="/">Home (Counter)</a>
        <a href="/market">Market Explorer (100k Rows + Heatmap)</a>
        <a href="/api/contracts.rs">Rust Contracts</a>
      </nav>
    </header>
    <main id="main-content">${children}</main>
  </div>
`

export const HomePage: RustComponent = ({ data }) => {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route loader returns HomeData for HomePage
  const d = data as HomeData
  return html`
    <section aria-labelledby="hero-heading">
      <h1 id="hero-heading">${d.title}</h1>
      <ul>
        ${d.features.map((item) => html`<li>${item}</li>`)}
      </ul>
      ${rustIsland({
        name: "counter-island",
        wasmUrl: "/assets/nifra_web_rust_counter.wasm",
        strategy: "interaction",
        props: { initialCount: d.initialCount },
        children: html`
          <button type="button" aria-live="polite">
            Count: ${d.initialCount}
          </button>
        `,
      })}
    </section>
  `
}

export const MarketPage: RustComponent = ({ data }) => {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route loader returns MarketData for MarketPage
  const d = data as MarketData
  return html`
    <style>
      .viewport { height: 440px; overflow: auto; }
      [data-island="market-grid"] { display: block; position: relative; overflow: hidden; }
      .vrow { position: absolute; inset: 0 0 auto; height: 36px; display: flex; align-items: center; }
      .vrow span { flex: 1; }
    </style>
    <section aria-labelledby="market-heading">
      <h1 id="market-heading">${d.title}</h1>
      <p>
        Native HTML <code>VirtualList</code> (${d.totalRows.toLocaleString()} rows in Rust linear memory)
        paired with a zero-copy ${d.heatmapCells.toLocaleString()}-cell Canvas heatmap island.
      </p>
      ${rustCanvasIsland({
        name: "market-heatmap",
        wasmUrl: "/assets/nifra_web_rust_counter.wasm",
        width: 200,
        height: 50,
        backend: "2d",
        strategy: "visible",
        ariaLabel: `Live momentum heatmap across ${d.totalRows.toLocaleString()} market orders`,
        fallback: html`<p>Market momentum heatmap (${d.heatmapCells.toLocaleString()} cells)</p>`,
      })}
      <div class="viewport">
        ${rustIsland({
          name: "market-grid",
          wasmUrl: "/assets/nifra_web_rust_counter.wasm",
          strategy: "load",
          props: {
            totalRows: d.totalRows,
            symbols: d.symbols,
            defaultMinPriceCents: d.defaultMinPriceCents,
          },
          children: html`
            <div role="grid" aria-label="100,000 Market Orders" aria-rowcount="${d.totalRows}">
              <p>Hydrating ${d.totalRows.toLocaleString()} orders from Rust WASM...</p>
            </div>
          `,
        })}
      </div>
    </section>
  `
}

export function renderMarketRoute() {
  return renderPage({
    adapter: rustAdapter,
    chain: [Layout, MarketPage],
    data: {
      title: "Nifra Pulse — 100,000-Row Rust WASM Market Explorer",
      totalRows: 100_000,
      heatmapCells: 10_000,
      symbols: SYMBOLS,
      defaultMinPriceCents: 0,
    },
    clientEntry: "/client.js",
    title: "Nifra Pulse — @nifrajs/web-rust",
  })
}

export function renderHomeRoute() {
  return renderPage({
    adapter: rustAdapter,
    chain: [Layout, HomePage],
    data: {
      title: "Fast native-HTML Rust/WASM UI on Nifra",
      initialCount: 41,
      features: [
        "3-lane binary DOM bridge (1.00x Vanilla JS DOM parity)",
        "Compile-time WAI-ARIA checks in template! and view! RSX macros",
        "100k-row VirtualList + zero-copy @nifrajs/web-rust/canvas islands",
      ],
    },
    clientEntry: "/client.js",
    title: "Nifra + @nifrajs/web-rust",
  })
}

if (import.meta.main) {
  const clientEntryPath = resolve(import.meta.dirname, "client.ts")
  const clientBuild = await Bun.build({
    entrypoints: [clientEntryPath],
    target: "browser",
    format: "esm",
    minify: false,
  })
  if (!clientBuild.success) {
    throw new Error(
      `Failed to bundle examples/web-rust/client.ts: ${clientBuild.logs.map((l) => l.message).join("; ")}`,
    )
  }
  const clientJs = await clientBuild.outputs[0]?.text()
  if (clientJs === undefined) {
    throw new Error("Bundling examples/web-rust/client.ts produced no output")
  }

  const app = server()
    .get("/", () => renderHomeRoute())
    .get("/market", () => renderMarketRoute())
    .get("/client.js", () => {
      return new Response(clientJs, {
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "cache-control": "no-store",
        },
      })
    })
    .get("/assets/nifra_web_rust_counter.wasm", () => {
      const bytes = readFileSync(WASM_PATH)
      return new Response(bytes, {
        headers: {
          "content-type": "application/wasm",
          "cache-control": "public, max-age=31536000, immutable",
        },
      })
    })
    .get("/api/contracts.rs", () => {
      return new Response(rustContractsSource, {
        headers: { "content-type": "text/plain; charset=utf-8" },
      })
    })

  const running = app.listen(Number(Bun.env.PORT ?? 3000))
  console.log(`http://localhost:${running.port} (try / and /market)`)
}
