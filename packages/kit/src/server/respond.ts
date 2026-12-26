import { hasResidentBody, markResidentBody, residentBodiesRecorded } from "../mount.ts"
import type { CtxSet, RawContext } from "../types.ts"
import { plainError } from "./http.ts"
import { jsonResponse, jsonText } from "./json-response.ts"
import {
  CONTEXT_REQUEST,
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  type HandlerResult,
  hasHeaderName,
  isResponseResult,
  JSON_CONTENT_TYPE,
  NODE_BRIDGE_MARKER_KEYS,
  type PlainRender,
  plainRenderHeaders,
  type ResponseResult,
  residentBodyText,
} from "./runtime-core.ts"
import { mergeStaticHeaderRecord, type StaticResponseHeaders } from "./static-headers.ts"

/** Shared adapter key for already serialized response bytes. */
export const RESPONSE_BODY = Symbol.for(NODE_BRIDGE_MARKER_KEYS.responseBody)

const WRITABLE_BODY_RESPONSES = new WeakSet<Response>()

const REQUEST_OWNED = new WeakMap<Response, Request>()
/** Associate a framework-created response with the request allowed to mutate it. */
export function ownedBy(response: Response, request: Request | undefined): Response {
  if (request !== undefined) REQUEST_OWNED.set(response, request)
  return response
}
/** Record a Response the framework constructed: one built with a body is single-use and writable. */
export function rememberRenderedResponse(response: Response, hasBody: boolean): Response {
  if (hasBody) WRITABLE_BODY_RESPONSES.add(response)
  return response
}
/** Record serialized bodies when response hooks or an in-process client can consume the mark. */
export function withBody(response: Response, unstamped = false): Response {
  return unstamped && !residentBodiesRecorded ? response : markResidentBody(response)
}
const HEADER_MUTABILITY_PROBE = "x-nifra-header-probe"
/** Whether `headers` takes writes. A guarded `Headers` rejects the first one, so the probe changes
 * nothing either way. */
function headersTakeWrites(headers: Headers): boolean {
  try {
    const previous = headers.get(HEADER_MUTABILITY_PROBE)
    headers.set(HEADER_MUTABILITY_PROBE, "1")
    if (previous === null) headers.delete(HEADER_MUTABILITY_PROBE)
    else headers.set(HEADER_MUTABILITY_PROBE, previous)
  } catch {
    return false
  }
  return true
}
/** Reuse a response only when the current request can safely change its headers. */
export function writableResponse(response: Response, request?: Request): Response {
  if (hasResidentBody(response) || WRITABLE_BODY_RESPONSES.has(response)) return response
  if (response.body === null) {
    // A 101 upgrade and the status-0 `Response.error()` cannot be constructed, and a runtime makes
    // them per request.
    if (response.status < 200) return response
    if (request !== undefined && REQUEST_OWNED.get(response) === request) return response
    const copy = copiedResponse(
      response,
      new Response(null, {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
      }),
      false,
    )
    return ownedBy(copy, request)
  }
  if (headersTakeWrites(response.headers)) {
    WRITABLE_BODY_RESPONSES.add(response)
    return response
  }
  return copiedResponse(response, new Response(response.body, response), true)
}
// Body-bearing responses a hook handed over as a request's answer. The Node writer sends a buffered
// body without reading it, so `bodyUsed` alone does not show that one was already sent.
const HANDED_OVER = new WeakSet<Response>()
/** Claim a response body exactly once for delivery. */
export function claimHandedOver(response: Response): boolean {
  if (responseBodyUsed(response) || HANDED_OVER.has(response)) return false
  if (
    hasResidentBody(response) ||
    WRITABLE_BODY_RESPONSES.has(response) ||
    response.body !== null
  ) {
    HANDED_OVER.add(response)
  }
  return true
}
/** `copy`, recorded and carrying `original`'s buffered-body marker: the Node writer still sends the
 * serialized bytes directly, and a marked body-less Response keeps the body only the marker holds. */
