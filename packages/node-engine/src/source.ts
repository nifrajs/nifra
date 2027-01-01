/** Request view backed by the zero-copy `inData` slice with lazy FFI fallback for headers/bodies. */
import type { AsyncResource } from "node:async_hooks"
import {
  FLAG_CHUNKED,
  FLAG_HAS_BODY,
  FLAG_IS_H2,
  FLAG_IS_WS_UPGRADE,
  FLAG_NO_METHOD_OVERRIDE,
  FLAG_STREAM_BODY,
  JSON_CONTENT_TYPE,
  NO_BODY,
  PAYLOAD_TOO_LARGE_BODY,
  type RustUvServer,
  STREAM_BODY_HIGH_WATER,
  STREAM_BODY_LOW_WATER,
} from "./abi.ts"
import { copyOf, NO_BODY_BYTES, parseJsonBytes } from "./headers.ts"
import { type HttpDiagnosticsHandle, SOURCE } from "./node-compat.ts"
import type { PeerCertificateInfo } from "./options.ts"
import { type ReqBodyStreamState, terminateReqBodyStream } from "./req-body-stream.ts"
import {
  EngineRequest,
  FORBIDDEN_FETCH_METHODS,
  RawMethodRequest,
  type SourcedRequest,
  StreamedRequest,
  unlimitedReaders,
} from "./requests.ts"
import { buildPeerCertificate } from "./tls.ts"

const BORROWED_BYTES = Symbol.for("nifra.body.borrowedBytes")

/** The kept bytes themselves, where they are all of their buffer. A pooled or empty one is copied:
 * its buffer is shared. */
const borrowOf = (bytes: Uint8Array): Uint8Array =>
  bytes.byteLength > 0 && bytes.byteLength === bytes.buffer.byteLength
    ? new Uint8Array(bytes.buffer)
    : copyOf(bytes)

/** Request view backed by the zero-copy `inData` slice with lazy FFI fallback for headers/bodies. */
export class RustBatchSource {
  readonly method: string
  readonly pathname: string
  readonly search: string
  aborted = false
  settled = false
  headWritten = false
  responseStatus = 200
  diag: HttpDiagnosticsHandle | undefined
  asyncScope: AsyncResource | undefined
  onAbort: (() => void) | undefined
  onWritable: (() => void) | undefined
  /** Set only under `engine.eagerRequestSignal`, so the common request keeps its shape. */
  eagerSignal: true | undefined

  private readonly server: RustUvServer
  private id: number
  private readonly flags: number
  private readonly protocol: string
  private readonly target: string
  private readonly wireTarget: string
  private readonly authority: string | undefined
  private readonly bodyLen: number
  private bodyText: string | null
  private bodyBytes: Uint8Array<ArrayBuffer> | null | undefined
  private streamState: ReqBodyStreamState | undefined
  /** The request's first `Content-Type`: `null` when it had none, `undefined` when not carried (ask the engine). */
  private readonly contentType: string | null | undefined
  private peer: string | undefined
  private peerCertChain: readonly Buffer[] | undefined
  private urlValue: string | undefined
  private headersValue: Headers | undefined
  private trailersValue: Record<string, string> | undefined
  private requestValue: Request | undefined
  private controller: AbortController | undefined
  constructor(
    server: RustUvServer,
    id: number,
    method: string,
    pathname: string,
    search: string,
    target: string,
    wireTarget: string,
    authority: string | undefined,
    flags: number,
    protocol: string,
    bodyLen: number,
    bodyText: string | null,
    bodyBytes: Uint8Array<ArrayBuffer> | null | undefined,
    contentType: string | null | undefined,
    maxBuffered: number,
  ) {
    this.server = server
    this.id = id
    this.method = method
    this.pathname = pathname
    this.search = search
    this.target = target
    this.wireTarget = wireTarget
    this.authority = authority
    this.flags = flags
    this.protocol = protocol
    this.bodyLen = bodyLen
    this.bodyText = bodyText
    this.bodyBytes = bodyBytes
    this.contentType = contentType
    if ((flags & FLAG_STREAM_BODY) !== 0) {
      this.streamState = {
        queue: [],
        queuedBytes: 0,
        paused: false,
        ended: false,
        cancelled: false,
        waiters: [],
        received: 0,
        limit: Number.POSITIVE_INFINITY,
        max: maxBuffered,
      }
    }
  }

