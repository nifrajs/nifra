import { CodeBlock } from "../../shared/highlight"
import { docsMeta } from "../../shared/meta"
import { href } from "@nifrajs/web-react/router"

export const meta = docsMeta(
  "/docs/contract",
  "Nifra - Framework contract",
  "The one-page contract: LoaderContext shape, loader/action/meta/head signatures, the client↔server boundary, and the build-output contract - every signature verified against the source.",
)

const LOADER_CTX = `// The single context object passed to every loader AND action (@nifrajs/web).
interface LoaderContext {
  params:  Record<string, string>  // matched route params (:id, *path)
  request: Request                 // the standard Web Request - read headers/body/URL off it
  req:     Request                 // alias of request, the name a route handler's c.req uses
  api:     unknown                 // the in-process backend client createWebApp was given
  env:     unknown                 // platform bindings forwarded from c.env (Workers KV/D1/…)
  draft:   boolean                 // true only when a valid draft cookie is present (draftSecret set)
  search:  Record<string, unknown> // the query, validated by the route's searchSchema when it has one
  set:     LoaderResponseControls  // response headers + cookies for this page request (see below)
  live:    (...keys: string[]) => void // the keys this data depends on, for live refresh (/docs/live)
}

// api + env are typed per route by the generated Route.LoaderArgs (./+types/<name>); the agnostic
// core keeps them \`unknown\`. Branch on \`draft\` to load unpublished content for preview/editors.`

const SIGNATURES = `// routes/users/[id].tsx - the page: it ships to the browser whole. Only \`default\` is required.
// doc-check: skip - full-contract sketch across two files; the data shape comes from the reader's
// own backend, so it can't compile standalone (see the typed examples elsewhere).
import type { Route } from "./+types/[id]"

// Static OR a function of { data, pageData, params, origin }. Static meta is serialized once; function
// meta recomputes per request (its content can vary with loader data). \`data\` is the exporting
// module's own loader data: a layout's meta gets its layout's (null without a loader) and reads the
// page's as \`pageData\`. \`origin\` is the request's scheme+host (server-resolved, matches the
// client's location.origin) - use it for ABSOLUTE canonical / og:url / og:image URLs without threading
// siteUrl through loader data.
export const meta = ({ data, params, origin }: Route.MetaArgs) => ({
  title: \`User \${data.name}\`,
  meta: [{ name: "description", content: data.bio }],
  link: [{ rel: "canonical", href: \`\${origin}/users/\${params.id}\` }],
})

export default function User({ data, actionData, params }: Route.ComponentProps) { /* … */ }

// routes/users/[id].backend.ts - the server half: it never reaches the browser.
import { t } from "@nifrajs/schema"

// GET → data for the page. Runs in-process on the server during SSR (no HTTP hop). Only what
// loaderOutput declares reaches the page as \`data\`.
export const loaderOutput = t.object({ name: t.string(), bio: t.string() })
export async function loader({ api, params }: Route.LoaderArgs) {
  const res = await api.users({ id: params.id }).get()
  return { name: res.data.name, bio: res.data.bio }
}

// POST → a mutation. Same context. Return a Response (e.g. a redirect - passed straight
// through) OR data, which reaches the page as \`actionData\`, bounded by actionOutput.
export const actionOutput = t.object({ ok: t.boolean() })
export async function action({ request }: Route.ActionArgs) {
  const form = await request.formData()
  return { ok: true }
}

export const hydrate = false   // opt out of full-document hydration (static / island pages)`

const RESPONSE_CONTROLS = `// routes/account.backend.ts - response headers and cookies, from a loader or an action.
import { t } from "@nifrajs/schema"
import { type LoaderContext, rawHref, redirect } from "@nifrajs/web"

declare function signIn(email: string, password: string): Promise<{ token: string } | null>

export const loaderOutput = t.object({ plan: t.string() })
export const actionOutput = t.object({ error: t.string() })

export async function loader(ctx: LoaderContext) {
  // Headers land on the rendered document.
  ctx.set.headers["cache-control"] = "public, max-age=60"
  ctx.set.headers["x-robots-tag"] = "noindex"
  return { plan: "pro" }
}

export async function action(ctx: LoaderContext) {
  const form = await ctx.request.formData()
  const session = await signIn(String(form.get("email")), String(form.get("password")))
  if (session === null) return { error: "Wrong email or password" }
  // HttpOnly; Secure; SameSite=Lax; Path=/ unless the options say otherwise.
  ctx.set.cookie("session", session.token, { maxAge: 60 * 60 * 24 * 7 })
  throw redirect(rawHref("/dashboard")) // the cookie rides the redirect
}`

const HEAD_MERGE = `// routes/_layout.tsx - a layout can export \`meta\` too. Its tags are SITEWIDE: they land in
// the <head> of every page below it - the home for hreflang / preconnect / a section <title>.
export const meta = {
  link: [
    { rel: "preconnect", href: "https://cdn.example.com", crossorigin: "anonymous" },
    { rel: "alternate", hreflang: "es", href: "https://example.com/es" },
  ],
  title: "Docs",   // section default - a child page's title overrides it
}

// The route's final <head> = its LAYOUT CHAIN's meta merged with the page's:
//   • title (and other scalars): NEAREST-WINS - page overrides inner layout overrides outer.
//     An undefined page title keeps the layout's.
//   • meta / link arrays: CONCATENATED outermost-layout → … → page (so the page's canonical
//     comes after the layout's links).
// <link> attributes are typed (LinkDescriptor: a partial like { rel, href, hreflang } is assignable),
// name-validated (any letter/digit/hyphen name) and value-escaped against XSS - so
// rel/href/hreflang/crossorigin/media/sizes/as/integrity/fetchpriority/… all survive. A boolean
// attribute (e.g. \`disabled: true\`) renders bare; \`false\`/\`undefined\` is omitted.`