function copiedResponse(original: Response, copy: Response, hasBody: boolean): Response {
  const marker: unknown = Reflect.get(original, RESPONSE_BODY)
  if (marker !== undefined) Object.defineProperty(copy, RESPONSE_BODY, { value: marker })
  return rememberRenderedResponse(copy, hasBody)
}
/** Identify statuses for which Fetch disallows a response body. */
export function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}
/** Normalize handler-produced bodyless responses before response middleware sees them. */
export function normalizeBodylessResponse(response: Response, request?: Request): Response {
  if (!isBodylessStatus(response.status)) return response
  if (response.body === null && !response.headers.has("content-length")) return response
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  return ownedBy(
    new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers,
    }),
    request,
  )
}
// The text each c.text() response was built from; null once adopted by the body tier. A hook can
// substitute its body without consuming the original stream, but that source is still single-use.
/** Text available to response hooks, with null marking a consumed payload. */
export const RESIDENT_TEXTS = new WeakMap<Response, string | null>()
let residentTextsRecorded = false
/** From now on, keep the string of each `c.text()` response for the body tier. */
export function recordResidentTexts(): void {
  residentTextsRecorded = true
}
/** Whether a body-tier hook is installed, so a helper that builds its own text should keep it. */
export function residentTextsOn(): boolean {
  return residentTextsRecorded
}
/** `response`, which `c.text()` built from `body`. */
export function residentText(response: Response, body: string): Response {
  if (residentTextsRecorded) RESIDENT_TEXTS.set(response, body)
  if (residentBodiesRecorded) {
    residentBodyText.set(response, body)
    markResidentBody(response)
  }
  return response
}
/** Whether the actual body, or its body-tier substitute, has already been handed to a request. */
export function responseBodyUsed(response: Response): boolean {
  return response.bodyUsed || RESIDENT_TEXTS.get(response) === null
}

