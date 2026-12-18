import { isSameOriginPath, type ResponseResult, status as statusResult } from "@nifrajs/core/server"
import type { BoundaryRegistration, BoundaryStates } from "../boundary.ts"
import {
  type CspPolicy,
  cspCandidateNonce,
  cspDocumentNonce,
  cspHeaderValue,
  prepareCspPolicy,
  prepareCspScripts,
} from "../csp.ts"
import { type CssLoadingMode, DEFAULT_CSS_LOADING, normalizeCssLoading } from "../css-contract.ts"
import { DEFERRED_ERROR_CODE, DEFERRED_RUNTIME, prepareDeferred } from "../deferred.ts"
import { isInertHref } from "../href.ts"
import {
  ISR_REVALIDATE_HEADER,
  ISR_REVALIDATE_TAGS_HEADER,
  OWNER_NONCE_USED_HEADER,
  serializeISRTags,
} from "../isr.ts"
import type {
  Loader as LayoutLoader,
  Meta,
  MetaInput,
  RouteModule,
  UnsafeScriptDescriptor,
} from "../manifest.ts"
import type { Href } from "../navigation.ts"
import type {
  DocumentParts,
  MatchChain,
  PageLocale,
  PageLocales,
  RenderAdapter,
  RenderProps,
  RenderStreamOptions,
} from "../render-seam.ts"
import {
  ACTION_GLOBAL,
  BOUNDARY_GLOBAL,
  COPY_CHUNKS_GLOBAL,
  COPY_REALM,
  DATA_GLOBAL,
  HANDOVER_ID,
  LAYOUT_DATA_GLOBAL,
  LIVE_GLOBAL,
  LOCALES_GLOBAL,
  ROOT_ATTRIBUTE,
  ROUTE_GLOBAL,
  SWAP_HEADER,
} from "../render-seam.ts"
import { PRERENDERED_GLOBAL } from "../router.ts"
import { trustedHeadAttributes } from "./head-attributes.ts"
import { constantScriptBodies, isStaticMeta } from "./head-merge.ts"
import { reportDeferredRejection } from "./request-abort.ts"
import { measureRoutePhase, type RouteTiming } from "./route-timing.ts"
import { PRE_HYDRATION_GUARD } from "./runtime-contract.ts"
import { EXECUTABLE_SCRIPT_TYPES, INERT_SCRIPT_TYPES } from "./script-types.ts"
import type { HeadersLike } from "./status-page.ts"

const TEXT_ENCODER = new TextEncoder()
const CLOSE_ROOT_BYTES = TEXT_ENCODER.encode("</div>")

type MaybePromise<T> = T | Promise<T>

// XSS-safe `<script>` JSON escaping in a SINGLE pass: `<`/`>` would break out of the
// script element; U+2028/U+2029 are valid JSON but historically break JS string literals. Built via
// fromCharCode so no raw separator chars live in this source. One regex + one output string replaces
// the prior four sequential `replaceAll` full-string passes.
const LINE_SEP = String.fromCharCode(0x2028)
const PARA_SEP = String.fromCharCode(0x2029)
const SCRIPT_ESCAPE = new RegExp(`[<>${LINE_SEP}${PARA_SEP}]`, "g")
const SCRIPT_ESCAPE_MAP: Readonly<Record<string, string>> = {
  "<": "\\u003c",
  ">": "\\u003e",
  [LINE_SEP]: "\\u2028",
  [PARA_SEP]: "\\u2029",
}
// Pages (the chain's last entry) whose string render suspended, with how many more requests go
// straight to the stream instead of rendering the whole tree twice. The count runs out so a page
// that suspended only once (a cold `lazy`) gets its buffered render back.
const SUSPENDING_PAGES = new WeakMap<object, number>()
const SUSPENDED_STREAMS = 32
const isWeakKey = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function"
const NODE_RESPONSE_BODY = Symbol.for("nifra.response.body")
const RESPONSE_RESULT = Symbol.for("nifra.response.result")

/**
 * A control-flow value that renders as plain data - what `redirect()` returns, and what core's
 * `status(...)` returns. Recognized here rather than imported: core keeps its own predicate internal,
 * and the registry symbol is the contract between them (two copies of core must still agree).
 */
export const isResponseResult = (value: unknown): value is ResponseResult =>
  typeof value === "object" &&
  value !== null &&
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  (value as { readonly [RESPONSE_RESULT]?: unknown })[RESPONSE_RESULT] === true &&
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  typeof (value as { readonly toResponse?: unknown }).toResponse === "function"

/** A returned/thrown value that ends the request as-is: either shape of control-flow signal. */
export const isControlFlow = (value: unknown): value is Response | ResponseResult =>
  value instanceof Response || isResponseResult(value)

export interface RenderedPage {
  readonly [RESPONSE_RESULT]: true
  toResponse(): Response
  toNodeBody?(): {
    readonly status: number
    readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
    readonly body: string | Uint8Array
  }
}

export interface RenderPageOptions {
  /** Initial response timing, when an inspector is attached. */
  readonly timing?: RouteTiming

