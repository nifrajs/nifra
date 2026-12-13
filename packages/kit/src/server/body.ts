import type { BoundedReadFailure, RawBodyReaders } from "./bounded-body.ts"
import {
  BAD_LENGTH,
  hasTrustedBodyFraming,
  markTrustedBodyFraming,
  parseContentLength,
  RAW_BODY_READERS,
  readBoundedBytes,
  TOO_LARGE,
} from "./bounded-body.ts"
import { jsonError } from "./http.ts"
import { carryToCopy } from "./request-local.ts"

export type { BoundedReadFailure, RawBodyReaders } from "./bounded-body.ts"
export {
  assertByteLimit,
  DEFAULT_MAX_BODY_BYTES,
  drainCapped,
  hasTrustedBodyFraming,
  markTrustedBodyFraming,
  parseContentLength,
  RAW_BODY_READERS,
  rawBodySourceOf,
  readBoundedBytes,
  UNLIMITED_BODY_BYTES,
} from "./bounded-body.ts"

/** A capped request/source is capped exactly once; re-entry is a no-op. */
const TRANSPORT_CAPPED = new WeakSet<object>()
const CAP_DECODER = new TextDecoder()
const CLIENT_BODY_ERRORS = new WeakMap<WeakKey, "invalid_json" | "invalid_form">()
/** The 400 code for a request body a capped reader could not parse, or `undefined` for any other error. */
export const clientBodyErrorCode = (err: unknown): "invalid_json" | "invalid_form" | undefined =>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: WeakMap.get returns undefined for every non-key, including primitives.
  CLIENT_BODY_ERRORS.get(err as WeakKey)
function parseClientJson(bytes: Uint8Array): unknown {
  try {
    return JSON.parse(CAP_DECODER.decode(bytes))
  } catch (error) {
    if (error instanceof Error) CLIENT_BODY_ERRORS.set(error, "invalid_json")
    throw error
  }
}
function clientFormError(error: unknown): never {
  if (error instanceof Error) CLIENT_BODY_ERRORS.set(error, "invalid_form")
  throw error
}
/** Key under which the dispatcher marks a source with its route's transport byte cap. */
const TRANSPORT_CAP = Symbol("nifra.body.transportCap")
/** The transport cap's over-cap rejection: the flat error a shadowed direct reader throws (and the
 * capped `body` stream errors with). The lifecycle already treats a thrown `Response` as control
 * flow (the `c.boundedBody` contract), so an over-cap direct read answers 413 like every other cap. */
function transportCapError(failure: BoundedReadFailure): Response {
  return jsonError(failure.status, failure.error)
}
/** Create a stream-capped request while retaining its request-local scope. */
export function capBodyBytes(request: Request, maxBytes: number): Request {
  const body = request.body
  if (body === null) return request
  const declared = request.headers.get("content-length")
  const length = declared === null ? 0 : parseContentLength(declared)
  let total = 0
  const init: RequestInit & { duplex: "half" } = {
    body: body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        start(controller) {
          if (length === undefined || length > maxBytes)
            controller.error(transportCapError(length === undefined ? BAD_LENGTH : TOO_LARGE))
        },
        transform(chunk, controller) {
          total += chunk.byteLength
          if (total > maxBytes) controller.error(transportCapError(TOO_LARGE))
          else controller.enqueue(chunk)
        },
      }),
    ),
    duplex: "half",
  }
  const capped = new Request(request, init)
  carryToCopy(request, capped)
  return capped
}
/** First matching own-or-inherited descriptor, so instance shadows and prototype accessors both resolve. */
function descriptorOf(target: object, key: string): PropertyDescriptor | undefined {
  let current: object | null = target
  while (current !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key)
    if (descriptor !== undefined) return descriptor
    current = Object.getPrototypeOf(current)
  }
  return undefined
}
/** An `ArrayBuffer` spanning exactly `bytes`, without a copy when the view already owns its buffer. */
function exactArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The request readers return ordinary ArrayBuffers or stream chunks backed by those buffers.
  const buffer = bytes.buffer as ArrayBuffer
  return bytes.byteOffset === 0 && bytes.byteLength === buffer.byteLength
    ? buffer
    : buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
}
/** The two members of a raw body stream {@link cappedStreamOf} uses. */
interface RawStream {
  getReader(): unknown
  cancel(reason?: unknown): Promise<void>
}
// Deno's `process.env` throws without `--allow-env`, so the dev guard in `capRequestBodyReads` asks
// `typeof Deno` first: a bare typeof is pure, so a production `NODE_ENV` define folds the guard away.
declare const Deno: unknown
/** Dev only: `body`, recording the first reader user code takes from it through the capped getter. */
function markedOnRead(body: ReadableStream<Uint8Array>, mark: () => void): RawStream {
  return {
    getReader: () => {
      mark()
      return body.getReader()
    },
    cancel: (reason) => body.cancel(reason),
  }
}

