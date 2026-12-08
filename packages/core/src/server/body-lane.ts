/**
 * The shared framed body parser. Kept separate from RequestContext so compact edge consumers can
 * reuse the exact trust-boundary lane without bundling the full context implementation (cookies,
 * deferred responses, and request helpers).
 */
import { isSameOriginForm } from "../internal/same-origin.ts"
import { drainCapped, hasTrustedBodyFraming, parseContentLength, RAW_BODY_READERS } from "./body.ts"
import { plainError } from "./http.ts"
import { guardParsedValue, type ProtoPoisoning, parseJsonGuarded } from "./proto-guard.ts"
import { isJsonMediaType, isUrlEncodedForm, readBoundedForm } from "./query.ts"
import {
  headerOf,
  isResponseResult,
  preDecodedBody,
  type ResponseResult,
  TEXT_DECODER,
} from "./runtime-core.ts"
import type { MaybePromise, RequestSource } from "./server.ts"

type JsonResultContinuation<T> = (result: unknown | ResponseResult) => T | Promise<T>
type JsonErrorContinuation<T> = (error: unknown) => T | Promise<T>

type FramedJsonSource = RequestSource & {
  readonly bytes?: () => Promise<Uint8Array>
  readonly text?: () => Promise<string>
  readonly jsonWithByteLength?: () => Promise<{
    readonly value: unknown
    readonly byteLength: number
  }>
  /**
   * A source that already holds the whole body (a transport that buffered it before dispatch) parses
   * it on the spot: the parsed value and the delivered byte count, or `undefined` when the body is
   * not in hand yet. Throws on malformed JSON. It lets the lane run to the handler with no promise.
   */
  readonly jsonNow?: () => { readonly value: unknown; readonly byteLength: number } | undefined
}

// Every lane calls `onResult` outside its parse guard: a throw from the continuation is the app's,
// and must never come back to the client as `invalid_json`.
const INVALID_JSON = (): ResponseResult => plainError(400, "invalid_json")
// A parameter, not a closure over the caller's `settle`: capturing it there costs every call a scope object.
const fromBuffer =
  <T>(settle: (bytes: Uint8Array) => T) =>
  (buffer: ArrayBuffer): T =>
    settle(new Uint8Array(buffer))

// `Deno.serve`'s own `Request.json()` keeps a leading UTF-8 byte order mark that its `text()` and every
// other runtime's `json()` drop, so it refuses a body they parse. Deno uses `text()` for an
// untouched, runtime-framed request, or decodes the checked bytes below for other sources.
const nativeJsonKeepsBom = "Deno" in globalThis

/** The runtime's own `json()` on a body whose framing it vouches for, then the poisoning guard. */
function readNativeJson<T>(
  raw: RequestSource,
  protoPoisoning: ProtoPoisoning,
  onValue: (value: unknown) => T | Promise<T>,
  onRefused: (refused: ResponseResult) => T | Promise<T>,
): Promise<T> {
  return raw.json().then(
    (parsed) => {
      let guarded: unknown
      try {
        guarded = guardParsedValue(parsed, protoPoisoning)
      } catch {
        return onRefused(INVALID_JSON())
      }
      return onValue(guarded)
    },
    () => onRefused(INVALID_JSON()),
  )
}

/** The value as it is, for a lane with no continuation. */
const same = (value: unknown): unknown => value

/** The shared tail of the parsed-JSON lanes: the byte-count refusal, the poisoning guard, then the
 * continuation. Explicit parameters, not a closure, so a POST allocates nothing for it. */
function settleParsed<T>(
  value: unknown,
  byteLength: number,
  length: number,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning,
  onResult: JsonResultContinuation<T> | undefined,
): unknown {
  if (byteLength > length || byteLength > maxBytes) {
    const refused = plainError(413, "payload_too_large")
    return onResult === undefined ? refused : onResult(refused)
  }
  let guarded: unknown
  try {
    guarded = guardParsedValue(value, protoPoisoning)
  } catch {
    guarded = INVALID_JSON()
  }
  return onResult === undefined ? guarded : onResult(guarded)
}

/** Read a JSON source with the declared-length precheck, delivered-byte recheck, streaming cap, and
 * prototype-poisoning guard in one lane. */
export function readBoundedJsonSource(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning?: ProtoPoisoning,
): Promise<unknown | ResponseResult>
export function readBoundedJsonSource<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning,
  onResult: JsonResultContinuation<T>,
  onError: JsonErrorContinuation<T>,
): Promise<T>
export function readBoundedJsonSource<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning = "reject",
  onResult?: JsonResultContinuation<T>,
  onError?: JsonErrorContinuation<T>,
): Promise<unknown | ResponseResult | T> {
  let settled: MaybePromise<unknown | ResponseResult | T>
  try {
    settled = readBoundedJsonNow(req, maxBytes, protoPoisoning, onResult, onError)
  } catch (error) {
    // The continuation ran synchronously on a ready body: its throw is still this promise's rejection.
    return Promise.reject(error)
  }
  return settled instanceof Promise ? settled : Promise.resolve(settled)
}

