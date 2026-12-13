import type { CtxSet } from "../types.ts"
import { denoResponseWithJsonBody, IS_DENO, responseJsonContentType } from "./render-json.ts"
import { writableResponse } from "./response-ownership.ts"
import type { PlainRender } from "./runtime-core.ts"
import { JSON_CONTENT_TYPE, plainRenderHeaders } from "./runtime-core.ts"
import type { StaticResponseHeaders } from "./static-headers.ts"
import { mergeStaticHeaderRecord } from "./static-headers.ts"
/** Preserve repeated Set-Cookie fields by switching to Headers when necessary. */
export function headersInit(set: CtxSet): Record<string, string> | Headers | undefined {
  const cookies = set._cookies
  if (cookies === undefined || cookies.length === 0) return set._headers
  const headers = new Headers(set._headers)
  for (const cookie of cookies) headers.append("set-cookie", cookie)
  return headers
}
/** The `c.set` a plain render stands for: its status and headers, carrying over the request's queued
 * cookies so `set.cookie(...)` then an early exit still ships them. */
export function plainRenderSet(plain: PlainRender, set: CtxSet): CtxSet {
  return {
    status: plain.status,
    _headers: plainRenderHeaders(plain.headers, set._headers),
    _cookies: set._cookies,
  }
}
/** Shared headers copied by the Response constructor on the JSON fast path. */
export const JSON_CT_HEADERS = new Headers({ "content-type": JSON_CONTENT_TYPE })
/** Reusable init for a successful JSON response without overrides. */
export const JSON_INIT_200: ResponseInit = { status: 200, headers: JSON_CT_HEADERS }
/** Prepare reusable response initializers from validated header defaults. */
export function buildStaticResponseHeaders(
  record: Readonly<Record<string, string>>,
  inherited?: Readonly<Record<string, string>>,
): StaticResponseHeaders {
  const frozen = Object.freeze({ ...record })
  const jsonHeaders = new Headers({ ...frozen, "content-type": JSON_CONTENT_TYPE })
  let responseJson: ResponseInit | undefined
  return {
    record: frozen,
    entries: Object.freeze(Object.entries(frozen)),
    jsonHeaders,
    jsonInit200: { status: 200, headers: jsonHeaders },
    inherited,
    responseJsonInit200: () => {
      responseJson ??= {
        status: 200,
        headers: new Headers({ ...frozen, "content-type": responseJsonContentType() }),
      }
      return responseJson
    },
  }
}
/** Fill missing headers while respecting response ownership. */
export function applyStaticResponseHeaders(
  response: Response,
  statics: StaticResponseHeaders,
  request?: Request,
): Response {
  let target = response
  const entries = statics.entries
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const current = response.headers.get(entry[0])
    // Set by the request, or already the declared value: nothing to write.
    if (current === entry[1] || current !== (statics.inherited?.[entry[0]] ?? null)) continue
    if (target === response) target = writableResponse(response, request)
    target.headers.set(entry[0], entry[1])
  }
  return target
}
/** Build a JSON response using precomputed server defaults. */
export function staticJsonResponse(
  body: string,
  status: number,
  statics: StaticResponseHeaders,
  contentType: string,
  init: ResponseInit,
): Response {
  if (IS_DENO) {
    return denoResponseWithJsonBody(body, status, statics.record, contentType)
  }
  // lgtm [js/stack-trace-exposure] `body` is already serialized; ordinary thrown errors are replaced
  // with the fixed internal-error envelope before reaching this response boundary.
  return new Response(body, init)
}
/** Apply server defaults while preserving response-specific headers. */
export function withStatics(
  response: Response,
  statics: StaticResponseHeaders | undefined,
  request: Request | undefined,
): Response {
  return statics === undefined ? response : applyStaticResponseHeaders(response, statics, request)
}
function applyStaticDefaults(headers: Headers, statics: StaticResponseHeaders): void {
  const entries = statics.entries
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    // Absent, or still an enclosing scope's value rather than one the request set: this one applies.
    if (headers.get(entry[0]) === (statics.inherited?.[entry[0]] ?? null))
      headers.set(entry[0], entry[1])
  }
}
/** Fold the static defaults under whatever shape the request's own headers took. */
export function withStaticHeaderInit(
  own: Record<string, string> | Headers | undefined,
  statics: StaticResponseHeaders,
): Record<string, string> | Headers {
  if (own === undefined) return statics.record
  if (own instanceof Headers) {
    // Freshly built by `headersInit` for the cookies case, so mutating it in place is safe.
    applyStaticDefaults(own, statics)
    return own
  }
  return mergeStaticHeaderRecord(statics.record, own)
}
/** Add a JSON media type unless the caller already supplied one. */
export function withJsonContentType(
  headers: Record<string, string> | Headers | undefined,
): Record<string, string> | Headers {
  if (headers === undefined) return JSON_CT_HEADERS
  if (headers instanceof Headers) {
    if (!headers.has("content-type")) headers.set("content-type", JSON_CONTENT_TYPE)
    return headers
  }
  return Object.hasOwn(headers, "content-type")
    ? headers
    : { ...headers, "content-type": JSON_CONTENT_TYPE }
}
/** Headers that describe a Response's body or its framing: a `c.set` value for one describes a body
 * the handler did not return. */
export const RESPONSE_OWNED_HEADERS: ReadonlySet<string> = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "content-range",
  "transfer-encoding",
])
/** Apply queued headers and cookies without overwriting framing owned by the response. */
export function applySetToResponse(response: Response, set: CtxSet, request?: Request): Response {
  let target = response
  const headers = set._headers
  if (headers !== undefined && response.status >= 200) {
    for (const name in headers) {
      if (RESPONSE_OWNED_HEADERS.has(name.toLowerCase()) || target.headers.has(name)) continue
      if (target === response) target = writableResponse(response, request)
      target.headers.set(name, headers[name]!)
    }
  }
  const cookies = set._cookies
  if (cookies === undefined || cookies.length === 0) return target
  if (target === response) target = writableResponse(response, request)
  for (const cookie of cookies) target.headers.append("set-cookie", cookie)
  return target
}