  get urlParts(): { readonly pathname: string; readonly search: string } {
    return this
  }

  get requestId(): number {
    return this.id
  }

  /** `true` only when the engine reports the head held no method-override field. */
  get lacksMethodOverride(): boolean {
    return (this.flags & FLAG_NO_METHOD_OVERRIDE) !== 0
  }

  get isH2(): boolean {
    return (this.flags & FLAG_IS_H2) !== 0
  }

  get rawUrl(): string {
    return this.wireTarget
  }

  get isStreamingBody(): boolean {
    return this.streamState !== undefined
  }

  pushBodyChunk(chunk: Buffer | null, isLast: boolean): void {
    const state = this.streamState
    if (state === undefined || state.ended || state.cancelled) return
    if (chunk !== null && chunk.byteLength > 0) {
      state.received += chunk.byteLength
      if (state.received > state.limit) {
        this.refuseBody(state)
        return
      }
      const copy = new Uint8Array(chunk.byteLength)
      copy.set(chunk)
      if (state.controller !== undefined) {
        state.controller.enqueue(copy)
        if ((state.controller.desiredSize ?? 1) <= 0 && !state.paused && this.id >= 0) {
          state.paused = true
          this.server.pauseRequestBody(this.id)
        }
      } else {
        state.queue.push(copy)
        state.queuedBytes += copy.byteLength
        if (state.queuedBytes >= STREAM_BODY_HIGH_WATER && !state.paused && this.id >= 0) {
          state.paused = true
          this.server.pauseRequestBody(this.id)
        }
      }
    }
    if (isLast) {
      state.ended = true
      if (state.controller !== undefined) {
        state.controller.close()
      }
    }
    if (state.waiters.length > 0 && (state.queue.length > 0 || state.ended)) {
      const waiters = state.waiters.splice(0, state.waiters.length)
      for (const wake of waiters) wake(state.ended)
    }
  }

  /** Hold a streamed body to what a buffered one is held to, for a reader that keeps all of it. */
  limitBody(): void {
    const state = this.streamState
    if (state === undefined) return
    state.limit = state.max
    if (state.received > state.limit) this.refuseBody(state)
  }

  /** Fail every read of a body past its limit; what is still to arrive is read and dropped. */
  private refuseBody(state: ReqBodyStreamState): void {
    if (state.paused && this.id >= 0) {
      state.paused = false
      this.server.resumeRequestBody(this.id)
    }
    // Thrown as core's own body cap is, so an uncaught read answers 413.
    const refusal = new Response(PAYLOAD_TOO_LARGE_BODY, {
      status: 413,
      headers: { "content-type": JSON_CONTENT_TYPE },
    })
    state.refusal = refusal
    terminateReqBodyStream(state, refusal)
  }

  /** Whether `error` is this request's own size refusal, which a raw handler lets through unhandled. */
  isBodyRefusal(error: unknown): boolean {
    return error !== undefined && this.streamState?.refusal === error
  }

  release(): void {
    const reqId = this.id
    this.id = -1
    const state = this.streamState
    if (state !== undefined && !state.ended) {
      if (state.paused && reqId >= 0) {
        state.paused = false
        this.server.resumeRequestBody(reqId)
      }
      terminateReqBodyStream(state, new Error("Request stream released"))
    }
  }

  abortSignal(): AbortSignal {
    if (this.controller === undefined) {
      this.controller = new AbortController()
      if (this.aborted) this.controller.abort()
    }
    return this.controller.signal
  }