  readonly serverComponents?: import("../server-components/types.ts").ComponentState
  readonly adapter: RenderAdapter
  /** The layout chain to render - outermost layout → page (opaque; the adapter renders it). */
  readonly chain: readonly unknown[]
  /** The loader output for this request. */
  readonly data: unknown
  /** An action's data return (POST only) - surfaced to the page as `actionData` + serialized
   * for the client so post-POST hydration matches. Omit on GETs. */
  readonly actionData?: unknown
  /**
   * A live runtime's seed for this page (`createWebApp({ live })` sets it): handed to the client
   * entry, which exchanges it for a grant instead of loading the page again.
   */
  readonly live?: unknown
  /**
   * URL of the built client entry (loaded as a module script).
   *
   * Optional ONLY on a `hydrate: false` page, where there is no client takeover to feed and this value
   * reaches no output at all. The union below is what enforces that: omitting it on a hydrating page
   * stays a compile error rather than rendering `src=""`.
   */
  readonly clientEntry?: string
  /** Chunk URLs for the **matched** route (its layout chain + own chunk) to `modulepreload` in the
   * shell - so the route code downloads in parallel with the entry instead of after it
   * (`buildClient`'s per-route map). Empty/omitted ⇒ only the entry is preloaded (unchanged). */
  readonly preload?: readonly string[]
  /** Stylesheet URLs for the **matched** route (its layout chain + own CSS, from `buildClient`'s
   * `BuildManifest.css`) - injected as `<link rel="stylesheet">` in `<head>` so styles arrive with the
   * first paint (no FOUC). Rendered even on non-hydrated pages. Empty/omitted ⇒ none (unchanged). */
  readonly styles?: readonly string[]
  /**
   * Activation policy for these framework-owned stylesheet links (default `"blocking"`). In
   * `"deferred"` mode, hydrating pages fetch with `media="print"` and the generated client promotes
   * them to `media="all"` after load/error/timeout. Non-hydrated pages remain blocking so JS-off pages
   * and terminal documents are styled.
   */
  readonly cssLoading?: CssLoadingMode
  /** SSG: the prerendered-path set, serialized to `window.__NIFRA_PRERENDERED__` so the client fetches
   * a static `_data.json` on soft-nav into a prerendered route. Empty/omitted ⇒ not injected. */
  readonly prerenderedPaths?: readonly string[]
  /** SSG: the URL of a JSON array of the prerendered paths, handed over in place of
   * {@link prerenderedPaths} so a large set is fetched once instead of riding in every page. */
  readonly prerenderedListUrl?: string
  /** Locale key -> copy chunk URL (`buildClient`'s `BuildManifest.copyChunks`), handed over to the
   * client; the chunks this page reads its copy from are preloaded. Omit ⇒ none. */
  readonly copyChunks?: Readonly<Record<string, string>>
  /** The page's locale from the app's locale routing: `<html lang dir>` default to it unless `head`
   * sets `lang`, the response carries `Content-Language`, and the adapter reads it as
   * `RenderProps.locale`. Omit ⇒ none of these. */
  readonly locale?: PageLocale
  /** The served locales, handed to the client so it names each page's locale on navigation. */
  readonly locales?: PageLocales
  /** ISR: route freshness in seconds, emitted as the `x-nifra-isr-revalidate` header for a `withISR`
   * wrapper to read. Omit ⇒ no header (the wrapper's default TTL applies). */
  readonly revalidate?: number
  /** ISR invalidation tags emitted as a bounded `x-nifra-isr-tags` header. */
  readonly revalidateTags?: readonly string[]
  /** Matched route id; written to `window.__NIFRA_ROUTE__` so the client hydrates this chain. */
  readonly routeId?: string
  /** The matched route's decoded path params - surfaced to the page as `params` (via {@link RenderProps})
   * so an adapter's `useParams` is SSR-correct. Omit ⇒ `{}` (a route with no dynamic segments, or an
   * error/404 render). */
  readonly params?: Readonly<Record<string, string>>
  /** The request's `pathname + search` - surfaced as `path` (via {@link RenderProps}) so an adapter's
   * `useLocation`/`useSearchParams` render the right URL server-side and hydrate without drift. Omit ⇒
   * `""`. */
  readonly path?: string
  /** The route's validated search (`searchOf(mod.searchSchema, url.search)`, the same value handed to
   * the loader as `ctx.search`), surfaced as `search` (via {@link RenderProps}) so an adapter's
   * `useSearch` is SSR-correct. Omit ⇒ `{}` (a render with no search context). */
  readonly search?: Record<string, unknown>
  /** Per-layout loader data, forwarded to the adapter as `RenderProps.layoutData`. Aligned with the
   * chain's layout prefix; omitted when no layout in the chain has a loader. */
  readonly layoutData?: readonly unknown[]
  /** Dynamic-boundary states, forwarded to the adapter and serialized for hydration when present. */
  readonly boundaries?: BoundaryStates
  /** The chain's ids and `handle` exports, forwarded as `RenderProps.matchChain` for `useMatches`. */
  readonly matchChain?: MatchChain
  /** HTTP status for the response (default 200; e.g. 404 for a not-found page). */
  readonly status?: number
  /**
   * The slot an `x-nifra-swap` request names. When the adapter renders slots and nothing is
   * deferred, the response is that slot's HTML alone; otherwise the whole document.
   */
  readonly swapSlot?: string
  /** Chain indices the adapter renders inside the slot wrappers of a kept page (`keepAlive`), so the
   * browser can keep the page this document shows without remounting it. */
  readonly slots?: readonly number[]
  /** Extra response headers - e.g. the `cache-control` a terminal status page wants. `content-type`
   * is ignored (the document is always HTML) and the ISR freshness header is applied after these,
   * so neither can be overridden from here. */
  readonly headers?: HeadersLike
  /** Document title (fallback when `head.title` is unset). */
  readonly title?: string
  /** Resolved route head - `title` overrides `title` above; `meta`/`link` render as managed
   * (`data-nifra`) tags the client updates on navigation.
   *
   * **Head contract (the layout chain contributes).** `createWebApp` resolves this via
   * `mergeHeads` (`head-merge.ts`): a route's head is its **layout chain's** `meta`/`head` exports merged with the
   * page's. A `_layout.tsx` may `export const meta` (or `export function meta(args)`) - its tags land
   * on every page below it (the home for `hreflang`, `preconnect`, a section-default `<title>`). The
   * merge is **nearest-wins for scalars** (the page's `title` overrides an inner layout's, which
   * overrides an outer one; an undefined page title keeps the layout's) and **concatenated for the
   * `meta`/`link` arrays** (outermost layout first, page last). `<meta>`/`<link>` attributes pass a
   * shared tag-specific allowlist (including inert `data-*` metadata) and values are escaped. */
  readonly head?: Meta
  /** Id of the container wrapping the app markup (default `"root"`). A non-default id also gets
   * {@link ROOT_ATTRIBUTE}, which is how the generated client entry finds the container to hydrate -
   * the entry is built once and cannot know what a given render chose. */
  readonly rootId?: string
  /** When `false`, emit a complete but **non-hydrated** document - no client entry script, data
   * globals, or modulepreloads. Used for server-rendered `_error` pages: a terminal state that needs no
   * client takeover, and it sidesteps an SSR/hydrate mismatch (the server rendered the boundary, not
   * the page the client manifest maps this route id to). Default `true`. */
  readonly hydrate?: boolean
  /** Island client bundles (`@nifrajs/web/islands`) to load as `<script type="module">` in the document
   * tail - emitted **regardless of `hydrate`**, so a static (`hydrate: false`) page can still mount
   * no-framework islands. URLs are attribute-escaped. Empty/omitted ⇒ none (unchanged output). */
  readonly islandScripts?: readonly string[]
  /** CSP nonce applied to every framework-owned executable script in this document. Nonce-bearing
   * documents are marked `private, no-store` so a request-specific nonce is never replayed. */
  readonly nonce?: string
  /** The request's abort signal. A deferred value that rejects because it aborted is the client
   * leaving, not a failure, so the server log skips it. Omit ⇒ every rejection is logged. */
  readonly signal?: AbortSignal
  /** Where a rejected deferred value is logged: the app's error log. Omit ⇒ the console. */
  readonly logError?: ((error: unknown) => void) | undefined
  /**
   * A hash-based Content-Security-Policy from `createCspPolicy`. The document then carries `nonce`
   * only when it needs one (it defers a value, or a head tag names the nonce); otherwise it renders
   * nonce-free and cacheable. The policy's header is set on the response either way.
   */
  readonly csp?: CspPolicy
  /**
   * Advanced: a per-route slot the renderer fills with the request-invariant document pieces (shell
   * prefix/suffix, tail statics) on the first render and reuses afterwards, skipping their re-assembly.
   *
   * Only pass a cache when every shell-shaping input is IDENTICAL across the requests sharing it:
   * same `head` content (a static meta chain - never a `meta(data)` function), `locale`, `title`, `styles`,
   * `cssLoading`, `preload`, `islandScripts`, `clientEntry`, `rootId`, `hydrate`, and `prerenderedPaths`.
   * Per-request
   * values (`data`, `params`, `search`, `actionData`, `layoutData`, deferred state) are always assembled
   * fresh and safe. A per-request `nonce` disables the cache automatically. `createWebApp` wires this
   * per route, gated on the route + layout metas being static.
   */
  readonly assemblyCache?: RenderAssemblyCache
}

/** The mutable per-route slot {@link RenderPageOptions.assemblyCache} fills. Opaque - create as `{}`. */
export interface RenderAssemblyCache {
  /** Shell up to (not including) the deferred-runtime insertion point. */
  shellPre?: string
  /** Shell from after the deferred-runtime insertion point through `<body>`. */
  shellPost?: string
  /** The open `#root` container. */
  rootOpen?: string
  /** Tail opener: the handover script open tag + the data member's key. */
  tailPre?: string
  /** Tail from after the per-request handover members (the route id, prerendered paths, the handover
   * close) through `</html>`. */
  tailPost?: string
}

/**
 * `renderPage` input. A hydrating page (the default) must supply `clientEntry`, because the document
 * loads it as a module script; a `hydrate: false` page may omit it, because nothing in the emitted
 * document references it. Expressed as a union so the compiler enforces the pairing rather than the
 * renderer discovering an empty `src` at runtime.
 */
export type RenderPageInput = RenderPageOptions &
  ({ readonly hydrate?: true; readonly clientEntry: string } | { readonly hydrate: false })

/**
 * Server: render a full HTML document for a page - the adapter's hydration head + the SSR
 * markup (**streamed**) + the serialized loader data + the client module - as a `Response`.
 * The shell (`<head>` + the open container) flushes first, the adapter's app stream follows,
 * then the tail (data globals + client entry). Pure Web Standards, so it returns straight from
 * a nifra route handler and streams on any fetch runtime (Bun/Node/Deno/Workers).
 */
export function renderPage(options: RenderPageInput): MaybePromise<Response> {
  const page = renderPageResult(options)
  return page instanceof Promise ? page.then((p) => p.toResponse()) : page.toResponse()
}

// Every option of an adapter call, for a render with slot wrappers (only a keep-alive app's).
const streamOptions = (
  nonce: string | undefined,
  parts: DocumentParts | undefined,
  slots: readonly number[],
): RenderStreamOptions => {
  const options: { -readonly [K in keyof RenderStreamOptions]: RenderStreamOptions[K] } = { slots }
  if (nonce !== undefined) options.nonce = nonce
  if (parts !== undefined) options.parts = parts
  return options
}