const BOUNDARY = `// What runs WHERE:
//
//   SERVER (Bun / edge)            CLIENT (browser)
//   ─────────────────────          ──────────────────────────
//   loader / action                event handlers, useState/effects
//   meta / head resolution         soft-nav re-fetch of loader data
//   SSR of the layout chain        hydration + Fast Refresh (dev)
//   backend (api, env, draft)      -
//
// The client gets the loader's OUTPUT - its return value projected through loaderOutput and
// serialized into the document - never the loader itself, the api, or env. So:
//  1. Server code lives in a route's x.backend.ts and in backend/. The page file, frontend/ and
//     shared/ ship to the browser, and the build FAILS with the import chain if they reach backend
//     code, a database driver or a \`node:\` built-in (see /docs/structure).
//  2. A client soft-nav re-runs the loader over the network (X-Nifra-Data) and re-merges the
//     same layout-chain head, so sitewide tags persist across navigation - no page-only flash.`

const DUAL_API = `// TWO ways to handle a request - pick by who is calling.
import { t } from "@nifrajs/schema"
import type { LoaderContext } from "@nifrajs/web"

// (1) A page's own data + mutations → its backend half's exports. A PUBLIC POST is a route ACTION
//     (routes/contact.backend.ts) - the browser POSTs the route's own URL, Nifra runs \`action\`:
export const actionOutput = t.object({ ok: t.boolean(), body: t.string() })
export async function action(ctx: LoaderContext) {
  const form = await ctx.request.formData()        // the browser POSTed this route
  return { ok: true, body: String(form.get("body")) } // → props.actionData on re-render
}

// (2) ctx.api is the IN-PROCESS backend client (the inProcessClient(server) the app was given).
//     It is LOADERS-ONLY: the SSR backend registers GET handlers, so a .post() to ctx.api 405s.
export const loaderOutput = t.object({ id: t.string() })
export async function loader(ctx: LoaderContext) {
  // ✅ a GET in-process - no HTTP hop. (A .post() to ctx.api would 405; write an \`action\` instead.)
  return { id: ctx.params.id ?? "" }
}

// Rule of thumb: data INTO a page → loader + ctx.api (GET). A mutation FROM the browser
// (a form/fetch POST) → an \`action\` export on the route. Don't \`inProcessClient(api).post()\`.`

const PARAM_404 = `// routes/users/[id].backend.ts - plain SSR runs the loader for ANY :id value. \`fallback: "404"\`
// only takes effect under prerender/CDN, so on on-demand SSR you MUST guard and 404 yourself.
import { t } from "@nifrajs/schema"
import type { LoaderContext } from "@nifrajs/web"

declare function lookupUser(id: string): Promise<{ id: string } | null>

export const loaderOutput = t.object({ user: t.object({ id: t.string() }) })

export async function loader(ctx: LoaderContext) {
  // ctx.params.id is \`string | undefined\` (an optional segment) - default it before the lookup.
  const user = await lookupUser(ctx.params.id ?? "")
  if (!user) {
    // CONTROL FLOW: a thrown Response is an INTENTIONAL HTTP response - it propagates untouched
    // (no _error boundary, no 500). This is how you 404 a missing record.
    throw new Response("Not Found", { status: 404 })
  }
  return { user }
}

declare function lookupUser(id: string): Promise<{ name: string } | null>

// The throw contract, stated once:
//   • throw a Response  → that exact HTTP response is sent (404 / redirect() / 403 / …). Control flow.
//   • throw an Error    → renders the nearest _error boundary if one exists, else a 500. A bug.
// So NEVER \`throw new Error("not found")\` to mean 404 - that is a 500. Throw a 404 Response.`

const PUBLIC_ENV = `// process.env in the CLIENT bundle is compiled at build time:
//   process.env             → ({})          (a bare read won't crash hydration)
//   process.env.NODE_ENV    → "production"  (the build mode - frameworks' prod/dev branch)
//   process.env.SECRET_KEY  → undefined     (unprefixed → never exposed; no secret leak)
//   process.env.PUBLIC_API_URL → "https://api.example.com"  (PUBLIC_-prefixed → baked in by value)
//
// So to ship a value to the browser, give it a PUBLIC_ prefix in the BUILD environment:
//   PUBLIC_API_URL=https://api.example.com  bun run build
// then read process.env.PUBLIC_API_URL in app code - it becomes a string literal after the build.
import { buildClient } from "@nifrajs/web/build"

// Override the prefix (or disable auto-exposure) via buildClient:
await buildClient({
  routesDir: "./routes",
  outDir: "./dist",
  clientModule: "@nifrajs/web-react/client",
  publicEnvPrefix: "NIFRA_PUBLIC_", // default "PUBLIC_"; "" disables auto-exposure entirely
})`