/**
 * {@link readBoundedJsonSource} for a caller that takes its answer synchronously when the source can
 * give it: a source that already holds its whole body (`jsonNow`) runs the lane, the continuation
 * included, with no promise. Every other source answers with a promise, as before.
 */
export function readBoundedJsonNow<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning,
  onResult: JsonResultContinuation<T>,
  onError: JsonErrorContinuation<T>,
): MaybePromise<T>
export function readBoundedJsonNow<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning?: ProtoPoisoning,
  onResult?: JsonResultContinuation<T>,
  onError?: JsonErrorContinuation<T>,
): MaybePromise<unknown | ResponseResult | T>
export function readBoundedJsonNow<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning = "reject",
  onResult?: JsonResultContinuation<T>,
  onError?: JsonErrorContinuation<T>,
): MaybePromise<unknown | ResponseResult | T> {
  const preDecoded = preDecodedBody(req)
  if (preDecoded !== undefined) {
    const value =
      preDecoded.byteLength > maxBytes ? plainError(413, "payload_too_large") : preDecoded.value
    return onResult === undefined ? Promise.resolve(value) : onResult(value)
  }

  const raw = ((req as { [RAW_BODY_READERS]?: RequestSource })[RAW_BODY_READERS] ??
    req) as FramedJsonSource
  const declared = headerOf(req, "content-length")
  if (declared !== null) {
    const length = parseContentLength(declared)
    if (length === undefined)
      return onResult === undefined
        ? Promise.resolve(plainError(400, "invalid_content_length"))
        : onResult(plainError(400, "invalid_content_length"))
    if (length > maxBytes)
      return onResult === undefined
        ? Promise.resolve(plainError(413, "payload_too_large"))
        : onResult(plainError(413, "payload_too_large"))

    // A trusted runtime frame makes Content-Length the byte bound. Wrapped or untrusted sources
    // must keep the delivered-byte check below, and chunked bodies must keep the streaming cap.
    if (
      nativeJsonKeepsBom &&
      raw === req &&
      hasTrustedBodyFraming(req) &&
      raw.text !== undefined &&
      headerOf(req, "transfer-encoding") === null
    ) {
      return raw.text().then(
        (text) => {
          let parsed: unknown
          try {
            parsed = parseJsonGuarded(text, protoPoisoning)
          } catch {
            parsed = INVALID_JSON()
          }
          return onResult === undefined ? parsed : onResult(parsed)
        },
        () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON())),
      )
    }

    if (hasTrustedBodyFraming(req) && !nativeJsonKeepsBom) {
      const settled = onResult ?? same
      return readNativeJson(raw, protoPoisoning, settled, settled)
    }

    if (headerOf(req, "transfer-encoding") === null) {
      const now = raw.jsonNow
      if (now !== undefined) {
        let ready: { readonly value: unknown; readonly byteLength: number } | undefined
        let malformed = false
        try {
          ready = now.call(raw)
        } catch {
          malformed = true
        }
        if (malformed) {
          return onResult === undefined ? Promise.resolve(INVALID_JSON()) : onResult(INVALID_JSON())
        }
        if (ready !== undefined) {
          const settled = settleParsed(
            ready.value,
            ready.byteLength,
            length,
            maxBytes,
            protoPoisoning,
            onResult,
          )
          return onResult === undefined ? Promise.resolve(settled) : settled
        }
      }
      const jsonWithByteLength = raw.jsonWithByteLength
      if (jsonWithByteLength !== undefined) {
        return jsonWithByteLength.call(raw).then(
          ({ value, byteLength }) =>
            settleParsed(value, byteLength, length, maxBytes, protoPoisoning, onResult),
          () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON())),
        )
      }

      const settle = (bytes: Uint8Array) => {
        if (bytes.byteLength > length || bytes.byteLength > maxBytes) {
          return onResult === undefined
            ? plainError(413, "payload_too_large")
            : onResult(plainError(413, "payload_too_large"))
        }
        let parsed: unknown
        try {
          parsed = parseJsonGuarded(TEXT_DECODER.decode(bytes), protoPoisoning)
        } catch {
          parsed = INVALID_JSON()
        }
        return onResult === undefined ? parsed : onResult(parsed)
      }
      const refuse = () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON()))
      const bytesReader = raw.bytes
      if (bytesReader !== undefined) return bytesReader.call(raw).then(settle, refuse)
      return raw.arrayBuffer().then(fromBuffer(settle), refuse)
    }
  }

  const body = raw.body
  // A body off a client's connection that fails mid-read is refused as this lane's other failures
  // are; one built in this process, or a stream the app already holds, keeps its error.
  const refuseFailedRead = body !== null && !body.locked && hasTrustedBodyFraming(req)
  const streamed =
    body === null
      ? Promise.resolve<unknown | ResponseResult>(plainError(400, "invalid_json"))
      : drainCapped(body, maxBytes).then(
          (drained) => {
            if (!drained.ok) return plainError(413, "payload_too_large")
            try {
              return parseJsonGuarded(TEXT_DECODER.decode(drained.bytes), protoPoisoning)
            } catch {
              return plainError(400, "invalid_json")
            }
          },
          refuseFailedRead ? INVALID_JSON : undefined,
        )
  return onResult === undefined ? streamed : streamed.then(onResult, onError)
}

