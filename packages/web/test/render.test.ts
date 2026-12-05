import { expect, spyOn, test } from "bun:test"
import {
  canonical,
  DATA_GLOBAL,
  defer,
  jsonLd,
  type Meta,
  mergeHeads,
  openGraph,
  type RenderAdapter,
  ROUTE_GLOBAL,
  renderPage,
  renderPageResult,
  resolveMeta,
  type ScriptDescriptor,
  serializeData,
  unsafeInlineScript,
} from "../src/index.ts"
import { streamOf } from "./streams.ts"

const LINE_SEP = String.fromCharCode(0x2028)
const PARA_SEP = String.fromCharCode(0x2029)

// A stub adapter - proves the core orchestration is genuinely framework-agnostic (no Solid,
// no React, no DOM). It "folds" the chain trivially: emits the chain length + the data.
const stub: RenderAdapter = {
  renderToStream: (chain, props) =>
    streamOf(`<p>chain=${chain.length}:${JSON.stringify(props.data)}</p>`),
  hydrationHead: () => "<!--hydration-head-->",
}

test("route timing includes streaming render readiness", async () => {
  const phases: string[] = []
  const response = await renderPage({
    adapter: stub,
    chain: [],
    data: {},
    clientEntry: "/entry.js",
    timing: (phase) => phases.push(phase),
  })
  expect(phases.filter((phase) => phase === "render")).toHaveLength(1)
  expect(await response.text()).toContain("<p>chain=0:{}</p>")
})

test("route timing includes a slot swap's render", async () => {
  const phases: string[] = []
  const response = await renderPage({
    adapter: { ...stub, renderSlot: async () => "<p>Swapped</p>" },
    chain: [],
    data: {},
    clientEntry: "/entry.js",
    swapSlot: "section",
    timing: (phase) => phases.push(phase),
  })
  expect(phases.filter((phase) => phase === "render")).toHaveLength(1)
  expect(await response.text()).toBe("<p>Swapped</p>")
})

test("cancelling the document body cancels the renderer's stream and reads no further", async () => {
  let pulls = 0
  let cancelled: unknown = "never"
  const adapter: RenderAdapter = {
    hydrationHead: () => "",
    renderToStream: () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls++
            controller.enqueue(new TextEncoder().encode(`<i>${pulls}</i>`))
          },
          cancel: (reason) => {
            cancelled = reason
          },
        },
        { highWaterMark: 0 },
      ),
  }
  const res = await renderPage({ adapter, chain: [], data: {}, clientEntry: "/e.js" })
  const reader = res.body!.getReader()
  await reader.read()
  await reader.cancel("client went away")
  const at = pulls
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  expect(cancelled).toBe("client went away")
  expect(pulls).toBe(at)
})

test("a document body nobody reads pulls nothing more from the renderer", async () => {
  let pulls = 0
  const adapter: RenderAdapter = {
    hydrationHead: () => "",
    renderToStream: () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (pulls === 32) return controller.close()
            pulls++
            controller.enqueue(new Uint8Array(1024))
          },
        },
        { highWaterMark: 0 },
      ),
  }
  const res = await renderPage({ adapter, chain: [], data: {}, clientEntry: "/e.js" })
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  expect(pulls).toBeLessThanOrEqual(1)
  const reader = res.body!.getReader()
  await reader.read()
  await reader.read()
  for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  expect(pulls).toBeLessThanOrEqual(3)
  const decoder = new TextDecoder()
  let rest = ""
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    rest += decoder.decode(value, { stream: true })
  }
  expect(rest.endsWith("</html>")).toBe(true)
  expect(pulls).toBe(32)
})

test("renderPage builds an HTML doc: SSR markup, hydration head, data, client entry", async () => {
  const res = await renderPage({
    adapter: stub,
    chain: [() => {}, () => {}], // layout + page
    data: { user: "ada" },
    clientEntry: "/assets/client.js",
    title: "Hi",
  })
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
  const html = await res.text()
  expect(html).toContain("<!doctype html>")
  expect(html).toContain("<title>Hi</title>")
  expect(html).toContain("<!--hydration-head-->")
  expect(html).toContain('<div id="root"><p>chain=2:{"user":"ada"}</p></div>')
  expect(html).toContain(`"${DATA_GLOBAL}":{"user":"ada"}`)
  expect(html).toContain('<script type="module" src="/assets/client.js">')
  // The pre-hydration form guard is inlined in <head> on a hydrating page.
  expect(html).toContain("addEventListener('submit'")
  expect(html).toContain('<link rel="modulepreload" href="/assets/client.js">') // preloads the entry
})

test("renderPage modulepreloads the matched route's chunks (deduped against the entry)", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/assets/client.js",
      preload: ["/assets/_layout-a.js", "/assets/index-b.js", "/assets/client.js"],
    })
  ).text()
  expect(html).toContain('<link rel="modulepreload" href="/assets/_layout-a.js">')
  expect(html).toContain('<link rel="modulepreload" href="/assets/index-b.js">')
  // The entry preload appears exactly once - the route list's duplicate of it is dropped.
  expect(html.match(/modulepreload" href="\/assets\/client\.js"/g)?.length).toBe(1)
})

test("renderPage injects the matched route's stylesheets as <link> in <head>", async () => {
  const res = await renderPage({
    adapter: stub,
    chain: [() => {}],
    data: null,
    clientEntry: "/assets/client.js",
    styles: ["/assets/_layout-x.css", "/assets/index-y.css"],
  })
  const html = await res.text()
  expect(html).toContain('<link rel="stylesheet" href="/assets/_layout-x.css">')
  expect(html).toContain('<link rel="stylesheet" href="/assets/index-y.css">')
  // In <head>, before the body opens.
  expect(html.indexOf("stylesheet")).toBeLessThan(html.indexOf("<body>"))
})

