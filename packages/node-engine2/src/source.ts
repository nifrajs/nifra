/**
 * Lean, monomorphic request source backed by `nifra-napi2` shared buffers.
 * Lazy-allocates `url`, `headers`, `Request`, and `AbortController` so sync H1
 * routes pay zero unused allocations, and supports zero-alloc reuse on sync paths.
 */
import type { AsyncResource } from "node:async_hooks"
import {
  type Engine2NativeServer,
  FLAG_CHUNKED,
  FLAG_HAS_BODY,
  FLAG_IS_H2,
  type HeaderRecord,
} from "./abi.ts"
import type { HttpDiagnosticsHandle } from "./diagnostics.ts"
import { applyBoundedBodyReaders, readStreamBounded } from "./req-body-stream.ts"
import {
  EngineRequest,
  FORBIDDEN_FETCH_METHODS,
  MAX_BODY_LIMIT,
  RawMethodRequest,
  SOURCE,
  type SourcedRequest,
} from "./requests.ts"
import { validateFlatHeaders } from "./stream-writer.ts"

const NO_BODY = new ArrayBuffer(0)
const NO_BODY_BYTES = new Uint8Array(0)

function copyBytes(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = Buffer.allocUnsafeSlow(bytes.byteLength)
  copy.set(bytes)
  return new Uint8Array(copy.buffer, copy.byteOffset, copy.byteLength)
}

function parseJsonBytes(bytes: Uint8Array): unknown {
  const skip = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0
  return JSON.parse(
    Buffer.from(bytes.buffer, bytes.byteOffset + skip, bytes.byteLength - skip).toString("utf8"),
  )
}

/** Decode the engine's `name\0value\0...` header block into a `Headers`. */
export function parseHeadersBlock(block: string): Headers {
  const h = new Headers()
  if (block !== "") {
    const parts = block.split("\0")
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const name = parts[i]
      if (name !== undefined && name.length > 0) h.append(name, parts[i + 1] ?? "")
    }
  }
  return h
}

export class Engine2Source {
  method: string
  pathname: string
  search: string
  aborted = false
  settled = false
  headWritten = false
  responseStatus = 200
  diag: HttpDiagnosticsHandle | undefined
  asyncScope: AsyncResource | undefined
  onAbort: (() => void) | undefined
  onWritable: (() => void) | undefined

  private readonly server: Engine2NativeServer
  private id: number
  private flags: number
  private readonly protocol: string
  readonly isTls: boolean
  private target: string | undefined
  private authority: string | undefined
  private bodyLen: number
  private bodyText: string | null
  private bodyBytes: Uint8Array<ArrayBuffer> | null | undefined
  private bodyStream: ReadableStream<Uint8Array<ArrayBuffer>> | undefined
  private drained: Promise<Uint8Array<ArrayBuffer>> | undefined
  private maxBodySize = 1_048_576
  private contentType: string | null | undefined
  private urlValue: string | undefined
  private headersValue: Headers | undefined
  private requestValue: Request | undefined
  private controller: AbortController | undefined
  private trailersSnapshot: Readonly<Record<string, string>> | undefined
  private readonly eagerSignal: boolean

  constructor(
    server: Engine2NativeServer,
    id: number,
    method: string,
    pathname: string,
    search: string,
    target: string | undefined,
    authority: string | undefined,
    flags: number,
    protocol: string,
    bodyLen: number,
    bodyText: string | null,
    bodyBytes: Uint8Array<ArrayBuffer> | null | undefined,
    contentType: string | null | undefined,
    eagerSignal = false,
    isTls = false,
  ) {
    this.server = server
    this.id = id
    this.method = method
    this.pathname = pathname
    this.search = search
    this.target = target
    this.authority = authority
    this.flags = flags
    this.protocol = protocol
    this.isTls = isTls
    this.bodyLen = bodyLen
    this.bodyText = bodyText
    this.bodyBytes = bodyBytes
    this.contentType = contentType
    this.eagerSignal = eagerSignal
  }

  /** Reset fields in place for zero-allocation sync-path reuse. */
  reset(
    id: number,
    method: string,
    pathname: string,
    search: string,
    target: string | undefined,
    authority: string | undefined,
    flags: number,
    bodyLen: number,
    bodyText: string | null,
    bodyBytes: Uint8Array<ArrayBuffer> | null | undefined,
    contentType: string | null | undefined,
    asyncScope: AsyncResource | undefined,
  ): void {
    this.id = id
    this.method = method
    this.pathname = pathname
    this.search = search
    this.target = target
    this.authority = authority
    this.flags = flags
    this.bodyLen = bodyLen
    this.bodyText = bodyText
    this.bodyBytes = bodyBytes
    this.contentType = contentType
    this.settled = false
    this.responseStatus = 200
    this.diag = undefined
    this.asyncScope = asyncScope
    this.bodyStream = undefined
    this.drained = undefined
    this.urlValue = undefined
    this.headersValue = undefined
    this.requestValue = undefined
    this.controller = undefined
    this.trailersSnapshot = undefined
    this.onAbort = undefined
    this.onWritable = undefined
  }