export function renderPageResult(options: RenderPageInput): MaybePromise<RenderedPage> {
  const { csp } = options
  if (csp !== undefined) {
    // The policy hashes the adapter's constant scripts once; only the first document waits for it.
    const ready = prepareCspPolicy(csp, options.adapter)
    if (ready !== undefined) return ready.then(() => renderPageResult(options))
    const scriptsReady = prepareCspScripts(csp, constantScriptBodies(options.head))
    if (scriptsReady !== undefined) return scriptsReady.then(() => renderPageResult(options))
  }
  const {
    adapter,
    chain,
    data,
    actionData,
    clientEntry,
    preload = [],
    styles = [],
    cssLoading: requestedCssLoading,
    prerenderedPaths = [],
    prerenderedListUrl,
    copyChunks,
    locale,
    revalidate,
    revalidateTags = [],
    routeId,
    status = 200,
    title = "nifra",
    head,
    rootId = "root",
    hydrate = true,
    islandScripts = [],
    nonce: requestedNonce,
    boundaries,
    headers: extraHeaders,
  } = options
  const cssLoading = normalizeCssLoading(requestedCssLoading ?? DEFAULT_CSS_LOADING)
  if (requestedNonce !== undefined && requestedNonce.trim() === "") {
    throw new TypeError("[nifra/web] renderPage nonce must be non-empty when provided")
  }
  // A route's `lang` wins with its own `dir`; otherwise the page's registered locale names both.
  const lang = head?.lang ?? locale?.lang ?? "en"
  const dir = head?.dir ?? (head?.lang === undefined ? locale?.dir : undefined)
  // Split deferred values: the component sees markers (id + promise) to `<Await>`; the serialized
  // data carries `{__nifra_deferred: id}` placeholders (promises don't serialize). `actionData` may
  // also `defer()` - split it too, continuing the id space so a single registry settles both. The
  // inline registry runtime is emitted only when something defers, so non-deferred output is unchanged.
  const timing = options.timing
  const preparationStarted = timing === undefined ? 0 : performance.now()
  const serialize =
    timing === undefined
      ? serializeData
      : (value: unknown) => measureRoutePhase(timing, "serialization", () => serializeData(value))
  const { forComponent, forClient, deferred } = prepareDeferred(data)
  // Each layout's data is split in turn, each continuing the id space, so a `defer()` in a layout
  // settles through the SAME registry as the page's rather than colliding on ids.
  const layoutSplits: Array<ReturnType<typeof prepareDeferred>> = []
  if (options.layoutData !== undefined) {
    let offset = deferred.length
    for (const entry of options.layoutData) {
      const split = prepareDeferred(entry, offset)
      offset += split.deferred.length
      layoutSplits.push(split)
    }
  }
  const layoutDeferred =
    options.layoutData === undefined ? [] : layoutSplits.flatMap((split) => split.deferred)
  const actionSplit =
    actionData === undefined
      ? undefined
      : prepareDeferred(actionData, deferred.length + layoutDeferred.length)
  const boundarySplit =
    boundaries === undefined
      ? undefined
      : prepareDeferred(
          boundaries,
          deferred.length + layoutDeferred.length + (actionSplit?.deferred.length ?? 0),
        )
  // On the common page-only path (no layout loader, no action) reuse `deferred` directly instead of
  // allocating a fresh spread array every request.
  const allDeferred =
    layoutDeferred.length === 0 && actionSplit === undefined && boundarySplit === undefined
      ? deferred
      : [
          ...deferred,
          ...layoutDeferred,
          ...(actionSplit ? actionSplit.deferred : []),
          ...(boundarySplit ? boundarySplit.deferred : []),
        ]
  if (timing !== undefined) timing("serialization", performance.now() - preparationStarted)
  // Under a CSP policy a document carries a nonce only when it has a script specific to this request:
  // each settled deferred value streams one, and an executable head tag names the nonce. Every other
  // document is nonce-free - its inline scripts are the constant ones the policy lists by hash - so its
  // CSP header is the same on every request and it stays cacheable.
  const nonce =
    csp === undefined
      ? requestedNonce
      : cspDocumentNonce(
          csp,
          adapter,
          hydrate,
          allDeferred.length > 0 || headNamesNonce(head),
          requestedNonce,
        )
  const nonceAttr = nonce === undefined ? "" : ` nonce="${escapeAttr(nonce)}"`
  // Omitted entirely when no layout has a loader - a page-only app emits exactly what it did before.
  const layoutTail =
    !hydrate || options.layoutData === undefined
      ? ""
      : `,"${LAYOUT_DATA_GLOBAL}":${serialize(layoutSplits.map((split) => split.forClient))}`

  // Only emit the action global when an action actually ran, so plain GET output is unchanged.
  const action =
    !hydrate || actionSplit === undefined
      ? ""
      : `,"${ACTION_GLOBAL}":${serialize(actionSplit.forClient)}`
  const boundaryTail =
    !hydrate || boundarySplit === undefined
      ? ""
      : `,"${BOUNDARY_GLOBAL}":${serialize(boundarySplit.forClient)}`
  const componentTail =
    !hydrate || options.serverComponents === undefined
      ? ""
      : `,"__NIFRA_COMPONENTS__":${serialize(options.serverComponents)}`
  const liveTail =
    !hydrate || options.live === undefined ? "" : `,"${LIVE_GLOBAL}":${serialize(options.live)}`
  const deferredRuntime =
    allDeferred.length > 0 ? `<script${nonceAttr}>${DEFERRED_RUNTIME}</script>` : ""
  // The regex only injects the CSP nonce into the (constant) hydration head; with no nonce it's a
  // no-op that still scans the whole script every request. Skip it on the common no-nonce path.
  // The request-invariant document pieces. With a caller-supplied per-route cache (and no per-request
  // nonce, which would bake into them) they're built once and reused; the per-request seams - the
  // deferred runtime in the shell, the action/layout-data globals and the serialized loader data in
  // the tail - are always assembled fresh. Byte-identical to building the whole document inline.
  const slot: RenderAssemblyCache =
    nonce === undefined && options.assemblyCache !== undefined ? options.assemblyCache : {}
  if (slot.shellPre === undefined) {
    // An empty entry is not "no client": `<script type="module" src="">` resolves to the page URL, so
    // the browser would load the document itself as a module. Checked here, where the shell is built,
    // so a cached route pays it once.
    if (hydrate && (clientEntry === undefined || clientEntry.trim() === "")) {
      throw new TypeError(
        "[nifra/web] a hydrating page needs a non-empty clientEntry (the built client entry URL); pass hydrate: false for a page with no client",
      )
    }
    // Matched-route chunk preloads, concatenated directly. De-duped against the entry, which is
    // preloaded separately below.
    let preloadLinks = ""
    if (hydrate) {
      for (const url of preload) {
        if (url !== clientEntry)
          preloadLinks += `<link rel="modulepreload" href="${escapeAttr(url)}">`
      }
    }
    // The matched route's stylesheets - `<link rel="stylesheet">` in `<head>` so CSS arrives with the
    // first paint (no FOUC). Deferred mode is deliberately opt-in and only applies to hydrating pages:
    // a JS-off page must retain a normal stylesheet link, and a terminal/static page has no generated
    // client to promote `media="print"` to `media="all"`.
    let styleLinks = ""
    const deferStyles = hydrate && cssLoading === "deferred"
    const styleUrls = [...new Set(styles)]
    for (const url of styleUrls) {
      const href = escapeAttr(url)
      if (!deferStyles) {
        styleLinks += `<link rel="stylesheet" href="${href}">`
        continue
      }
      // `media="print"` starts the fetch without making the CSS render-blocking. The marker is scoped
      // to framework-owned links so the generated client never rewrites an author's head link. The
      // noscript copy preserves progressive enhancement when JavaScript is disabled.
      styleLinks +=
        `<link rel="stylesheet" href="${href}" media="print" data-nifra-css="deferred">` +
        `<noscript><link rel="stylesheet" href="${href}"></noscript>`
    }
    // Island bundles are referenced only by a `<script type="module">` at the END of `<body>`, so the
    // browser doesn't discover them until the whole page is parsed. `modulepreload` them in `<head>`
    // so the fetch starts immediately, in parallel with parsing - regardless of `hydrate`.
    let islandPreloads = ""
    for (const src of islandScripts)
      islandPreloads += `<link rel="modulepreload" href="${escapeAttr(src)}">`
    // Runs in the first-paint→hydration window to swallow a JS-only form's broken native submit. Only
    // on a hydrating page (a static/_error page has no client handlers, so no footgun).
    const hydrationGuard = hydrate ? `<script${nonceAttr}>${PRE_HYDRATION_GUARD}</script>` : ""
    // `<html>` attributes. `lang` defaults to `"en"`; `dir` is omitted entirely when unset, which IS
    // HTML's `ltr` default. Both attribute-escaped. `client.ts`'s `applyHead` mirrors this exact
    // defaulting on soft-nav, so a hard load and a client navigation produce the same `<html>`.
    const htmlAttrs = ` lang="${escapeAttr(lang)}"${dir === undefined ? "" : ` dir="${escapeAttr(dir)}"`}`
    // Marks the container for the client entry when the id is not the one the entry falls back to.
    const rootMarker = rootId === "root" ? "" : ` ${ROOT_ATTRIBUTE}`
    // A non-hydrated page omits the adapter's hydration bootstrap entirely (Solid's `_$HY` registry
    // script, etc.) - there is no client takeover to feed, so it's dead bytes on a static document.
    // The nonce rewrite only runs when a nonce is set; with none it was a whole-string no-op scan.
    const rawHydrationHead = hydrate ? adapter.hydrationHead(nonce) : ""
    const hydrationHead =
      nonce === undefined
        ? rawHydrationHead
        : rawHydrationHead.replace(/<script(?![^>]*\bnonce=)(?=[\s>])/g, `<script${nonceAttr}`)
    // Shell up to the deferred-runtime seam: on a hydrating page that seam sits after the entry +
    // route-chunk preloads; a non-hydrating page has no runtime insertion at all.
    const entryPreloads = hydrate
      ? `<link rel="modulepreload" href="${escapeAttr(clientEntry ?? "")}">${preloadLinks}`
      : ""
    slot.shellPre = `<!doctype html><html${htmlAttrs}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${hydrationGuard}<title>${escapeHtml(head?.title ?? title)}</title>${headTags(head, nonce)}${styleLinks}${entryPreloads}`
    slot.shellPost = `${islandPreloads}${hydrationHead}</head><body>`
    slot.rootOpen = `<div id="${escapeAttr(rootId)}"${rootMarker}>`
    // Island bundles load regardless of `hydrate` - a static page (hydrate:false) ships no framework
    // client but can still mount no-framework islands (`@nifrajs/web/islands`).
    let islandTags = ""
    for (const src of islandScripts)
      islandTags += `<script type="module" src="${escapeAttr(src)}"${nonceAttr}></script>`
    if (hydrate) {
      // Each handover entry after the data is `,"<global>":<json>`; the data opens the object, so it always
      // has a first member and every other entry is a plain suffix. Built here, with the cached tail they
      // end up in, so a cached route does not serialize them again.
      const route = routeId === undefined ? "" : `,"${ROUTE_GLOBAL}":${serialize(routeId)}`
      // The SSG prerendered-path set (when an app declares it) - the client reads it to fetch a static
      // `_data.json` on soft-nav into a prerendered route instead of hitting the worker. Empty ⇒ omitted.
      const prerendered =
        prerenderedListUrl !== undefined
          ? `,"${PRERENDERED_GLOBAL}":${serialize(prerenderedListUrl)}`
          : prerenderedPaths.length === 0
            ? ""
            : `,"${PRERENDERED_GLOBAL}":${serialize(prerenderedPaths)}`
      const copyHandover =
        copyChunks === undefined ? "" : `,"${COPY_CHUNKS_GLOBAL}":${serialize(copyChunks)}`
      const localesHandover =
        options.locales === undefined ? "" : `,"${LOCALES_GLOBAL}":${serialize(options.locales)}`
      // Inert JSON, never executed: the page state needs no nonce and no hash under any CSP.
      slot.tailPre = `<script type="application/json" id="${HANDOVER_ID}">{"${DATA_GLOBAL}":`
      slot.tailPost = `${route}${prerendered}${copyHandover}${localesHandover}}</script><script type="module" src="${escapeAttr(clientEntry ?? "")}"${nonceAttr}></script>${islandTags}</body></html>`
    } else {
      slot.tailPre = ""
      slot.tailPost = `${islandTags}</body></html>`
    }
  }
  // The deferred runtime rides only on a hydrating page (a static page has no client takeover), and
  // only when something actually deferred - matching the pre-cache emission exactly.
  const runtimeSeam = hydrate && allDeferred.length > 0 ? deferredRuntime : ""
  // Per request, so outside the cached shell: one route serves every locale.
  const copyPreloads =
    hydrate && copyChunks !== undefined
      ? copyPreloadLinks(copyChunks, options.path ?? "", lang)
      : ""
  const shellHtml = `${slot.shellPre}${copyPreloads}${runtimeSeam}${slot.shellPost}${slot.rootOpen}`
  const parts: DocumentParts | undefined =
    adapter.documentParts === true ? { head: "", body: "" } : undefined
  const shellOf = (): string =>
    parts === undefined || (parts.head === "" && parts.body === "")
      ? shellHtml
      : `${slot.shellPre}${copyPreloads}${runtimeSeam}${parts.head}${slot.shellPost}${parts.body}${slot.rootOpen}`
  // Closes the hydration container; deferred resolve scripts go AFTER it (outside `#root`) so they
  // aren't part of the adapter's hydrated tree (an inline script inside it breaks hydration).
  const closeRootHtml = "</div>"
  // Tail - the page-state handover + the client module. Module scripts defer (run after parse), so
  // the handover + every streamed deferred resolution are in the document before the entry hydrates.
  const tailHtml = hydrate
    ? `${slot.tailPre}${serialize(forClient)}${action}${layoutTail}${boundaryTail}${componentTail}${liveTail}${slot.tailPost}`
    : // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
      (slot.tailPost as string)
  const headers: Record<string, string> = { "content-type": "text/html; charset=utf-8" }
  if (locale !== undefined) headers["content-language"] = lang
  // Caller-supplied headers (a terminal status page's `cache-control`, say). Applied before the
  // framework's own below, so `content-type` and the ISR channel stay authoritative - a caller must
  // not be able to mislabel the document or forge the freshness header by passing them here.
  if (extraHeaders !== undefined) {
    if (extraHeaders instanceof Headers) {
      for (const [name, value] of extraHeaders) {
        if (name !== "content-type") headers[name] = value
      }
    } else {
      for (const [name, value] of new Headers(extraHeaders)) {
        if (name !== "content-type") headers[name] = value
      }
    }
  }
  if (adapter.renderSlot !== undefined)
    headers.vary = headers.vary === undefined ? SWAP_HEADER : `${headers.vary}, ${SWAP_HEADER}`
  // ISR: advertise the route's freshness so a `withISR` wrapper can set this page's cache TTL. A
  // dedicated header (not the action-revalidation `x-nifra-revalidate`) so the TTL channel never aliases
  // the client's path-list channel.
  if (revalidate !== undefined) headers[ISR_REVALIDATE_HEADER] = String(revalidate)
  const serializedTags = serializeISRTags(revalidateTags)
  if (serializedTags !== undefined) headers[ISR_REVALIDATE_TAGS_HEADER] = serializedTags
  // A per-render nonce must not be replayed from a browser, CDN, or ISR cache. The internal marker
  // lets the owner-cache guard distinguish nonce documents from hash-only CSP documents.
  const markNonceUsed = (): void => {
    headers["cache-control"] = "private, no-store"
    headers[OWNER_NONCE_USED_HEADER] = "1"
  }
  if (nonce !== undefined) markNonceUsed()
  if (csp !== undefined) {
    const policy = cspHeaderValue(csp, adapter, nonce, constantScriptBodies(head))
    if (policy !== undefined) headers["content-security-policy"] = policy
  }
  // Each optional prop is assigned only when supplied (exactOptionalPropertyTypes): a conditional
  // spread per field cost every document request a copy.
  const renderProps: { -readonly [K in keyof RenderProps]: RenderProps[K] } = {
    data: forComponent,
    actionData: actionSplit?.forComponent,
  }
  if (options.serverComponents !== undefined)
    renderProps.serverComponents = options.serverComponents
  // `params`/`path` thread the matched route + URL to the adapter's `useParams`/`useLocation` so they
  // render SSR-correct; an adapter with no router bindings simply never reads them. `search` is the
  // validated query the adapter's `useSearch` reads (a non-router render never has it).
  if (options.params !== undefined) renderProps.params = options.params
  if (options.path !== undefined) renderProps.path = options.path
  if (options.search !== undefined) renderProps.search = options.search
  if (options.layoutData !== undefined)
    renderProps.layoutData = layoutSplits.map((split) => split.forComponent)
  if (boundarySplit !== undefined)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to BoundaryStates per upstream guard/contract
    renderProps.boundaries = boundarySplit.forComponent as BoundaryStates
  if (options.matchChain !== undefined) renderProps.matchChain = options.matchChain
  if (locale !== undefined) renderProps.locale = locale

  const swapSlot = options.swapSlot
  const slots = options.slots
  if (swapSlot !== undefined && allDeferred.length === 0 && adapter.renderSlot !== undefined) {
    const slotPage = (slotHtml: string | undefined): MaybePromise<RenderedPage> => {
      if (slotHtml !== undefined)
        return new BufferedRenderedPage(slotHtml, status, swapHeaders(headers, swapSlot))
      const { swapSlot: _swapSlot, ...documentOptions } = options
      return renderPageResult(documentOptions)
    }
    const renderSlot = adapter.renderSlot
    const out =
      timing === undefined
        ? renderSlot.call(adapter, chain, renderProps, swapSlot)
        : measureRoutePhase(timing, "render", () =>
            renderSlot.call(adapter, chain, renderProps, swapSlot),
          )
    return out instanceof Promise ? out.then(slotPage) : slotPage(out)
  }

  // Fast path: nothing `defer()`s and the adapter can render synchronously to a string → buffer the
  // whole document in one pass. Progressive streaming only benefits pages with deferred boundaries
  // (those take the streaming path below); for a plain page the streaming pipeline + the framework's
  // streaming renderer are pure overhead vs a single sync render + concat. A buffered string body also
  // gets an automatic Content-Length. A render throw surfaces here exactly as the streaming path's
  // shell-readiness `await` does, so the `_error` boundary still maps it to a status.
  const renderStream = (streamNonce: string | undefined): Promise<RenderedPage> =>
    renderStreamedPage(
      adapter,
      chain,
      renderProps,
      shellOf,
      parts,
      closeRootHtml,
      allDeferred,
      tailHtml,
      status,
      headers,
      streamNonce,
      streamNonce === nonce ? nonceAttr : ` nonce="${escapeAttr(streamNonce ?? "")}"`,
      options.signal,
      options.slots,
      options.logError,
    ).then((response) => new ResponseRenderedPage(response))
  const streamed =
    timing === undefined
      ? renderStream
      : (streamNonce: string | undefined) =>
          measureRoutePhase(timing, "render", () => renderStream(streamNonce))
  const last = chain[chain.length - 1]
  const leaf = isWeakKey(last) ? last : undefined
  const renderToString = adapter.renderToString
  if (allDeferred.length === 0 && renderToString !== undefined) {
    // Under a CSP a render can still write a script for this request alone (Solid's serialized
    // error boundary, React's streamed Suspense reveal): it is handed a nonce, which the document
    // keeps only when the render used it, so every other document stays nonce-free and cacheable.
    const renderNonce =
      nonce ?? (csp === undefined ? undefined : cspCandidateNonce(csp, requestedNonce))
    const adoptNonce = (): void => {
      if (renderNonce === nonce || csp === undefined || renderNonce === undefined) return
      markNonceUsed()
      const policy = cspHeaderValue(csp, adapter, renderNonce, constantScriptBodies(head))
      if (policy !== undefined) headers["content-security-policy"] = policy
    }
    // A page whose string render suspended before goes straight to the stream: the string pass
    // would render the whole tree only to be thrown away again.
    const skips = leaf === undefined ? undefined : SUSPENDING_PAGES.get(leaf)
    if (leaf !== undefined && skips !== undefined) {
      if (skips > 1) SUSPENDING_PAGES.set(leaf, skips - 1)
      else SUSPENDING_PAGES.delete(leaf)
      adoptNonce()
      return streamed(renderNonce)
    }
    const renderString = () =>
      slots !== undefined
        ? renderToString.call(adapter, chain, renderProps, streamOptions(renderNonce, parts, slots))
        : parts !== undefined
          ? renderToString.call(
              adapter,
              chain,
              renderProps,
              renderNonce === undefined ? { parts } : { nonce: renderNonce, parts },
            )
          : renderNonce === undefined
            ? renderToString.call(adapter, chain, renderProps)
            : renderToString.call(adapter, chain, renderProps, { nonce: renderNonce })
    const out =
      timing === undefined ? renderString() : measureRoutePhase(timing, "render", renderString)
    const page = (bodyHtml: string | undefined): MaybePromise<RenderedPage> => {
      if (bodyHtml === undefined) {
        // The render suspended on something only the streaming renderer waits for (React's `use`
        // in a `<Suspense>`): stream the page, so the boundary resolves on the server.
        if (leaf !== undefined) SUSPENDING_PAGES.set(leaf, SUSPENDED_STREAMS)
        if (parts !== undefined) {
          parts.head = ""
          parts.body = ""
        }
        adoptNonce()
        return streamed(renderNonce)
      }
      if (renderNonce !== undefined && bodyHtml.includes(`nonce="${renderNonce}"`)) adoptNonce()
      return new BufferedRenderedPage(
        shellOf() + bodyHtml + closeRootHtml + tailHtml,
        status,
        headers,
      )
    }
    return out instanceof Promise ? out.then(page) : page(out)
  }

  return streamed(nonce)
}