test("renderPage emits stylesheets even on a non-hydrated page (e.g. _error)", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/assets/client.js",
      styles: ["/assets/app-z.css"],
      hydrate: false,
    })
  ).text()
  expect(html).toContain('<link rel="stylesheet" href="/assets/app-z.css">')
  // ...but no client entry (non-hydrated terminal page).
  expect(html).not.toContain('<script type="module"')
  // ...and no pre-hydration guard - a non-hydrating page has no client handlers to race.
  expect(html).not.toContain("addEventListener('submit'")
  // Preload links are attribute-escaped (no breakout).
  const esc = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/c.js",
      preload: ['/a.js"><script>x'],
    })
  ).text()
  expect(esc).not.toContain('"><script>x')
})

test('renderPage refuses an empty clientEntry on a hydrating page instead of emitting src=""', () => {
  for (const clientEntry of ["", "  "]) {
    expect(() => renderPage({ adapter: stub, chain: [() => {}], data: null, clientEntry })).toThrow(
      /non-empty clientEntry/,
    )
  }
  // The same document without a client takeover never references the entry, so it is fine.
  expect(() =>
    renderPage({ adapter: stub, chain: [() => {}], data: null, clientEntry: "", hydrate: false }),
  ).not.toThrow()
})

test("renderPage defers framework CSS only for hydrating pages and preserves JS-off styling", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/assets/client.js",
      styles: ["/assets/app.css", "/assets/app.css"],
      cssLoading: "deferred",
    })
  ).text()
  expect(html.match(/data-nifra-css="deferred"/g)?.length).toBe(1)
  expect(html).toContain(
    '<link rel="stylesheet" href="/assets/app.css" media="print" data-nifra-css="deferred">',
  )
  expect(html).toContain('<noscript><link rel="stylesheet" href="/assets/app.css"></noscript>')
  expect(html).not.toContain('media="all"')

  const staticHtml = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      styles: ["/assets/app.css"],
      cssLoading: "deferred",
      hydrate: false,
    })
  ).text()
  expect(staticHtml).toContain('<link rel="stylesheet" href="/assets/app.css">')
  expect(staticHtml).not.toContain('media="print"')
  expect(staticHtml).not.toContain("data-nifra-css")
})

test("renderPage injects the matched route id only when provided", async () => {
  const withId = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/c.js",
      routeId: "users/[id]",
    })
  ).text()
  expect(withId).toContain(`"${ROUTE_GLOBAL}":"users/[id]"`)

  const withoutId = await (
    await renderPage({ adapter: stub, chain: [() => {}], data: null, clientEntry: "/c.js" })
  ).text()
  expect(withoutId).not.toContain(ROUTE_GLOBAL)
})

test("renderPage escapes title, rootId, and clientEntry (no attribute/markup breakout)", async () => {
  const res = await renderPage({
    adapter: stub,
    chain: [null],
    data: null,
    clientEntry: '"/x"><script>evil</script>',
    title: "<b>t</b>",
    rootId: 'r"><x',
  })
  const html = await res.text()
  expect(html).toContain("<title>&lt;b&gt;t&lt;/b&gt;</title>")
  expect(html).toContain('id="r&quot;&gt;&lt;x"')
  expect(html).not.toContain('"/x"><script>evil') // attribute can't be broken out of
})

test("renderPage injects head: title override + managed (data-nifra) meta/link, value-escaped", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      title: "default",
      head: {
        title: "User 7",
        meta: [
          { name: "description", content: 'hi <"there"> & you', "bad key": "dropped" } as never,
        ],
        link: [{ rel: "canonical", href: "/users/7" }],
      },
    })
  ).text()
  expect(html).toContain("<title>User 7</title>") // head.title overrides the title option
  expect(html).toContain(
    '<meta name="description" content="hi &lt;&quot;there&quot;&gt; &amp; you" data-nifra>',
  )
  expect(html).toContain('<link rel="canonical" href="/users/7" data-nifra>')
  expect(html).not.toContain("bad key") // invalid attribute names are dropped
})

test("renderPage rejects executable and off-contract head attributes", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: {
        meta: [
          { name: "description", content: "safe", ONCLICK: "alert(1)", style: "display:none" },
          { "http-equiv": "refresh", content: "0;url=javascript:alert(1)" },
        ],
        link: [
          {
            rel: "stylesheet",
            href: "javascript:alert(1)",
            onload: "alert(2)",
            "data-owner": "route",
          },
        ],
      } as never,
    })
  ).text()

  expect(html).toContain('<meta name="description" content="safe" data-nifra>')
  expect(html).toContain('<link rel="stylesheet" data-owner="route" data-nifra>')
  expect(html).not.toMatch(/onclick|onload|display:none|http-equiv|javascript:/i)
})

test("renderPage keeps the full standard <link> attr set (hreflang, crossorigin, …) in <head>", async () => {
  // Regression: the attribute filter is a name-shape guard, NOT a hardcoded allowlist - so every
  // standard <link> attribute (hreflang/crossorigin/media/sizes/as/integrity/fetchpriority/…) must
  // survive. A hardcoded list previously dropped hreflang/crossorigin.
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      title: "default",
      head: {
        link: [
          { rel: "alternate", hreflang: "es", href: "https://x/es" },
          {
            rel: "preconnect",
            href: "https://cdn.example.com",
            crossorigin: "anonymous",
            fetchpriority: "high",
          },
        ],
      },
    })
  ).text()
  expect(html).toContain('<link rel="alternate" hreflang="es" href="https://x/es" data-nifra>')
  // crossorigin AND fetchpriority both survive (neither is dropped by the name guard).
  expect(html).toContain(
    '<link rel="preconnect" href="https://cdn.example.com" crossorigin="anonymous" fetchpriority="high" data-nifra>',
  )
})

