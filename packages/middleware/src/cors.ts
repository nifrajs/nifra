import type { NodeRequestContext, NodeResponseContext } from "@nifrajs/kit/response-observer"
import { withResponseObserver } from "@nifrajs/kit/response-observer"
import type { PortableMiddleware as Middleware } from "@nifrajs/kit/server/portable"
import { setNodeHeader, TRUSTED_ORIGINS } from "./_utils.ts"

const BUN_NATIVE_REQUEST_SAFE = Symbol.for("@nifrajs/core/bun-native-request-safe")

export interface CorsOptions {
  /** Allowed origin(s): `"*"`, an exact origin, a list, or a predicate. Default `"*"`. A named origin
   * is also trusted to post a form or a bodyless unsafe request to the server, as if it were in the
   * server's `formOrigins`; `"*"` adds nothing. A predicate runs for a preflight and again when the
   * response headers are added, so keep it free of side effects. */
  readonly origin?: string | ReadonlyArray<string> | ((origin: string) => boolean)
  /** Methods advertised in the preflight response. Default the common verbs. */
  readonly methods?: ReadonlyArray<string>
  /** Headers allowed on the actual request. Default: reflect the preflight's requested headers. */
  readonly allowedHeaders?: ReadonlyArray<string>
  /** Response headers exposed to the browser. */
  readonly exposedHeaders?: ReadonlyArray<string>
  /** Allow credentials (cookies / `Authorization`). Cannot be combined with `origin: "*"`. Default false. */
  readonly credentials?: boolean
  /** Preflight cache duration, in seconds. */
  readonly maxAge?: number
}

const DEFAULT_METHODS: ReadonlyArray<string> = [
  "GET",
  "HEAD",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "OPTIONS",
  "QUERY",
]

const HEADER_TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

function sanitizeRequestedHeaders(raw: string | null): string | null {
  if (raw === null || raw.length === 0 || raw.length > 4096) return null
  const valid: string[] = []
  for (const part of raw.split(",")) {
    const name = part.trim()
    if (name === "") continue
    if (!HEADER_TOKEN.test(name)) return null
    valid.push(name)
  }
  return valid.length > 0 ? valid.join(", ") : null
}

/** Resolve the `Access-Control-Allow-Origin` value for a request, or `null` to omit it. */
function resolveAllowOrigin(
  option: NonNullable<CorsOptions["origin"]>,
  allowedSet: ReadonlySet<string> | undefined,
  requestOrigin: string | null,
): string | null {
  if (option === "*") return "*"
  if (requestOrigin === null) return null
  if (allowedSet !== undefined) return allowedSet.has(requestOrigin) ? requestOrigin : null
  if (typeof option === "function") return option(requestOrigin) ? requestOrigin : null
  return option === requestOrigin ? requestOrigin : null
}

function nodeHeader(
  headers: Readonly<Record<string, string | readonly string[]>> | undefined,
  name: string,
  headersAreLowercase: boolean | undefined,
): string | null {
  if (headers === undefined) return null
  const direct = headers[name]
  if (direct !== undefined) return typeof direct === "string" ? direct : direct.join(", ")
  if (headersAreLowercase) return null
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== name) continue
    const value = headers[key]
    return value === undefined ? null : typeof value === "string" ? value : value.join(", ")
  }
  return null
}

function varyOnOrigin(value: string | null): string {
  if (value === null || value.trim() === "") return "Origin"
  const fields = value.split(",").map((field) => field.trim())
  // `Vary: *` is the complete field value, not one member of a list.
  if (fields.includes("*")) return "*"
  return fields.some((field) => field.toLowerCase() === "origin") ? value : `${value}, Origin`
}

/**
 * CORS as a {@link Middleware}. Preflight (`OPTIONS` + `Access-Control-Request-Method`)
 * short-circuits to `204` via `onRequest`; the origin/credentials headers are added in
 * `onResponse`, so they also land on errors, 404s, and the preflight itself.
 *
 * Throws at construction if `credentials: true` is paired with `origin: "*"` - the
 * browser rejects that combination, so we fail loud instead of shipping dead CORS.
 */