  abort(): void {
    if (this.aborted) return
    this.aborted = true
    const state = this.streamState
    if (state !== undefined && !state.ended) {
      terminateReqBodyStream(state, new Error("Request aborted"))
    }
    this.controller?.abort()
    this.onAbort?.()
    this.onWritable?.()
  }

  get clientIp(): string | undefined {
    if (this.peer === undefined && this.id >= 0) {
      this.peer = this.server.getRemoteAddress(this.id) ?? undefined
    }
    return this.peer
  }

  getPeerCertificate(detailed = false): PeerCertificateInfo | null {
    if (this.peerCertChain === undefined && this.id >= 0) {
      this.peerCertChain = this.server.getPeerCertificates(this.id)
    }
    return this.peerCertChain === undefined
      ? null
      : buildPeerCertificate(this.peerCertChain, detailed)
  }

  get url(): string {
    if (this.urlValue === undefined) {
      if (this.method === "CONNECT" && (this.flags & FLAG_IS_WS_UPGRADE) === 0) {
        const target =
          this.target === "/" ? (this.authority ?? this.hostHeader() ?? "localhost") : this.target
        this.urlValue = `${this.protocol}://${target}`
      } else {
        const host = this.authority ?? this.hostHeader() ?? "localhost"
        this.urlValue = `${this.protocol}://${host}${this.target}`
      }
    }
    return this.urlValue
  }

  /** The Host field: from the parsed headers when they exist, else one engine lookup. */
  private hostHeader(): string | null {
    if (this.headersValue !== undefined) return this.headersValue.get("host")
    return this.id >= 0 ? this.server.getHeader(this.id, "host") : null
  }

  header(name: string): string | null {
    const lower =
      name === "content-type" || name === "content-length" || name === "transfer-encoding"
        ? name
        : name.toLowerCase()
    if (lower === "content-type" && this.contentType !== undefined) return this.contentType
    if (lower === "transfer-encoding") {
      return (this.flags & FLAG_CHUNKED) !== 0 ? "chunked" : null
    }
    if (lower === "content-length" && (this.flags & FLAG_CHUNKED) === 0) {
      if ((this.flags & FLAG_STREAM_BODY) !== 0) {
        return this.id >= 0 ? this.server.getHeader(this.id, "content-length") : null
      }
      if ((this.flags & FLAG_HAS_BODY) !== 0) {
        return String(this.bodyLen)
      }
    }
    if (this.id < 0) return null
    return this.server.getHeader(this.id, lower)
  }

  get headers(): Headers {
    if (this.headersValue === undefined) {
      const block = this.id < 0 ? "" : this.server.getHeaders(this.id)
      const h = new Headers()
      if (block !== "") {
        const parts = block.split("\n")
        for (let i = 0; i + 1 < parts.length; i += 2) h.append(parts[i] ?? "", parts[i + 1] ?? "")
      }
      this.headersValue = h
    }
    return this.headersValue
  }

  get trailers(): Record<string, string> {
    if (this.trailersValue === undefined) {
      const pairs = this.id < 0 ? [] : this.server.getTrailers(this.id)
      const out: Record<string, string> = Object.create(null)
      for (let i = 0; i < pairs.length; i += 2) {
        const name = pairs[i] ?? ""
        const val = pairs[i + 1] ?? ""
        if (name.length > 0) {
          out[name] = Object.hasOwn(out, name) ? `${out[name]}, ${val}` : val
        }
      }
      const streamingPending = (this.flags & FLAG_STREAM_BODY) !== 0 && !this.streamState?.ended
      if (streamingPending) return out
      this.trailersValue = out
    }
    return this.trailersValue
  }

  setTrailers(
    trailers:
      | Readonly<Record<string, string | readonly string[]>>
      | readonly (readonly [string, string])[],
  ): boolean {
    if (this.id < 0 || !this.isH2) return false
    const flat: string[] = []
    if (Array.isArray(trailers)) {
      for (const [k, v] of trailers) flat.push(k, v)
    } else {
      for (const [k, v] of Object.entries(trailers)) {
        if (Array.isArray(v)) {
          for (const item of v) flat.push(k, item)
        } else if (typeof v === "string") {
          flat.push(k, v)
        }
      }
    }
    return this.server.setResponseTrailers(this.id, flat)
  }