async function renderStreamedPage(
  adapter: RenderAdapter,
  chain: readonly unknown[],
  renderProps: RenderProps,
  shellOf: () => string,
  parts: DocumentParts | undefined,
  closeRootHtml: string,
  allDeferred: ReadonlyArray<{ readonly id: number; readonly promise: Promise<unknown> }>,
  tailHtml: string,
  status: number,
  headers: Record<string, string>,
  nonce: string | undefined,
  nonceAttr: string,
  signal: AbortSignal | undefined,
  slots: readonly number[] | undefined,
  logError: ((error: unknown) => void) | undefined,
): Promise<Response> {
  // Streaming path - required for `defer()` (progressive `<Await>` resolution) and used by any adapter
  // that doesn't implement `renderToString`. Awaiting `renderToStream` resolves on shell-readiness
  // (React: on-shell-ready; Solid: synchronously), so a shell-render throw surfaces before any byte is
  // sent. A *mid*-stream failure errors the body instead.
  const enc = TEXT_ENCODER
  const closeRoot =
    closeRootHtml === "</div>" ? CLOSE_ROOT_BYTES.slice() : enc.encode(closeRootHtml)
  const tail = enc.encode(tailHtml)
  const appStream =
    slots !== undefined
      ? await adapter.renderToStream(chain, renderProps, streamOptions(nonce, parts, slots))
      : parts !== undefined
        ? await adapter.renderToStream(
            chain,
            renderProps,
            nonce === undefined ? { parts } : { nonce, parts },
          )
        : nonce === undefined
          ? await adapter.renderToStream(chain, renderProps)
          : await adapter.renderToStream(chain, renderProps, { nonce })
  // After the render: an adapter fills its document parts before handing back the stream.
  const shell = enc.encode(shellOf())
  const body = streamDocument(
    shell,
    appStream,
    closeRoot,
    allDeferred,
    tail,
    enc,
    nonceAttr,
    signal,
    logError,
  )
  return new Response(body, { status, headers })
}

