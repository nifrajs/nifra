/**
 * Build-time SSG driver. Prerendering is framework-agnostic by construction: a nifra SSR page is
 * "just `app.fetch(GET)` returning a streamed `Response`", so prerendering = drive that same handler
 * at build with a synthetic request, drain the body to bytes, and write the HTML to disk. No adapter
 * (React/Solid/Vue/Preact/Svelte) is touched - this sits entirely above the render seam.
 *
 * Handles **static** routes (opt in via `export const prerender = true`) and **dynamic** `:param`
 * routes (enumerate concrete params via `export const getStaticPaths`). Catch-all/wildcard (`*`)
 * routes are not supported.
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { decodePathSegment, fillRoutePath } from "@nifrajs/core/pattern"
import { fetchPrerenderExchange, prerenderCompanionApps } from "./internal/prerender-capture.ts"
import { prerenderedDocumentHeaders } from "./internal/prerendered-pages.ts"
import { assertNoSecrets, buildEnvironment, type SecretExemption } from "./internal/secret-scan.ts"
import type { RouteEntry } from "./manifest.ts"
import { DATA_HEADER, PRERENDERED_GLOBAL, PRERENDERED_LIST_PATH } from "./router.ts"

/** Minimal app surface the driver needs - just a fetch handler (a built `createWebApp`). */
export interface PrerenderApp {
  fetch(req: Request): Response | Promise<Response>
}

export interface PrerenderOptions {
  /** The built web app (a `createWebApp` result). A synthetic `GET <origin><pattern>` is issued per
   * prerenderable route; its drained response body is written to disk. */
  readonly app: PrerenderApp
  /** The route manifest's `routes`. Only **static** routes whose module exports `prerender === true`
   * are emitted; everything else is recorded in {@link PrerenderResult.skipped} with a reason. */
  readonly routes: readonly RouteEntry[]
  /** Static routes to prerender for this run whether or not their module exports `prerender`, by path
   * (`"/"`, `"/about"`). A path that is not a static route of {@link routes} throws, so a typo cannot
   * build a site without the page it was meant to hold. */
  readonly include?: readonly string[] | undefined
  /** Absolute output directory. `<pattern>/index.html` is written under it (`/` → `index.html`). */
  readonly outDir: string
  /** Origin for the synthetic request URL. Default `http://localhost`. Only the path is meaningful;
   * loaders see this as `request.url`, so set it if a loader builds absolute URLs from the origin. */
  readonly origin?: string
  /** The secret scan every page and `_data.json` passes before it is written: what looks like a
   * credential, or the value of a non-public build environment variable, fails the prerender. */
  readonly secrets?: {
    /** Default: the build environment (`Bun.env`, else `process.env`). */
    readonly env?: Readonly<Record<string, string | undefined>>
    /** Default `"PUBLIC_"`. */
    readonly publicEnvPrefix?: string
    readonly exemptions?: readonly SecretExemption[]
  }
}

export interface PrerenderEntry {
  /** The route pattern that was prerendered (e.g. `/`, `/about`). */
  readonly path: string
  /** The written file, relative to `outDir` (e.g. `index.html`, `about/index.html`). */
  readonly file: string
  /** Byte length of the written HTML. */
  readonly bytes: number
  /** The loader-data file written alongside (`<path>/_data.json`) so a client soft-nav INTO this
   * route skips the worker. Absent when the data-mode response is NDJSON (a deferred loader). */
  readonly dataFile?: string
  /** The document headers a self-hosted server sends with this file (its `content-language` and CSP).
   * Absent when the render was specific to its request - it set a cookie, was private or no-store, or
   * varied on a request header - so a server keeps rendering this path on demand. */
  readonly serveHeaders?: Readonly<Record<string, string>>
}

export interface PrerenderResult {
  readonly prerendered: readonly PrerenderEntry[]
  readonly skipped: readonly { readonly path: string; readonly reason: string }[]
  /** Per dynamic route pattern, its `getStaticPaths` `fallback` (`"ssr"` default) - so the deploy
   * layer knows whether unlisted paths should hit the worker (`"ssr"`) or 404 (`"404"`). */
  readonly fallbacks: Readonly<Record<string, "ssr" | "404">>
}

/** Strip trailing `/` runs by index scan - an unanchored-start `/\/+$/` replace backtracks
 * quadratically on a long slash run, and route patterns are input here. */
