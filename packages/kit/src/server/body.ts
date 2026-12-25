import { jsonError } from "./http.ts"
import { assertJsonDepth, DEFAULT_MAX_JSON_DEPTH } from "./proto-guard.ts"
import { carryToCopy } from "./request-local.ts"

/** Default request-body cap shared by the full Server and the compact edge server. */
export const DEFAULT_MAX_BODY_BYTES = 1_000_000
interface BodySource {
  readonly headers: Pick<Headers, "get">
  readonly body: ReadableStream<Uint8Array> | null
  readonly bodyUsed?: boolean
  arrayBuffer(): Promise<ArrayBuffer>
  bytes?(): Promise<Uint8Array>
}
/** The pre-cap reader surface a transport-capped request stashes under {@link RAW_BODY_READERS}. */
export interface RawBodyReaders {
  readonly headers: Pick<Headers, "get">
  readonly body: ReadableStream<Uint8Array> | null
  readonly bodyUsed?: boolean
  arrayBuffer(): Promise<ArrayBuffer>
  /** Runtime-native exact-byte reader, when the request implementation exposes one. */
  bytes?(): Promise<Uint8Array>
  json(): Promise<unknown>
}
/** Read through the original transport readers so a direct-read cap cannot narrow a framework limit. */
export function rawBodySourceOf<T extends BodySource>(req: T): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The private stash supplies the same bounded reader methods as the uncapped source.
  return (req as T & { [RAW_BODY_READERS]?: T })[RAW_BODY_READERS] ?? req
}
/** Largest exact byte budget supported by the body readers. */
export const UNLIMITED_BODY_BYTES = Number.MAX_SAFE_INTEGER
/** Security/resource limits must be finite byte counts. Invalid values otherwise make `> maxBytes`
 * comparisons fail open (notably for `NaN`) and can re-enable unbounded buffering. */