/** Whether the current runtime supports Bun's optimized response path. */
export const IS_BUN = typeof globalThis.Bun !== "undefined"
/** Whether to select Deno's response construction path. */
export const IS_DENO = typeof Reflect.get(globalThis, "Deno") !== "undefined"
let denoJsonContentType: string | undefined
/** Lazily read the runtime's native JSON media type. */
export function responseJsonContentType(): string {
  if (denoJsonContentType === undefined) {
    denoJsonContentType = Response.json(0).headers.get("content-type") ?? "application/json"
  }
  return denoJsonContentType
}
/** Apply headers after constructing the serialized JSON response on Deno. */
export function denoResponseWithJsonBody(
  body: string,
  status: number,
  headers: Record<string, string>,
  defaultContentType = responseJsonContentType(),
): Response {
  // lgtm [js/stack-trace-exposure] this body is serialized data; ordinary thrown errors are replaced
  // with the fixed internal-error envelope before reaching this response boundary.
  const response = new Response(body, { status })
  let hasContentType = false
  for (const [name, value] of Object.entries(headers)) {
    response.headers.set(name, value)
    if (name.toLowerCase() === "content-type") {
      hasContentType = true
    }
  }
  if (!hasContentType) response.headers.set("content-type", defaultContentType)
  return response
}
/** Construct a native JSON response before applying a small set of dynamic headers. */
export function jsonResponseWithOwnHeaders(
  result: unknown,
  status: number,
  headers: Record<string, string>,
  unstamped: boolean,
): Response {
  const response = jsonResponse(result, status === 200 ? undefined : { status })
  for (const name of Object.keys(headers)) response.headers.set(name, headers[name]!)
  return withBody(response, unstamped)
}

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
/** Fold the static defaults under the request's own header record. */
export function withStaticHeaderInit(
  own: Record<string, string> | undefined,
  statics: StaticResponseHeaders,
): Record<string, string> {
  return own === undefined ? statics.record : mergeStaticHeaderRecord(statics.record, own)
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
  // The lowercase key is one probe; only a record without it scans for another spelling, so an
  // explicit `Content-Type` is kept instead of gaining a second value.
  return Object.hasOwn(headers, "content-type") || hasHeaderName(headers, "content-type")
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

type TaggedResponseMarker = {
  readonly body: string | Uint8Array
  readonly owner?: object
  /** Built by the owner's render-time body hook, which is the first response hook and has run. */
  readonly rendered?: true
}
/** What an app's body-tier hooks tag their payloads with: the owner a framework body is attributed to,
 * which also holds the app's render-time fast path while its first response hook offers one. */
export interface ResponseBodyOwner {
  renderJson?: RenderJson
}
/** Builds the one `Response` for a rendered JSON text through an app's render-time body hook, or
 * answers `undefined` when that hook left the text and the headers alone. */
export type RenderJson = (
  body: string,
  status: number,
  request: Request,
  unstamped: boolean,
  owner: ResponseBodyOwner,
) => Response | undefined
/** Select legacy tagging or associate serialized bytes with an app's body hooks. */
export type ResponseBodyTagOption = boolean | ResponseBodyOwner | undefined
/** The framework-serialized bytes riding a tagged Response, or `undefined` for raw/streamed ones. */
export function taggedResponseBody(
  response: Response,
  owners?: ReadonlySet<object>,
): string | Uint8Array | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The bridge marker is optional on ordinary responses and typed by the writer.
  const marker = (response as { [RESPONSE_BODY]?: string | Uint8Array | TaggedResponseMarker })[
    RESPONSE_BODY
  ]
  if (owners !== undefined) {
    if (
      typeof marker !== "object" ||
      marker === null ||
      marker instanceof Uint8Array ||
      marker.owner === undefined ||
      !owners.has(marker.owner)
    ) {
      return undefined
    }
    return marker.body
  }
  if (typeof marker === "string" || marker instanceof Uint8Array) return marker
  return marker?.body
}
/** Read the app identity associated with a buffered response. */
export function taggedResponseOwner(response: Response): object | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The bridge marker is optional on ordinary responses and typed by the writer.
  const marker = (response as { [RESPONSE_BODY]?: string | Uint8Array | TaggedResponseMarker })[
    RESPONSE_BODY
  ]
  return typeof marker === "object" && marker !== null && "owner" in marker
    ? marker.owner
    : undefined
}
/** `response` tagged with the text it was built from, so this app's body-tier hooks get the string. */
export function withResidentText(
  response: Response,
  source: Response,
  owner: object | undefined,
): Response {
  if (owner === undefined) return response
  const text = RESIDENT_TEXTS.get(source)
  if (text === undefined || text === null) return response
  RESIDENT_TEXTS.set(source, null)
  return taggedResponseBody(response) !== undefined
    ? response
    : markTaggedResponse(response, text, owner)
}
/** A buffered page built from the body it reports, tagged for this app's body-tier hooks. */
export function bufferedPageResponse(
  page: {
    readonly status: number
    readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
    readonly body: string
  },
  owner: object,
): Response {
  const headers = new Headers()
  for (const [name, value] of Object.entries(page.headers ?? {})) {
    if (typeof value === "string") headers.set(name, value)
    else for (const item of value) headers.append(name, item)
  }
  return markTaggedResponse(
    withBody(new Response(page.body, { status: page.status, headers })),
    page.body,
    owner,
  )
}
/** Attach serialized bytes and the optional app identity for direct delivery. */
export function markTaggedResponse(
  response: Response,
  body: string | Uint8Array,
  owner?: object,
  rendered = false,
): Response {
  Object.defineProperty(response, RESPONSE_BODY, {
    value:
      owner === undefined
        ? body
        : rendered
          ? ({ body, owner, rendered: true } satisfies TaggedResponseMarker)
          : ({ body, owner } satisfies TaggedResponseMarker),
  })
  return response
}
/** Record a buffered response and tag it when the caller requests a body marker. */
export function tagged(
  response: Response,
  body: string | Uint8Array,
  tagResponseBody: ResponseBodyTagOption,
  unstamped = false,
  rendered = false,
): Response {
  withBody(response, unstamped)
  return !tagResponseBody
    ? response
    : markTaggedResponse(
        response,
        body,
        typeof tagResponseBody === "object" ? tagResponseBody : undefined,
        rendered,
      )
}
/** Whether `owner`'s render-time body hook built `response`, so the hook pass can start after it. */
export function renderedFor(response: Response, owner: object | undefined): boolean {
  const marker: unknown = Reflect.get(response, RESPONSE_BODY)
  return (
    owner !== undefined &&
    typeof marker === "object" &&
    marker !== null &&
    "rendered" in marker &&
    marker.rendered === true &&
    "owner" in marker &&
    marker.owner === owner
  )
}