export function cors(options: CorsOptions = {}): Middleware {
  const origin = options.origin ?? "*"
  const credentials = options.credentials ?? false
  if (credentials && (origin === "*" || (Array.isArray(origin) && origin.includes("*")))) {
    throw new Error(
      'cors: `credentials: true` cannot be combined with `origin: "*"` - list explicit origin(s).',
    )
  }
  const allowedOriginSet: ReadonlySet<string> | undefined = Array.isArray(origin)
    ? new Set(origin)
    : undefined
  const methods = (options.methods ?? DEFAULT_METHODS).join(", ")
  const allowedHeaders = options.allowedHeaders?.join(", ")
  const exposedHeaders = options.exposedHeaders?.join(", ")
  const maxAge = options.maxAge

  const middleware = withResponseObserver({
    name: "cors",
    onRequest(req) {
      const isPreflight =
        req.method === "OPTIONS" && req.headers.has("access-control-request-method")
      if (!isPreflight) return undefined
      const headers = new Headers()
      if (resolveAllowOrigin(origin, allowedOriginSet, req.headers.get("origin")) !== null) {
        headers.set("Access-Control-Allow-Methods", methods)
        const requested =
          allowedHeaders ??
          sanitizeRequestedHeaders(req.headers.get("access-control-request-headers"))
        if (requested) headers.set("Access-Control-Allow-Headers", requested)
        if (maxAge !== undefined) headers.set("Access-Control-Max-Age", String(maxAge))
      }
      // Allow-Origin / Allow-Credentials are added by onResponseHeaders (runs on every response).
      return new Response(null, { status: 204, headers })
    },
    onNodeRequest(req) {
      const isPreflight =
        req.method === "OPTIONS" && req.header("access-control-request-method") !== null
      if (!isPreflight) return undefined
      const headers: Record<string, string> = {}
      if (resolveAllowOrigin(origin, allowedOriginSet, req.header("origin")) !== null) {
        headers["Access-Control-Allow-Methods"] = methods
        const requested =
          allowedHeaders ?? sanitizeRequestedHeaders(req.header("access-control-request-headers"))
        if (requested) headers["Access-Control-Allow-Headers"] = requested
        if (maxAge !== undefined) headers["Access-Control-Max-Age"] = String(maxAge)
      }
      return new Response(null, { status: 204, headers })
    },
    onResponseHeaders(headers, req) {
      // Any policy other than `*` makes the answer depend on the request's Origin - including the
      // answer that omits Allow-Origin. Without `Vary` on that one, a shared cache stores the
      // header-less response and replays it to an allowed origin, breaking CORS for everyone.
      if (origin !== "*") {
        headers.set("vary", varyOnOrigin(headers.get("vary")))
      }
      const allowOrigin = resolveAllowOrigin(origin, allowedOriginSet, req.header("origin"))
      if (allowOrigin === null) return
      headers.set("access-control-allow-origin", allowOrigin)
      if (credentials) headers.set("access-control-allow-credentials", "true")
      if (exposedHeaders !== undefined) headers.set("access-control-expose-headers", exposedHeaders)
    },
    onNodeResponseHeaders(response: NodeResponseContext, req: NodeRequestContext) {
      if (origin !== "*") {
        const vary = nodeHeader(response.headers, "vary", response.headersAreLowercase)
        setNodeHeader(response, "vary", varyOnOrigin(vary))
      }
      const allowOrigin = resolveAllowOrigin(origin, allowedOriginSet, req.header("origin"))
      if (allowOrigin === null) return
      setNodeHeader(response, "access-control-allow-origin", allowOrigin)
      if (credentials) setNodeHeader(response, "access-control-allow-credentials", "true")
      if (exposedHeaders !== undefined)
        setNodeHeader(response, "access-control-expose-headers", exposedHeaders)
    },
  } satisfies Middleware)
  Object.defineProperty(middleware, BUN_NATIVE_REQUEST_SAFE, { value: true })
  // A named allow-list is trusted for form posts too; `"*"` trusts nothing extra.
  if (origin !== "*") {
    const trusted =
      typeof origin === "function"
        ? origin
        : allowedOriginSet !== undefined
          ? (candidate: string) => allowedOriginSet.has(candidate)
          : (candidate: string) => origin === candidate
    Object.defineProperty(middleware, TRUSTED_ORIGINS, { value: trusted })
  }
  return middleware
}