const STATIC_EMIT = `// build.ts - emit static HTML for opted-in routes. prerenderRoutes + cloudflarePagesRoutes
// are PUBLIC (exported from @nifrajs/web/build) - no need to boot a server and curl it.
import { buildClient, prerenderRoutes, cloudflarePagesRoutes } from "@nifrajs/web/build"
import { discoverRoutes } from "@nifrajs/web/fs"

// 1. Build the client bundle first (so the app references the hashed entry).
await buildClient({ routesDir: "./routes", outDir: "./dist", clientModule: "@nifrajs/web-react/client" })

// 2. Drive the app's own fetch to render each opted-in route → dist/<path>/index.html + _data.json.
//    Static routes opt in with \`export const prerender = true\`; dynamic routes enumerate concrete
//    params with \`export const getStaticPaths\` (+ a \`fallback: "ssr" | "404"\`) - both in the
//    route's .backend.ts.
const { app } = await import("./server")
const { prerendered } = await prerenderRoutes({
  app,                                       // the built createWebApp (a { fetch } is enough)
  routes: discoverRoutes("./routes").routes,
  outDir: "./dist",
})

// 3. Hybrid deploy: a Cloudflare Pages _routes.json that serves the prerendered HTML + _data.json
//    from the CDN and falls everything else through to the SSR worker.
const paths = prerendered.map((p) => p.path)
await Bun.write("./dist/_routes.json", JSON.stringify(cloudflarePagesRoutes({ prerendered: paths })))`

const INLINE_SCRIPT = `import { renderPage, unsafeInlineScript } from "@nifrajs/web"

declare const adapter: import("@nifrajs/web").RenderAdapter
declare const nonce: string // one per response, from your CSP middleware

const page = renderPage({
  adapter,
  chain: [null],
  data: null,
  clientEntry: "/assets/client.js",
  nonce, // reaches the hydration bootstrap, streamed scripts and every island tag
  head: {
    script: [{ content: JSON.stringify({ "@type": "Article" }) }], // inert: JSON only
    unsafeScript: [unsafeInlineScript("window.dataLayer = []", { nonce })],
  },
})`

const CSP_POLICY = `import { createCspPolicy, createWebApp, MemoryCacheStore, withISR } from "@nifrajs/web"

declare const adapter: import("@nifrajs/web").RenderAdapter
declare const manifest: import("@nifrajs/web").Manifest

const csp = createCspPolicy({
  // \`sources\`: a sha256 hash per constant inline script nifra writes, plus 'nonce-…' only on a
  // page that needs one - it defer()s, or its meta names the nonce in unsafeInlineScript.
  header: ({ sources }) => \`default-src 'self'; script-src 'self' \${sources}; object-src 'none'\`,
})
const app = createWebApp({ adapter, manifest, clientEntry: "/assets/client.js", csp })

// Every other page is nonce-free, sends the same CSP header each time, and caches.
export const handler = withISR(app, {
  store: new MemoryCacheStore(),
  revalidate: 60,
  now: () => Date.now(),
})`

const CONSTANT_SCRIPT = `import { createCspPolicy, createWebApp } from "@nifrajs/web"

declare const adapter: import("@nifrajs/web").RenderAdapter
declare const manifest: import("@nifrajs/web").Manifest

// In a route or layout: the same string on every request, so no nonce is needed.
export const meta = {
  constantScript: [{ content: "document.documentElement.classList.toggle('dark', matchMedia('(prefers-color-scheme: dark)').matches)" }],
}

// The policy lists its sha256 beside nifra's own, and the page stays cacheable.
const csp = createCspPolicy({
  header: ({ sources }) => \`default-src 'self'; script-src 'self' \${sources}; object-src 'none'\`,
})
export const app = createWebApp({ adapter, manifest, clientEntry: "/assets/client.js", csp })`

const NONCE_CSP_HEADER = `import { createNonceResolver, createWebApp } from "@nifrajs/web"

declare const adapter: import("@nifrajs/web").RenderAdapter
declare const manifest: import("@nifrajs/web").Manifest

// A fresh nonce on every document, and nifra writes the header from that same value - on pages,
// status pages, _error, and streamed or deferred documents - whatever rebuilds the Request in front.
export const app = createWebApp({
  adapter,
  manifest,
  clientEntry: "/assets/client.js",
  nonce: createNonceResolver(),
  // \`sources\`: 'nonce-…' plus a sha256 hash per constant inline script nifra writes.
  cspHeader: ({ sources }) => \`default-src 'self'; script-src 'self' \${sources}; object-src 'none'\`,
})`