// A swap response shares its URL with the document, so like a data response it is never stored: a
// cache keyed on the URL alone would serve one slot in place of the page. A slot joins a page that
// already runs under its own policy, so the CSP header belongs to the document alone.
const DOCUMENT_ONLY_HEADERS = new Set([
  ISR_REVALIDATE_HEADER,
  ISR_REVALIDATE_TAGS_HEADER,
  "content-security-policy",
])

function swapHeaders(
  document: Readonly<Record<string, string>>,
  slot: string,
): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(document))
    if (!DOCUMENT_ONLY_HEADERS.has(name)) headers[name] = value
  headers["cache-control"] = "private, no-store"
  headers[SWAP_HEADER] = slot
  return headers
}

class BufferedRenderedPage implements RenderedPage {
  readonly [RESPONSE_RESULT] = true
  private readonly body: string
  private readonly status: number
  private readonly headers: Readonly<Record<string, string>>

  constructor(body: string, status: number, headers: Readonly<Record<string, string>>) {
    this.body = body
    this.status = status
    this.headers = headers
  }

  toResponse(): Response {
    return htmlResponse(this.body, { status: this.status, headers: this.headers })
  }

  toNodeBody(): {
    readonly status: number
    readonly headers: Readonly<Record<string, string | readonly string[]>>
    readonly body: string
  } {
    return { status: this.status, headers: this.headers, body: this.body }
  }
}

class ResponseRenderedPage implements RenderedPage {
  readonly [RESPONSE_RESULT] = true
  private readonly response: Response

  constructor(response: Response) {
    this.response = response
  }

  toResponse(): Response {
    return this.response
  }
}

function htmlResponse(body: string, init: ResponseInit): Response {
  const response = new Response(body, init)
  // @nifrajs/node can write buffered HTML straight to ServerResponse with `end(body)`, avoiding a Web
  // Response stream drain on Node. Non-enumerable + Symbol.for keeps this invisible to Web runtimes and
  // cross-package without adding a runtime dependency from @nifrajs/node to @nifrajs/web.
  Object.defineProperty(response, NODE_RESPONSE_BODY, { value: body })
  return response
}

/**
 * Assemble the document stream: `shell` → the app `stream` (forwarded chunk-by-chunk, so a streaming
 * renderer's progressive flushing is preserved) → `closeRoot` → one `__nifraResolve`/`__nifraReject`
 * script per deferred value (emitted once its promise settles - by now the app stream has awaited
 * the same Suspense boundaries - and placed OUTSIDE `#root`) → `tail`. A mid-stream app error errors
 * the result (the body breaks) rather than silently truncating a 200.
 *
 * The app stream is read one chunk per pull, so a client that stops reading stops the renderer
 * too: a stalled connection holds a chunk, not the whole rendered body.
 */