test("renderPage renders LinkDescriptor boolean attrs: true → bare, false/undefined → omitted [#A]", async () => {
  // LinkDescriptor values are `string | boolean | undefined`: a string renders `name="value"`,
  // `true` renders the bare boolean attribute (HTML convention), `false`/`undefined` are skipped
  // entirely. Regression for the typed-partial fix - a `{ rel, href }` interface is now assignable.
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: {
        link: [
          { rel: "stylesheet", href: "/print.css", media: "print", disabled: true },
          { rel: "stylesheet", href: "/main.css", disabled: false },
          // A conditionally-absent custom attribute (index-signature path) renders nothing.
          { rel: "preload", href: "/x.woff2", as: "font", "data-when": undefined },
        ],
      },
    })
  ).text()
  // `disabled: true` → bare attribute with no `="..."`.
  expect(html).toContain(
    '<link rel="stylesheet" href="/print.css" media="print" disabled data-nifra>',
  )
  // `disabled: false` → the attribute is omitted (the link is NOT disabled).
  expect(html).toContain('<link rel="stylesheet" href="/main.css" data-nifra>')
  expect(html).not.toContain('href="/main.css" disabled')
  // `data-when: undefined` → omitted, the rest of the tag is intact.
  expect(html).toContain('<link rel="preload" href="/x.woff2" as="font" data-nifra>')
  expect(html).not.toContain("data-when")
})

// --- head <script> slot (JSON-LD) + breakout escaping ---

test("renderPage renders the head <script> slot (JSON-LD), default type, managed (data-nifra)", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: {
        script: [{ content: '{"@context":"https://schema.org","@type":"Article"}' }],
      },
    })
  ).text()
  // Default type is application/ld+json; managed so a soft-nav can replace it; content intact.
  expect(html).toContain(
    '<script type="application/ld+json" data-nifra>{"@context":"https://schema.org","@type":"Article"}</script>',
  )
})

test("renderPage head <script>: a </script> (and <!-- / ]]>) payload is breakout-escaped", async () => {
  // The XSS vector: a JSON-LD string field containing `</script>` (or `<!--`, `]]>`) would otherwise
  // close the element early and inject markup. Escaping rewrites `<`/the `]]>` `>` to a JS unicode
  // escape - byte-equivalent JSON after parse, but the raw boundary chars the HTML tokenizer scans for
  // are gone.
  const payload = '{"x":"</script><img src=x onerror=alert(1)> <!-- ]]>"}'
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { script: [{ content: payload }] },
    })
  ).text()
  // The injected breakout `</script><img …>` must NOT appear - every `<` is escaped to `<`.
  expect(html).not.toContain("</script><img")
  expect(html).toContain("\\u003c/script>\\u003cimg")
  // The `<!--` open and the `]]>` close are neutralized too.
  expect(html).toContain("\\u003c!--")
  expect(html).toContain("]]\\u003e")
  // The JSON-LD slot is followed by exactly its OWN real close tag - the escaped one inside the body
  // doesn't add a second close for the slot (isolate to the slot's start to avoid counting the
  // data-global script's own legitimate `</script>`).
  const slotStart = html.indexOf('<script type="application/ld+json"')
  const slot = html.slice(slotStart)
  expect(slot.indexOf("</script>")).toBeGreaterThan(0) // a real close exists
  // No second `</script>` before the (single) real close - i.e. the body didn't smuggle one in.
  const realClose = slot.indexOf("</script>")
  expect(slot.slice(0, realClose)).not.toContain("</script>")
})

test("renderPage refuses executable or active types in the inert script slot", () => {
  expect(() =>
    renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: {
        script: [{ type: "text/javascript", content: "alert(1)" } as unknown as ScriptDescriptor],
      },
    }),
  ).toThrow(/only accepts inert JSON script types/)
})

test("unsafeInlineScript makes executable code explicit and nonce-bound", async () => {
  expect(() => unsafeInlineScript("alert(1)", { nonce: "" })).toThrow(/non-empty CSP nonce/)
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { unsafeScript: [unsafeInlineScript("globalThis.ready = true", { nonce: "abc123" })] },
    })
  ).text()
  expect(html).toContain(
    '<script type="module" nonce="abc123" data-nifra>globalThis.ready = true</script>',
  )
})

test("an executable inline script is emitted as written and refuses an element breakout", async () => {
  const code = "if (innerWidth < 600 && a <b) globalThis.narrow = true"
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { unsafeScript: [unsafeInlineScript(code, { nonce: "n0" })] },
    })
  ).text()
  expect(html).toContain(`<script type="module" nonce="n0" data-nifra>${code}</script>`)
  expect(() => unsafeInlineScript('document.write("</SCRIPT>")', { nonce: "n0" })).toThrow(
    /cannot contain/,
  )
  expect(() =>
    renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { unsafeScript: [{ unsafe: true, type: "module", nonce: "n0", content: "x <!-- y" }] },
    }),
  ).toThrow(/cannot contain/)
})

test("request-bound document nonces reject stale executable head descriptors", () => {
  expect(() =>
    renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      nonce: "request-nonce",
      head: {
        unsafeScript: [{ unsafe: true, type: "module", nonce: "stale-nonce", content: "boot()" }],
      },
    }),
  ).toThrow(/same CSP nonce/)
})