const SEO_EXAMPLE = `// routes/articles/[slug].tsx - a complete SEO head: canonical + Open Graph + Twitter + JSON-LD,
// with ABSOLUTE URLs built from \`origin\`. The three helpers (canonical/openGraph/jsonLd) come from
// @nifrajs/web/seo, which imports nothing at runtime, so the page's browser bundle takes only them;
// \`origin\` is a MetaArgs field beside data, pageData and params.
import type { MetaArgs } from "@nifrajs/web"
import { canonical, jsonLd, openGraph } from "@nifrajs/web/seo"

// CAVEAT: meta() runs in BOTH SSR and client navigation, so it has NO server env - never read
// \`process.env\` or the request here. The framework injects \`origin\` (the site's scheme+host, e.g.
// "https://news.example.com") server-side from the request AND on the client from location.origin, so
// the two match and an absolute og:url/canonical/og:image never drifts between SSR and a soft-nav. For
// anything else server-only (an API base, a CDN host), thread it through the LOADER, not meta().
export const meta = ({ data, params, origin }: MetaArgs) => {
  const article = data as { title: string; summary: string; image: string; published: string }
  const url = \`\${origin}/articles/\${params.slug}\`        // absolute, from the injected origin
  const image = \`\${origin}\${article.image}\`              // og:image MUST be absolute for crawlers
  return {
    title: article.title,
    meta: [
      { name: "description", content: article.summary },
      // og:* - openGraph emits only the props you pass (+ og:type, here "article").
      ...openGraph({
        title: article.title,
        description: article.summary,
        url,
        image,
        type: "article",
      }),
      // twitter:* - a large-image summary card sharing the same absolute image.
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: article.title },
      { name: "twitter:description", content: article.summary },
      { name: "twitter:image", content: image },
    ],
    link: [canonical(url)],                              // <link rel="canonical"> - the authoritative URL
    // JSON-LD structured data - escaped for safe <script> embedding by the head renderer.
    script: [
      jsonLd({
        "@context": "https://schema.org",
        "@type": "NewsArticle",
        headline: article.title,
        image,
        datePublished: article.published,
        mainEntityOfPage: url,
      }),
    ],
  }
}`

const BUILD_OUTPUT = `// buildClient() writes a browser bundle + manifest.json for custom build pipelines:
{
  "entry": "/assets/_nifra-entry-HASH.js",        // the bootstrap module script
  "assets": ["/assets/…"],                          // every emitted chunk URL
  "routes": { "users/[id]": ["/assets/_layout-H.js", "/assets/_slug_-H.js"] },
  "css": ["/assets/app-H.css"],                     // aggregate stylesheets (fallback)
  "routeStyles": { "users/[id]": ["/assets/_layout-H.css"] }, // per-route CSS (chain only)
  "copyChunks": { "hi": "/assets/copy-hi-H.js" }  // copy tables by locale (@nifrajs/i18n/copy)
}

// Invariants worth knowing:
//  • Chunk names are URL-PATH-SAFE. A dynamic-route file [slug].tsx would emit \`[slug]-H.js\`,
//    whose [ ] make a static server 400 the request. The build renames it (\`[slug]\` → \`_slug_\`)
//    and rewrites every reference, so the lazy import resolves and the route hydrates.
//  • \`process.env\` is compiled away. \`process.env\` → \`({})\` and \`process.env.NODE_ENV\` → the
//    build mode; every other \`process.env.X\` becomes undefined - EXCEPT names you opt in with the
//    PUBLIC_ prefix (Vite/Next convention), which are baked in with their value (see below). No
//    \`process is not defined\` crash, and no unprefixed (secret) env leaking into the client bundle.
//  • A \`node:\` built-in in the CLIENT bundle FAILS the build with a named error (move it into
//    backend code - a route's .backend.ts or backend/). A browser polyfill would build, then break.
//  • Assets are content-hashed + immutable. Serve /assets/* with a long-lived cache header.`

const REUSABLE_ROUTER = `// A PUBLISHABLE router - contract-first, so its types survive \`.d.ts\` emit for consumers.
import { client } from "@nifrajs/client"
import { defineContract, implement } from "@nifrajs/core/contract"
import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"

// --- in the package (say @your-org/billing) ---
// 1. The CONTRACT is ONE plain declared object - methods, paths, schemas, no handlers.
//    Export it: it is the single type the package publishes, and a consumer's typed client is
//    built from THIS value (not from \`typeof app\`), so no internal server type crosses the seam.
export const billingContract = defineContract({
  getPlan:   { method: "GET",  path: "/billing/plan" },
  subscribe: { method: "POST", path: "/billing/subscribe", body: t.object({ plan: t.string() }) },
})

// 2. A FACTORY closes over the host's dependencies and returns a real, mountable router.
//    \`implement\` binds handlers to the contract; each handler's context is typed from the contract
//    alone (\`c.body\` is { plan: string } below) - no per-route \`AddRoute\` inference accreting.
export interface BillingDeps {
  charge(plan: string): Promise<{ id: string }>
}
export function createBillingRouter(deps: BillingDeps) {
  return implement(billingContract, {
    getPlan:   () => ({ plan: "pro" }),
    subscribe: (c) => deps.charge(c.body.plan),
  })
}

// --- in the consuming app ---
// 3. Mount the router with ONE \`.merge()\` - no per-route \`.get()/.post()\` chain to re-infer.
const app = server().merge(createBillingRouter({ charge: async (plan) => ({ id: plan }) }))

// 4. Build the client from the EXPORTED contract value - decoupled, no \`typeof app\` import needed.
const api = client(billingContract, "https://api.example.com")
const { data } = await api.billing.plan.get()          // GET  /billing/plan
// "subscribe" is a reserved client word (the SSE subscriber), so this segment is reached by
// CALLING the parent node with the segment name - same request, same typed body.
await api.billing("subscribe").post({ plan: "pro" })   // POST /billing/subscribe, body typed`