/**
 * Brand under which a body schema carries its own reader for a media type the built-in lanes do not
 * parse. A registered symbol, so a schema branded by one copy of this module is read by another.
 */
export const SCHEMA_BODY_READER: unique symbol = Symbol.for("nifra.body.schemaReader")

/**
 * A schema-carried body reader. It receives the request's own `content-type`, the route's byte cap,
 * and the app's prototype-poisoning policy, and owns all three: it answers the value to validate, or
 * the rejection to send (a `415` for a media type it does not read).
 */
export type SchemaBodyReader = ((
  source: RequestSource,
  contentType: string,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
) => Promise<unknown | ResponseResult>) & {
  /** The media types a reader declares it reads, for the documents generated from a route. */
  readonly mediaTypes?: readonly string[]
}

/**
 * Origins besides the request's own whose HTML forms may post a body: exact origins, or a function
 * that receives the request's `Origin`.
 */
export type FormOrigins = ReadonlyArray<string> | ((origin: string) => boolean)

/** The media types a cross-site HTML form can send with the visitor's cookies and no preflight. */
function isFormMediaType(contentType: string): boolean {
  const semi = contentType.indexOf(";")
  const essence = (semi === -1 ? contentType : contentType.slice(0, semi)).trim().toLowerCase()
  return (
    essence === "application/x-www-form-urlencoded" ||
    essence === "multipart/form-data" ||
    essence === "text/plain"
  )
}

function formOriginAllowed(source: RequestSource, formOrigins: FormOrigins | undefined): boolean {
  const origin = headerOf(source, "origin")
  if (isSameOriginForm(origin, headerOf(source, "sec-fetch-site"), source)) {
    return true
  }
  if (origin === null || formOrigins === undefined) return false
  return typeof formOrigins === "function"
    ? formOrigins(origin) === true
    : formOrigins.includes(origin)
}

/** A route that needs {@link crossSiteFormRefused} ahead of its lanes: an unsafe method with no
 * `schema.body`. A body schema reads its body through {@link readBodyFramed}, which refuses a
 * cross-site form itself; a route without one reads nothing, so nothing else would. */
export const guardsBodylessForm = (method: string, hasBodySchema: boolean): boolean =>
  !hasBodySchema && !/^(?:GET|HEAD|OPTIONS|TRACE|QUERY)$/i.test(method)

// Schemes a browser keeps in its HTTP-auth cache and re-attaches to a credentialed cross-site request
// on its own, so a page can send one with no preflight. Any other `Authorization` value has to be set
// by script, and a cross-origin script cannot set it without a preflight that CORS has judged.
const BROWSER_MANAGED_AUTH = /^(?:basic|digest|negotiate|ntlm)\b/i

/** Whether a request is a cross-site post that {@link readBodyFramed} would refuse, or one a page can
 * send the same way: a form media type, or no content type at all (`fetch` with `no-cors`). A request
 * with no content type that carries an `Authorization` header other than a browser-managed scheme
 * (Basic, Digest, Negotiate, NTLM) passes: script-set, it forced a preflight, so the app's CORS policy
 * has already judged its origin. Fetch Metadata can reject a browser request without an `Origin`;
 * callers that send neither header still pass. */
export const crossSiteFormRefused = (
  source: RequestSource,
  formOrigins: FormOrigins | undefined,
): boolean => {
  const origin = headerOf(source, "origin")
  const site = headerOf(source, "sec-fetch-site")
  if (site === "same-origin" || (origin === null && isSameOriginForm(origin, site, source))) {
    return false
  }
  const type = headerOf(source, "content-type") ?? ""
  const authorization = type === "" ? headerOf(source, "authorization") : null
  return (
    (type === ""
      ? authorization === null || BROWSER_MANAGED_AUTH.test(authorization)
      : isFormMediaType(type)) && !formOriginAllowed(source, formOrigins)
  )
}

