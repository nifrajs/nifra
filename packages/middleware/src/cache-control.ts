import { withResponseObserver } from "@nifrajs/kit/response-observer"
import type { PortableMiddleware as Middleware } from "@nifrajs/kit/server/portable"
import { defineRouterPlugin, type IdentityPlugin } from "./_plugins.ts"
import { withHeaders } from "./_utils.ts"

export interface CacheControlOptions {
  /** Methods whose responses get the header. Default `["GET", "HEAD"]`. */
  readonly methods?: readonly string[]
  /** Predicate over the response status. Default: 2xx only. */
  readonly status?: (status: number) => boolean
  /** When `true` (default), don't overwrite a `Cache-Control` the handler already set. */
  readonly respectExisting?: boolean
}

// Named per call, so a second, differently configured instance applies instead of being deduped.
let instances = 0

/**
 * Set a `Cache-Control` header on matching responses. `value` is either a fixed directive string or a
 * function of the request (return `undefined` to leave a response untouched - e.g. cache by path).
 * Defaults to `GET`/`HEAD` + 2xx, and never clobbers a `Cache-Control` the handler set itself.
 *
 * ```ts
 * app.use(cacheControl("public, max-age=3600, stale-while-revalidate=60"))
 * // or per-path:
 * app.use(cacheControl((req) =>
 *   new URL(req.url).pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : undefined,
 * ))
 * ```
 */
export function cacheControl(
  value: string | ((request: Request) => string | undefined),
  options: CacheControlOptions = {},
): IdentityPlugin {
  const methods = new Set((options.methods ?? ["GET", "HEAD"]).map((m) => m.toUpperCase()))
  const statusOk = options.status ?? ((status: number) => status >= 200 && status < 300)
  const respectExisting = options.respectExisting !== false
  return defineRouterPlugin(`cacheControl#${++instances}`, (app) => {
    // A fixed directive needs nothing from the request beyond the method, so it ships as one
    // portable header hook. A dynamic directive's resolver takes a real `Request`, which only the
    // Web response walk carries - it keeps the full `onResponse` contract (and its cost).
    const middleware: Middleware =
      typeof value === "string"
        ? withResponseObserver<Middleware>({
            onResponseHeaders(headers, req, status) {
              if (!methods.has(req.method) || !statusOk(status)) return
              if (respectExisting && headers.has("cache-control")) return
              headers.set("cache-control", value)
            },
          })
        : {
            onResponse(res, req) {
              if (!methods.has(req.method)) return res
              if (!statusOk(res.status)) return res
              if (respectExisting && res.headers.has("cache-control")) return res
              const directive = value(req)
              if (directive === undefined) return res
              return withHeaders(res, (headers) => headers.set("cache-control", directive), req)
            },
          }
    return app.use(middleware)
  })
}
