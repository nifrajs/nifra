import { createUnboundedRequestBudget, type RequestBudget } from "../budget.ts"
import { jsonText } from "./json-response.ts"
import type { CtxSet, RequestSource } from "./request-fields.ts"

/** Stable registry keys shared with the Node adapter's direct writer. */
export const NODE_BRIDGE_MARKER_KEYS = {
  /** A `Response` carrying its already-serialized bytes, so the Node writer emits them without a drain. */
  responseBody: "nifra.response.body",
  /** A plain-data response-result carrier the node lane renders without building a `Response`. */
  responseResult: "nifra.response.result",
  /** Proof that a header record's names are already the lowercase wire spelling. */
  lowercaseHeaderKeys: "nifra.headers.lowercase",
  /** A mounted handler's node-direct resolver entry point. */
  resolveNodeMount: "@nifrajs/core/resolve-node-mount",
} as const

// Only the response constructors have the original string. A body marked through the public
// mount API cannot supply bytes or a length for the in-process client's size check.
/** Original serialized text for in-process response length checks. */
export const residentBodyText = new WeakMap<Response, string>()

/** A handler returns a `Response` (used as-is) or any value (serialized to JSON). */
export type HandlerResult = Response | unknown

/** Match the local Fetch JSON media type without constructing a response at module load. */
export const JSON_CONTENT_TYPE =
  "Bun" in globalThis ? "application/json;charset=utf-8" : "application/json"

/** Adapter marker for a result that can render its own response. */
export const RESPONSE_RESULT = Symbol.for(NODE_BRIDGE_MARKER_KEYS.responseResult)
/** Read lazy response controls without allocating them. */
export const CONTEXT_SET = Symbol("nifra.context.set")
/** Request owning the context's transient response state. */
export const CONTEXT_REQUEST = Symbol("nifra.context.request")
/** Context slot for reading the raw search string. */
export const CONTEXT_SEARCH = Symbol("nifra.context.search")

/** Sets the idle timeout of the connection a context's request arrived on (`undefined` puts back
 * the listener's own); `false` when the serving adapter has none to set. */
export const CONTEXT_IDLE_TIMEOUT = Symbol()

/** Slot for the decoded value and original byte count supplied by a transport codec. */
export const PRE_DECODED_BODY = Symbol("nifra.body.preDecoded")

/** The stash shape under {@link PRE_DECODED_BODY}. */
export interface PreDecodedBody {
  readonly value: unknown
  /** The encoded size, so the route's own body limit still applies to a body decoded before routing. */
  readonly byteLength: number
  /** The bytes as sent and their media type: the stand-in body is not the payload, so an
   * idempotency fingerprint must be taken over these. */
  readonly encoded: Uint8Array
  readonly contentType: string
}

/** The stash a transport codec left on a request, if one decoded its body. */
export function preDecodedBody(request: object): PreDecodedBody | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only the codec lane and the idempotency prepare step define this key, each with a PreDecodedBody.
  return (request as { [PRE_DECODED_BODY]?: PreDecodedBody })[PRE_DECODED_BODY]
}

/** A JSON response represented as plain data until the selected adapter writes it. */
export interface PlainRender {
  readonly status: number
  /** Headers belonging to this render. They win over anything the request left in `c.set.headers`. */
  readonly headers?: Readonly<Record<string, string>>
  /** The body as a value, serialized by the lane that renders it. `undefined` means no body. */
  readonly body: unknown
}

/** A renderable response with optional plain data for direct writers. */
export interface ResponseResult {
  readonly [RESPONSE_RESULT]: true
  toResponse(): Response
  toNodeBody?(): {
    readonly status: number
    readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
    readonly body: string | Uint8Array
  }
  /** Present when this result can be rendered as plain data - see {@link PlainRender}. Every lane
   * checks it before `toNodeBody`/`toResponse`, so a carrier that has one never builds a `Response`. */
  readonly plain?: PlainRender
}

/** Phantom type carrying the literal status and body for client inference. */
export declare const STATUS_RESPONSE_TYPE: unique symbol