/** Reject reused bodies before returning a replacement response from a hook. */
export function handedBackResponse(response: Response, request: Request): Response {
  return claimHandedOver(response)
    ? writableResponse(response, request)
    : toResponse(SENT_BODY, EMPTY_RESPONSE_CONTROLS, false, undefined, request)
}
/** A plain 200 JSON response. On Bun and Deno the native `Response.json` beats a hand-inlined
 * stringify + Response construction; on Node undici's is 18-26% slower than stringify into the
 * prebuilt init. Both keep the exact body/content-type contract. */
function plainJsonResponse(result: object): Response {
  // `undefined` from stringify (a `toJSON` returning nothing) keeps `Response.json`'s TypeError.
  if (IS_BUN || IS_DENO) return jsonResponse(result)
  const body: string | undefined = jsonText(result)
  if (body === undefined) return jsonResponse(result)
  // Unhandled errors are logged and replaced with the fixed internal_error response upstream.
  // codeql[js/stack-trace-exposure]
  const response = new Response(body, JSON_INIT_200)
  if (residentBodiesRecorded) residentBodyText.set(response, body)
  return response
}
/** Fused-lane respond when `c.set` is untouched; keep the generic fallback for non-JSON values. */
export function fusedRespondNoSet(
  result: unknown,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  unstamped = false,
  request?: Request,
): Response {
  if (
    typeof result === "object" &&
    result !== null &&
    !(result instanceof Response) &&
    !isResponseResult(result)
  ) {
    if (unstamped && !tagResponseBody && statics === undefined)
      return withBody(plainJsonResponse(result), true)

    if (statics !== undefined && IS_DENO && !tagResponseBody) {
      const response = jsonResponse(result)
      // Indexed for the same reason as `applyStaticDefaults`: pair destructuring is a second
      // iterator walk per header.
      for (let i = 0; i < statics.entries.length; i++) {
        const entry = statics.entries[i]!
        response.headers.set(entry[0], entry[1])
      }
      return withBody(response)
    }
    if (tagResponseBody || statics !== undefined) {
      const body: string | undefined = jsonText(result)
      const rendered =
        body !== undefined &&
        statics === undefined &&
        request !== undefined &&
        typeof tagResponseBody === "object"
          ? tagResponseBody.renderJson?.(body, 200, request, unstamped, tagResponseBody)
          : undefined
      if (rendered !== undefined) return rendered
      if (body !== undefined)
        return tagged(
          statics === undefined
            ? new Response(body, JSON_INIT_200)
            : tagResponseBody
              ? staticJsonResponse(body, 200, statics, JSON_CONTENT_TYPE, statics.jsonInit200)
              : staticJsonResponse(
                  body,
                  200,
                  statics,
                  responseJsonContentType(),
                  statics.responseJsonInit200(),
                ),
          body,
          tagResponseBody,
        )
    }
    return withBody(
      statics === undefined
        ? plainJsonResponse(result)
        : jsonResponse(result, statics.responseJsonInit200()),
    )
  }
  return toResponse(result, EMPTY_RESPONSE_CONTROLS, tagResponseBody, statics, request)
}
/** Fused-lane respond with a context: read `c.set` once; untouched (the common case) -> the fast
 * JSON respond; touched -> the generic `toResponse` with those controls (statuses, headers, cookies). */