function trimTrailingSlashes(path: string): string {
  let end = path.length
  while (end > 0 && path.charCodeAt(end - 1) === 47 /* '/' */) end--
  return path.slice(0, end)
}

/**
 * One request-path segment as the file name a static host looks up, which is the segment decoded, or
 * `undefined` when no file name maps back to it: malformed percent-encoding, `.` or `..`, or a decoded
 * `/`, `\` or NUL.
 */
function fileSegment(segment: string): string | undefined {
  const decoded = decodePathSegment(segment)
  if (decoded === undefined) return undefined
  if (decoded === "." || decoded === ".." || /[/\\\0]/.test(decoded)) return undefined
  return decoded
}

/**
 * Map a route path to its output file: `/` → `index.html`, `/a/b` → `a/b/index.html`. Segments are
 * written decoded (`/caf%C3%A9` → `café/index.html`) because a static host decodes the request path
 * before it looks for a file; a segment with no such file name stays as written.
 */
export function htmlFileFor(pattern: string): string {
  const trimmed = trimTrailingSlashes(pattern.replace(/^\/+/, ""))
  if (trimmed === "") return "index.html"
  const segments = trimmed.split("/").map((segment) => fileSegment(segment) ?? segment)
  return `${segments.join("/")}/index.html`
}

// The handover of a page whose prerendered set is served as a list rather than inlined.
const PRERENDERED_LIST_URL = new RegExp(
  `"${PRERENDERED_GLOBAL}":"(${PRERENDERED_LIST_PATH.replaceAll(".", "\\.")}\\?v=[0-9a-f]+)"`,
)

/** The static loader-data file next to a route's `index.html`: `/` → `_data.json`, `/a/b` →
 * `a/b/_data.json`. The client fetches it on soft-nav into a prerendered route (no worker). */
export function dataFileFor(pattern: string): string {
  return htmlFileFor(pattern).replace(/index\.html$/, "_data.json")
}

const outputPath = (root: string, file: string): string | undefined => {
  const abs = resolve(root, file)
  return abs !== root && abs.startsWith(`${root}${sep}`) ? abs : undefined
}

/**
 * Render every opted-in static route to a static `index.html` under `outDir`. Run AFTER `buildClient`
 * (so the app references the hashed client entry). Returns a report of what was emitted vs skipped -
 * the caller can use `prerendered` to wire a hybrid deploy (e.g. exclude those paths from the SSR
 * worker so the CDN serves the static file). Never throws on a per-route miss: a non-OK response or a
 * non-opted/dynamic route is recorded in `skipped` and the build continues.
 */
/** `about/` -> `/about`, `/` stays: the form a route pattern has. */
function normalizeIncluded(path: string): string {
  const withSlash = path.startsWith("/") ? path : `/${path}`
  return withSlash === "/" ? "/" : trimTrailingSlashes(withSlash)
}