/** The type-only record of which status a reply carries and what its body is. `Checked` is what a
 * declared schema for that status is held against, when it differs from what the client reads. */
export interface StatusBrand<Code extends number, Body, Checked = Body> {
  readonly [STATUS_RESPONSE_TYPE]: {
    readonly code: Code
    readonly body: Body
    // Keyed by status so each declared schema meets only its own code; boxed so that a missing
    // body still mismatches without `exactOptionalPropertyTypes`.
    readonly byCode: Readonly<Record<Code, readonly [Checked]>>
  }
}

/** A status-bearing response whose code and body remain visible to TypeScript. */
export interface StatusResponse<Code extends number = number, Body = unknown>
  extends ResponseResult,
    StatusBrand<Code, Body> {}

/** A web `Response` whose code and body remain visible to TypeScript. */
export type TypedResponse<Code extends number, Body, Checked = Body> = Response &
  StatusBrand<Code, Body, Checked>

/** Check the shared marker and callable renderer before dispatch. */
export function isResponseResult(value: unknown): value is ResponseResult {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The optional tag must be exactly true before treating the object as a response result.
    (value as { readonly [RESPONSE_RESULT]?: unknown })[RESPONSE_RESULT] === true &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The accompanying method is checked for callability here.
    typeof (value as { readonly toResponse?: unknown }).toResponse === "function"
  )
}

/** Merge ambient response headers with explicit overrides from an early exit. */
export function plainRenderHeaders(
  own: Readonly<Record<string, string>> | undefined,
  ambient: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (own === undefined) return ambient
  if (ambient === undefined) return { ...own }
  const merged = { ...ambient }
  for (const name of Object.keys(own)) {
    const lower = name.toLowerCase()
    // Header names are case-insensitive: an explicit value replaces the ambient one in any spelling.
    for (const held of Object.keys(merged)) if (held.toLowerCase() === lower) delete merged[held]
    merged[name] = own[name]!
  }
  return merged
}
/** Whether a header record already names `target` (lowercase) in any spelling. */
export const hasHeaderName = (headers: Readonly<Record<string, string>>, target: string): boolean =>
  Object.keys(headers).some((name) => name.toLowerCase() === target)

/** Return an HTTP result that retains the status literal and body type for the client. */
export function status<const Code extends number>(
  code: Code,
  body?: undefined,
  init?: { readonly headers?: Readonly<Record<string, string>> },
): StatusResponse<Code, undefined>
export function status<const Code extends number, const Body>(
  code: Code,
  body: Body,
  init?: { readonly headers?: Readonly<Record<string, string>> },
): StatusResponse<Code, Body>
export function status(
  code: number,
  body?: unknown,
  init?: { readonly headers?: Readonly<Record<string, string>> },
): StatusResponse<number, unknown> {
  if (!Number.isInteger(code) || code < 200 || code > 599) {
    throw new RangeError(`[nifra] status(${String(code)}): HTTP status must be an integer 200-599`)
  }
  const headers = init?.headers
  const plain: PlainRender =
    headers === undefined ? { status: code, body } : { status: code, headers, body }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The numeric status and body types are phantom fields captured by the overloads.
  return {
    [RESPONSE_RESULT]: true,
    plain,
    // Only the lanes that cannot take plain data reach this - an edge runtime handed the value by a
    // caller outside the server, say. Built on demand, never on the lanes that matter.
    toResponse(): Response {
      const headers: Record<string, string> = { ...init?.headers }
      if (body === undefined || code === 204 || code === 205 || code === 304)
        return new Response(null, { status: code, headers })
      // `JSON.stringify` yields undefined for a value with no JSON form (a symbol, a function).
      const text: string | undefined = jsonText(body)
      if (text === undefined)
        throw new TypeError("[nifra] status() body has no JSON representation")
      if (!hasHeaderName(headers, "content-type")) headers["content-type"] = JSON_CONTENT_TYPE
      return new Response(text, { status: code, headers })
    },
  } as StatusResponse<number, unknown>
}

/** Whether `value` is a `Response`. Node and Deno define `Response` as an accessor global, and a
 * check that reads it costs more than rendering a small reply, so a primitive or a plain object is
 * answered without it. */