export function assertByteLimit(value: number, name = "maxBytes"): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a non-negative safe integer`)
  }
}
/** Parse a decimal byte count, distinguishing malformed input from overflow. A digit run past the
 * safe-integer range returns Infinity without scanning the rest, so the body is refused as too large
 * and a hostile header costs only its leading digits. */
export function parseContentLength(value: string): number | undefined {
  if (value.length === 0) return undefined
  let length = 0
  for (let i = 0; i < value.length; i++) {
    const digit = value.charCodeAt(i) - 48
    if (digit < 0 || digit > 9) return undefined
    length = length * 10 + digit
    if (length > Number.MAX_SAFE_INTEGER) return Number.POSITIVE_INFINITY
  }
  return length
}
/** Why a bounded read refused a body: the status and the error code it is answered with. */
export type BoundedReadFailure =
  | { ok: false; status: 413; error: "payload_too_large" }
  | { ok: false; status: 400; error: "invalid_content_length" | "invalid_body" }
/** Shared refusal for a declared or delivered body exceeding its limit. */
export const TOO_LARGE: { ok: false; status: 413; error: "payload_too_large" } = {
  ok: false,
  status: 413,
  error: "payload_too_large",
}
/** Shared refusal for malformed Content-Length. */
export const BAD_LENGTH: BoundedReadFailure = {
  ok: false,
  status: 400,
  error: "invalid_content_length",
}
const UNREADABLE: BoundedReadFailure = { ok: false, status: 400, error: "invalid_body" }
/** The shared streaming byte-cap loop: read until done, or cancel + 413 once over `maxBytes`.
 * A single-chunk body (the common case for small chunked payloads) returns the runtime's own
 * chunk directly - no chunk array, no copy-merge. */
export async function drainCapped(
  body: ReadableStream<Uint8Array>,
  maxBytes: number,
): Promise<{ ok: true; bytes: Uint8Array } | typeof TOO_LARGE> {
  assertByteLimit(maxBytes)
  // The reader lock is never released: the body is read to the end or cancelled here, and nothing
  // reads it afterwards.
  const reader = body.getReader()
  let first: Uint8Array | undefined
  let rest: Uint8Array[] | undefined
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      // Not awaited: on a teed body (a `clone()` taken first) the cancel settles only once the other
      // branch is read or cancelled too, and nothing here ever reads it.
      reader.cancel().catch(() => {})
      return TOO_LARGE
    }
    if (first === undefined) {
      first = value
    } else {
      rest ??= []
      rest.push(value)
    }
  }
  if (rest === undefined) return { ok: true, bytes: first ?? new Uint8Array(0) }
  const merged = new Uint8Array(total)
  merged.set(first!, 0)
  let offset = first!.byteLength
  for (const chunk of rest) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes: merged }
}

/** A transport's read of a body it already holds, without the copy `bytes()` makes. */
const BORROWED_BYTES = Symbol.for("nifra.body.borrowedBytes")

/** Check declared and delivered bytes before returning a complete request body. `borrow` accepts the
 * transport's own bytes, so it is only for a caller that hands them on to be read, never kept. */
export async function readBoundedBytes(
  source: BodySource,
  maxBytes: number,
  borrow = false,
): Promise<{ ok: true; bytes: Uint8Array } | BoundedReadFailure> {
  assertByteLimit(maxBytes)
  const req = rawBodySourceOf(source)
  const declared = req.headers.get("content-length")
  let length: number | undefined
  if (declared !== null) {
    length = parseContentLength(declared)
    if (length === undefined) return BAD_LENGTH
    if (length > maxBytes) return TOO_LARGE
  }
  const fromClient = hasTrustedBodyFraming(source) || hasTrustedBodyFraming(req)
  if (length !== undefined && req.headers.get("transfer-encoding") === null) {
    const usedBefore = req.bodyUsed
    const borrowed = borrow
      ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: an optional reader only a transport installs, keyed by the shared symbol.
        (req as { [BORROWED_BYTES]?: () => Promise<Uint8Array> })[BORROWED_BYTES]
      : undefined
    const bytesReader = borrowed ?? req.bytes
    const reading =
      bytesReader === undefined
        ? req.arrayBuffer().then((buffer) => new Uint8Array(buffer))
        : bytesReader.call(req)
    let bytes: Uint8Array
    try {
      bytes = await reading
    } catch (error) {
      if (fromClient && usedBefore !== true && req.bodyUsed !== false) return UNREADABLE
      throw error
    }
    if (bytes.byteLength > length) return TOO_LARGE
    return { ok: true, bytes }
  }
  const body = req.body
  if (body === null) return { ok: true, bytes: new Uint8Array(0) }
  const lockedByApp = body.locked
  const draining = drainCapped(body, maxBytes)
  return fromClient && !lockedByApp ? draining.catch(() => UNREADABLE) : draining
}
/** Key under which a transport-capped request stashes its {@link RawBodyReaders}. */
export const RAW_BODY_READERS = Symbol("nifra.body.rawReaders")

const TRUSTED_FRAMING = Symbol.for("nifra.body.trustedFraming")
/** Mark a request delivered straight from a runtime HTTP parser. */
export function markTrustedBodyFraming(source: object): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The adapter sets this symbol only after verifying the transport frame.
  ;(source as { [TRUSTED_FRAMING]?: true })[TRUSTED_FRAMING] = true
}
/** True only for the runtime-framed ingress mark. */
export function hasTrustedBodyFraming(source: object): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The optional transport marker is checked against literal true.
  return (source as { [TRUSTED_FRAMING]?: true })[TRUSTED_FRAMING] === true
}

/** A capped request/source is capped exactly once; re-entry is a no-op. */
const TRANSPORT_CAPPED = new WeakSet<object>()
const CAP_DECODER = new TextDecoder()
const CLIENT_BODY_ERRORS = new WeakMap<WeakKey, "invalid_json" | "invalid_form">()
/** The 400 code for a request body a capped reader could not parse, or `undefined` for any other error. */
export const clientBodyErrorCode = (err: unknown): "invalid_json" | "invalid_form" | undefined =>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: WeakMap.get returns undefined for every non-key, including primitives.
  CLIENT_BODY_ERRORS.get(err as WeakKey)
function parseClientJson(
  bytes: Uint8Array,
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): unknown {
  try {
    const text = CAP_DECODER.decode(bytes)
    assertJsonDepth(text, maxJsonDepth)
    return JSON.parse(text)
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
/** Key under which the dispatcher marks a source with its JSON nesting depth cap. */
const TRANSPORT_JSON_DEPTH = Symbol("nifra.body.transportJsonDepth")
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
  // `maxBytes` is the server's own option, checked once when the server is built, so this per-request
  // path does not re-check it.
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
    // The platform copies a request's internal signal, which a request whose `signal` is a getter (the
    // node engine's, created on first read) does not connect to its connection.
    signal: request.signal,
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
  // The upstream reader is never released: every ending (end of stream, over the limit, an upstream
  // error, a cancel) leaves the upstream body closed, cancelled or errored, so nothing could read it
  // again. Only `body.locked` shows it.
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
function capRequestBodyReads(
  request: Request,
  maxBytes: number,
  preset?: RawBodyReaders,
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): void {
  if (TRANSPORT_CAPPED.has(request)) return
  // The cap is a configured limit (checked at construction), not request data.
  TRANSPORT_CAPPED.add(request)
  const reject = transportCapError
  const raw = preset ?? requestBodyReaders(request)
  // The shadowed readers read through `raw`, which must still say where the body came from.
  if (hasTrustedBodyFraming(request)) markTrustedBodyFraming(raw)
  // One bounded buffer backs every shadowed reader; a second read replays it instead of failing
  // with "body already used" (a strict superset of the native one-shot contract).
  let buffered: Promise<Uint8Array> | undefined
  let cappedBody: ReadableStream<Uint8Array> | null | undefined
  const cappedBytes = (): Promise<Uint8Array> => {
    if (buffered === undefined) {
      const read = readBoundedBytes(raw, maxBytes).then((result) => {
        if (!result.ok) throw reject(result)
        return result.bytes
      })
      buffered = read
      // A body wrapper made before this read sits on the stream just spent; the next access takes the
      // replay below instead.
      cappedBody = undefined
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
  // An exact whole-buffer view is returned without a copy (a tested contract, "an exact body view
  // reuses its buffer"); `bytes()` below copies.
  shadowed.arrayBuffer = () => cappedBytes().then(exactArrayBuffer)
  shadowed.bytes = () => cappedBytes().then((bytes) => bytes.slice())
  shadowed.json = () => cappedBytes().then((bytes) => parseClientJson(bytes, maxJsonDepth))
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
      capRequestBodyReads(clone, maxBytes, undefined, maxJsonDepth)
      return clone
    }
  }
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
export function markTransportCap(
  source: object,
  maxBytes: number,
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Dispatch owns these private cap slots on each extensible request source.
  const marked = source as { [TRANSPORT_CAP]?: number; [TRANSPORT_JSON_DEPTH]?: number }
  marked[TRANSPORT_CAP] = maxBytes
  marked[TRANSPORT_JSON_DEPTH] = maxJsonDepth
}
/** The cap {@link markTransportCap} set on `source`, for a copy that must keep it. */
export function transportCapOf(source: object): number | undefined {
  const cap: unknown = Reflect.get(source, TRANSPORT_CAP)
  return typeof cap === "number" ? cap : undefined
}
/** The JSON nesting depth cap {@link markTransportCap} set on `source`, for a copy that must keep it. */
export function transportJsonDepthOf(source: object): number | undefined {
  const depth: unknown = Reflect.get(source, TRANSPORT_JSON_DEPTH)
  return typeof depth === "number" ? depth : undefined
}
/** Shadow native readers on the same request so identity and transport metadata survive. */
export function applyTransportCap(source: object, request: Request): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Dispatch supplies the optional cap and adapters supply raw readers under the same contract.
  const transport = source as {
    [TRANSPORT_CAP]?: number
    [TRANSPORT_JSON_DEPTH]?: number
    rawBodyReaders?: () => RawBodyReaders
    [RAW_BODY_READERS]?: RawBodyReaders
  }
  const maxBytes = transport[TRANSPORT_CAP]
  // The capped check comes BEFORE the body probe: post-cap, `request.body` is the shadowed getter,
  // and re-reading it on every `c.req` access would rebuild capped state for nothing.
  if (maxBytes === undefined || TRANSPORT_CAPPED.has(request)) return
  const provide = transport.rawBodyReaders
  const preset = provide === undefined ? undefined : provide.call(source)
  const maxJsonDepth = transport[TRANSPORT_JSON_DEPTH] ?? DEFAULT_MAX_JSON_DEPTH
  // A bodiless request is capped too: its `json()` must fail the way a capped one does, as a client
  // input error, and Bun.serve hands over `Content-Length: 0` with no body where others give one.
  capRequestBodyReads(request, maxBytes, preset, maxJsonDepth)
  // A wrapper source (Node's lazy source) delegates its own body readers to the request once it
  // materializes - which are now the shadowed ones. Mirror the raw-reader stash onto the source so
  // framework readers (`rawBodySourceOf(source)`) keep reading pre-shadow there too.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: capRequestBodyReads installs the private reader slot before this lookup.
  const raw = (request as { [RAW_BODY_READERS]?: RawBodyReaders })[RAW_BODY_READERS]
  if (source !== request && raw !== undefined) {
    transport[RAW_BODY_READERS] = raw
  }
}