export function fusedRespond(
  result: unknown,
  ctx: RawContext,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  unstamped = false,
): Response {
  const set = ctx[CONTEXT_SET]()
  if (
    set === undefined &&
    statics === undefined &&
    !tagResponseBody &&
    result instanceof Response &&
    !isResponseResult(result) &&
    !responseBodyUsed(result)
  ) {
    if (!isBodylessStatus(result.status)) return result
    return normalizeBodylessResponse(result, unstamped ? undefined : ctx[CONTEXT_REQUEST])
  }
  const request = unstamped ? undefined : ctx[CONTEXT_REQUEST]
  if (set === undefined)
    return fusedRespondNoSet(result, tagResponseBody, statics, unstamped, request)
  return toResponse(result, set, tagResponseBody, statics, request, unstamped)
}
/** Render a handler value, preserving explicit responses and queued response controls. */
export function toResponse(
  result: HandlerResult,
  set: CtxSet,
  tagResponseBody: ResponseBodyTagOption = false,
  statics?: StaticResponseHeaders,
  request?: Request,
  unstamped = false,
): Response {
  if (isResponseResult(result)) {
    const plain = result.plain
    if (plain !== undefined) {
      return toResponse(
        plain.body,
        plainRenderSet(plain, set),
        tagResponseBody,
        statics,
        request,
        unstamped,
      )
    }
    // A buffered page is built from the body it reports, so the bytes its hooks see are the ones sent.
    const owner = typeof tagResponseBody === "object" ? tagResponseBody : undefined
    const page = owner === undefined ? undefined : result.toNodeBody?.()
    const response =
      owner !== undefined &&
      page !== undefined &&
      typeof page.body === "string" &&
      !isBodylessStatus(page.status)
        ? bufferedPageResponse({ ...page, body: page.body }, owner)
        : result.toResponse()
    return withStatics(
      applySetToResponse(normalizeBodylessResponse(response, request), set, request),
      statics,
      request,
    )
  }
  if (result instanceof Response) {
    if (responseBodyUsed(result)) {
      return toResponse(SENT_BODY, EMPTY_RESPONSE_CONTROLS, false, statics, request)
    }
    return withResidentText(
      withStatics(
        applySetToResponse(normalizeBodylessResponse(result, request), set, request),
        statics,
        request,
      ),
      result,
      typeof tagResponseBody === "object" ? tagResponseBody : undefined,
    )
  }
  return renderValue(result, set, tagResponseBody, statics, request, unstamped)
}
/** Render a framework result without request-specific overrides. */
export function renderResult(result: ResponseResult): Response {
  const plain = result.plain
  if (plain === undefined) return normalizeBodylessResponse(result.toResponse())
  const { status, headers, body } = plain
  if (body === undefined || isBodylessStatus(status)) {
    return new Response(null, headers === undefined ? { status } : { status, headers })
  }
  if (headers === undefined) {
    const text = jsonText(body)
    if (text !== undefined) {
      return withBody(
        new Response(text, status === 200 ? JSON_INIT_200 : { status, headers: JSON_CT_HEADERS }),
      )
    }
    return withBody(jsonResponse(body, { status }))
  }
  const response = jsonResponse(body, status === 200 ? undefined : { status })
  for (const name of Object.keys(headers)) response.headers.set(name, headers[name]!)
  return withBody(response)
}
/** The JSON lane: a value that is neither a `Response` nor a response result, rendered with the
 * request's status, headers and cookies. */