  // The stream is consumed once: keep the bounded bytes it yielded so `request` can still carry them.
  private drainBody(
    stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  ): Promise<Uint8Array<ArrayBuffer>> {
    this.drained ??= readStreamBounded(stream, this.maxBodySize).then((bytes) => {
      this.bodyBytes = bytes
      this.bodyStream = undefined
      return bytes
    })
    return this.drained
  }

  attachBodyStream(stream: ReadableStream<Uint8Array<ArrayBuffer>>, maxBodySize: number): void {
    this.bodyStream = stream
    this.maxBodySize = maxBodySize
  }

  /** Returns `true` only when no JS references (`Request`, `Headers`, `AbortController`) or hooks escaped. */
  canReuse(): boolean {
    return (
      this.settled &&
      !this.aborted &&
      !this.headWritten &&
      this.bodyStream === undefined &&
      this.requestValue === undefined &&
      this.headersValue === undefined &&
      this.controller === undefined &&
      this.onAbort === undefined &&
      this.onWritable === undefined
    )
  }

  get urlParts(): { readonly pathname: string; readonly search: string } {
    return this
  }

  get requestId(): number {
    return this.id
  }

  get isH2(): boolean {
    return (this.flags & FLAG_IS_H2) !== 0
  }

  /**
   * The request trailers. HTTP/2 only: this engine does not surface HTTP/1.1 chunked trailers, so
   * the map is empty for an HTTP/1.1 request (the framing check still bounds them).
   */
  get trailers(): Readonly<Record<string, string>> {
    if (this.trailersSnapshot !== undefined) return this.trailersSnapshot
    if (this.id < 0 || !this.isH2) return {}
    const flat = this.server.getTrailers(this.id)
    const out: Record<string, string> = Object.create(null)
    for (let i = 0; i + 1 < flat.length; i += 2) {
      const name = flat[i]
      if (name !== undefined && name.length > 0) out[name] = flat[i + 1] ?? ""
    }
    // Trailers arrive once, with the end of the body: a non-empty set is final, and so is any set
    // read when no body stream is still open. An empty read before EOF must stay uncached.
    if (flat.length > 0 || this.bodyStream === undefined) this.trailersSnapshot = out
    return out
  }

  /** Keeps the trailers readable after the native response completes and drops the request id. */
  captureTrailers(): void {
    if (this.id >= 0 && this.isH2 && this.trailersSnapshot === undefined) void this.trailers
  }

  setResponseTrailers(trailers: HeaderRecord): boolean {
    if (this.aborted || this.settled || this.id < 0 || !this.isH2) return false
    const flat = validateFlatHeaders(200, trailers, undefined, undefined)
    return this.server.setResponseTrailers(this.id, flat)
  }

  peerCerts(): Buffer[] | null {
    return this.id < 0 ? null : this.server.getPeerCerts(this.id)
  }

  get clientIp(): string | undefined {
    return this.id < 0 ? undefined : (this.server.getRemoteAddress?.(this.id) ?? undefined)
  }

  release(): void {
    if (this.id >= 0 && this.isH2 && this.trailersSnapshot === undefined) {
      this.trailersSnapshot = this.trailers
    }
    if (this.diag !== undefined) {
      this.diag.finish(this.responseStatus)
      this.diag = undefined
    }
    this.id = -1
    this.onAbort = undefined
    this.onWritable = undefined
  }

  abort(): void {
    if (this.aborted) return
    this.aborted = true
    this.controller?.abort()
    this.onAbort?.()
  }

  abortSignal(): AbortSignal {
    if (this.controller === undefined) {
      this.controller = new AbortController()
      if (this.aborted) this.controller.abort()
    }
    return this.controller.signal
  }

  writeInformational(status: number, headers: HeaderRecord = {}): boolean {
    if (this.aborted || this.settled || this.headWritten || this.id < 0) return false
    if (!Number.isInteger(status) || status < 100 || status > 199 || status === 101) {
      throw new RangeError(`Informational status must be 100..199 (excluding 101), got ${status}`)
    }
    const flat = validateFlatHeaders(status, headers, undefined, undefined)
    return this.server.writeInformational(this.id, status, flat)
  }