test("the executable slot's type is an allowlist, not an escaped value", async () => {
  // `nonce` was escaped and `type` was not, in the same template literal. `unsafeScript` is a public
  // field and the helper is only a convenience, so a hand-built descriptor closed the attribute and
  // put markup in the document - an injection in the slot whose purpose is trustworthy emission.
  // Refused while the head is being built, so no partial document is ever emitted.
  const render = (type: string): Response | Promise<Response> =>
    renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { unsafeScript: [{ unsafe: true, type: type as never, nonce: "n0", content: "x" }] },
    })

  expect(() => render('"><img src=x onerror=alert(1)>')).toThrow(/executable inline scripts accept/)
  // Rejected at the call site too, so the argument is named rather than a document.
  expect(() => unsafeInlineScript("x", { nonce: "n0", type: "text/html" as never })).toThrow(
    /executable inline scripts accept/,
  )
  // An inert type is not smuggled through the executable slot either - it belongs in `head.script`.
  expect(() => render("application/ld+json")).toThrow(/executable inline scripts accept/)

  expect(await (await render("text/javascript")).text()).toContain(
    '<script type="text/javascript" nonce="n0" data-nifra>x</script>',
  )
})

test("renderPage propagates a CSP nonce to every framework-owned executable script", async () => {
  const adapter: RenderAdapter = {
    ...stub,
    hydrationHead: () => "<script>globalThis.adapterBoot = true</script>",
  }
  const html = await (
    await renderPage({
      adapter,
      chain: [null],
      data: { later: defer(Promise.resolve("ready")) },
      clientEntry: "/client.js",
      islandScripts: ["/island.js"],
      nonce: "page-nonce",
    })
  ).text()
  // Index scan, not a tag regex - regex HTML matching mis-splits on `>` inside quoted attributes.
  const executable: string[] = []
  for (let i = html.indexOf("<script"); i !== -1; i = html.indexOf("<script", i + 1)) {
    const close = html.indexOf(">", i)
    const open = close === -1 ? "" : html.slice(i, close + 1)
    // The page-state handover is inert JSON - never executed, so it needs no nonce.
    if (open !== "" && !open.includes('type="application/json"')) executable.push(open)
  }
  expect(executable.length).toBeGreaterThan(5)
  for (const open of executable) expect(open).toContain('nonce="page-nonce"')
  expect(html).toContain('<script type="application/json" id="__nifra-handover">{')
  expect(() =>
    renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/client.js",
      nonce: "",
    }),
  ).toThrow(/nonce must be non-empty/)
})

// --- SEO helpers ---

test("canonical() builds a rel=canonical LinkDescriptor that renders in <head>", async () => {
  const link = canonical("https://site.com/posts/hello")
  expect(link).toEqual({ rel: "canonical", href: "https://site.com/posts/hello" })
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { link: [link] },
    })
  ).text()
  expect(html).toContain('<link rel="canonical" href="https://site.com/posts/hello" data-nifra>')
})

test("openGraph() emits only the provided og:* properties, with og:type defaulting to website", async () => {
  const tags = openGraph({ title: "Nifra", image: "https://site.com/og.png" })
  // No description/url provided → not emitted; og:type defaults to website.
  expect(tags).toEqual([
    { property: "og:title", content: "Nifra" },
    { property: "og:image", content: "https://site.com/og.png" },
    { property: "og:type", content: "website" },
  ])
  // An explicit type is honored, and url/description flow through.
  const full = openGraph({ description: "d", url: "https://site.com", type: "article" })
  expect(full).toContainEqual({ property: "og:description", content: "d" })
  expect(full).toContainEqual({ property: "og:url", content: "https://site.com" })
  expect(full).toContainEqual({ property: "og:type", content: "article" })
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { meta: tags },
    })
  ).text()
  expect(html).toContain('<meta property="og:title" content="Nifra" data-nifra>')
})

test("jsonLd() builds an application/ld+json script entry; head renderer escapes a </script> payload", async () => {
  const entry = jsonLd({ "@type": "Article", headline: "A </script> in the title" })
  expect(entry.type).toBe("application/ld+json")
  expect(entry.content).toBe('{"@type":"Article","headline":"A </script> in the title"}')
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      head: { script: [entry] },
    })
  ).text()
  // The `</script>` inside the JSON-LD is escaped - no early close.
  expect(html).not.toContain("</script> in the title")
  expect(html).toContain("\\u003c/script> in the title")
})

test("mergeHeads concatenates the script slot (layout chain first, page last)", () => {
  const merged = mergeHeads([
    { script: [{ content: "A" }] },
    { script: [{ content: "B" }] },
    { meta: [{ name: "x", content: "y" }] },
  ])
  expect(merged.script).toEqual([{ content: "A" }, { content: "B" }])
  // A single head returns by reference (the existing fast path) - unaffected by the new slot.
  const one = { script: [{ content: "solo" }] }
  expect(mergeHeads([one])).toBe(one)
})

test("renderPage falls back to the title option when head has no title", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      title: "fallback",
      head: { meta: [{ name: "x", content: "y" }] },
    })
  ).text()
  expect(html).toContain("<title>fallback</title>")
})

test("renderPage streams the app between shell and tail, multi-chunk + in order", async () => {
  // An adapter that emits two chunks → exercises the concat pump's forward loop.
  const twoChunk: RenderAdapter = {
    renderToStream: () =>
      new ReadableStream({
        start(c) {
          const e = new TextEncoder()
          c.enqueue(e.encode("AAA"))
          c.enqueue(e.encode("BBB"))
          c.close()
        },
      }),
    hydrationHead: () => "",
  }
  const html = await (
    await renderPage({ adapter: twoChunk, chain: [null], data: null, clientEntry: "/c.js" })
  ).text()
  const root = html.indexOf('<div id="root">')
  const a = html.indexOf("AAA")
  const b = html.indexOf("BBB")
  const close = html.indexOf("</div>")
  expect(root).toBeGreaterThanOrEqual(0)
  expect(root).toBeLessThan(a) // shell before app
  expect(a).toBeLessThan(b) // app chunks in order
  expect(b).toBeLessThan(close) // app before tail
})

