import type { MaybePromise, RequestSource } from "../types.ts"
import { drainCapped, hasTrustedBodyFraming, parseContentLength, RAW_BODY_READERS } from "./body.ts"
import { type FormOrigins, formOriginAllowed, isFormMediaType } from "./form-origin.ts"
import { plainError } from "./http.ts"
import type { ProtoPoisoning } from "./proto-guard.ts"
import {
  assertJsonDepth,
  DEFAULT_MAX_JSON_DEPTH,
  guardParsedValue,
  parseJsonGuarded,
} from "./proto-guard.ts"
import { isJsonMediaType, isUrlEncodedForm, readBoundedForm } from "./query.ts"
import type { DenoSlots, ResponseResult } from "./runtime-core.ts"
import {
  denoBufferedText,
  denoSlots,
  headerOf,
  isResponseResult,
  preDecodedBody,
  TEXT_DECODER,
} from "./runtime-core.ts"

export { crossSiteFormRefused, type FormOrigins, guardsBodylessForm } from "./form-origin.ts"

type JsonResultContinuation<T> = (result: unknown | ResponseResult) => T | Promise<T>
type JsonErrorContinuation<T> = (error: unknown) => T | Promise<T>
type FramedJsonSource = RequestSource & {
  readonly [RAW_BODY_READERS]?: FramedJsonSource
  readonly bytes?: () => Promise<Uint8Array>
  readonly text?: () => Promise<string>
  readonly jsonWithByteLength?: (
    check?: (text: string, maxDepth: number) => void,
    maxDepth?: number,
  ) => Promise<{
    readonly value: unknown
    readonly byteLength: number
  }>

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
const nativeJsonKeepsBom = "Deno" in globalThis
/** The shared tail of the parsed-JSON lanes: the byte-count refusal, the poisoning guard, then the
 * continuation. Explicit parameters, not a closure, so a POST allocates nothing for it. */
function settleParsed<T>(
  value: unknown,
  byteLength: number,
  length: number,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning,
  onResult: JsonResultContinuation<T> | undefined,
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): unknown {
  if (byteLength > length || byteLength > maxBytes) {
    const refused = plainError(413, "payload_too_large")
    return onResult === undefined ? refused : onResult(refused)
  }
  let guarded: unknown
  try {
    guarded = guardParsedValue(value, protoPoisoning, maxJsonDepth)
  } catch {
    guarded = INVALID_JSON()
  }
  return onResult === undefined ? guarded : onResult(guarded)
}
/** Capture the runtime at entry load so an isolated dispatcher can select its own BOM policy. */
export function jsonSourceReader(keepBom: boolean, slots: DenoSlots | undefined = denoSlots) {
  /** Read a JSON source with the declared-length precheck, delivered-byte recheck, streaming cap, and
   * prototype-poisoning guard in one lane. */
  function readBoundedJsonSource(
    req: RequestSource,
    maxBytes: number,
    protoPoisoning?: ProtoPoisoning,
    onResult?: undefined,
    onError?: undefined,
    maxJsonDepth?: number,
  ): Promise<unknown | ResponseResult>
  function readBoundedJsonSource<T>(
    req: RequestSource,
    maxBytes: number,
    protoPoisoning: ProtoPoisoning,
    onResult: JsonResultContinuation<T>,
    onError: JsonErrorContinuation<T>,
    maxJsonDepth?: number,
  ): Promise<T>
  function readBoundedJsonSource<T>(
    req: RequestSource,
    maxBytes: number,
    protoPoisoning: ProtoPoisoning = "reject",
    onResult?: JsonResultContinuation<T>,
    onError?: JsonErrorContinuation<T>,
    maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
  ): Promise<unknown | ResponseResult | T> {
    let settled: MaybePromise<unknown | ResponseResult | T>
    try {
      settled = readBoundedJsonNow(
        req,
        maxBytes,
        protoPoisoning,
        onResult,
        onError,
        keepBom,
        slots,
        maxJsonDepth,
      )
    } catch (error) {
      // The continuation ran synchronously on a ready body: its throw is still this promise's rejection.
      return Promise.reject(error)
    }
    return settled instanceof Promise ? settled : Promise.resolve(settled)
  }

  return readBoundedJsonSource
}
export const readBoundedJsonSource = /* @__PURE__ */ jsonSourceReader(nativeJsonKeepsBom)
/**
 * `source` itself when `source.json()` may read it as it stands: a JSON body the runtime framed, with
 * a declared length within the cap and no adapter or cap reader in front of it. Every other request
 * is for {@link readBodyFramedNow}, which also owns each refusal.
 */
export function runtimeFramedJson(
  source: RequestSource,
  maxBytes: number,
): Pick<FramedJsonSource, "json" | "text"> | undefined {
  if (nativeJsonKeepsBom || !hasTrustedBodyFraming(source)) return undefined
  const req: FramedJsonSource = source
  if (preDecodedBody(req) !== undefined || req[RAW_BODY_READERS] !== undefined) return undefined
  if (!isJsonMediaType(headerOf(req, "content-type") ?? "")) return undefined
  const declared = headerOf(req, "content-length")
  if (declared === null) return undefined
  const length = parseContentLength(declared)
  if (length === undefined || length > maxBytes) return undefined
  return req
}

/** Parse buffered JSON synchronously when available and stream under the same byte cap otherwise. */
export function readBoundedJsonNow<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning,
  onResult: JsonResultContinuation<T>,
  onError: JsonErrorContinuation<T>,
  keepBom?: boolean,
  slots?: DenoSlots,
  maxJsonDepth?: number,
): MaybePromise<T>
export function readBoundedJsonNow<T>(
  req: RequestSource,
  maxBytes: number,
  protoPoisoning?: ProtoPoisoning,
  onResult?: JsonResultContinuation<T>,
  onError?: JsonErrorContinuation<T>,
  keepBom?: boolean,
  slots?: DenoSlots,
  maxJsonDepth?: number,
): MaybePromise<unknown | ResponseResult | T>
export function readBoundedJsonNow<T>(
  req: FramedJsonSource,
  maxBytes: number,
  protoPoisoning: ProtoPoisoning = "reject",
  onResult?: JsonResultContinuation<T>,
  onError?: JsonErrorContinuation<T>,
  keepBom = nativeJsonKeepsBom,
  slots: DenoSlots | undefined = denoSlots,
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): MaybePromise<unknown | ResponseResult | T> {
  // `maxBytes` is a configured limit checked at construction; the ready-body fast path skips a
  // per-request re-check, the streaming readers below still check it.
  const preDecoded = preDecodedBody(req)
  if (preDecoded !== undefined) {
    const value =
      preDecoded.byteLength > maxBytes ? plainError(413, "payload_too_large") : preDecoded.value
    return onResult === undefined ? Promise.resolve(value) : onResult(value)
  }

  const raw = req[RAW_BODY_READERS] ?? req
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
    const needsText = maxJsonDepth > 0
    if (
      (keepBom || needsText) &&
      raw === req &&
      hasTrustedBodyFraming(req) &&
      raw.text !== undefined &&
      headerOf(req, "transfer-encoding") === null
    ) {
      if (slots !== undefined) {
        let held: string | undefined
        let parsed: unknown
        try {
          held = denoBufferedText(req, slots)
          if (held !== undefined) parsed = parseJsonGuarded(held, protoPoisoning, maxJsonDepth)
        } catch {
          parsed = INVALID_JSON()
        }
        // A refused read or parse set `parsed`; an unavailable one set neither.
        if (held !== undefined || parsed !== undefined) {
          return onResult === undefined ? Promise.resolve(parsed) : onResult(parsed)
        }
      }
      return raw.text().then(
        (text) => {
          let parsed: unknown
          try {
            parsed = parseJsonGuarded(text, protoPoisoning, maxJsonDepth)
          } catch {
            parsed = INVALID_JSON()
          }
          return onResult === undefined ? parsed : onResult(parsed)
        },
        () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON())),
      )
    }

    if (hasTrustedBodyFraming(req) && !keepBom && !needsText) {
      return raw.json().then(
        (parsed) => {
          let guarded: unknown
          try {
            guarded = guardParsedValue(parsed, protoPoisoning, maxJsonDepth)
          } catch {
            guarded = INVALID_JSON()
          }
          return onResult === undefined ? guarded : onResult(guarded)
        },
        () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON())),
      )
    }

    if (headerOf(req, "transfer-encoding") === null) {
      const now = needsText ? undefined : raw.jsonNow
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
            maxJsonDepth,
          )
          return onResult === undefined ? Promise.resolve(settled) : settled
        }
      }
      const jsonWithByteLength = raw.jsonWithByteLength
      if (jsonWithByteLength !== undefined) {
        return jsonWithByteLength
          .call(raw, needsText ? assertJsonDepth : undefined, maxJsonDepth)
          .then(
            ({ value, byteLength }) =>
              settleParsed(value, byteLength, length, maxBytes, protoPoisoning, onResult, 0),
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
          parsed = parseJsonGuarded(TEXT_DECODER.decode(bytes), protoPoisoning, maxJsonDepth)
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
  if (body === null) {
    return onResult === undefined ? Promise.resolve(INVALID_JSON()) : onResult(INVALID_JSON())
  }
  // A body off a client's connection that fails mid-read is refused as this lane's other failures
  // are; one built in this process, or a stream the app already holds, keeps its error.
  const refuseFailedRead = !body.locked && hasTrustedBodyFraming(req)
  return drainCapped(body, maxBytes).then(
    (drained) => {
      let parsed: unknown
      if (!drained.ok) {
        parsed = plainError(413, "payload_too_large")
      } else {
        try {
          parsed = parseJsonGuarded(
            TEXT_DECODER.decode(drained.bytes),
            protoPoisoning,
            maxJsonDepth,
          )
        } catch {
          parsed = INVALID_JSON()
        }
      }
      return onResult === undefined ? parsed : onResult(parsed)
    },
    refuseFailedRead
      ? () => (onResult === undefined ? INVALID_JSON() : onResult(INVALID_JSON()))
      : onResult === undefined
        ? undefined
        : onError,
  )
}
/** Shared key for a schema's optional media-type reader. */
export const SCHEMA_BODY_READER: unique symbol = Symbol.for("nifra.body.schemaReader")
/** Read a schema-specific body under the request byte and prototype policies. */
export type SchemaBodyReader = ((
  source: RequestSource,
  contentType: string,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
) => Promise<unknown | ResponseResult>) & {
  /** The media types a reader declares it reads, for the documents generated from a route. */
  readonly mediaTypes?: readonly string[]
}

/** Dispatch a request body by media type after enforcing the form origin policy. */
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
/** Arguments shared by the synchronous and promise-based framing entrypoints. */
export type FramedBodyArgs<T> = [
  source: RequestSource,
  maxBodyBytes: number,
  protoPoisoning: ProtoPoisoning,
  onParsed: (parsed: unknown) => MaybePromise<T>,
  wrapResponse: (response: Response | ResponseResult) => T,
  onError: (err: unknown) => MaybePromise<T>,
  bodySchema?: object,
  formOrigins?: FormOrigins,
  maxJsonDepth?: number,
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
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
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
      )
    }
    const reader =
      bodySchema === undefined
        ? undefined
        : // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only schema implementations can install the reader and its callable shape is checked below.
          (bodySchema as { readonly [SCHEMA_BODY_READER]?: SchemaBodyReader })[SCHEMA_BODY_READER]
    if (typeof reader === "function") {
      try {
        return reader(source, contentType, maxBodyBytes, protoPoisoning).then(
          (parsed) => (isResponseResult(parsed) ? wrapResponse(parsed) : onParsed(parsed)),
          onError,
        )
      } catch (err) {
        return Promise.resolve(onError(err))
      }
    }
    return wrapResponse(plainError(415, "unsupported_media_type"))
  }
  try {
    return readBoundedJsonNow(
      source,
      maxBodyBytes,
      protoPoisoning,
      (parsed) => (isResponseResult(parsed) ? wrapResponse(parsed) : onParsed(parsed)),
      onError,
      undefined,
      undefined,
      maxJsonDepth,
    )
  } catch (err) {
    return Promise.resolve(onError(err))
  }
}