export async function prerenderRoutes(options: PrerenderOptions): Promise<PrerenderResult> {
  const origin = options.origin ?? "http://localhost"
  const prerendered: PrerenderEntry[] = []
  const skipped: { path: string; reason: string }[] = []
  const fallbacks: Record<string, "ssr" | "404"> = {}
  const outRoot = resolve(options.outDir)
  let listUrl: string | undefined

  const secretScan: {
    exemptions?: readonly SecretExemption[]
    env: Readonly<Record<string, string | undefined>>
    publicEnvPrefix: string
  } = {
    env: options.secrets?.env ?? buildEnvironment(),
    publicEnvPrefix: options.secrets?.publicEnvPrefix ?? "PUBLIC_",
  }
  if (options.secrets?.exemptions) secretScan.exemptions = options.secrets.exemptions
  const assertClean = (name: string, text: string): void =>
    assertNoSecrets({ ...secretScan, artifacts: [{ name, text }] })

  // Render one concrete path → drain the streamed document to bytes → write its index.html. Shared by
  // static (one path) and dynamic (one path per getStaticPaths entry) routes. A failed render is a skip;
  // a credential in the output fails the whole prerender.
  type Rendered =
    | { entry: PrerenderEntry; list?: string | undefined; reused: boolean }
    | { skip: { path: string; reason: string } }
  const record = (rendered: Rendered): void => {
    if ("skip" in rendered) skipped.push(rendered.skip)
    else {
      prerendered.push(rendered.entry)
      listUrl ??= rendered.list
    }
  }
  const renderPath = async (path: string, reuse?: string): Promise<Rendered> => {
    // Refused before rendering: a segment no file name maps back to, or a file outside `outDir`.
    const file = htmlFileFor(path)
    const segments = trimTrailingSlashes(path.replace(/^\/+/, "")).split("/")
    const abs = segments.every((s) => s === "" || fileSegment(s) !== undefined)
      ? outputPath(outRoot, file)
      : undefined
    if (abs === undefined) return { skip: { path, reason: "unsafe output path" } }
    const request = new Request(`${origin}${path}`)
    let companion: Response | undefined
    const res =
      reuse === undefined
        ? await options.app.fetch(request)
        : await fetchPrerenderExchange(options.app, request, {
            routeId: reuse,
            capture: (response) => {
              companion = response
            },
          })
    if (!res.ok) return { skip: { path, reason: `render returned HTTP ${res.status}` } }
    const html = await res.text()
    const serveHeaders = prerenderedDocumentHeaders(res.status, res.headers)
    assertClean(file, html)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, html)

    // Also emit the loader data as a static `_data.json` next to it, so a client soft-nav into this
    // route fetches a file instead of hitting the worker. Only when the data-mode response is plain
    // JSON - a deferred loader answers with NDJSON, which the static fast-path doesn't cover (the
    // client falls back to the worker for those).
    let dataFile: string | undefined
    const dataRequest = new Request(`${origin}${path}`, { headers: { [DATA_HEADER]: "1" } })
    const replay =
      serveHeaders !== undefined && reuse !== undefined && companion !== undefined
        ? { routeId: reuse, response: companion }
        : undefined
    const dataRes =
      replay === undefined
        ? await options.app.fetch(dataRequest)
        : await fetchPrerenderExchange(options.app, dataRequest, replay)
    if (
      dataRes.ok &&
      !(dataRes.headers.get("content-type") ?? "").includes("application/x-ndjson")
    ) {
      dataFile = dataFileFor(path)
      const data = await dataRes.text()
      assertClean(dataFile, data)
      // Beside `index.html`, so inside `outDir` whenever it is.
      writeFileSync(join(dirname(abs), "_data.json"), data)
    } else {
      await dataRes.body?.cancel() // not emitting (non-OK or NDJSON) - release the stream
    }

    return {
      entry: (() => {
        const obj: {
          serveHeaders?: Record<string, string>
          dataFile?: string
          path: string
          file: string
          bytes: number
        } = {
          path,
          file,
          bytes: html.length,
        }
        if (dataFile) obj.dataFile = dataFile
        if (serveHeaders) obj.serveHeaders = serveHeaders
        return obj
      })(),
      list: PRERENDERED_LIST_URL.exec(html)?.[1],
      reused: replay !== undefined,
    }
  }

  const included = new Set((options.include ?? []).map(normalizeIncluded))
  // Before anything is written: a typo must not leave half a site in `outDir`.
  const staticPatterns = new Set(
    options.routes.map((r) => r.pattern).filter((p) => !p.includes(":") && !p.includes("*")),
  )
  const unmatched = [...included].filter((path) => !staticPatterns.has(path))
  if (unmatched.length > 0) {
    throw new Error(
      `[nifra/web] prerender: no static page route at ${unmatched.join(", ")} (a dynamic route needs getStaticPaths)`,
    )
  }
  for (const route of options.routes) {
    if (route.pattern.includes("*")) {
      skipped.push({ path: route.pattern, reason: "catch-all/wildcard route - not supported" })
      continue
    }
    const mod = await route.load()
    const reuse =
      mod.prerenderData === "reuse" &&
      (route.middlewareIds?.length ?? 0) === 0 &&
      prerenderCompanionApps.get(options.app) === options.app.fetch
        ? route.id
        : undefined

    if (route.pattern.includes(":")) {
      // Dynamic route → enumerate concrete paths via `getStaticPaths`.
      if (mod.getStaticPaths === undefined) {
        skipped.push({ path: route.pattern, reason: "dynamic route without getStaticPaths" })
        continue
      }
      const { paths, fallback = "ssr" } = await mod.getStaticPaths()
      fallbacks[route.pattern] = fallback
      const pending: Promise<Rendered>[] = []
      const files = new Set<string>()
      const flush = async (): Promise<void> => {
        // Finish outstanding writes before a failed build can remove its output directory.
        for (const result of await Promise.allSettled(pending)) {
          if (result.status === "rejected") throw result.reason
          record(result.value)
        }
        pending.length = 0
        files.clear()
      }
      // Loaders overlap only once a path has had its load reused: a layout loader, a response header
      // or a deferred value rules that out, and only a render shows it.
      let overlap = false
      for (const { params } of paths) {
        const filled = fillRoutePath(route.pattern, params)
        if (!filled.ok) {
          if (pending.length > 0) await flush()
          const why = [
            filled.missing.length > 0 ? `missing param(s): ${filled.missing.join(", ")}` : "",
            filled.invalid.length > 0
              ? `param(s) no path can carry: ${filled.invalid.join(", ")}`
              : "",
          ]
          skipped.push({
            path: route.pattern,
            reason: `getStaticPaths ${why.filter(Boolean).join("; ")}`,
          })
          continue
        }
        const key = htmlFileFor(filled.path).toLowerCase()
        if (!overlap || /(?:^|\/)(?:index\.html|_data\.json)\//.test(key)) {
          if (pending.length > 0) await flush()
          const rendered = await renderPath(filled.path, reuse)
          record(rendered)
          overlap ||= "reused" in rendered && rendered.reused
          continue
        }
        if (pending.length >= 8 || files.has(key)) await flush()
        files.add(key)
        pending.push(renderPath(filled.path, reuse))
      }
      if (pending.length > 0) await flush()
      continue
    }

    // Static route → opt-in flag, or named for this run.
    if (mod.prerender !== true && !included.has(route.pattern)) {
      skipped.push({
        path: route.pattern,
        reason: "not opted in (`export const prerender = true`)",
      })
      continue
    }
    record(await renderPath(route.pattern, reuse))
  }

  // A set too large to inline is handed over as the URL of a list the app serves; the static output
  // has to carry the file those pages fetch.
  if (listUrl !== undefined) {
    const listRes = await options.app.fetch(new Request(`${origin}${listUrl}`))
    const listFile = PRERENDERED_LIST_PATH.slice(1)
    const listAbs = outputPath(outRoot, listFile)
    if (listRes.ok && listAbs !== undefined) {
      const text = await listRes.text()
      assertClean(listFile, text)
      mkdirSync(dirname(listAbs), { recursive: true })
      writeFileSync(listAbs, text)
    } else {
      await listRes.body?.cancel()
      skipped.push({ path: PRERENDERED_LIST_PATH, reason: `list returned HTTP ${listRes.status}` })
    }
  }

  return { prerendered, skipped, fallbacks }
}