test("a mid-stream render error errors the response body (no silent truncation)", async () => {
  const boom: RenderAdapter = {
    renderToStream: () =>
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode("partial"))
          c.error(new Error("render boom")) // fails after the shell + a partial chunk went out
        },
      }),
    hydrationHead: () => "",
  }
  const res = await renderPage({ adapter: boom, chain: [null], data: null, clientEntry: "/c.js" })
  await expect(res.text()).rejects.toThrow() // draining the broken body rejects, not a quiet 200
})

test("a shell-render throw rejects renderPage before any byte is sent (mappable to a 500)", async () => {
  const throws: RenderAdapter = {
    renderToStream: () => {
      throw new Error("shell boom")
    },
    hydrationHead: () => "",
  }
  await expect(
    renderPage({ adapter: throws, chain: [null], data: null, clientEntry: "/c.js" }),
  ).rejects.toThrow("shell boom")
})

test("renderPage with deferred data: client placeholder + the inline registry runtime", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: { now: 1, slow: defer(Promise.resolve("later")) },
      clientEntry: "/c.js",
    })
  ).text()
  // The serialized data carries a numeric-id placeholder (not the promise).
  expect(html).toContain(`"${DATA_GLOBAL}":{"now":1,"slow":{"__nifra_deferred":0}}`)
  // The inline registry runtime is present (settles streamed __nifraResolve scripts).
  expect(html).toContain("window.__nifraResolve")
  expect(html).toContain("window.__nifraDeferred")
})

test("a streamed deferred value keeps an own __proto__ key as data when the browser runs it", async () => {
  const value: { note: string } = JSON.parse(
    `{"__proto__":{"isAdmin":true},"nested":{"__proto__":{"isAdmin":true}},"note":"</script>'\\\\${LINE_SEP}"}`,
  )
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: { slow: defer(Promise.resolve(value)) },
      clientEntry: "/c.js",
    })
  ).text()
  // Run the inline runtime and the resolve script as the browser would, in document order.
  type Resolved = Record<string, unknown> & { readonly nested?: Record<string, unknown> }
  const window: Record<string, (id: number) => Promise<Resolved>> = {}
  // The renderer writes these inline scripts as a bare `<script>`; none of their text holds `<`.
  for (let at = html.indexOf("<script>"); at !== -1; at = html.indexOf("<script>", at)) {
    const end = html.indexOf("</script>", at)
    const code = html.slice(at + "<script>".length, end)
    if (code.includes("__nifra")) new Function("window", code)(window)
    at = end
  }
  const resolved = await window.__nifraDeferred?.(0)
  for (const object of [resolved, resolved?.nested]) {
    expect(Object.getPrototypeOf(object)).toBe(Object.prototype)
    expect(Object.hasOwn(object ?? {}, "__proto__")).toBe(true)
    expect(object?.isAdmin).toBeUndefined()
  }
  expect(resolved?.note).toBe(value.note)
})

test("renderPage hands the document nonce to the adapter's stream renderer", async () => {
  const seen: unknown[] = []
  const recording: RenderAdapter = {
    renderToStream: (_chain, _props, options) => {
      seen.push(options)
      return streamOf("<p>x</p>")
    },
    hydrationHead: () => "",
  }
  const render = async (nonce?: string) =>
    (
      await renderPage({
        adapter: recording,
        chain: [null],
        data: { slow: defer(Promise.resolve("later")) },
        clientEntry: "/c.js",
        ...(nonce === undefined ? {} : { nonce }),
      })
    ).text()
  await render("n0nce")
  await render()
  expect(seen).toEqual([{ nonce: "n0nce" }, undefined])
})

test("renderPage omits the deferred runtime when nothing is deferred", async () => {
  const html = await (
    await renderPage({ adapter: stub, chain: [null], data: { a: 1 }, clientEntry: "/c.js" })
  ).text()
  expect(html).not.toContain("__nifraResolve") // non-deferred output is unchanged
  expect(html).toContain(`"${DATA_GLOBAL}":{"a":1}`)
})

test("renderPage streams __nifraReject for a deferred that rejects (no broken body)", async () => {
  // Isolate Bun's exit-time false positive for handled concurrent rejections. The subprocess still
  // drives the public renderPage API and the real streaming implementation; only its runtime rejection
  // bookkeeping is kept out of the canonical test runner process.
  const code = `
    import { defer, renderPage } from ${JSON.stringify(new URL("../src/index.ts", import.meta.url).href)}
    const streamOf = (text) => new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(text))
        controller.close()
      }
    })
    const adapter = {
      renderToStream: (_chain, props) => streamOf(JSON.stringify(props.data)),
      hydrationHead: () => "",
    }
    const slow = new Promise((_, reject) => setTimeout(() => reject(new Error("boom secret detail")), 1))
    const response = await renderPage({
      adapter,
      chain: [null],
      data: { slow: defer(slow) },
      clientEntry: "/c.js",
    })
    process.stdout.write(await response.text())
  `
  const proc = Bun.spawnSync([process.execPath, "--eval", code], {
    stdout: "pipe",
    stderr: "pipe",
  })
  const html = proc.stdout.toString()
  // A rejected deferred streams __nifraReject (no broken body) - REDACTED to a stable opaque code,
  // never the raw error text ("boom secret detail" is logged server-side, not leaked).
  expect(html).toContain('window.__nifraReject(0,"deferred_error")')
  expect(html).not.toContain("boom secret detail")
})

