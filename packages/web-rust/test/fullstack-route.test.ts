import { describe, expect, it } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { resolve } from "node:path"
import {
  type BridgeDocument,
  createBridge,
  generateRouteContracts,
  html,
  type RustComponent,
  rustAdapter,
  rustCanvasIsland,
  rustIsland,
  type WasmBridgeExports,
} from "../src/index.ts"

const WASM_PATH = resolve(
  import.meta.dirname,
  "../../../examples/web-rust/counter-crate/target/wasm32-unknown-unknown/release/nifra_web_rust_counter.wasm",
)

describe("@nifrajs/web-rust full-stack route integration", () => {
  it("renders Layout + MarketPage SSR with HTML and Canvas Rust islands + WAI-ARIA", () => {
    interface MarketData {
      readonly title: string
      readonly totalRows: number
      readonly heatmapCells: number
    }

    const Layout: RustComponent = ({ children }) => html`
      <div class="shell"><main id="main-content">${children}</main></div>
    `

    const MarketPage: RustComponent = ({ data }) => {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route loader provides MarketData
      const d = data as MarketData
      return html`
        <section aria-labelledby="market-h1">
          <h1 id="market-h1">${d.title}</h1>
          ${rustCanvasIsland({
            name: "market-heatmap",
            wasmUrl: "/assets/nifra_web_rust_counter.wasm",
            width: 200,
            height: 50,
            backend: "2d",
            strategy: "visible",
            ariaLabel: "Live market momentum heatmap",
            fallback: html`<p>Heatmap fallback</p>`,
          })}
          ${rustIsland({
            name: "market-grid",
            wasmUrl: "/assets/nifra_web_rust_counter.wasm",
            strategy: "load",
            props: { totalRows: d.totalRows },
            children: html`<div role="grid" aria-rowcount="${d.totalRows}">Loading...</div>`,
          })}
        </section>
      `
    }

    const rendered =
      rustAdapter.renderToString?.([Layout, MarketPage], {
        data: {
          title: "Nifra Pulse",
          totalRows: 100_000,
          heatmapCells: 10_000,
        },
        params: {},
        search: {},
      }) ?? ""

    expect(rendered).toContain('<main id="main-content">')
    expect(rendered).toContain('<h1 id="market-h1">Nifra Pulse</h1>')
    expect(rendered).toContain('data-canvas="market-heatmap"')
    expect(rendered).toContain('aria-label="Live market momentum heatmap"')
    expect(rendered).toContain('data-island="market-grid"')
    expect(rendered).toContain('aria-rowcount="100000"')
  })

  it("emits deterministic Rust serde structs for multi-route loaders and actions", () => {
    const rs = generateRouteContracts([
      {
        routeId: "market",
        loader: {
          type: "object",
          required: ["title", "totalRows", "symbols"],
          properties: {
            title: { type: "string" },
            totalRows: { type: "integer" },
            symbols: { type: "array", items: { type: "string" } },
          },
        },
        action: {
          type: "object",
          required: ["minPriceCents", "sortDesc"],
          properties: {
            minPriceCents: { type: "integer" },
            sortDesc: { type: "boolean" },
          },
        },
      },
    ])

    expect(rs).toContain("pub struct MarketLoaderData")
    expect(rs).toContain("pub total_rows: i64")
    expect(rs).toContain("pub symbols: Vec<String>")
    expect(rs).toContain("pub struct MarketActionData")
    expect(rs).toContain("pub sort_desc: bool")
  })

  it("flushes compiled Rust WASM market app + 10k-cell heatmap through 3-lane DOM bridge", async () => {
    if (!existsSync(WASM_PATH)) return

    interface FakeNode {
      readonly isFragment: boolean
      data: string
      attrs: Record<string, string>
      style: {
        props: Record<string, string>
        setProperty(k: string, v: string): void
        removeProperty(k: string): void
      }
      children: FakeNode[]
      parentNode: FakeNode | null
      readonly firstChild: FakeNode | null
      readonly nextSibling: FakeNode | null
      setAttribute(k: string, v: string): void
      removeAttribute(k: string): void
      cloneNode(deep?: boolean): FakeNode
      appendChild(child: FakeNode): FakeNode
      insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode
      remove(): void
    }

    const makeNode = (isFragment = false): FakeNode => {
      const props: Record<string, string> = {}
      return {
        isFragment,
        data: "",
        attrs: {},
        style: {
          props,
          setProperty(k, v) {
            props[k] = v
          },
          removeProperty(k) {
            delete props[k]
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
        setAttribute(k, v) {
          this.attrs[k] = v
        },
        removeAttribute(k) {
          delete this.attrs[k]
        },
        cloneNode(deep = false) {
          const copy = makeNode(this.isFragment)
          copy.data = this.data
          if (deep) for (const ch of this.children) copy.appendChild(ch.cloneNode(true))
          return copy
        },
        appendChild(child) {
          return this.insertBefore(child, null)
        },
        insertBefore(child, ref) {
          if (child.isFragment) {
            for (const item of child.children.splice(0)) {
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
          if (ref === null) this.children.push(child)
          else {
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
    }

    function testCast<T>(value: unknown): T {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test harness / compiled wasm exports match expected shape
      return value as T
    }

    const doc = testCast<BridgeDocument>({
      createElement() {
        const frag = makeNode(true)
        const row = makeNode(false)
        for (let i = 0; i < 5; i++) {
          const span = makeNode(false)
          span.appendChild(makeNode(false))
          row.appendChild(span)
        }
        frag.appendChild(row)
        return {
          set innerHTML(_v: string) {},
          content: frag,
        }
      },
      createDocumentFragment: () => makeNode(true),
    })

    const noopExports: WasmBridgeExports = {
      scratch_ptr: () => 0,
      on_evt: () => 0,
      on_str_evt: () => 0,
    }

    const wasmBytes = readFileSync(WASM_PATH)
    const { instance } = await WebAssembly.instantiate(wasmBytes, {})
    const w = testCast<{
      memory: WebAssembly.Memory
      nifra_app_init(vh: number): number
      nifra_app_query(
        minCents: number,
        sym: number,
        col: number,
        desc: number,
        scroll: number,
        vh: number,
      ): number
      nifra_app_heatmap_update(frame: number): number
      nifra_app_heatmap_ptr(): number
      nifra_app_heatmap_len(): number
      nifra_app_ops_ptr(): number
      nifra_app_ops_len(): number
      nifra_app_strs_ptr(): number
      nifra_app_strings_ptr(): number
      nifra_app_strings_len(): number
    }>(instance.exports)

    const rootRaw = makeNode(false)
    const bridge = createBridge(testCast<Element>(rootRaw), w.memory, noopExports, doc)

    const total = w.nifra_app_init(440)
    expect(total).toBe(100_000)
    bridge.initStrings(w.nifra_app_strings_ptr(), w.nifra_app_strings_len())
    bridge.flush(w.nifra_app_ops_ptr(), w.nifra_app_ops_len(), w.nifra_app_strs_ptr(), 0)
    expect(rootRaw.attrs["aria-rowcount"]).toBe("100000")
    expect(rootRaw.children.length).toBeGreaterThanOrEqual(20)

    const matched = w.nifra_app_query(50_000, -1, 1, 1, 0, 440)
    expect(matched).toBeGreaterThan(20_000)
    bridge.flush(w.nifra_app_ops_ptr(), w.nifra_app_ops_len(), w.nifra_app_strs_ptr(), 0)
    expect(rootRaw.attrs["aria-rowcount"]).toBe(String(matched))

    const cells = w.nifra_app_heatmap_update(1)
    expect(cells).toBe(10_000)
    expect(w.nifra_app_heatmap_len()).toBe(40_000)
    const rgba = new Uint8ClampedArray(w.memory.buffer, w.nifra_app_heatmap_ptr(), 40_000)
    expect(rgba[3]).toBe(255)
  })
})