export default function Contract() {
  return (
    <div className="prose">
      <h1 className="page">Framework contract</h1>
      <p className="lead">
        Everything you'd otherwise read the source to learn, on one page: the{" "}
        <code>LoaderContext</code> shape, the loader / action / meta / head signatures, what runs on
        the server vs the client, the two ways to handle a request, the dynamic-route 404 rule, and
        the build-output contract. Every signature here is verified against the{" "}
        <code>@nifrajs/web</code> source.
      </p>

      <h2>LoaderContext</h2>
      <p>
        One context object is passed to every <code>loader</code> and every <code>action</code>. The
        same fields, always - <code>params</code>, <code>request</code>, <code>api</code>,{" "}
        <code>env</code>, <code>draft</code>, and <code>set</code>.
      </p>
      <CodeBlock code={LOADER_CTX} />

      <h2>Loader, action &amp; meta signatures</h2>
      <p>
        A route is two files. The page (<code>x.tsx</code>) holds the view and its head:{" "}
        <code>default</code> (required) and <code>meta</code>. Its backend half (
        <code>x.backend.ts</code>) holds everything that runs only on the server:{" "}
        <code>loader</code> + <code>loaderOutput</code>, <code>action</code> +{" "}
        <code>actionOutput</code>, <code>hydrate</code>, <code>prerender</code>,{" "}
        <code>revalidate</code>. A <code>loader</code> runs on <strong>GET</strong> and feeds{" "}
        <code>props.data</code>; an <code>action</code> runs on <strong>POST</strong> and feeds{" "}
        <code>props.actionData</code>. A server-only export in the page file is a build error - see{" "}
        <a href={href({ to: "/docs/structure" })}>Project structure</a>.
      </p>
      <CodeBlock code={SIGNATURES} />
      <blockquote>
        [!NOTE] An <code>action</code> may return a control-flow value - a <code>redirect()</code> or a{" "}
        <code>status(...)</code> render, or a hand-rolled <code>Response</code> - and it's passed
        through untouched. Any other return is serialized as <code>actionData</code>.
      </blockquote>

      <h2>Response headers &amp; cookies</h2>
      <p>
        <code>ctx.set</code> is the page counterpart of a route handler's <code>c.set</code>: a
        loader or action writes response headers on <code>ctx.set.headers</code> and queues cookies
        with <code>ctx.set.cookie()</code> / <code>ctx.set.deleteCookie()</code>.
      </p>
      <CodeBlock code={RESPONSE_CONTROLS} />
      <table>
        <thead>
          <tr>
            <th>Outcome</th>
            <th>Headers</th>
            <th>Cookies</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Rendered document</td>
            <td>applied</td>
            <td>sent</td>
          </tr>
          <tr>
            <td>Navigation data response (a client soft-nav)</td>
            <td>not applied</td>
            <td>sent</td>
          </tr>
          <tr>
            <td>
              <code>redirect()</code>, a status page, an <code>_error</code> page
            </td>
            <td>not applied</td>
            <td>sent</td>
          </tr>
        </tbody>
      </table>
      <ul>
        <li>
          <strong>Merge order.</strong> Each loader writes its own header record. They are merged
          layouts root to leaf, then the page loader, then the action, so the most specific writer
          wins a name - whichever loader settles first.
        </li>
        <li>
          <strong>Refused names.</strong> <code>content-type</code>, <code>set-cookie</code>,{" "}
          <code>location</code>, the transport headers (<code>content-length</code>,{" "}
          <code>transfer-encoding</code>, <code>connection</code>, ...), and the{" "}
          <code>x-nifra-</code> prefix throw. So does a name that is not an HTTP token and a value
          with a line break, a control character, or a character outside Latin-1. The request then
          answers through the <code>_error</code> boundary; the error names the header, never its
          value.
        </li>
        <li>
          <strong>A cookie makes the response private.</strong> Queueing a cookie through{" "}
          <code>ctx.set</code> forces <code>cache-control: private, no-store</code> on whatever
          carries it - the document, a redirect, a status or error page, a hand-built{" "}
          <code>Response</code> - and the page is not offered to <code>withISR</code>, so a{" "}
          <code>Set-Cookie</code> never reaches a shared cache. A cookie
          queued by a middleware on the serving app is outside <code>ctx.set</code>, so set the
          cache policy for those routes yourself (<code>withISR</code> still refuses to store any
          response carrying <code>Set-Cookie</code>).
        </li>
        <li>
          <strong>Navigation data responses are never stored.</strong> A soft-nav fetches the same
          URL as the document with an <code>x-nifra-data</code> request header, so its response is
          always <code>cache-control: private, no-store</code> with <code>vary: x-nifra-data</code>,
          and a document that carries loader headers gets <code>x-nifra-data</code> added to its{" "}
          <code>vary</code>. A slot swap's response (<code>x-nifra-swap</code>) is{" "}
          <code>private, no-store</code> with <code>vary: x-nifra-swap</code> too. A CDN that ignores{" "}
          <code>Vary</code> must bypass its cache for both headers when it caches documents.
        </li>
        <li>
          <strong>Write before you return.</strong> The controls close when the loader or action
          settles. A write from a deferred promise that resolves later throws instead of being
          dropped.
        </li>
        <li>
          <strong>ISR.</strong> <code>withISR</code> replays a stored page's{" "}
          <code>x-robots-tag</code>, <code>link</code>, and the other headers on its allowlist; a
          loader's <code>cache-control: no-store</code> or a <code>vary</code> on a real request
          header keeps the page out of the store.
        </li>
        <li>
          <strong>Prerender.</strong> A prerendered page is a static file: it is served without the
          loader's headers or cookies. Set those on the host that serves the file, or keep the route
          on-demand. A <code>bun</code> or <code>node</code> build serves the file itself, after{" "}
          <code>use</code> middleware, with the page's <code>content-language</code> and CSP.
        </li>
      </ul>

      <h2>Two ways to handle a request</h2>
      <p>
        A page's data comes from a <code>loader</code> calling the <strong>in-process backend</strong>{" "}
        (<code>ctx.api</code>) - but that backend is <strong>loaders-only</strong>: it registers{" "}
        <code>GET</code> handlers, so a <code>.post()</code> to <code>ctx.api</code> answers{" "}
        <strong>405</strong>. A <strong>public POST</strong> (a browser form or <code>fetch</code>) is
        a route <strong>action</strong> export, not an <code>inProcessClient(backend).post()</code>{" "}
        call.
      </p>
      <CodeBlock code={DUAL_API} />

      <h2>Dynamic routes &amp; the 404 / control-flow rule</h2>
      <p>
        A <code>[param]</code> route's loader runs for <em>any</em> value on plain SSR -{" "}
        <code>getStaticPaths</code>'s <code>fallback: "404"</code> is enforced only by the prerender /
        CDN layer, never by the on-demand worker. So a loader that can't find its record{" "}
        <strong>must</strong> 404 itself. The mechanism is the throw contract:
      </p>
      <CodeBlock code={PARAM_404} />
      <p>
        <strong>Throwing a <code>Response</code> is control flow</strong> - that exact HTTP response
        (a 404, a <code>redirect()</code>, a 403) is sent untouched, bypassing the{" "}
        <code>_error</code> boundary. <strong>Throwing an <code>Error</code> is a fault</strong> - it
        renders the nearest <code>_error</code> boundary (or a 500 if there is none). Never throw an{" "}
        <code>Error</code> to signal a 404.
      </p>

      <h2>Meta &amp; head rendering rules</h2>
      <p>
        A route's <code>&lt;head&gt;</code> is its <strong>layout chain's</strong> head merged with
        the page's - so a <code>_layout.tsx</code> can export <code>meta</code> to put sitewide tags
        (<code>hreflang</code>, <code>preconnect</code>, a section <code>&lt;title&gt;</code>) on every
        page below it.
      </p>
      <CodeBlock code={HEAD_MERGE} />
      <p>
        The merge is <strong>nearest-wins</strong> for scalars (the page's <code>title</code> beats an
        inner layout's, which beats an outer one) and <strong>concatenated</strong> for the{" "}
        <code>meta</code> / <code>link</code> arrays (outermost layout first, page last). A{" "}
        <code>link</code> entry is a typed <code>LinkDescriptor</code> - a partial like{" "}
        <code>{"{ rel, href, hreflang }"}</code> is assignable, custom / <code>data-*</code> attrs
        pass through, and every <code>&lt;link&gt;</code> attribute with a normal name -{" "}
        <code>rel</code>, <code>href</code>, <code>hreflang</code>, <code>crossorigin</code>,{" "}
        <code>media</code>, <code>sizes</code>, <code>type</code>, <code>as</code>,{" "}
        <code>integrity</code>, <code>referrerpolicy</code>, <code>fetchpriority</code>,{" "}
        <code>imagesrcset</code> - survives into the SSR'd tag; values are HTML-escaped against XSS.
      </p>

      <h2>SEO: Open Graph, Twitter cards &amp; JSON-LD</h2>
      <p>
        A route's <code>meta</code> emits the full social / structured-data head with three public
        helpers - <code>canonical()</code>, <code>openGraph()</code>, and <code>jsonLd()</code> - and
        builds <strong>absolute</strong> URLs from the <code>origin</code> argument. Import them from{" "}
        <code>@nifrajs/web/seo</code>: the entry imports nothing at runtime, so a page's browser bundle
        gets the three helpers and none of the server modules the package root also exports. Because{" "}
        <code>meta()</code> runs in <strong>both</strong> SSR and client navigation it has{" "}
        <strong>no server env</strong>: never read <code>process.env</code> or the request inside it.
        The framework injects <code>origin</code> (the site's scheme + host, e.g.{" "}
        <code>https://news.example.com</code>) from the request on the server and from{" "}
        <code>location.origin</code> on the client, so the two match and an absolute{" "}
        <code>og:url</code> / <code>canonical</code> / <code>og:image</code> never drifts between the
        server-rendered <code>&lt;head&gt;</code> and a soft-nav. Anything else server-only (an API
        base, a CDN host) belongs in the <code>loader</code>, not <code>meta()</code>.
      </p>
      <CodeBlock code={SEO_EXAMPLE} />
      <blockquote>
        [!NOTE] <code>og:image</code> (and the Twitter image) <strong>must be absolute</strong> for
        crawlers - build it from <code>origin</code>. <code>openGraph()</code> emits only the
        properties you pass (plus <code>og:type</code>); <code>jsonLd()</code>'s payload is escaped for
        safe <code>&lt;script&gt;</code> embedding by the head renderer.
      </blockquote>

      <h3>Inert scripts, and the escape hatch</h3>
      <p>
        <code>head.script</code> takes <strong>data only</strong> - <code>application/ld+json</code> or{" "}
        <code>application/json</code>. That is not a style rule. The head renderer escapes{" "}
        <code>content</code> against closing the element early (<code>&lt;/script&gt;</code>,{" "}
        <code>&lt;!--</code>, <code>]]&gt;</code>), which is exactly what inert JSON needs and is no
        protection at all for code. A route interpolating loader data into an executable body had
        escaping that looked like a boundary and was not one, so the slot now only accepts what it can
        actually make safe. A wrong <code>type</code> is a compile error; it also throws at render, for
        callers the types do not reach.
      </p>
      <p>
        Executable inline code goes through <code>unsafeInlineScript()</code>, which is named after
        what it is and requires a CSP nonce. The code is emitted as written; one that contains{" "}
        <code>&lt;/script</code> or <code>&lt;!--</code> is refused, since either would end or
        escape the element. Pass the same nonce to <code>renderPage</code> and it
        reaches every framework-owned script in the document, so a strict{" "}
        <code>script-src 'nonce-…'</code> policy is achievable rather than aspirational:
      </p>
      <CodeBlock code={INLINE_SCRIPT} lang="ts" />
      <h3 id="strict-csp">A strict CSP that still caches</h3>
      <p>
        A nonce makes every document unique, so a nonce-bearing page is{" "}
        <code>private, no-store</code> and no shared cache - <code>withISR</code>, a CDN - may store
        it. Page data never needs one: it rides in an inert{" "}
        <code>&lt;script type="application/json"&gt;</code> the browser does not execute. To cache
        pages under a strict policy, give <code>createWebApp</code> a <code>csp</code> instead of a{" "}
        <code>nonce</code>. A page then carries a nonce only when it has a script specific to this
        request; the rest are allowed by hash, and <code>nifraScriptHashes(adapter)</code> returns
        the same list for a policy set at a proxy:
      </p>
      <CodeBlock code={CSP_POLICY} lang="ts" />
      <h3 id="constant-script">A constant inline script, by hash</h3>
      <p>
        Some code has to run before first paint, such as a theme bootstrap that sets a class on{" "}
        <code>&lt;html&gt;</code>. A nonce would make the document per-visitor and uncacheable, so{" "}
        <code>head.constantScript</code> takes a fixed string instead: it is written without a nonce
        and the <code>csp</code> policy lists its sha256 in <code>sources</code>. It is refused if it
        contains <code>&lt;/script</code> or <code>&lt;!--</code>, as <code>unsafeInlineScript</code>{" "}
        is. A layout and a page that declare the same body run it once, and a partially prerendered
        shell lists it too.
      </p>
      <CodeBlock code={CONSTANT_SCRIPT} lang="ts" />
      <p>Where it stops:</p>
      <ul>
        <li>
          <strong>The body must be constant.</strong> It may depend on the route and its shell data,
          but two calls of <code>meta</code> with the same inputs must return the same string. A body
          built from <code>Date.now()</code>, a random value or a counter breaks this, and a policy
          refuses a 33rd distinct body. A partially prerendered shell built by this process lists
          exactly the bodies its render wrote. A shell another process built and kept in a shared
          store is data, so its header is resolved from the route&apos;s <code>meta</code> again, and a
          body that differs between the two has a hash the browser does not find: the script is
          blocked. It fails closed, since nothing runs that was not declared. Outside production the
          server warns when a shell it built itself resolves different bodies on two calls of{" "}
          <code>meta</code>; it cannot see a difference between two processes. A body that has to
          vary per request cannot be part of a partially prerendered shell: use{" "}
          <code>unsafeInlineScript</code> with a nonce on a route that is not prerendered, or move the
          varying part out of the script (into a data attribute the constant body reads).
        </li>
        <li>
          <strong>It runs on a document load only.</strong> A client-side navigation replaces the
          managed head tags and does not run the script again, and a hash already sent in the header
          would not cover a different route&apos;s body anyway. A bootstrap that has run needs no
          second run; a script that must run on every navigation belongs in a module.
        </li>
        <li>
          <strong>The body is code, and is not escaped.</strong> Only <code>&lt;/script</code> and{" "}
          <code>&lt;!--</code> are refused. Never interpolate route params, query values or other
          request, user or loader data into it: that is script injection, and it would also break the
          body&apos;s constancy. <code>unsafeInlineScript</code> with a nonce carries the same risk.
          Hand a per-request value to an external module, or put it in a data attribute that module
          reads.
        </li>
        <li>
          <strong>It needs a <code>createCspPolicy</code> policy.</strong> With a header written by
          hand, or set at a proxy, add the body&apos;s sha256 to <code>script-src</code> yourself.
        </li>
      </ul>
      <p>
        An app that wants a nonce on every document still gets its header from nifra: pass{" "}
        <code>cspHeader</code> beside <code>nonce</code>, and each document nifra renders - a page, a
        status page, <code>_error</code>, a streamed or deferred one - carries the policy built from
        the nonce on its own scripts. A wrapper that rebuilds the request with{" "}
        <code>new Request(url, req)</code> (a mount that strips a prefix, a request id, an origin
        rewrite) no longer has to find which nonce a document used. <code>cspHeader</code> needs{" "}
        <code>nonce</code>, and is refused beside <code>csp</code> or a resolver made with its own{" "}
        <code>header</code>. The documents stay <code>private, no-store</code>.
      </p>
      <CodeBlock code={NONCE_CSP_HEADER} lang="ts" />

      <h2>The client ↔ server boundary</h2>
      <p>
        Loaders, actions, and head resolution run on the server. The client receives the loader's{" "}
        <em>output</em> - its return value projected through <code>loaderOutput</code> - never the
        loader, the <code>api</code>, or <code>env</code>. Server code lives in a route's{" "}
        <code>.backend.ts</code> half and in <code>backend/</code>, and the build refuses a frontend
        file that reaches it.
      </p>
      <CodeBlock code={BOUNDARY} />

      <h2>Optional server components</h2>
      <p>
        The optional <a href={href({ to: "/docs/server-components" })}>server-components pipeline</a> supports
        React, Preact, Vue, Svelte and Solid. Declare closed input/public-props schemas and authorization
        in <code>*.component.server.ts(x)</code>, register owner instances and export a named
        <code>componentPipeline</code> configuration. React uses native RSC/Flight; Vue, Svelte,
        Preact and Nifra's Solid adapter use schema-checked server-rendered ranges and
        explicitly registered native islands, not a Flight-equivalent protocol. Solid 2 has a
        separate experimental server-component frames protocol that Nifra does not currently target.
        Refresh repeats owner GET admission;
        HTML/data/refresh are private/no-store. Writes use server functions or actions. Bind the
        router and await auth-scope invalidation on identity, tenant or permission changes.
      </p>
      <h2>The build-output contract</h2>
      <p>
        The programmatic <code>buildClient()</code> API emits a content-hashed directory plus a{" "}
        <code>manifest.json</code> you can hand to <code>createWebApp</code> (<code>entry</code>,{" "}
        <code>routes</code> for per-route preload, <code>css</code> + <code>routeStyles</code> for{" "}
        <code>&lt;link&gt;</code> injection, <code>copyChunks</code> when the app has copy tables).
      </p>
      <CodeBlock code={BUILD_OUTPUT} />

      <h2>Public env in the client bundle</h2>
      <p>
        <code>process.env</code> is compiled away in the browser bundle, so a bare read can't crash
        hydration and an unprefixed (secret) var resolves to <code>undefined</code> - it never reaches
        the client. To expose a value, give it the <code>PUBLIC_</code> prefix (the Vite / Next
        convention) in the build environment and it's baked in by value. The prefix is overridable via{" "}
        <code>buildClient</code>'s <code>publicEnvPrefix</code> (<code>""</code> disables it).
      </p>
      <CodeBlock code={PUBLIC_ENV} />

      <h2>Static emit (prerender)</h2>
      <p>
        Opt a static route into SSG with <code>export const prerender = true</code> in its{" "}
        <code>.backend.ts</code> (or a dynamic route with <code>export const getStaticPaths</code>),
        then call <code>prerenderRoutes</code> -{" "}
        a <strong>public</strong> export of <code>@nifrajs/web/build</code>. It drives the app's own{" "}
        <code>fetch</code> to write <code>index.html</code> + <code>_data.json</code> per route;{" "}
        <code>cloudflarePagesRoutes</code> emits the <code>_routes.json</code> for a hybrid CDN +
        worker deploy. No need to boot a server and curl it.
      </p>
      <CodeBlock code={STATIC_EMIT} />

      <h2>Publish a reusable router (library code vs app code)</h2>
      <p>
        The fluent <code>server().get(...).post(...)</code> builder is <strong>app code</strong>: each
        call both infers the handler's context from the path <em>and</em> returns a{" "}
        <code>Server</code> whose type has one more route intersected in (<code>AddRoute</code> /{" "}
        <code>RouteInfoFor</code>). That accreting registry type lives happily inside your own program,
        but it does <strong>not</strong> cleanly survive TypeScript's <code>.d.ts</code> declaration
        emit - for a router you <strong>publish</strong> as a package, the compiler has to serialize
        the whole inferred chain into your <code>.d.ts</code> and chokes (a <code>TS2883</code>-class
        error: the inferred type is too large to name), which forces ugly casts on the boundary. So a
        distributable router is written <strong>contract-first</strong> instead.
      </p>
      <p>
        The recipe: declare the API as a plain <code>defineContract({"{…}"})</code> object and{" "}
        <strong>export it</strong> (it is the consumer's typed-client source), then ship a factory that
        returns <code>implement(contract, handlers)</code>. The consumer mounts the router with one{" "}
        <code>.merge(...)</code> and derives its client straight from the exported contract value -{" "}
        <code>client(contract, url)</code>, no <code>typeof app</code> import crossing the package
        boundary. Pass a preamble as the third arg -{" "}
        <code>implement(contract, handlers, server().use(auth))</code> - to bake a middleware /{" "}
        <code>derive</code> chain into the router's routes (captured at registration).
      </p>
      <CodeBlock code={REUSABLE_ROUTER} />
      <p>
        Why this survives <code>.d.ts</code> emit where the fluent chain doesn't: the contract is a{" "}
        <strong>plain declared object type</strong> (<code>ContractShape</code>), fixed up front - there
        is no grow-the-registry-per-call inference to serialize, so its declaration is small and
        stable. The consumer still gets full end-to-end types both ways -{" "}
        <code>.merge()</code> threads the router's routes into the host app's registry, and{" "}
        <code>client(contract, url)</code> types every call from the same exported object.
      </p>

      <p>
        See <a href={href({ to: "/docs/rendering" })}>SSG &amp; ISR</a> for prerendering, <a href={href({ to: "/docs/dev" })}>Dev &amp; HMR</a> for the
        two dev loops and the <code>--port</code> flag, and <a href={href({ to: "/docs/data" })}>Loaders &amp; actions</a> for the
        data layer in depth.
      </p>
    </div>
  )
}