test("renderPage logs a deferred value that failed, not one that gave up on the request's abort", async () => {
  const request = new AbortController()
  request.abort()
  const logged = spyOn(console, "error").mockImplementation(() => {})
  try {
    const gaveUp = new Promise((_, reject) => setTimeout(() => reject(request.signal.reason), 1))
    const failed = new Promise((_, reject) => setTimeout(() => reject(new Error("db down")), 1))
    const html = await (
      await renderPage({
        adapter: stub,
        chain: [null],
        data: { gaveUp: defer(gaveUp), failed: defer(failed) },
        clientEntry: "/c.js",
        signal: request.signal,
      })
    ).text()
    expect(html).toContain('window.__nifraReject(0,"deferred_error")')
    expect(html).toContain('window.__nifraReject(1,"deferred_error")')
    expect(logged).toHaveBeenCalledTimes(1)
    expect(String(logged.mock.calls[0]?.[1])).toContain("db down")
  } finally {
    logged.mockRestore()
  }
})

test("a deferred value that cannot be serialized streams __nifraReject, not a broken body", async () => {
  const logged = spyOn(console, "error").mockImplementation(() => {})
  try {
    const html = await (
      await renderPage({
        adapter: stub,
        chain: [null],
        data: { big: defer(Promise.resolve(10n)) },
        clientEntry: "/c.js",
      })
    ).text()
    expect(html).toContain('window.__nifraReject(0,"deferred_error")')
    expect(html.endsWith("</html>")).toBe(true)
    expect(logged).toHaveBeenCalled()
  } finally {
    logged.mockRestore()
  }
})

