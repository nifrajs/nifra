import { carryRequestLocals } from "@nifrajs/kit/server/request-local"
import { defineRouterPlugin, type IdentityPlugin } from "./_plugins.ts"

export interface TrailingSlashOptions {
  /** Redirect (default) or route internally with a rewritten URL. */
  readonly mode?: "redirect" | "rewrite"
  /** Redirect status. Default `308` (method-preserving permanent redirect). */
  readonly status?: 301 | 302 | 307 | 308
  /** Methods affected. Default `["GET", "HEAD"]`; add write methods only when you want 308 redirects. */
  readonly methods?: readonly string[]
  /** Skip paths whose last segment looks like a file (`/app.css`). Default `true` for append mode. */
  readonly ignoreFileExtensions?: boolean
  /** App-specific skip predicate. */
  readonly ignore?: (path: string, request: Request) => boolean
}

const DEFAULT_METHODS = ["GET", "HEAD"] as const
const REDIRECT_STATUSES = new Set([301, 302, 307, 308])

function validateStatus(status: number): asserts status is 301 | 302 | 307 | 308 {
  if (!REDIRECT_STATUSES.has(status)) {
    throw new Error("trailingSlash: status must be 301, 302, 307, or 308")
  }
}

function hasFileExtension(path: string): boolean {
  const slash = path.lastIndexOf("/")
  const segment = path.slice(slash + 1)
  return segment.includes(".")
}

function withPath(req: Request, path: string): URL {
  const url = new URL(req.url)
  url.pathname = path
  return url
}

const relativeLocation = (url: URL): string => {
  // A path beginning with `//` is parsed as a network-path reference and can still redirect to a
  // different host. Prefix it with `/.` so URL resolution keeps the request authority.
  const pathname = url.pathname.startsWith("//") ? `/.${url.pathname}` : url.pathname
  return `${pathname}${url.search}`
}

function route(
  req: Request,
  url: URL,
  mode: "redirect" | "rewrite",
  status: 301 | 302 | 307 | 308,
) {
  if (mode === "rewrite") {
    const rewritten = new Request(url.toString(), req)
    carryRequestLocals(req, rewritten)
    return rewritten
  }
  // Redirects need no authority. Using the request's Host here would reflect an untrusted Host
  // header into an absolute open redirect before the adapter's host policy has a chance to run.
  return new Response(null, {
    status,
    headers: { location: relativeLocation(url) },
  })
}

function methodsOf(methods: readonly string[] | undefined): ReadonlySet<string> {
  return new Set((methods ?? DEFAULT_METHODS).map((m) => m.toUpperCase()))
}

/**
 * Remove trailing slashes from non-root paths. Redirect mode is the production default because it
 * canonicalizes URLs for clients and caches; rewrite mode is available for compatibility migrations.
 */
export function trimTrailingSlash(options: TrailingSlashOptions = {}): IdentityPlugin {
  const mode = options.mode ?? "redirect"
  const status = options.status ?? 308
  validateStatus(status)
  const methods = methodsOf(options.methods)

  return defineRouterPlugin("trimTrailingSlash", (app) =>
    app.onRequest((req) => {
      if (!methods.has(req.method.toUpperCase())) return undefined
      const path = new URL(req.url).pathname
      if (path === "/" || !path.endsWith("/")) return undefined
      if (options.ignore?.(path, req) === true) return undefined
      // A charCode scan, not `/\/+$/`: the unanchored trailing-run replace backtracks quadratically.
      let end = path.length
      while (end > 0 && path.charCodeAt(end - 1) === 47) end--
      return route(req, withPath(req, path.slice(0, end) || "/"), mode, status)
    }),
  )
}

/**
 * Append a trailing slash to non-root paths. By default it skips file-looking paths such as
 * `/app.css`, which keeps static assets and extensionful API routes stable.
 */
export function appendTrailingSlash(options: TrailingSlashOptions = {}): IdentityPlugin {
  const mode = options.mode ?? "redirect"
  const status = options.status ?? 308
  const ignoreFileExtensions = options.ignoreFileExtensions !== false
  validateStatus(status)
  const methods = methodsOf(options.methods)

  return defineRouterPlugin("appendTrailingSlash", (app) =>
    app.onRequest((req) => {
      if (!methods.has(req.method.toUpperCase())) return undefined
      const path = new URL(req.url).pathname
      if (path === "/" || path.endsWith("/")) return undefined
      if (ignoreFileExtensions && hasFileExtension(path)) return undefined
      if (options.ignore?.(path, req) === true) return undefined
      return route(req, withPath(req, `${path}/`), mode, status)
    }),
  )
}