  get url(): string {
    if (this.urlValue === undefined) {
      const host = this.authority ?? this.hostHeader() ?? "localhost"
      const target =
        this.target ?? (this.search === "" ? this.pathname : `${this.pathname}${this.search}`)
      this.urlValue = `${this.protocol}://${host}${target}`
    }
    return this.urlValue
  }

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
    if (
      lower === "content-length" &&
      (this.flags & FLAG_CHUNKED) === 0 &&
      (this.flags & FLAG_HAS_BODY) !== 0
    ) {
      return String(this.bodyLen)
    }
    if (this.id < 0) return null
    return this.server.getHeader(this.id, lower)
  }

  get headers(): Headers {
    if (this.headersValue === undefined) {
      this.headersValue = parseHeadersBlock(this.id < 0 ? "" : this.server.getHeaders(this.id))
    }
    return this.headersValue
  }

  private toBytes(): Uint8Array<ArrayBuffer> | null {
    if (this.bodyBytes !== null && this.bodyBytes !== undefined) return this.bodyBytes
    if (this.bodyText !== null) {
      this.bodyBytes = Buffer.from(this.bodyText)
      return this.bodyBytes
    }
    if (this.bodyBytes === null || (this.flags & FLAG_HAS_BODY) === 0 || this.id < 0) {
      this.bodyBytes = null
      return null
    }
    const buf = this.server.getBody(this.id)
    this.bodyBytes =
      buf === null ? null : new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    return this.bodyBytes
  }

  get body(): Request["body"] {
    if (this.bodyStream !== undefined) return this.bodyStream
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
    if (this.bodyStream !== undefined) {
      return this.drainBody(this.bodyStream).then((b) => copyBytes(b).buffer)
    }
    const bytes = this.toBytes()
    if (bytes === null) return Promise.resolve(NO_BODY)
    return Promise.resolve(copyBytes(bytes).buffer)
  }

  bytes(): Promise<Uint8Array<ArrayBuffer>> {
    if (this.bodyStream !== undefined) {
      return this.drainBody(this.bodyStream).then((b) => copyBytes(b))
    }
    const bytes = this.toBytes() ?? NO_BODY_BYTES
    return Promise.resolve(copyBytes(bytes))
  }

  text(): Promise<string> {
    if (this.bodyStream !== undefined) {
      return this.drainBody(this.bodyStream).then((b) =>
        Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("utf8"),
      )
    }
    if (this.bodyText !== null) return Promise.resolve(this.bodyText)
    const bytes = this.toBytes()
    if (bytes === null) return Promise.resolve("")
    return Promise.resolve(
      Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"),
    )
  }

  jsonNow(): { readonly value: unknown; readonly byteLength: number } | undefined {
    if (this.bodyStream !== undefined) return undefined
    if (this.bodyText !== null) {
      return { value: JSON.parse(this.bodyText), byteLength: this.bodyText.length }
    }
    const bytes = this.toBytes()
    if (bytes === null) return { value: JSON.parse(""), byteLength: 0 }
    return { value: parseJsonBytes(bytes), byteLength: bytes.byteLength }
  }

  json(): Promise<unknown> {
    if (this.bodyStream !== undefined) {
      return this.drainBody(this.bodyStream).then((b) => parseJsonBytes(b))
    }
    try {
      const sync = this.jsonNow()
      return Promise.resolve(sync?.value)
    } catch (err) {
      return Promise.reject(err)
    }
  }

  jsonWithByteLength(): Promise<{ readonly value: unknown; readonly byteLength: number }> {
    if (this.bodyStream !== undefined) {
      return this.drainBody(this.bodyStream).then((b) => ({
        value: parseJsonBytes(b),
        byteLength: b.byteLength,
      }))
    }
    try {
      return Promise.resolve(this.jsonNow() ?? { value: JSON.parse(""), byteLength: 0 })
    } catch (err) {
      return Promise.reject(err)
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
      let req: SourcedRequest
      if (FORBIDDEN_FETCH_METHODS.has(this.method)) {
        req = new RawMethodRequest(this, this.abortSignal(), this.body)
      } else {
        const init: RequestInit & { duplex?: "half" } = {
          method: this.method,
          headers: this.headers,
          ...(this.eagerSignal && { signal: this.abortSignal() }),
        }
        if (this.method !== "GET" && this.method !== "HEAD") {
          if (this.bodyStream !== undefined) {
            init.body = this.bodyStream
            init.duplex = "half"
          } else {
            const bytes = this.toBytes()
            if (bytes !== null && bytes.byteLength > 0) {
              init.body = copyBytes(bytes)
            }
          }
        }
        try {
          req = new EngineRequest(this.url, init)
        } catch (error) {
          // A body reader already drained the stream: the request stays, with no body left to give.
          if (this.bodyStream === undefined || init.body !== this.bodyStream) throw error
          delete init.body
          delete init.duplex
          req = new EngineRequest(this.url, init)
        }
      }
      if (this.bodyStream !== undefined) {
        const stream = this.bodyStream
        req[MAX_BODY_LIMIT] = this.maxBodySize
        applyBoundedBodyReaders(req, this.maxBodySize, {
          stream,
          drain: () => this.drainBody(stream),
        })
      }
      req[SOURCE] = this
      this.requestValue = req
    }
    return this.requestValue
  }
}