test("renderPage streams deferred resolutions out-of-order - a slow defer() doesn't block a fast one", async () => {
  // #0 resolves slowly, #1 quickly. The fast one's resolve script must stream FIRST (not FIFO).
  const res = await renderPage({
    adapter: stub,
    chain: [null],
    data: {
      slow: defer(new Promise<string>((r) => setTimeout(() => r("SLOW"), 80))),
      fast: defer(new Promise<string>((r) => setTimeout(() => r("FAST"), 5))),
    },
    clientEntry: "/c.js",
  })
  const body = res.body
  if (body === null) throw new Error("expected a streamed body")
  const reader = body.getReader()
  const dec = new TextDecoder()
  const order: number[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    for (const m of dec.decode(value).matchAll(/__nifraResolve\((\d+),/g)) order.push(Number(m[1]))
  }
  expect(order).toEqual([1, 0]) // fast (id 1) settled + streamed before slow (id 0)
})

test("resolveMeta: undefined → {}, static passthrough, function of data + params", () => {
  expect(resolveMeta(undefined, { data: null, params: {}, origin: "" })).toEqual({})
  expect(resolveMeta({ title: "Static" }, { data: null, params: {}, origin: "" })).toEqual({
    title: "Static",
  })
  const meta = resolveMeta((a) => ({ title: `id=${a.params.id}` }), {
    data: null,
    params: { id: "7" },
    origin: "",
  })
  expect(meta).toEqual({ title: "id=7" })
})

test("resolveMeta: function meta builds an absolute canonical from the origin arg", () => {
  // The Item-1 contract: a `meta(({ origin }) => …)` reads the server-resolved origin to build an
  // absolute URL without threading siteUrl through loader data.
  const meta = resolveMeta(
    ({ origin, params }) => ({ link: [canonical(`${origin}/x/${params.id}`)] }),
    {
      data: null,
      params: { id: "9" },
      origin: "https://news.example.com",
    },
  )
  expect(meta.link).toEqual([{ rel: "canonical", href: "https://news.example.com/x/9" }])
})

test("MetaArgs.origin: SSR (URL.origin) and client (location.origin) resolve an IDENTICAL head - no drift", () => {
  // The drift proof: SSR derives the origin via `new URL(req.url).origin`; the client passes
  // `location.origin`. Both are the standard `URL.origin` for the SAME page URL, so a function meta
  // re-resolves byte-identical absolute tags on a soft-nav. Model both sides off one URL.
  const url = "https://news.example.com:8443/articles/hello?ref=x#frag"
  const ssrOrigin = new URL(url).origin // what createWebApp's originOf(req) computes
  const clientOrigin = new URL(url).origin // what the browser exposes as location.origin
  expect(ssrOrigin).toBe(clientOrigin) // the invariant the no-drift contract rests on
  const meta = (a: { origin: string; params: Record<string, string> }) => ({
    link: [canonical(`${a.origin}/articles/${a.params.slug}`)],
    meta: [
      ...openGraph({ url: `${a.origin}/articles/${a.params.slug}`, image: `${a.origin}/og.png` }),
    ],
  })
  const params = { slug: "hello" }
  const ssrHead = resolveMeta(meta, { data: null, params, origin: ssrOrigin })
  const clientHead = resolveMeta(meta, { data: null, params, origin: clientOrigin })
  expect(clientHead).toEqual(ssrHead) // identical resolved head → no hydration drift in <head>
  expect(ssrHead.link).toEqual([
    { rel: "canonical", href: "https://news.example.com:8443/articles/hello" },
  ])
})

test("MetaArgs.origin: a STATIC meta is origin-independent and serializes once (memo stays sound)", async () => {
  // The memo (headTagsCache, keyed by resolved-Meta identity) must stay correct now that meta is "a
  // function of origin". A STATIC meta is an object returned by reference every request - it can't
  // depend on origin, so the same identity recurs → one cache hit, serialized once. A FUNCTION meta
  // builds a fresh object per request (new identity) → always a miss → recompute, so it never serves a
  // stale/cross-origin head. Prove the static side: the SAME resolved object is reused across renders,
  // and the head renders identically regardless of which request origin the page was served from.
  const STATIC = { link: [canonical("https://site.com/about")] } as const
  // `resolveMeta` returns a static meta BY REFERENCE (the memo-key contract) - so the cache hits.
  expect(resolveMeta(STATIC, { data: null, params: {}, origin: "https://a.example" })).toBe(STATIC)
  expect(resolveMeta(STATIC, { data: null, params: {}, origin: "https://b.example" })).toBe(STATIC)
  // And the rendered <head> is the same whichever host served the page (a static meta ignores origin).
  const render = async (origin: string): Promise<string> => {
    const page = await renderPageResult({
      adapter: stub,
      chain: ["page"],
      data: null,
      clientEntry: "/c.js",
      head: resolveMeta(STATIC, { data: null, params: {}, origin }),
    })
    return page.toResponse().text()
  }
  expect(await render("https://a.example")).toContain(
    '<link rel="canonical" href="https://site.com/about" data-nifra>',
  )
  expect(await render("https://b.example")).toContain(
    '<link rel="canonical" href="https://site.com/about" data-nifra>',
  )
})

test("a dynamic meta function may reuse one object without serving stale cross-request tags", async () => {
  const shared = { meta: [{ name: "description", content: "first" }] }
  const dynamic = () => shared
  const args = { data: null, params: {}, origin: "https://site.example" }
  const render = async (head: Meta): Promise<string> => {
    const page = await renderPageResult({
      adapter: stub,
      chain: ["page"],
      data: null,
      clientEntry: "/c.js",
      head,
    })
    return page.toResponse().text()
  }

  // Seed the identity cache through a static export first. A different route may legitimately reuse
  // that object from a function, so observing it dynamically must override the earlier static mark.
  expect(await render(resolveMeta(shared, args))).toContain('content="first"')
  shared.meta[0]!.content = "second"
  const second = await render(resolveMeta(dynamic, args))
  expect(second).toContain('content="second"')
  expect(second).not.toContain('content="first"')

  shared.meta[0]!.content = "third"
  expect(await render(resolveMeta(dynamic, args))).toContain('content="third"')
})

test("mergeHeads: title nearest-wins, meta/link concatenated outermost→page", () => {
  // heads order = outermost layout → … → page. title is nearest-wins (later overrides);
  // meta/link arrays concatenate in that order.
  const merged = mergeHeads([
    { title: "Outer", link: [{ rel: "preconnect", href: "https://a" }] },
    { title: "Inner", meta: [{ name: "theme-color", content: "#000" }] },
    { title: "Page", link: [{ rel: "canonical", href: "/p" }] },
  ])
  expect(merged.title).toBe("Page") // page wins
  expect(merged.meta).toEqual([{ name: "theme-color", content: "#000" }])
  expect(merged.link).toEqual([
    { rel: "preconnect", href: "https://a" }, // layout first
    { rel: "canonical", href: "/p" }, // page last
  ])
})

test("mergeHeads: an undefined-title page keeps the layout's title; single head is identity", () => {
  expect(mergeHeads([{ title: "Layout" }, {}]).title).toBe("Layout") // page silent → keep layout's
  const only = { title: "Solo", link: [{ rel: "canonical", href: "/" }] }
  expect(mergeHeads([only])).toBe(only) // single-head fast path returns by reference (memo-friendly)
})

test("mergeHeads: lang/dir are nearest-wins, like title", () => {
  const merged = mergeHeads([{ lang: "en" }, { lang: "ur", dir: "rtl" }])
  expect(merged.lang).toBe("ur") // page overrides the layout default
  expect(merged.dir).toBe("rtl")
  // A page that says nothing keeps the layout's - so a site-wide `lang` in `_layout` reaches every page.
  expect(mergeHeads([{ lang: "hi" }, {}]).lang).toBe("hi")
  // Neither contributed ⇒ the keys are absent, so the shell applies its own defaults.
  expect(mergeHeads([{ title: "a" }, { title: "b" }]).lang).toBeUndefined()
  expect(mergeHeads([{ title: "a" }, { title: "b" }]).dir).toBeUndefined()
})

test("renderPage: <html> defaults to lang=en with no dir (unchanged for a monolingual app)", async () => {
  const html = await (
    await renderPage({ adapter: stub, chain: [() => {}], data: null, clientEntry: "/c.js" })
  ).text()
  expect(html).toContain('<html lang="en">')
  expect(html).not.toContain("dir=") // absent IS html's ltr default; emitting it would change every app
})

test("renderPage: head.lang/head.dir drive <html> - the only way to localize the document", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/c.js",
      head: { title: "اردو", lang: "ur", dir: "rtl" },
    })
  ).text()
  expect(html).toContain('<html lang="ur" dir="rtl">')
})

test("renderPage: html lang is attribute-escaped (no breakout from loader-derived copy)", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [() => {}],
      data: null,
      clientEntry: "/c.js",
      head: { lang: '"><script>alert(1)</script>' },
    })
  ).text()
  expect(html).not.toContain("<script>alert(1)</script>")
  expect(html).toContain("&quot;")
})

test("serializeData neutralizes </script>, comments, and line separators (XSS-safe)", () => {
  const out = serializeData({ x: "</script><!--", y: LINE_SEP + PARA_SEP })
  expect(out).not.toContain("</script>")
  expect(out).not.toContain("<!--")
  expect(out).not.toContain(LINE_SEP)
  expect(out).not.toContain(PARA_SEP)
  expect(out).toContain("\\u003c")
  const restored = out
    .replaceAll("\\u003c", "<")
    .replaceAll("\\u003e", ">")
    .replaceAll("\\u2028", LINE_SEP)
    .replaceAll("\\u2029", PARA_SEP)
  expect(JSON.parse(restored)).toEqual({ x: "</script><!--", y: LINE_SEP + PARA_SEP })
})