function streamDocument(
  shell: Uint8Array,
  stream: ReadableStream<Uint8Array>,
  closeRoot: Uint8Array,
  deferred: ReadonlyArray<{ readonly id: number; readonly promise: Promise<unknown> }>,
  tail: Uint8Array,
  enc: TextEncoder,
  nonceAttr: string,
  signal: AbortSignal | undefined,
  logError: ((error: unknown) => void) | undefined,
): ReadableStream<Uint8Array> {
  const reader = stream.getReader()
  // A client that goes away cancels the body: the renderer stops, and nothing more is written.
  let cancelled = false
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    reader.releaseLock()
  }
  // Observe rejections immediately, but encode and enqueue one settled script per pull.
  const scripts: Array<string | undefined> = []
  let nextScript = 0
  let remaining = deferred.length
  let wake: (() => void) | undefined
  const settled = (html: string | undefined): void => {
    remaining--
    if (!cancelled && html !== undefined) scripts.push(html)
    wake?.()
    wake = undefined
  }
  for (const d of deferred) {
    d.promise
      .then((value) => {
        if (cancelled) return undefined
        // Keep the JSON escape and parse boundary for script content and prototype keys.
        return `<script${nonceAttr}>window.__nifraResolve(${d.id},JSON.parse(${jsStringLiteral(serializeData(value))}))</script>` // nosemgrep: javascript.lang.security.audit.unknown-value-with-script-tag.unknown-value-with-script-tag
      })
      .then(settled, (err: unknown) => {
        reportDeferredRejection(signal, err, logError)
        settled(
          `<script${nonceAttr}>window.__nifraReject(${d.id},${serializeData(DEFERRED_ERROR_CODE)})</script>`,
        )
      })
  }
  return new ReadableStream({
    start(controller) {
      controller.enqueue(shell)
    },
    async pull(controller) {
      try {
        if (!released) {
          const { done, value } = await reader.read()
          if (cancelled) return
          if (!done) {
            controller.enqueue(value)
            return
          }
          release()
          controller.enqueue(closeRoot)
          return
        }
        if (nextScript === scripts.length && remaining > 0) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
        }
        if (cancelled) return
        const html = scripts[nextScript]
        if (html !== undefined) {
          scripts[nextScript++] = undefined
          controller.enqueue(enc.encode(html))
          return
        }
        controller.enqueue(tail)
        controller.close()
      } catch (err) {
        release()
        if (!cancelled) controller.error(err)
      }
    },
    cancel(reason) {
      cancelled = true
      scripts.length = 0
      wake?.()
      wake = undefined
      // Once the renderer is drained the reader is released, and there is nothing left to stop.
      return released ? undefined : reader.cancel(reason)
    },
  })
}

/** Options for {@link redirect}. */
export interface RedirectOptions {
  /** HTTP status (default 303 See Other; pass 307/308 to preserve the method). */
  readonly status?: number
  /** Allow an off-origin / absolute destination. Off by default: only a same-origin path (a single
   * leading `/`) is permitted, so an action can't be turned into an open redirect by passing
   * attacker-controlled input straight through. Set `true` for a deliberate external redirect. */
  readonly external?: boolean
  /** Extra response headers. A redirect is no longer a `Response`, so there is no `.headers` to
   * mutate after the fact - name them here. Cookies queued with `ctx.set.cookie()` still ride it. */
  readonly headers?: Readonly<Record<string, string>>
  /**
   * Where to go when `location` is the inert `Href` that `href()` or `rawHref()` returned for a value
   * it refused (a bad param from data, already reported). Without it `redirect` throws, since there
   * is nowhere to send the visitor; a Post/Redirect/Get action that has already written passes one
   * so a bad value costs the destination, not a 500 after the write.
   */
  readonly fallback?: Href
}

/** A same-origin destination is an absolute path: one leading `/`, but NOT `//` (protocol-relative →
 * another origin), and nothing a URL parser resolves off-origin. Everything else (absolute URL with
 * a scheme, `//host`, `javascript:`, a bare relative `foo`) requires `external: true`. The predicate
 * lives in the kernel - see `isSameOriginPath` - so this gate and the auth guards' `redirectTo`
 * cannot drift apart. */

/**
 * Build a redirect - return it from a route `action` for the Post/Redirect/Get pattern (POST
 * mutates, 303 sends the browser to a fresh GET, so a reload doesn't re-submit). Defaults to 303
 * (See Other); pass `{ status: 307 }` or `{ status: 308 }` to preserve the method.
 *
 * **Secure by default:** `location` is an `Href` - built by `href()` for a route of the app or by
 * `rawHref()` for a same-origin path built elsewhere - and must be a same-origin path (begins with `/`,
 * not `//`); a plain string is a compile error. An off-origin/absolute destination is a string and
 * throws unless you pass `{ external: true }` - this closes the open-redirect footgun of
 * `return redirect(formData.get("next"))` on the no-JS (native-form) path, which serves the action's
 * control-flow value verbatim.
 *
 * Returns a plain render, not a `Response`. A redirect is a status line and one header - the most
 * body-less response there is - and building a `Response` for it costs the whole Web object plus, on
 * Node, a stream drained back out. As data it renders on the same lane a handler's return takes.
 * `redirect(...)` is still returned or thrown from exactly the same places; only `.status` /
 * `.headers` are gone from the value, replaced by `options.headers` and the request's `c.set`.
 *
 * A `location` that is the inert `Href` `href()` returns for a value it refused has nowhere to go, so
 * it throws, unless `options.fallback` names another `Href` to send the visitor to. An action that
 * has already written passes one, so a bad value costs the destination and not a 500 after the write.
 *
 * @param options redirect status, extra headers, whether an off-origin destination is intentional, and
 * the `fallback` for a refused location.
 */
export function redirect(
  location: Href,
  options?: RedirectOptions & { readonly external?: false },
): ResponseResult
export function redirect(
  location: string,
  options: RedirectOptions & { readonly external: true },
): ResponseResult
export function redirect(location: string, options: RedirectOptions = {}): ResponseResult {
  let target = location
  if (isInertHref(location)) {
    const fallback = options.fallback
    if (fallback === undefined || isInertHref(fallback)) {
      throw new Error(
        `[nifra/web] redirect(): the location is not a usable link, since href() or rawHref() refused its value (reported earlier), so there is nowhere to send the visitor. Pass { fallback: href({ to: "/" }) } to send them somewhere else.`,
      )
    }
    target = fallback
  }
  if (options.external !== true && !isSameOriginPath(target)) {
    throw new Error(
      `[nifra/web] redirect(${JSON.stringify(target)}) is not a same-origin path. Use a path beginning with "/" (not "//", no backslash or control character), or redirect(location, { external: true }) for a deliberate off-origin redirect. This guards against open redirects from unvalidated input.`,
    )
  }
  // Reject CR/LF in the Location explicitly - defense-in-depth (response splitting / header
  // injection). Spec-correct runtimes' Headers setter throws on CR/LF, but `external: true` lets
  // unvalidated input reach this sink, so we don't rely on the runtime. Same posture as
  // serializeCookie / the SSE frame formatter, which strip CRLF at their sinks.
  if (/[\r\n]/.test(target)) {
    throw new Error(
      `[nifra/web] redirect location contains a CR/LF character - refusing to emit a header-injecting redirect.`,
    )
  }
  return statusResult(options.status ?? 303, undefined, {
    headers:
      options.headers === undefined
        ? { location: target }
        : { ...options.headers, location: target },
  })
}

/**
 * The signatures a **duplicate module instance** produces during SSR, across engines.
 *
 * Two copies of React (or of `@nifrajs/core`) at the SAME version still fail, because module identity
 * is path-based: hooks read a dispatcher off the copy that rendered, and the component imported the
 * other one. The error that surfaces names a React internal, so it reads as a React bug and the actual
 * cause - two directories - is a long inference away. Naming the cause at the point of failure is the
 * difference between that and a five-second read.
 */
const DUPLICATE_INSTANCE_SIGNATURES: readonly RegExp[] = [
  /resolveDispatcher\(\)/,
  /Invalid hook call/,
  /Cannot read propert(?:y|ies) of null \(reading '(?:use[A-Z]\w*)'\)/,
  /null is not an object \(evaluating '.*\.use[A-Z]\w*'\)/,
]

/**
 * Append the likely cause to an SSR error that carries a duplicate-instance signature.
 *
 * Deliberately does NOT claim the resolved paths: `@nifrajs/web` is framework-agnostic and does not
 * depend on React, so it cannot resolve the copies without guessing. It names the condition and the
 * command that reports the paths, which is the actionable part. Returns the error untouched when the
 * signature does not match, so an ordinary render error reads exactly as before.
 */
export function withDuplicateInstanceHint(err: unknown): unknown {
  if (!(err instanceof Error)) return err
  if (!DUPLICATE_INSTANCE_SIGNATURES.some((rx) => rx.test(err.message))) return err
  const augmented = new Error(
    `${err.message}\n\n[nifra/web] This signature usually means TWO COPIES of an identity-sensitive package (react, react-dom, or @nifrajs/core) are installed at different paths. Module identity is path-based, so matching versions do NOT fix it - the copies must resolve to the same directory. Run \`nifra check\` to list the paths.`,
    { cause: err },
  )
  augmented.name = err.name
  // `stack` is optional under exactOptionalPropertyTypes; assigning `undefined` would replace a real
  // stack with nothing on engines that always populate it.
  if (err.stack !== undefined) augmented.stack = err.stack
  return augmented
}

