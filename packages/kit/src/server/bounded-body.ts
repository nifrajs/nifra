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
/** Parse a decimal byte count, distinguishing malformed input from overflow. */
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

/** Check declared and delivered bytes before returning a complete request body. */
export async function readBoundedBytes(
  source: BodySource,
  maxBytes: number,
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
    const bytesReader = req.bytes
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