function spendRaw(raw: RawBodyReaders): void {
  const spent = (): never => {
    throw new TypeError(
      "[nifra] c.req.body was read as a stream; read it with c.req.bytes() in a hook",
    )
  }
  Object.assign(raw, { arrayBuffer: spent, bytes: spent, json: spent })
  Object.defineProperty(raw, "body", { get: spent })
}
/** A pass-through stream that errors (with `reject` of a 413) once more than `maxBytes` flow through. */
function cappedStreamOf(
  body: RawStream,
  maxBytes: number,
  reject: (failure: BoundedReadFailure) => unknown,
): ReadableStream<Uint8Array> {
  interface CappedReader {
    read(): Promise<{ done: false; value: Uint8Array } | { done: true; value?: undefined }>
    cancel(reason?: unknown): Promise<void>
  }
  let reader: CappedReader | undefined
  let total = 0
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Both runtime default readers expose the read and cancel methods used here.
        reader ??= body.getReader() as CappedReader
        const active = reader
        const { done, value } = await active.read()
        if (done) {
          controller.close()
          return
        }
        total += value.byteLength
        if (total > maxBytes) {
          // Not awaited, as in drainCapped: on a teed body the cancel settles only once the other
          // branch is read or cancelled too, and the 413 must not wait for an unread clone.
          active.cancel().catch(() => {})
          controller.error(reject(TOO_LARGE))
          return
        }
        controller.enqueue(value)
      },
      cancel(reason) {
        return reader === undefined ? body.cancel(reason) : reader.cancel(reason)
      },
    },
    { highWaterMark: 0 },
  )
}
/** The request's own pre-shadow readers - the fallback surface when the source offers none. */
function requestBodyReaders(request: Request): RawBodyReaders {
  const bodyDescriptor = descriptorOf(request, "body")
  const raw: RawBodyReaders = {
    get headers() {
      return request.headers
    },
    get body() {
      return bodyDescriptor?.get !== undefined
        ? bodyDescriptor.get.call(request)
        : (bodyDescriptor?.value ?? null)
    },
    get bodyUsed() {
      return request.bodyUsed
    },
    arrayBuffer: request.arrayBuffer.bind(request),
    json: request.json.bind(request),
  }
  if (typeof request.bytes === "function") raw.bytes = request.bytes.bind(request)
  return raw
}
function capRequestBodyReads(request: Request, maxBytes: number, preset?: RawBodyReaders): void {
  if (TRANSPORT_CAPPED.has(request)) return
  TRANSPORT_CAPPED.add(request)
  const reject = transportCapError
  const raw = preset ?? requestBodyReaders(request)
  // The shadowed readers read through `raw`, which must still say where the body came from.
  if (hasTrustedBodyFraming(request)) markTrustedBodyFraming(raw)
  // One bounded buffer backs every shadowed reader; a second read replays it instead of failing
  // with "body already used" (a strict superset of the native one-shot contract).
  let buffered: Promise<Uint8Array> | undefined
  const cappedBytes = (): Promise<Uint8Array> => {
    if (buffered === undefined) {
      const read = readBoundedBytes(raw, maxBytes).then((result) => {
        if (!result.ok) throw reject(result)
        return result.bytes
      })
      buffered = read
      // The raw readers now replay these bytes, so a framework reader that runs after a hook read
      // `c.req` (an auth-first route's body schema) parses the same body instead of a spent stream.
      // readBoundedBytes took its reader before its first await, so it never reads the replay.
      Object.assign(raw, {
        arrayBuffer: shadowed.arrayBuffer,
        bytes: shadowed.bytes,
        json: shadowed.json,
      })
      Object.defineProperty(raw, "body", {
        get: () =>
          new ReadableStream<Uint8Array>({
            start: (controller) =>
              read.then((bytes) => {
                controller.enqueue(bytes)
                controller.close()
              }),
          }),
      })
    }
    return buffered
  }
  const shadowed: Partial<
    Record<
      | "arrayBuffer"
      | "bytes"
      | "json"
      | "text"
      | "blob"
      | "formData"
      | "clone"
      | typeof RAW_BODY_READERS,
      unknown
    >
  > = request
  shadowed[RAW_BODY_READERS] = raw
  shadowed.arrayBuffer = () => cappedBytes().then(exactArrayBuffer)
  shadowed.bytes = () => cappedBytes().then((bytes) => bytes.slice())
  shadowed.json = () => cappedBytes().then(parseClientJson)
  shadowed.text = () => cappedBytes().then((bytes) => CAP_DECODER.decode(bytes))
  shadowed.blob = () =>
    cappedBytes().then(
      (bytes) =>
        new Blob([exactArrayBuffer(bytes)], {
          type: request.headers.get("content-type") ?? "",
        }),
    )
  shadowed.formData = () =>
    cappedBytes().then((bytes) =>
      new Response(exactArrayBuffer(bytes), {
        headers: { "content-type": request.headers.get("content-type") ?? "" },
      })
        .formData()
        .catch(clientFormError),
    )
  // `clone()` must not mint an uncapped escape hatch: the clone gets the same cap.
  if (typeof request.clone === "function") {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the Node overload names undici Request but a native clone keeps its runtime prototype.
    const rawClone = request.clone.bind(request) as () => Request
    shadowed.clone = () => {
      const clone = rawClone()
      capRequestBodyReads(clone, maxBytes)
      return clone
    }
  }
  let cappedBody: ReadableStream<Uint8Array> | null | undefined
  Object.defineProperty(request, "body", {
    configurable: true,
    get(): ReadableStream<Uint8Array> | null {
      if (cappedBody === undefined) {
        const rawBody = raw.body
        cappedBody =
          rawBody === null
            ? null
            : cappedStreamOf(
                typeof Deno === "undefined" && process.env.NODE_ENV !== "production"
                  ? markedOnRead(rawBody, () => {
                      // After a buffered read the getter streams a replay, which spends nothing.
                      if (buffered === undefined) spendRaw(raw)
                    })
                  : rawBody,
                maxBytes,
                reject,
              )
      }
      return cappedBody
    },
  })
}
/** Defer installing the direct-read limit until application code accesses the request. */
export function markTransportCap(source: object, maxBytes: number): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Dispatch owns this private cap slot on each extensible request source.
  ;(source as { [TRANSPORT_CAP]?: number })[TRANSPORT_CAP] = maxBytes
}
/** The cap {@link markTransportCap} set on `source`, for a copy that must keep it. */
export function transportCapOf(source: object): number | undefined {
  const cap: unknown = Reflect.get(source, TRANSPORT_CAP)
  return typeof cap === "number" ? cap : undefined
}
/** Shadow native readers on the same request so identity and transport metadata survive. */
export function applyTransportCap(source: object, request: Request): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Dispatch supplies the optional cap and adapters supply raw readers under the same contract.
  const transport = source as {
    [TRANSPORT_CAP]?: number
    rawBodyReaders?: () => RawBodyReaders
    [RAW_BODY_READERS]?: RawBodyReaders
  }
  const maxBytes = transport[TRANSPORT_CAP]
  // The capped check comes BEFORE the body probe: post-cap, `request.body` is the shadowed getter,
  // and re-reading it on every `c.req` access would rebuild capped state for nothing.
  if (maxBytes === undefined || TRANSPORT_CAPPED.has(request)) return
  const provide = transport.rawBodyReaders
  const preset = provide === undefined ? undefined : provide.call(source)
  // A bodiless request is capped too: its `json()` must fail the way a capped one does, as a client
  // input error, and Bun.serve hands over `Content-Length: 0` with no body where others give one.
  capRequestBodyReads(request, maxBytes, preset)
  // A wrapper source (Node's lazy source) delegates its own body readers to the request once it
  // materializes - which are now the shadowed ones. Mirror the raw-reader stash onto the source so
  // framework readers (`rawBodySourceOf(source)`) keep reading pre-shadow there too.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: capRequestBodyReads installs the private reader slot before this lookup.
  const raw = (request as { [RAW_BODY_READERS]?: RawBodyReaders })[RAW_BODY_READERS]
  if (source !== request && raw !== undefined) {
    transport[RAW_BODY_READERS] = raw
  }
}