/** A Cloudflare Pages `_routes.json` document. `exclude`d paths are served straight from the CDN (the
 * Function/worker is NOT invoked); everything else in `include` hits the worker. */
export interface CloudflarePagesRoutes {
  readonly version: 1
  readonly include: readonly string[]
  readonly exclude: readonly string[]
}

export interface CloudflarePagesRoutesOptions {
  /** Prerendered request paths (e.g. `prerenderRoutes(...).prerendered.map(p => p.path)`, or the
   * build's `prerendered.json`). Each is excluded from the worker - plus its static `_data.json`. */
  readonly prerendered: readonly string[]
  /** Extra globs to keep OFF the worker (CDN-served). Default `["/assets/*"]` (the hashed bundle). */
  readonly staticGlobs?: readonly string[]
}

/**
 * Build a Cloudflare Pages `_routes.json` for a HYBRID SSG deploy: the prerendered HTML + their static
 * `_data.json` + the asset bundle are `exclude`d (CDN serves them directly), and everything else falls
 * through to the SSR `_worker.js`. Write the result to `dist/_routes.json`.
 *
 * ⚠️ Cloudflare caps `_routes.json` at **100** include+exclude rules total, and each prerendered path
 * costs 2 (the doc + its `_data.json`). For a large SSG site, exclude by **prefix glob** (e.g.
 * `/blog/*`) instead of listing every path - pass those via `staticGlobs` and a smaller `prerendered`.
 */
export function cloudflarePagesRoutes(
  options: CloudflarePagesRoutesOptions,
): CloudflarePagesRoutes {
  const exclude = [...(options.staticGlobs ?? ["/assets/*"])]
  for (const path of options.prerendered) {
    exclude.push(path) // the prerendered document
    exclude.push(path === "/" ? "/_data.json" : `${trimTrailingSlashes(path)}/_data.json`) // its data
  }
  return { version: 1, include: ["/*"], exclude }
}