export function isResponse(value: unknown): value is Response {
  return (
    typeof value === "object" &&
    value !== null &&
    // A property load: `Object.getPrototypeOf` here measured as costly as the check it avoids.
    value.constructor !== Object &&
    value instanceof Response
  )
}

/** Materialize a transport wrapper's native request or reuse a Fetch request. */
export function requestOf(source: RequestSource): Request {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Adapters expose request on wrappers and pass native Requests directly.
  return source.request ?? (source as Request)
}

/** @internal */
export const denoSlots =
  "Deno" in globalThis ? denoRequestSlots(new Request("http://x/")) : undefined

/** @internal Deno's own slots on a `Request`, found by the names Deno gives them. */
export interface DenoSlots {
  readonly inner: symbol
  readonly headers: symbol
}

/** @internal */
export function denoRequestSlots(request: object): DenoSlots | undefined {
  let inner: symbol | undefined
  let headers: symbol | undefined
  for (const key of Object.getOwnPropertySymbols(request)) {
    if (key.description === "request") inner = key
    else if (key.description === "headers cache") headers = key
  }
  return inner === undefined || headers === undefined ? undefined : { inner, headers }
}

/** @internal The header as received, or `undefined` when only `headers` can answer. */
export function denoWireHeader(
  request: object,
  slots: DenoSlots,
  name: string,
): string | null | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only the two symbol slots are read, and each value is checked before it is used.
  const slotted = request as Record<symbol, { readonly header?: unknown } | undefined>
  if (slotted[slots.headers] !== undefined) return undefined
  const inner = slotted[slots.inner]
  if (typeof inner?.header !== "function") return undefined
  const value: unknown = inner.header(name)
  return value === null || typeof value === "string" ? value : undefined
}

/**
 * @internal The text of a body Deno has fully received, read as its own `Request.json()` reads it: in
 * one synchronous step `text()` has no equivalent of. `undefined` leaves the body unread, for a body
 * still arriving or already touched. That step keeps a byte order mark, which is dropped here.
 */
export function denoBufferedText(request: object, slots: DenoSlots): string | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only the request slot is read, and the method and its result are checked before use.
  const slotted = request as Record<symbol, { readonly consumeTextBody?: unknown } | undefined>
  const inner = slotted[slots.inner]
  if (typeof inner?.consumeTextBody !== "function") return undefined
  const text: unknown = inner.consumeTextBody()
  if (typeof text !== "string") return undefined
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** Prefer an adapter's single-header accessor to materializing the entire header list. */
export function headerOf(source: RequestSource, name: string): string | null {
  if (source.header !== undefined) return source.header(name)
  const wire = denoSlots === undefined ? undefined : denoWireHeader(source, denoSlots, name)
  return wire !== undefined ? wire : source.headers.get(name)
}

/** Off-edge `waitUntil`: run the background work fire-and-forget, never leaking an unhandled
 * rejection. Edge runtimes pass their own (Workers `ctx.waitUntil`) via the platform arg. */
export const fallbackWaitUntil = (promise: Promise<unknown>): void => {
  void promise.catch(() => {})
}

// Finalization only reads `status`, `_headers`, and `_cookies`. The user-visible mutator methods
// live on `LazyResponseControls`, created by the `c.set` getter only when user code touches it.
/** Frozen controls for requests that never set response overrides. */
export const EMPTY_RESPONSE_CONTROLS: CtxSet = Object.freeze({})

/** Reusable UTF-8 decoder for complete request bodies. */
export const TEXT_DECODER = new TextDecoder()

let neverAbortSignal: AbortSignal | undefined
let unboundedRequestBudget: RequestBudget | undefined
/** Lazily create a shared signal for operations without cancellation. */
export const getNeverAbortSignal = (): AbortSignal => {
  neverAbortSignal ??= new AbortController().signal
  return neverAbortSignal
}
/** Shared budget for requests that have no deadline. */
export const getUnboundedRequestBudget = (): RequestBudget => {
  unboundedRequestBudget ??= createUnboundedRequestBudget(getNeverAbortSignal())
  return unboundedRequestBudget
}