test("serializeData maps null and undefined to null", () => {
  expect(serializeData(undefined)).toBe("null")
  expect(serializeData(null)).toBe("null")
  expect(serializeData({ a: 1 })).toBe('{"a":1}')
})

// An adapter offering BOTH a sync `renderToString` and a streaming `renderToStream` - proves
// renderPage picks the buffered (sync) path for non-deferred pages and the streaming path when
// anything defer()s. Each method tags its output so the test can tell which one ran.
const dual: RenderAdapter = {
  renderToString: (chain, props) =>
    `<p>string:chain=${chain.length}:${JSON.stringify(props.data)}</p>`,
  renderToStream: (chain, props) =>
    streamOf(`<p>stream:chain=${chain.length}:${JSON.stringify(props.data)}</p>`),
  hydrationHead: () => "",
}

test("renderPage uses the sync renderToString fast path when nothing defers", async () => {
  const res = renderPage({
    adapter: dual,
    chain: [null, null],
    data: { a: 1 },
    clientEntry: "/c.js",
  })
  expect(res).toBeInstanceOf(Response)
  if (!(res instanceof Response)) throw new Error("renderPage should return a sync Response")
  const html = await res.text()
  expect(html).toContain('<div id="root"><p>string:chain=2:{"a":1}</p></div>') // buffered, NOT streamed
  expect(html).not.toContain("stream:")
  expect(html).toContain(`"${DATA_GLOBAL}":{"a":1}`) // same tail/data as the streaming path
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8") // a real Response, headers intact
})

test("renderPageResult exposes a node-direct body for sync non-deferred pages", async () => {
  const page = renderPageResult({
    adapter: dual,
    chain: [null, null],
    data: { a: 1 },
    clientEntry: "/c.js",
    status: 202,
  })
  expect(page).not.toBeInstanceOf(Response)
  if (page instanceof Promise) throw new Error("sync page should not be async")
  const body = page.toNodeBody?.()
  expect(body?.status).toBe(202)
  expect(body?.headers?.["content-type"]).toBe("text/html; charset=utf-8")
  if (typeof body?.body !== "string") throw new Error("expected string body")
  expect(body.body).toContain('<div id="root"><p>string:chain=2:{"a":1}</p></div>')
  expect(await page.toResponse().text()).toBe(body.body)
})

test("renderPage falls back to the streaming path when a value defers (needs progressive Await)", async () => {
  const html = await (
    await renderPage({
      adapter: dual,
      chain: [null],
      data: { slow: defer(Promise.resolve("later")) },
      clientEntry: "/c.js",
    })
  ).text()
  expect(html).toContain("stream:") // streaming renderer ran, not the sync one
  expect(html).not.toContain("string:")
  expect(html).toContain("window.__nifraResolve") // deferred runtime present
})

test("renderPage streams for an adapter without renderToString", async () => {
  // `stub` (defined above) has no renderToString - the streaming path must remain the default.
  const html = await (
    await renderPage({ adapter: stub, chain: [null], data: { a: 1 }, clientEntry: "/c.js" })
  ).text()
  expect(html).toContain('<div id="root"><p>chain=1:{"a":1}</p></div>')
})

test("renderPage propagates a sync-render throw (so the _error boundary can map it)", async () => {
  const boom: RenderAdapter = {
    renderToString: () => {
      throw new Error("render boom")
    },
    renderToStream: () => streamOf("unused"),
    hydrationHead: () => "",
  }
  expect(() =>
    renderPage({ adapter: boom, chain: [null], data: { a: 1 }, clientEntry: "/c.js" }),
  ).toThrow("render boom")
})

test("a non-hydrated document skips unused layout and action serialization", async () => {
  const toJSON = () => {
    throw new Error("server-only render data reached the handover serializer")
  }
  const response = await renderPage({
    adapter: {
      ...stub,
      renderToString(_chain, props) {
        return `<p>${props.layoutData?.length}</p>`
      },
    },
    chain: [],
    data: null,
    layoutData: [{ toJSON }],
    actionData: { toJSON },
    hydrate: false,
  })
  expect(await response.text()).toContain("<p>1</p>")
})

test("renderPage loads islandScripts on a STATIC page (hydrate:false) with no framework client", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: { a: 1 },
      clientEntry: "/c.js",
      hydrate: false,
      islandScripts: ["/assets/island.js"],
    })
  ).text()
  expect(html).toContain('<script type="module" src="/assets/island.js"></script>') // island bundle
  // …preloaded in <head> so the (often heavy) island bundle downloads in parallel with parsing instead
  // of only being discovered at end-of-body - the fix for "static page stuck on its placeholder until
  // the late island fetch lands" on a cold first load.
  expect(html).toContain('<head><meta charset="utf-8"')
  expect(html.split("<body>")[0]).toContain('<link rel="modulepreload" href="/assets/island.js">')
  expect(html).not.toContain("/c.js") // no framework client entry on a static page
  expect(html).not.toContain("__NIFRA_DATA__") // no serialized loader data either
  expect(html).not.toContain("<!--hydration-head-->") // static pages do not need the adapter bootstrap
})

test("renderPage escapes islandScripts URLs (no attribute breakout)", async () => {
  const html = await (
    await renderPage({
      adapter: stub,
      chain: [null],
      data: null,
      clientEntry: "/c.js",
      hydrate: false,
      islandScripts: ['/a.js"></script><script>evil'],
    })
  ).text()
  expect(html).not.toContain('"></script><script>evil')
})