  writeInformational(
    status: number,
    headers: Readonly<Record<string, string | readonly string[]>>,
  ): boolean {
    if (this.id < 0 || this.aborted || this.settled || this.headWritten) return false
    if (!Number.isInteger(status) || status < 100 || status > 199 || status === 101) return false
    const flat: string[] = []
    for (const [name, value] of Object.entries(headers)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          flat.push(name, String(item))
        }
      } else {
        flat.push(name, String(value))
      }
    }
    return this.server.writeInformational(this.id, status, flat)
  }

  private toBytes(): Uint8Array<ArrayBuffer> | null {
    if (this.bodyBytes !== undefined) return this.bodyBytes
    if (this.bodyText !== null) {
      this.bodyBytes = Buffer.from(this.bodyText)
      return this.bodyBytes
    }
    if ((this.flags & FLAG_HAS_BODY) === 0 || this.id < 0) {
      this.bodyBytes = null
      return null
    }
    const buf = this.server.getBody(this.id)
    this.bodyBytes =
      buf === null ? null : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    return this.bodyBytes
  }

  private drainStreamBytes(): Promise<Uint8Array<ArrayBuffer>> {
    const state = this.streamState
    if (state === undefined) return Promise.resolve(this.toBytes() ?? NO_BODY_BYTES)
    // A locked body can be released and read later, so that refusal is not kept. The lock that counts
    // is on the branch `readStream` reads: `clone()` leaves `state.stream` locked under a free one.
    const reading = state.stream && (this.bodyOwner()?.body ?? state.stream)
    if (state.drained === undefined && reading?.locked === true) return this.readStream(state)
    // One drain serves every reader: a second would share the chunks out with the first.
    state.drained ??= this.readStream(state)
    return state.drained
  }

  /** The request whose readers take a streamed body, once one has been built over it. */
  private bodyOwner(): Request | undefined {
    return this.method === "GET" || this.method === "HEAD" ? undefined : this.requestValue
  }

  private async readStream(state: ReqBodyStreamState): Promise<Uint8Array<ArrayBuffer>> {
    // Once a stream exists the chunks go to it and the queue below stays empty. A request that owns
    // it is read through its own prototype: the transport cap shadows the instance's readers.
    if (state.stream !== undefined) {
      const owner = this.bodyOwner()
      const whole: Promise<ArrayBuffer> =
        owner === undefined
          ? new Response(state.stream).arrayBuffer()
          : unlimitedReaders(owner).arrayBuffer.call(owner)
      return new Uint8Array(await whole)
    }
    const parts: Uint8Array<ArrayBuffer>[] = []
    for (;;) {
      while (state.queue.length > 0) {
        const chunk = state.queue.shift()
        if (chunk !== undefined) {
          state.queuedBytes -= chunk.byteLength
          parts.push(chunk)
        }
      }
      if (state.paused && state.queuedBytes < STREAM_BODY_LOW_WATER && this.id >= 0) {
        state.paused = false
        this.server.resumeRequestBody(this.id)
      }
      if (state.ended) break
      await new Promise<void>((resolveWait, rejectWait) => {
        state.waiters.push((_done, err) => {
          if (err !== undefined) rejectWait(err)
          else resolveWait()
        })
      })
    }
    // Ended by failing, not by arriving: what was collected is not the body.
    if (state.failure !== undefined) throw state.failure
    // Not `Buffer.concat`: a small result would be a view of Node's shared pool, reached by `req.body`.
    let whole = parts.length === 1 ? parts[0] : undefined
    if (whole === undefined) {
      const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
      // Unpooled and not zeroed: every byte is written below.
      whole = new Uint8Array(Buffer.allocUnsafeSlow(total).buffer, 0, total)
      let offset = 0
      for (const part of parts) {
        whole.set(part, offset)
        offset += part.byteLength
      }
    }
    // Kept, as a buffered body is, so `request` still reads it.
    if (whole.byteLength > 0) {
      state.queue.push(whole)
      state.queuedBytes = whole.byteLength
    }
    return whole
  }

  get body(): Request["body"] {
    const state = this.streamState
    if (state !== undefined) {
      if (state.stream !== undefined) return state.stream
      const source = this
      state.stream = new ReadableStream<Uint8Array<ArrayBuffer>>(
        {
          start(controller) {
            if (state.failure !== undefined) return controller.error(state.failure)
            // A reader that took the queue holds the body, whole or still arriving: the stream is
            // given what it reads. No controller is registered, so chunks keep reaching that reader.
            if (state.drained !== undefined) {
              return state.drained.then((bytes) => {
                if (bytes.byteLength > 0) controller.enqueue(bytes)
                controller.close()
              })
            }
            state.controller = controller
            while (state.queue.length > 0) {
              const chunk = state.queue.shift()
              if (chunk !== undefined) {
                state.queuedBytes -= chunk.byteLength
                controller.enqueue(chunk)
              }
            }
            if (state.ended) {
              controller.close()
            } else if (
              state.paused &&
              state.queuedBytes < STREAM_BODY_LOW_WATER &&
              source.id >= 0
            ) {
              state.paused = false
              source.server.resumeRequestBody(source.id)
            }
          },
          pull() {
            if (state.paused && source.id >= 0) {
              state.paused = false
              source.server.resumeRequestBody(source.id)
            }
          },
          cancel() {
            // The body belongs to the reader that drained it, which this must not cut short.
            if (state.drained !== undefined) return
            state.cancelled = true
            state.ended = true
            state.queue.length = 0
            state.queuedBytes = 0
            if (source.id >= 0) source.server.abortStream(source.id)
          },
        },
        {
          highWaterMark: STREAM_BODY_HIGH_WATER,
          size: (chunk) => chunk?.byteLength ?? 0,
        },
      )
      return state.stream
    }
    const bytes = this.toBytes()
    if (bytes === null) return null
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      start(controller) {
        if (bytes.byteLength > 0) controller.enqueue(bytes)
        controller.close()
      },
    })
  }

  arrayBuffer(): Promise<ArrayBuffer> {
    if (this.streamState !== undefined) {
      return this.drainStreamBytes().then((bytes) => {
        const copy = new Uint8Array(bytes.byteLength)
        copy.set(bytes)
        return copy.buffer
      })
    }
    const bytes = this.toBytes()
    if (bytes === null) return Promise.resolve(NO_BODY)
    // A copy, never `bytes` itself: the request replays its body from `bytes`, and a caller may write
    // to what it was given.
    return Promise.resolve(copyOf(bytes).buffer)
  }

  bytes(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.streamState !== undefined) {
      return this.drainStreamBytes().then((bytes) => new Uint8Array(bytes))
    }
    const bytes = this.toBytes() ?? NO_BODY_BYTES
    // A copy, as `arrayBuffer()`.
    return Promise.resolve(copyOf(bytes))
  }

  /** `c.boundedBody`'s read: a second copy of a large upload outlives it until a major collection. */
  [BORROWED_BYTES](): Promise<Uint8Array> {
    if (this.streamState !== undefined) return this.drainStreamBytes().then(borrowOf)
    return Promise.resolve(borrowOf(this.toBytes() ?? NO_BODY_BYTES))
  }

  jsonNow(): { readonly value: unknown; readonly byteLength: number } | undefined {
    if (this.streamState !== undefined) return undefined
    if (this.bodyText !== null) {
      return { value: JSON.parse(this.bodyText), byteLength: this.bodyText.length }
    }
    const bytes = this.toBytes()
    if (bytes === null) return { value: JSON.parse(""), byteLength: 0 }
    return { value: parseJsonBytes(bytes), byteLength: bytes.byteLength }
  }

  json(): Promise<unknown> {
    if (this.streamState !== undefined) {
      return this.drainStreamBytes().then((bytes) => parseJsonBytes(bytes))
    }
    try {
      const now = this.jsonNow()
      return Promise.resolve(now === undefined ? undefined : now.value)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  jsonWithByteLength(): Promise<{ readonly value: unknown; readonly byteLength: number }> {
    if (this.streamState !== undefined) {
      return this.drainStreamBytes().then((bytes) => ({
        value: parseJsonBytes(bytes),
        byteLength: bytes.byteLength,
      }))
    }
    try {
      const now = this.jsonNow()
      if (now === undefined) {
        return this.drainStreamBytes().then((bytes) => ({
          value: parseJsonBytes(bytes),
          byteLength: bytes.byteLength,
        }))
      }
      return Promise.resolve(now)
    } catch (error) {
      return Promise.reject(error)
    }
  }

  rawBodyReaders(): {
    readonly headers: Pick<Headers, "get">
    readonly body: ReadableStream<Uint8Array> | null
    arrayBuffer(): Promise<ArrayBuffer>
    bytes(): Promise<Uint8Array>
    json(): Promise<unknown>
  } {
    const source = this
    return {
      headers: { get: (name: string) => source.header(name) },
      get body() {
        return source.body
      },
      arrayBuffer: () => source.arrayBuffer(),
      bytes: () => source.bytes(),
      json: () => source.json(),
    }
  }

  get request(): Request {
    if (this.requestValue === undefined) {
      const init: RequestInit & { duplex?: "half" } = {
        method: this.method,
        headers: this.headers,
      }
      if (this.eagerSignal === true) init.signal = this.abortSignal()
      if (this.method !== "GET" && this.method !== "HEAD") {
        if (this.streamState !== undefined) {
          const stream = this.body
          if (stream !== null) {
            init.body = stream
            init.duplex = "half"
          }
        } else if (this.hasBufferedBody()) {
          // The engine drops its copy when the client leaves or a reply is sent natively, so the bytes
          // are taken now. Handing them to the constructor would copy them again for a route that reads
          // them through the capped readers; a pull-driven stream copies only on first read. A byte
          // stream, so a clone's branch gets its own chunk.
          const bytes = this.toBytes()
          init.body = new ReadableStream<Uint8Array<ArrayBuffer>>(
            {
              type: "bytes",
              pull(controller) {
                if (bytes !== null && bytes.byteLength > 0) controller.enqueue(copyOf(bytes))
                controller.close()
              },
            },
            // Zero: the default queue pulls once with no reader, copying a body nobody asked for.
            { highWaterMark: 0 },
          )
          init.duplex = "half"
        }
      }
      const built: Request = FORBIDDEN_FETCH_METHODS.has(this.method.toUpperCase())
        ? (() => {
            const bytes = this.toBytes()
            const rawBody =
              this.streamState !== undefined
                ? this.body
                : bytes !== null && bytes.byteLength > 0
                  ? new ReadableStream<Uint8Array<ArrayBuffer>>({
                      start(ctrl) {
                        ctrl.enqueue(bytes.slice())
                        ctrl.close()
                      },
                    })
                  : null
            return new RawMethodRequest(this, this.abortSignal(), rawBody)
          })()
        : this.streamState === undefined
          ? new EngineRequest(this.url, init)
          : new StreamedRequest(this.url, init)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every engine-served request is tagged with its source for per-request controls (trailers, early hints, mTLS peer cert)
      ;(built as SourcedRequest)[SOURCE] = this
      this.requestValue = built
      return built
    }
    return this.requestValue
  }

  private hasBufferedBody(): boolean {
    if (this.bodyText !== null) return true
    if (this.bodyBytes !== undefined) return this.bodyBytes !== null
    return (this.flags & FLAG_HAS_BODY) !== 0 && this.id >= 0
  }
}