function renderValue(
  result: unknown,
  set: CtxSet,
  tagResponseBody: ResponseBodyTagOption,
  statics: StaticResponseHeaders | undefined,
  request: Request | undefined,
  unstamped = false,
): Response {
  // The static tier only changes WHICH prebuilt header shape the branches below reach for: the
  // request's own headers are folded on top of the declared defaults once, here.
  const own = headersInit(set)
  // Bun copies a prebuilt Headers in one native step: writing each default costs several times more.
  // So a record over declared defaults is only copied here, and merged when the Response needs it.
  const overrides =
    IS_BUN &&
    statics !== undefined &&
    own !== undefined &&
    !(own instanceof Headers) &&
    typeof result === "object" &&
    result !== null
      ? { ...own }
      : undefined
  let headers: Record<string, string> | Headers | undefined
  if (statics === undefined) {
    headers = own
  } else if (own instanceof Headers) {
    // Defaults fold into the request's record before the cookies join: a value the request set that
    // equals an enclosing scope's default is still the request's, which a Headers cannot show.
    headers = new Headers(withStaticHeaderInit(set._headers, statics))
    for (const cookie of set._cookies!) headers.append("set-cookie", cookie)
  } else if (overrides === undefined) {
    headers = withStaticHeaderInit(own, statics)
  }
  // Read after the headers and before serializing: a header may be a getter that writes the status,
  // and a `toJSON` may write c.set.
  const status = set.status ?? (result === undefined ? 204 : 200)
  if (overrides !== undefined) {
    if (!isBodylessStatus(status)) {
      // A body hook needs the text, so build from it; otherwise the runtime serializes.
      const body = tagResponseBody ? jsonText(result) : undefined
      const response =
        body === undefined
          ? jsonResponse(result, { status, headers: statics!.responseJsonInit200().headers! })
          : new Response(body, { status, headers: statics!.jsonHeaders })
      for (const name of Object.keys(overrides)) {
        // `undefined` leaves the default in place, as merging the two records does.
        if (overrides[name] !== undefined) response.headers.set(name, overrides[name])
      }
      return body === undefined
        ? withBody(response, unstamped)
        : tagged(response, body, tagResponseBody)
    }
    headers = withStaticHeaderInit(overrides, statics!)
  }
  const jsonCtHeaders = statics === undefined ? JSON_CT_HEADERS : statics.jsonHeaders
  if (status === 204 || status === 205 || status === 304) {
    return ownedBy(
      new Response(null, headers === undefined ? { status } : { status, headers }),
      request,
    )
  }
  // A record here means the request set headers of its own (`own`) and queued no cookies.
  if (
    own !== undefined &&
    headers !== undefined &&
    !(headers instanceof Headers) &&
    (IS_BUN || IS_DENO) &&
    !tagResponseBody &&
    typeof result === "object" &&
    result !== null
  ) {
    return jsonResponseWithOwnHeaders(result, status, headers, unstamped)
  }
  if (own === undefined && result !== undefined) {
    const body: string | undefined = jsonText(result)
    if (body !== undefined) {
      const rendered =
        statics === undefined && request !== undefined && typeof tagResponseBody === "object"
          ? tagResponseBody.renderJson?.(body, status, request, unstamped, tagResponseBody)
          : undefined
      if (rendered !== undefined) return rendered
      const init: ResponseInit =
        status === 200
          ? (statics?.jsonInit200 ?? JSON_INIT_200)
          : { status, headers: jsonCtHeaders }
      return tagged(
        statics === undefined
          ? // lgtm [js/stack-trace-exposure] the serialized body is not a caught error stack.
            new Response(body, init)
          : staticJsonResponse(body, status, statics, JSON_CONTENT_TYPE, init),
        body,
        tagResponseBody,
        unstamped,
      )
    }
  }
  const init: ResponseInit = headers === undefined ? { status } : { status, headers }
  if (result === undefined) return ownedBy(new Response(null, init), request)
  if (tagResponseBody) {
    const body: string | undefined = jsonText(result)
    if (body !== undefined) {
      const response =
        IS_DENO && !(headers instanceof Headers)
          ? denoResponseWithJsonBody(body, status, headers!, JSON_CONTENT_TYPE)
          : // lgtm [js/stack-trace-exposure] the serialized body is not a caught error stack.
            new Response(body, { status, headers: withJsonContentType(headers) })
      return tagged(
        response,
        body,
        typeof tagResponseBody === "object" ? tagResponseBody : undefined,
      )
    }
  }
  if (IS_DENO && headers !== undefined && !(headers instanceof Headers)) {
    // Deno's own `Response.json` then header writes measured ~10% under stringify, construction and
    // the same writes plus a content-type one; a declared content-type still overrides the default.
    return jsonResponseWithOwnHeaders(result, status, headers, unstamped)
  }
  return withBody(jsonResponse(result, init), unstamped)
}
/** What a handler's Response renders as when its body was already sent: a runtime refuses to send it
 * again, and the headers it carries were written for the request it already answered. */
export const SENT_BODY = plainError(500, "internal_error")