/**
 * The shared content-type dispatcher around the JSON and urlencoded lanes. A `bodySchema` branded
 * with {@link SCHEMA_BODY_READER} takes every other media type; JSON and urlencoded bodies keep
 * their lanes whatever the schema carries. A form media type whose `Origin` is another site's, and
 * not one of `formOrigins`, is refused with `403` before the body is read.
 */
export function readBodyFramed<T>(...args: FramedBodyArgs<T>): Promise<T> {
  let settled: MaybePromise<T>
  try {
    settled = readBodyFramedNow<T>(...args)
  } catch (error) {
    // A continuation that throws after a synchronous read still reaches `.catch` as a rejection.
    return Promise.reject(error)
  }
  return settled instanceof Promise ? settled : Promise.resolve(settled)
}

/**
 * The arguments of {@link readBodyFramed}: the request, the byte cap and the prototype-poisoning
 * policy; the continuation for a parsed body, the wrapper for a refusal and the one for an error;
 * then the route's body schema and the origins a form may come from.
 */
export type FramedBodyArgs<T> = [
  source: RequestSource,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
  onParsed: (parsed: unknown) => MaybePromise<T>,
  wrapResponse: (response: Response | ResponseResult) => T,
  onError: (err: unknown) => MaybePromise<T>,
  bodySchema?: object,
  formOrigins?: FormOrigins,
]

/** {@link readBodyFramed} that answers synchronously when the source already holds its body.
 * Positional parameters on purpose: a rest tuple costs an array walk on every request with a body. */
export function readBodyFramedNow<T>(
  source: FramedBodyArgs<T>[0],
  maxBodyBytes: FramedBodyArgs<T>[1],
  protoPoisoning: FramedBodyArgs<T>[2],
  onParsed: FramedBodyArgs<T>[3],
  wrapResponse: FramedBodyArgs<T>[4],
  onError: FramedBodyArgs<T>[5],
  bodySchema?: FramedBodyArgs<T>[6],
  formOrigins?: FramedBodyArgs<T>[7],
): MaybePromise<T> {
  const contentType = headerOf(source, "content-type") ?? ""
  // A body a transport codec decoded keeps its media type; the JSON lane below takes its value.
  if (!isJsonMediaType(contentType) && preDecodedBody(source) === undefined) {
    // JSON needs a preflight, so CORS judges it; a form body reaches here from any site with cookies.
    if (isFormMediaType(contentType) && !formOriginAllowed(source, formOrigins)) {
      return wrapResponse(plainError(403, "forbidden_origin"))
    }
    if (isUrlEncodedForm(contentType)) {
      return readBoundedForm(source, maxBodyBytes).then(
        (form) => (isResponseResult(form) ? wrapResponse(form) : onParsed(form)),
        onError,
      ) as Promise<T>
    }
    const reader =
      bodySchema === undefined
        ? undefined
        : (bodySchema as { readonly [SCHEMA_BODY_READER]?: SchemaBodyReader })[SCHEMA_BODY_READER]
    if (typeof reader === "function") {
      try {
        return reader(source, contentType, maxBodyBytes, protoPoisoning).then(
          (parsed) => (isResponseResult(parsed) ? wrapResponse(parsed) : onParsed(parsed)),
          onError,
        ) as Promise<T>
      } catch (err) {
        return Promise.resolve(onError(err))
      }
    }
    return wrapResponse(plainError(415, "unsupported_media_type"))
  }
  try {
    // The ordinary request off a runtime's own parser, with no closure between the read and the
    // continuations. Anything else, every refusal included, is the full lane's.
    if (
      !nativeJsonKeepsBom &&
      hasTrustedBodyFraming(source) &&
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a symbol slot only this package writes, absent on any other source.
      (source as { [RAW_BODY_READERS]?: unknown })[RAW_BODY_READERS] === undefined &&
      preDecodedBody(source) === undefined
    ) {
      const declared = headerOf(source, "content-length")
      const length = declared === null ? undefined : parseContentLength(declared)
      if (length !== undefined && length <= maxBodyBytes) {
        return readNativeJson(source, protoPoisoning, onParsed, wrapResponse)
      }
    }
    return readBoundedJsonNow(
      source,
      maxBodyBytes,
      protoPoisoning,
      (parsed) => (isResponseResult(parsed) ? wrapResponse(parsed) : onParsed(parsed)),
      onError,
    )
  } catch (err) {
    return Promise.resolve(onError(err))
  }
}