/** A loaded layout module. `loader`/`gate` are the layout-loader surface; `meta` predates it. */
export type LoadedLayoutModules = ReadonlyArray<{
  default: unknown
  meta?: MetaInput
  loader?: LayoutLoader
  action?: unknown
  gate?: boolean
  // Read only when it is a function - see `ShouldRevalidate` in manifest.ts.
  shouldRevalidate?: unknown
  // Reported by `useMatches` - see `RouteModule.handle`.
  handle?: unknown
  // A layout may declare its own `searchSchema`; the route's effective search merges the layout chain's
  // schemas with the page's (page-wins). Present on the raw module already - typed here so it is readable.
  searchSchema?: RouteModule["searchSchema"]
  boundaries?: readonly BoundaryRegistration[]
}>

/**
 * Narrow the route's params to the ones a layout owns.
 *
 * A layout wraps a URL prefix, so anything deeper belongs to a route beneath it. Handing it the full
 * set would let a layout read a param it does not own - which reads fine until the layout is reused
 * under a route that has no such param and the value silently becomes `undefined`.
 */
export function scopeParams(
  params: Record<string, string>,
  owned: readonly string[] | undefined,
): Record<string, string> {
  if (owned === undefined) return params // hand-built manifest with no scope info: unchanged behaviour
  if (owned.length === 0) return EMPTY_LAYOUT_PARAMS
  const scoped: Record<string, string> = {}
  for (const name of owned) {
    const value = params[name]
    if (value !== undefined) scoped[name] = value
  }
  return scoped
}

const EMPTY_LAYOUT_PARAMS: Record<string, string> = Object.freeze({})

export const EMPTY_RETAIN: ReadonlySet<number> = new Set<number>()

/**
 * Marks an error as coming from a LAYOUT loader, carrying that layout's id.
 *
 * The boundary that catches it must be at or above the failing layout's own segment. The route's
 * innermost `_error` may live BELOW the layout that failed, and rendering there would wrap the
 * boundary in a layout whose data never arrived - so the page would render inside a component that
 * threw. A registry symbol, matching the other cross-module brands here.
 */
const LAYOUT_ERROR_ID = Symbol.for("nifra.web.layout-error-id")

export const tagLayoutError = (err: unknown, layoutId: string): unknown => {
  if (typeof err === "object" && err !== null && !(LAYOUT_ERROR_ID in err)) {
    Object.defineProperty(err, LAYOUT_ERROR_ID, { value: layoutId, enumerable: false })
  }
  return err
}

export const layoutErrorId = (err: unknown): string | undefined =>
  typeof err === "object" && err !== null
    ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
      ((err as Record<symbol, unknown>)[LAYOUT_ERROR_ID] as string | undefined)
    : undefined

/** Reason phrases for the plain-text fallback, used only when the app authored no `_<status>` and no
 * `_404` page. Deliberately not exhaustive - anything unlisted falls back to "Error", which is more
 * useful than shipping a table of every RFC status for a body almost nobody will see. */
export const STATUS_TEXT: Readonly<Record<number, string>> = {
  400: "Bad Request",
  401: "Unauthorized",
  402: "Payment Required",
  403: "Forbidden",
  404: "Not Found",
  410: "Gone",
  451: "Unavailable For Legal Reasons",
  500: "Internal Server Error",
}

/** The wrapper `revalidate()` returns: the action's `data` plus the paths it changed. A plain tagged
 * shape (not a class) so `@nifrajs/client`'s `ActionData` can unwrap it structurally without importing
 * from `@nifrajs/web`. `createWebApp` strips the wrapper - the client receives `data` as the body and
 * the paths via the `X-Nifra-Revalidate` header. */
export interface RevalidateResult<T> {
  readonly __nifraRevalidate: readonly string[]
  readonly data: T
  /** What else the write made stale: cache tags and live keys. */
  readonly __nifraInvalidate?: {
    readonly tags: readonly string[]
    readonly keys: readonly string[]
  }
}

/** `value` is what {@link revalidate} returned. */
export function isRevalidateResult(value: unknown): value is RevalidateResult<unknown> {
  return typeof value === "object" && value !== null && "__nifraRevalidate" in value
}

/** Cache tags and live keys an action's write made stale, beside its paths. */
export interface RevalidateOptions {
  /** Cache tags: data caches, the page store and the CDN drop entries carrying them; live pages watching a tag as a key reload. */
  readonly tags?: readonly string[]
  /** Live keys (`ctx.live`): every open page watching one reloads it. */
  readonly keys?: readonly string[]
}

const INVALIDATION_NAME = /^[A-Za-z][A-Za-z0-9._:/-]{0,127}$/
const MAX_INVALIDATION_NAMES = 64

function invalidationNames(names: readonly string[] | undefined, kind: string): readonly string[] {
  if (names === undefined) return []
  if (!Array.isArray(names) || names.length > MAX_INVALIDATION_NAMES) {
    throw new TypeError(`[nifra/web] revalidate() takes at most ${MAX_INVALIDATION_NAMES} ${kind}`)
  }
  for (const name of names) {
    if (typeof name !== "string" || !INVALIDATION_NAME.test(name)) {
      throw new TypeError(
        `[nifra/web] revalidate() ${kind} are a letter followed by up to 127 of A-Z a-z 0-9 . _ : / -`,
      )
    }
  }
  return [...new Set(names)]
}

/**
 * Return this from an action to declare which routes the mutation changed (alongside the action's
 * `data`). `createWebApp` sets the `X-Nifra-Revalidate` response header; after the submit the client
 * marks those cached routes stale - refetching the active one and any mounted fetcher showing them -
 * so a mutation can refresh views beyond the one that was submitted. `data` is still surfaced to the
 * component as `actionData` (the wrapper is transparent to `ActionData<typeof action>`).
 */
export function revalidate<T>(
  paths: readonly string[],
  data: T,
  options?: RevalidateOptions,
): RevalidateResult<T> {
  if (options === undefined) return { __nifraRevalidate: paths, data }
  const tags = invalidationNames(options.tags, "tags")
  const keys = invalidationNames(options.keys, "keys")
  return { __nifraRevalidate: paths, data, __nifraInvalidate: { tags, keys } }
}

/**
 * Serialize loader data for embedding inside an inline `<script>`. `JSON.stringify` alone
 * is NOT safe there: a string containing `</script>` or `<!--` would break out of the
 * script element (an XSS vector). Escape `<`/`>` to `\uXXXX`, plus the U+2028/U+2029
 * separators. The result is JSON text: read it with `JSON.parse` (or from a
 * `type="application/json"` script), never as a JavaScript object literal, where a `"__proto__"`
 * key sets the object's prototype instead of becoming a property.
 */
export function serializeData(data: unknown): string {
  const serialized = JSON.stringify(data ?? null)
  // Most loader payloads contain no script-sensitive characters. Guard with chained `indexOf`
  // rather than a regex `.test`: each probe is a native memchr-style scan, measured ~7x faster than
  // the regex scan on V8 for a multi-KB payload (and the engine rejects the two >0xFF separator
  // probes in O(1) when the string is internally one-byte, which serialized JSON almost always is).
  // The same four characters are probed as the SCRIPT_ESCAPE class, so any payload the regex would
  // escape still takes the escape path - this is only a cheaper detector, never a security
  // relaxation.
  const needsEscape =
    serialized.indexOf("<") !== -1 ||
    serialized.indexOf(">") !== -1 ||
    serialized.indexOf(LINE_SEP) !== -1 ||
    serialized.indexOf(PARA_SEP) !== -1
  return needsEscape
    ? serialized.replace(SCRIPT_ESCAPE, (ch) => SCRIPT_ESCAPE_MAP[ch] ?? ch)
    : serialized
}

/** Single-quoted JS string literal for script-safe JSON text, which has no raw line terminators. */
function jsStringLiteral(json: string): string {
  const escaped =
    json.indexOf("\\") === -1 && json.indexOf("'") === -1
      ? json
      : json.replaceAll("\\", "\\\\").replaceAll("'", "\\'")
  return `'${escaped}'`
}

function escapeHtml(value: string): string {
  if (value.indexOf("&") === -1 && value.indexOf("<") === -1 && value.indexOf(">") === -1) {
    return value
  }
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
}

/**
 * Escape a `<script>` element's text content so it cannot break out of the element. Per the HTML spec,
 * a script's text may contain any character EXCEPT the sequences that the parser treats as element
 * boundaries: `</` (which would begin the end tag - `</script>` is the obvious XSS vector, but ANY `</`
 * starts script-data-end-tag parsing), and the comment/CDATA edges `<!--` / `]]>`. We escape the `<`
 * (and the `>` of `]]>`) to its JS unicode escape: inside a JS/JSON string literal `<` is the
 * identical character, so a JSON-LD payload is byte-equivalent after parsing - but the raw `<`/`>` the
 * HTML tokenizer scans for is gone. This is the JSON-LD-in-HTML rule (content is JSON, never raw HTML),
 * mirroring {@link serializeData}'s posture for the data-global script. Idempotent on already-safe text.
 */
