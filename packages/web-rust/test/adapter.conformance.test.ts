import { describe, expect, test } from "bun:test"
import { assertRenderAdapterConformance } from "../../web/src/conformance.ts"
import type { RenderProps } from "../../web/src/render-seam.ts"
import {
  createRustAdapter,
  html,
  type RustComponentProps,
  rustAdapter,
  slot,
} from "../src/adapter.ts"

describe("@nifrajs/web-rust RenderAdapter conformance", () => {
  test("passes Nifra's shared assertRenderAdapterConformance suite", async () => {
    const outerLayout = ({ children }: RustComponentProps) =>
      html`<main data-outer="1">OUTER_MARKER${children}</main>`

    const innerLayout = ({ children }: RustComponentProps) =>
      html`<section data-inner="1">INNER_MARKER${children}</section>`

    const page = ({ data, pending }: RustComponentProps) => {
      const label = typeof data === "string" ? data : ""
      return html`<article>PAGE_MARKER:${label}:${pending ? "PENDING_YES" : "PENDING_NO"}</article>`
    }

    const props: RenderProps = {
      data: "DATA_MARKER_42",
      layoutData: [null, null],
      pending: true,
    }

    await assertRenderAdapterConformance(rustAdapter, {
      page,
      outerLayout,
      innerLayout,
      props,
      markers: {
        outer: "OUTER_MARKER",
        inner: "INNER_MARKER",
        page: "PAGE_MARKER",
        data: "DATA_MARKER_42",
        pending: "PENDING_YES",
      },
    })
  })

  test("supports keepAlive slot wrappers, PPR renderFragment, x-nifra-swap renderSlot, and XSS escaping", () => {
    const adapter = createRustAdapter({ wasmUrl: "/assets/app.wasm" })

    const layout = ({ children }: RustComponentProps) => html`<div class="shell">${children}</div>`
    const page = ({ data }: RustComponentProps) => {
      const text = typeof data === "string" ? data : ""
      return html`<div><h1>Header</h1>${slot("results", html`<p>${text}</p>`)}</div>`
    }

    // 1. keepAlive wraps chain index 1 + auto-escapes untrusted text
    const kept = adapter.renderToString?.(
      [layout, page],
      { data: "<script>alert(1)</script>", layoutData: [null] },
      { slots: [1] },
    )
    expect(kept).toBe(
      '<div class="shell"><slot data-nifra-entry><slot data-nifra-page><div><h1>Header</h1><p>&lt;script&gt;alert(1)&lt;/script&gt;</p></div></slot></slot></div>',
    )

    // 2. x-nifra-swap captures only the named slot
    const swapped = adapter.renderSlot?.(
      [layout, page],
      { data: "Swap OK", layoutData: [null] },
      "results",
    )
    expect(swapped).toBe("<p>Swap OK</p>")

    // 3. PPR renderFragment namespaces data-hk with idPrefix when hydrates=true
    const frag = adapter.renderFragment?.(() => html`<span>Live</span>`, {
      idPrefix: "hole-3",
      hydrates: true,
    })
    expect(frag).toBe('<div data-hk="hole-3-0"><span>Live</span></div>')

    // 4. hydrationHead is stable and propagates CSP nonce
    expect(adapter.hydrationHead("nonce-xyz")).toBe(
      '<link rel="preload" href="/assets/app.wasm" as="fetch" type="application/wasm" crossorigin nonce="nonce-xyz">',
    )
    expect(createRustAdapter().hydrationHead()).toBe("")

    // 5. Quoted attribute interpolations escape quotes/apostrophes while SafeHtml stays intact
    const attrValue = `a"b'c<d>&`
    const renderedAttr = html`<div data-x="${attrValue}" data-y='${attrValue}'><span title="${attrValue}">${attrValue}</span></div>`
    expect(renderedAttr.html).toContain('data-x="a&quot;b&#39;c&lt;d&gt;&amp;"')
    expect(renderedAttr.html).toContain("data-y='a&quot;b&#39;c&lt;d&gt;&amp;'")
    expect(renderedAttr.html).toContain("&lt;d&gt;&amp;</span>")

    // 6. Custom engine adapter delegates renderChain and renderSlot
    const engineAdapter = createRustAdapter({
      engine: {
        renderChain: () => "<p>from-engine</p>",
        renderSlot: (_c, _p, name) => `<span>slot:${name}</span>`,
      },
    })
    expect(engineAdapter.renderToString?.([page], { data: null, layoutData: [] })).toBe(
      "<p>from-engine</p>",
    )
    expect(engineAdapter.renderSlot?.([page], { data: null, layoutData: [] }, "s")).toBe(
      "<span>slot:s</span>",
    )
  })
})