function escapeScriptContent(content: string): string {
  // Order matters: rewrite `]]>` first (its `>` becomes the literal `\u003e`), then every `<`
  // (covers `</` and `<!--` in one pass). `<` becomes the literal `\u003c`. A bare `>` elsewhere
  // is harmless in script data, so only the `]]>` close is escaped.
  return content.replaceAll("]]>", "]]\\u003e").replaceAll("<", "\\u003c")
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
}

/** Serialize attributes that passed the shared SSR/client head trust policy. */
function tagAttrs(tag: "meta" | "link", attrs: Readonly<object>): string | null {
  const trusted = trustedHeadAttributes(tag, attrs)
  if (trusted === null) return null
  let out = ""
  for (const [name, value] of trusted) {
    if (out !== "") out += " "
    out += value === true ? name : `${name}="${escapeAttr(value)}"`
  }
  return out
}

// Memoize the serialized head-tag string by the resolved `Meta` object's identity. A STATIC route
// `meta` is returned by-reference from resolveMeta, so the same object recurs every request → cache
// hit, and the invariant string is serialized once per route, not per request. Function results are
// never cached, even when a function deliberately reuses one mutable object across requests. WeakMap
// so a route module that's GC'd takes its entry with it.
const headTagsCache = new WeakMap<Meta, string>()

// An executable script runs as written, so it is checked rather than escaped: `\u003c` is valid only
// inside a JS string, and escaping turned `if (a < b)` into a syntax error. What the HTML tokenizer
// reads as the element's end, or as the start of an escaped section, is refused instead.
const SCRIPT_BREAKOUT = /<\/script|<!--/i

function assertExecutableScriptContent(content: string): void {
  if (SCRIPT_BREAKOUT.test(content)) {
    throw new TypeError(
      '[nifra/web] an executable inline script cannot contain "</script" or "<!--"; write "<\\/script" or split the string',
    )
  }
}

function assertExecutableScriptType(type: string): void {
  if (!EXECUTABLE_SCRIPT_TYPES.has(type)) {
    throw new TypeError(
      `[nifra/web] executable inline scripts accept ${[...EXECUTABLE_SCRIPT_TYPES].map((t) => JSON.stringify(t)).join(" or ")}; received ${JSON.stringify(type)}`,
    )
  }
}

/** Render a route's `meta`/`link`/`script` as managed (`data-nifra`) head tags. Title is set
 * separately. XSS-safe by construction: every attribute flows through the shared tag-specific trust
 * policy then value escaping, and each `script[].content` through `escapeScriptContent`
 * (breakout-escaped) - so loader-derived strings (LLM-authored `og:*`, user content) can't inject markup
 * or close the tag early. String concatenation (no intermediate `.map()` arrays + spread) - parity with
 * the already concat-based preloadLinks/styleLinks/islandPreloads loops; byte-identical output. Result
 * is memoized only for objects observed as static meta exports (serialized once per route). */
/** Whether a document head names the CSP nonce: an executable script or a `<link nonce>`. */
const headNamesNonce = (head: Meta | undefined): boolean =>
  (head?.unsafeScript?.length ?? 0) > 0 || (head?.link?.some((l) => l.nonce !== undefined) ?? false)

function headTags(head: Meta | undefined, documentNonce?: string): string {
  if (head === undefined) return ""
  // Executable head metadata carries a caller-chosen nonce, so never cache it by object identity. A
  // static route object may otherwise retain one request's nonce and replay it on another document.
  const cacheable = isStaticMeta(head) && (head.unsafeScript?.length ?? 0) === 0
  if (cacheable) {
    const cached = headTagsCache.get(head)
    if (cached !== undefined) return cached
  }
  let out = ""
  if (head.meta !== undefined)
    for (const m of head.meta) {
      const attrs = tagAttrs("meta", m)
      if (attrs !== null) out += `<meta${attrs === "" ? "" : ` ${attrs}`} data-nifra>`
    }
  if (head.link !== undefined)
    for (const l of head.link) {
      const attrs = tagAttrs("link", l)
      if (attrs !== null) out += `<link${attrs === "" ? "" : ` ${attrs}`} data-nifra>`
    }
  // `<script>` slot - JSON-LD + other inert head scripts. `type` is attribute-escaped; `content` is
  // breakout-escaped (`escapeScriptContent`) so a `</script>` (or `<!--`/`]]>`) payload can't close the
  // element early. Managed (`data-nifra`) so a soft-nav's `applyHead` cleanly replaces it.
  if (head.script !== undefined)
    for (const s of head.script) {
      const type = s.type ?? "application/ld+json"
      if (!INERT_SCRIPT_TYPES.has(type)) {
        throw new TypeError(
          `[nifra/web] head.script only accepts inert JSON script types; received ${JSON.stringify(type)}. Use unsafeInlineScript() with a CSP nonce for executable code.`,
        )
      }
      out += `<script type="${type}" data-nifra>${escapeScriptContent(s.content)}</script>`
    }
  // No nonce attribute: a nonce would make the document per-request, which is what this slot avoids.
  // The CSP policy authorizes the body by hash, or the app's own header does.
  if (head.constantScript !== undefined) {
    // A layout and a page that declare the same body run it once, as the first declaration's type.
    const written = new Set<string>()
    for (const s of head.constantScript) {
      const type = s.type ?? "text/javascript"
      assertExecutableScriptType(type)
      assertExecutableScriptContent(s.content)
      if (written.has(s.content)) continue
      written.add(s.content)
      out += `<script type="${type}" data-nifra>${s.content}</script>`
    }
  }
  if (head.unsafeScript !== undefined)
    for (const s of head.unsafeScript) {
      if (s.unsafe !== true || s.nonce.trim() === "") {
        throw new TypeError("[nifra/web] executable inline scripts require a non-empty CSP nonce")
      }
      // `type` is validated, not escaped, for the same reason as the inert slot above: an unknown
      // value here is a bug, and escaping one would emit a nonsense script type rather than say so.
      // It was interpolated raw while the `nonce` beside it was escaped, so a descriptor built by hand
      // - `unsafeScript` is a public field, the helper is only a convenience - could close the
      // attribute and inject markup. Measured: `type: '"><img src=x onerror=alert(1)>'` reached the
      // document. An injection in the slot whose whole purpose is to make script emission trustworthy.
      assertExecutableScriptType(s.type)
      if (documentNonce !== undefined && s.nonce !== documentNonce) {
        throw new TypeError(
          "[nifra/web] executable head scripts must use the same CSP nonce as the document",
        )
      }
      assertExecutableScriptContent(s.content)
      out += `<script type="${s.type}" nonce="${escapeAttr(s.nonce)}" data-nifra>${s.content}</script>`
    }
  if (cacheable) headTagsCache.set(head, out)
  return out
}

/**
 * Deliberately unsafe escape hatch for executable inline code. The required nonce keeps the result
 * compatible with a strict CSP and makes the security-sensitive choice visible at the call site.
 */
export function unsafeInlineScript(
  content: string,
  options: { readonly nonce: string; readonly type?: "module" | "text/javascript" },
): UnsafeScriptDescriptor {
  if (options.nonce.trim() === "") {
    throw new TypeError("[nifra/web] unsafeInlineScript requires a non-empty CSP nonce")
  }
  const type = options.type ?? "module"
  // Checked here as well as at emit: the type union is compile-time only, and this helper is the one
  // place a caller is told what it may pass. Failing at the call site names the argument; failing at
  // render names a document.
  assertExecutableScriptType(type)
  assertExecutableScriptContent(content)
  return {
    unsafe: true,
    type,
    nonce: options.nonce,
    content,
  }
}

/** The copy chunks a page loads first, as `@nifrajs/i18n/copy` picks them in the browser, so they
 * download beside the route's code instead of after it. */
function copyPreloadLinks(
  chunks: Readonly<Record<string, string>>,
  path: string,
  lang: string,
): string {
  const realm: unknown = Reflect.get(globalThis, Symbol.for(COPY_REALM))
  if (typeof realm !== "object" || realm === null) return ""
  const pageLocales: unknown = Reflect.get(realm, "pageLocales")
  if (typeof pageLocales !== "function") return ""
  const locales: unknown = Reflect.apply(pageLocales, realm, [path, lang])
  if (!Array.isArray(locales)) return ""
  let links = ""
  for (const locale of locales) {
    const url =
      typeof locale === "string" && Object.hasOwn(chunks, locale) ? chunks[locale] : undefined
    if (url !== undefined) links += `<link rel="modulepreload" href="${escapeAttr(url)}">`
  }
  return links
}
