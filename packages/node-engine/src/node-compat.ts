import diagnosticsChannel from "node:diagnostics_channel"
import { IncomingMessage, type OutgoingHttpHeaders, ServerResponse } from "node:http"
import type { Socket } from "node:net"
import { Duplex } from "node:stream"
import type { PeerCertificate } from "node:tls"
import type { FetchHandler, PeerCertificateInfo } from "./options.ts"

const chResponseCreated = diagnosticsChannel.channel("http.server.response.created")
const chRequestStart = diagnosticsChannel.channel("http.server.request.start")
const chResponseFinish = diagnosticsChannel.channel("http.server.response.finish")

export interface HttpDiagnosticsHandle {
  finish(status: number, headers?: Readonly<Record<string, string>>): void
}

export function hasHttpDiagnosticsSubscribers(): boolean {
  return (
    chResponseCreated.hasSubscribers ||
    chRequestStart.hasSubscribers ||
    chResponseFinish.hasSubscribers
  )
}

type RequestHead = Pick<Request, "headers" | "method" | "url">

function createIncomingMessage(
  request: RequestHead,
  url: URL,
  socket: CompatSocket,
  control: EngineRequestControl | undefined,
): IncomingMessage {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion lint/plugin/noChainedTypeAssertions: IncomingMessage uses the stream methods and peer fields provided by CompatSocket; Rust owns the real socket.
  const req = new IncomingMessage(socket as unknown as Socket)
  req.method = request.method
  req.url = control?.rawUrl ?? `${url.pathname}${url.search}`
  req.httpVersion = control?.isH2 ? "2.0" : "1.1"
  req.httpVersionMajor = control?.isH2 ? 2 : 1
  req.httpVersionMinor = control?.isH2 ? 0 : 1
  return req
}

/** Node's shape: `set-cookie` is a list, every other name, already joined by `Headers`, a string. */
function fillHeaders(req: IncomingMessage, headers: Headers): void {
  const rawHeaders: string[] = []
  headers.forEach((value, name) => {
    rawHeaders.push(name, value)
    if (name !== "set-cookie") req.headers[name] = value
    else {
      req.headers["set-cookie"] ??= []
      req.headers["set-cookie"].push(value)
    }
  })
  req.rawHeaders = rawHeaders
}

/**
 * Publish Node's `http.server.response.created`, `http.server.request.start`, and
 * `http.server.response.finish` diagnostics channels for auto-instrumentation agents when subscribed.
 */
export function beginHttpDiagnostics(
  request: RequestHead,
  control: EngineRequestControl | undefined,
  server: object,
): HttpDiagnosticsHandle {
  const parsedUrl = new URL(request.url)
  const socket = new CompatSocket(control?.clientIp, parsedUrl.protocol === "https:", control)
  const req = createIncomingMessage(request, parsedUrl, socket, control)
  fillHeaders(req, request.headers)
  const res = new ServerResponse(req)
  if (chResponseCreated.hasSubscribers) {
    chResponseCreated.publish({ request: req, response: res })
  }
  if (chRequestStart.hasSubscribers) {
    chRequestStart.publish({ request: req, response: res, socket, server })
  }
  let finished = false
  return {
    finish(status, headers) {
      if (finished) return
      finished = true
      res.statusCode = status
      if (headers !== undefined) {
        for (const [k, v] of Object.entries(headers)) {
          if (v !== undefined) res.setHeader(k, v)
        }
      }
      Object.defineProperty(res, "writableEnded", { value: true, configurable: true })
      Object.defineProperty(res, "writableFinished", { value: true, configurable: true })
      if (chResponseFinish.hasSubscribers) {
        chResponseFinish.publish({ request: req, response: res, socket, server })
      }
    },
  }
}

export const SOURCE = Symbol.for("nifra.engine.source")

export interface EngineRequestControl {
  readonly clientIp?: string | undefined
  readonly isH2?: boolean
  readonly rawUrl?: string | undefined
  readonly trailers?: Readonly<Record<string, string>>
  readonly body?: Request["body"]
  writeInformational?(
    status: number,
    headers: Readonly<Record<string, string | readonly string[]>>,
  ): boolean
  setTrailers?(
    trailers:
      | Readonly<Record<string, string | readonly string[]>>
      | readonly (readonly [string, string])[],
  ): boolean
  getPeerCertificate?(detailed?: boolean): PeerCertificateInfo | null
}

type SourcedWebRequest = Request & { readonly [SOURCE]?: EngineRequestControl }

export type NodeRequestListener = (req: IncomingMessage, res: ServerResponse) => void

export type NodeMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: (error?: unknown) => void,
) => void

export interface NodeMiddlewareContextLike {
  readonly req: Request
  readonly set?: {
    status?: number
    readonly headers: Record<string, string>
    /** @internal Raw Set-Cookie values consumed by the core response writer. */
    _cookies?: string[]
  }
}

const HEAD_END = Buffer.from("\r\n\r\n")
const BODYLESS_STATUSES = new Set([204, 205, 304])
const MAX_TIMER_MS = 2_147_483_647

type NodeCertificate = PeerCertificate & { issuerCertificate?: NodeCertificate }

/** `tls.PeerCertificate`, as Node builds it: names as objects, `valid_from`, `subjectaltname`. */
function toNodeCertificate(info: PeerCertificateInfo): NodeCertificate {
  const certificate = info.x509.toLegacyObject()
  if (info.issuerCertificate === undefined) return certificate
  return { ...certificate, issuerCertificate: toNodeCertificate(info.issuerCertificate) }
}

interface CompatOutput {
  head(status: number, statusText: string, headers: Headers): void
  body(bytes: Buffer, callback: (error?: Error | null) => void): void
  end(): void
}

// Node emits size lines, payload and separators in separate writes or in one merged write.
class ChunkedOutput {
  private remaining = 0
  private separator = 0
  private sizeLine = ""
  private ended = false

  read(bytes: Buffer): Buffer {
    const pieces: Buffer[] = []
    let offset = 0
    while (offset < bytes.byteLength && !this.ended) {
      if (this.remaining > 0) {
        const length = Math.min(this.remaining, bytes.byteLength - offset)
        pieces.push(bytes.subarray(offset, offset + length))
        this.remaining -= length
        offset += length
        if (this.remaining === 0) this.separator = 2
      } else if (this.separator > 0) {
        const length = Math.min(this.separator, bytes.byteLength - offset)
        this.separator -= length
        offset += length
      } else {
        const newline = bytes.indexOf(10, offset)
        if (newline === -1) {
          this.sizeLine += bytes.toString("ascii", offset)
          break
        }
        this.sizeLine += bytes.toString("ascii", offset, newline)
        this.remaining = Number.parseInt(this.sizeLine, 16)
        this.sizeLine = ""
        offset = newline + 1
        if (this.remaining === 0) this.ended = true
      }
    }
    return pieces.length === 1 ? (pieces[0] ?? Buffer.alloc(0)) : Buffer.concat(pieces)
  }
}

/**
 * Minimal `net.Socket` / `tls.TLSSocket`-compatible Duplex stream used to back Node's
 * `IncomingMessage` and `ServerResponse` inside `@nifrajs/node-engine`.
 */
export class CompatSocket extends Duplex {
  /** Undefined when no peer is known: a made-up loopback address would pass an IP allow-list. */
  readonly remoteAddress: string | undefined
  readonly remoteFamily: string | undefined
  readonly remotePort = 0
  readonly encrypted: boolean
  readonly authorized: boolean
  private readonly control: EngineRequestControl | undefined
  private readonly output: CompatOutput | undefined
  private headBuffer: Buffer | undefined = Buffer.alloc(0)
  private chunked: ChunkedOutput | undefined
  private idle: NodeJS.Timeout | undefined

  constructor(
    remoteAddress: string | undefined,
    encrypted: boolean,
    control: EngineRequestControl | undefined,
    output?: CompatOutput,
  ) {
    super()
    this.remoteAddress = remoteAddress
    this.remoteFamily =
      remoteAddress === undefined ? undefined : remoteAddress.includes(":") ? "IPv6" : "IPv4"
    this.encrypted = encrypted
    this.control = control
    // The engine refuses a certificate it cannot verify, so one that is present is authorized.
    this.authorized = encrypted && control?.getPeerCertificate?.() != null
    this.output = output
  }

  getPeerCertificate(detailed = false): NodeCertificate | Record<string, never> {
    const info = this.control?.getPeerCertificate?.(detailed)
    return info == null ? {} : toNodeCertificate(info)
  }

  override _read(): void {}

  override _write(
    chunk: Buffer | Uint8Array | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    this.touch()
    try {
      let bytes = Buffer.isBuffer(chunk)
        ? chunk
        : typeof chunk === "string"
          ? Buffer.from(chunk, encoding)
          : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
      while (this.headBuffer !== undefined) {
        const head =
          this.headBuffer.byteLength > 0 ? Buffer.concat([this.headBuffer, bytes]) : bytes
        const end = head.indexOf(HEAD_END)
        if (end < 0) {
          this.headBuffer = head
          callback()
          return
        }
        bytes = head.subarray(end + HEAD_END.byteLength)
        const [statusLine = "", ...fields] = head.toString("latin1", 0, end).split("\r\n")
        const [, statusCode = "", statusText = ""] =
          /^HTTP\/1\.[01] (\d{3})(?: (.*))?$/.exec(statusLine) ?? []
        const status = Number(statusCode)
        if (status < 100) {
          callback(new Error("Invalid Node response status"))
          return
        }
        const headers = new Headers()
        for (const field of fields) {
          const colon = field.indexOf(":")
          headers.append(field.slice(0, colon), field.slice(colon + 1).trim())
        }
        if (status < 200 && status !== 101) {
          this.control?.writeInformational?.(status, Object.fromEntries(headers))
          this.headBuffer = Buffer.alloc(0)
          if (bytes.byteLength === 0) break
          continue
        }
        this.headBuffer = undefined
        if (
          headers.get("transfer-encoding")?.toLowerCase().split(",").at(-1)?.trim() === "chunked"
        ) {
          this.chunked = new ChunkedOutput()
        }
        for (const name of ["connection", "keep-alive", "transfer-encoding", "trailer"]) {
          headers.delete(name)
        }
        this.output?.head(status, statusText, headers)
      }
      if (this.headBuffer === undefined && this.output !== undefined && bytes.byteLength > 0) {
        this.output.body(this.chunked?.read(bytes) ?? bytes, callback)
      } else {
        callback()
      }
    } catch (error) {
      callback(
        error instanceof Error ? error : new Error("Node response write failed", { cause: error }),
      )
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    this.output?.end()
    callback()
  }

  override _destroy(error: Error | null, callback: (error?: Error | null) => void): void {
    clearTimeout(this.idle)
    callback(error)
  }

  /** `net.Socket`'s idle timer: restarted by traffic, and `0` switches it off. */
  setTimeout(ms: number, callback?: () => void): this {
    if (!(ms >= 0)) throw new RangeError(`Invalid timeout: ${ms}`)
    clearTimeout(this.idle)
    this.idle = undefined
    if (ms === 0) {
      if (callback !== undefined) this.removeListener("timeout", callback)
      return this
    }
    if (callback !== undefined) this.once("timeout", callback)
    if (!this.destroyed) {
      this.idle = setTimeout(() => this.expire(), Math.min(ms, MAX_TIMER_MS)).unref()
    }
    return this
  }

  touch(): void {
    this.idle?.refresh()
  }

  /** Whether the status line has reached the response. */
  get headPublished(): boolean {
    return this.headBuffer === undefined
  }

  // As `node:http`: a timeout that neither the request nor the response hears closes the connection.
  private expire(): void {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `assignSocket` records the response on its socket under this name
    const res = (this as { _httpMessage?: ServerResponse })._httpMessage
    const req = res?.req
    const reqHeard = req !== undefined && !req.complete && req.emit("timeout", this)
    const resHeard = res?.emit("timeout", this) === true
    this.emit("timeout")
    if (!reqHeard && !resHeard) this.destroy()
  }

  setNoDelay(): this {
    return this
  }

  setKeepAlive(): this {
    return this
  }

  address(): { readonly address?: string; readonly family?: string; readonly port?: number } {
    if (this.remoteAddress === undefined || this.remoteFamily === undefined) return {}
    return {
      address: this.remoteAddress,
      family: this.remoteFamily,
      port: this.remotePort,
    }
  }
}

export interface NodeCompatPair {
  readonly req: IncomingMessage
  readonly res: ServerResponse
  readonly socket: CompatSocket
  readonly response: Promise<Response>
  headersForResponse(): Headers
}

function buildHeadersFromOutgoing(outgoing: OutgoingHttpHeaders): Headers {
  const headers = new Headers()
  for (const [name, value] of Object.entries(outgoing)) {
    if (value === undefined) continue
    if (Array.isArray(value)) {
      for (const item of value) headers.append(name, String(item))
    } else {
      headers.set(name, String(value))
    }
  }
  return headers
}

function normalizeHintsRecord(
  hints: Readonly<Record<string, string | readonly string[]>>,
): Record<string, string | readonly string[]> {
  const out: Record<string, string | readonly string[]> = {}
  for (const [key, val] of Object.entries(hints)) {
    out[key] = val
  }
  return out
}

function normalizeTrailers(
  headers: OutgoingHttpHeaders | readonly [string, string][],
): [string, string][] {
  const out: [string, string][] = []
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      const k = entry[0]
      const v = entry[1]
      if (typeof k === "string" && v !== undefined) out.push([k, String(v)])
    }
    return out
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue
    if (Array.isArray(v)) {
      for (const item of v) out.push([k, String(item)])
    } else {
      out.push([k, String(v)])
    }
  }
  return out
}

/**
 * Create a genuine Node `IncomingMessage` and `ServerResponse` pair wired to a Web `Request` (and
 * underlying `@nifrajs/node-engine` request metadata when served by `serve()`).
 */
export function createNodeCompat(request: Request): NodeCompatPair {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the tag is optional, so an untagged Request yields undefined
  const control = (request as SourcedWebRequest)[SOURCE]
  const parsedUrl = new URL(request.url)
  let controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined
  let resumeWrite: ((error?: Error | null) => void) | undefined
  let committedHeaders: Headers | undefined
  const response = Promise.withResolvers<Response>()
  const unwindWrite = (error?: Error): void => {
    const callback = resumeWrite
    resumeWrite = undefined
    callback?.(error)
  }
  const socket = new CompatSocket(control?.clientIp, parsedUrl.protocol === "https:", control, {
    head(status, statusText, headers) {
      const body =
        request.method === "HEAD" || BODYLESS_STATUSES.has(status)
          ? null
          : new ReadableStream<Uint8Array<ArrayBuffer>>({
              start(stream) {
                controller = stream
              },
              pull() {
                unwindWrite()
              },
              cancel() {
                controller = undefined
                socket.destroy()
                unwindWrite(new Error("Response body cancelled"))
              },
            })
      const result = new Response(body, { status, statusText, headers })
      committedHeaders = headers
      response.resolve(result)
    },
    body(bytes, callback) {
      if (controller === undefined || bytes.byteLength === 0) {
        callback()
        return
      }
      controller.enqueue(Uint8Array.from(bytes))
      if ((controller.desiredSize ?? 0) > 0) callback()
      else resumeWrite = callback
    },
    end() {
      controller?.close()
      controller = undefined
    },
  })
  const onSocketFailure = (error: Error): void => {
    if (committedHeaders === undefined) response.reject(error)
    controller?.error(error)
    controller = undefined
    unwindWrite(error)
  }
  socket.on("error", onSocketFailure)
  socket.once("close", () => onSocketFailure(new Error("Node response socket closed")))

  const req = createIncomingMessage(request, parsedUrl, socket, control)
  fillHeaders(req, request.headers)
  if (control?.trailers !== undefined) {
    const preTrailers: Record<string, string | undefined> = Object.create(null)
    for (const [k, v] of Object.entries(control.trailers)) preTrailers[k] = v
    Object.defineProperty(req, "trailers", {
      configurable: true,
      enumerable: true,
      get() {
        const current = control.trailers
        if (current === undefined) return preTrailers
        const copy: Record<string, string> = Object.create(null)
        for (const [k, v] of Object.entries(current)) copy[k] = v
        return copy
      },
    })
  }

  let reader:
    | Pick<ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>, "read" | "cancel" | "releaseLock">
    | undefined
  let pumping = false
  const releaseReader = (cancel: boolean): void => {
    const current = reader
    reader = undefined
    if (current === undefined) return
    if (cancel) void current.cancel().catch(() => undefined)
    current.releaseLock()
  }
  const pump = async (): Promise<void> => {
    if (pumping || req.complete || req.destroyed) return
    pumping = true
    try {
      // Fetch gives a GET or HEAD `Request` no body; the engine has the one that was sent, and
      // `node:http` delivers it.
      const bodyless = request.method === "GET" || request.method === "HEAD"
      reader ??= (bodyless ? control?.body : request.body)?.getReader()
      while (reader !== undefined && !req.destroyed) {
        const next = await reader.read()
        if (next.done) break
        socket.touch()
        const { buffer, byteOffset, byteLength } = next.value
        if (byteLength > 0 && !req.push(Buffer.from(buffer, byteOffset, byteLength))) return
      }
      releaseReader(false)
      if (!req.destroyed) {
        req.complete = true
        req.push(null)
      }
    } catch (error) {
      req.destroy(
        error instanceof Error ? error : new Error("Request body error", { cause: error }),
      )
    } finally {
      pumping = false
    }
  }

  req._read = () => {
    void pump()
  }
  req.on("error", (error: Error) => socket.destroy(error))

  const abort = (): void => {
    if (!req.complete) req.destroy(new Error("Request aborted"))
    socket.destroy(new Error("Request aborted"))
  }
  const cleanup = (): void => {
    request.signal.removeEventListener("abort", abort)
    releaseReader(true)
  }
  socket.once("close", cleanup)
  request.signal.addEventListener("abort", abort, { once: true })
  if (request.signal.aborted) abort()

  const res = new ServerResponse(req)
  res.useChunkedEncodingByDefault = false
  res.assignSocket(req.socket)
  res.on("finish", () => {
    cleanup()
    socket.setTimeout(0)
    if (!socket.writableEnded) socket.end()
    finishResponse(res)
  })

  if (control?.writeInformational !== undefined) {
    const writeInfo = control.writeInformational.bind(control)
    res.writeEarlyHints = (hints, callback) => {
      writeInfo(103, normalizeHintsRecord(hints))
      callback?.()
    }
  }
  if (control?.setTrailers !== undefined) {
    const setTrailers = control.setTrailers.bind(control)
    const origAddTrailers = ServerResponse.prototype.addTrailers
    res.addTrailers = function addCompatTrailers(
      this: ServerResponse,
      headers: OutgoingHttpHeaders | readonly [string, string][],
    ): void {
      setTrailers(normalizeTrailers(headers))
      origAddTrailers.call(this, headers)
    }
  }

  return {
    req,
    res,
    socket,
    response: response.promise,
    headersForResponse: () =>
      committedHeaders === undefined
        ? buildHeadersFromOutgoing(res.getHeaders())
        : new Headers(committedHeaders),
  }
}

function emitResponseClose(res: ServerResponse): void {
  res.emit("close")
}

/**
 * `node:http` closes a response once it has finished. The state is set for whoever asks later, and
 * the event is queued only when something could hear it.
 */
function finishResponse(res: ServerResponse & { _closed?: boolean }): void {
  if (res._closed === true) return
  res.destroyed = true
  res._closed = true
  // A `finish` listener after this one may still subscribe to `close`.
  if (res.listenerCount("close") > 0 || res.listenerCount("finish") > 1) {
    process.nextTick(emitResponseClose, res)
  }
}

/** Express 5's test for an async listener: any thenable, a native promise or not. */
export function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (typeof value !== "object" || value === null || !("then" in value)) return false
  return typeof value.then === "function"
}

export function watchRejection(out: unknown, onRejected: (error: unknown) => void): void {
  // `resolve` hands a thenable both callbacks, and a native promise back as it is.
  if (isThenable(out)) void Promise.resolve(out).then(undefined, onRejected)
}

/** Fail the exchange, unless its response has ended: a whole response is not cut off after the fact. */
function failExchange(pair: NodeCompatPair, error: Error): boolean {
  if (pair.res.writableEnded) {
    process.emitWarning(error)
    return false
  }
  pair.socket.destroy(error)
  return true
}

/**
 * Wrap a Node `http.RequestListener` — including an entire Express application (`express()`) —
 * into a Web `FetchHandler` + fetch function that runs directly inside `@nifrajs/node-engine` `serve()`.
 */
export function fromNodeHandler(
  handler: NodeRequestListener,
): FetchHandler & ((request: Request) => Promise<Response>) {
  const fetchFn = (request: Request): Promise<Response> => {
    const pair = createNodeCompat(request)
    const fail = (err: unknown): void => {
      failExchange(
        pair,
        err instanceof Error ? err : new Error("Node handler failed", { cause: err }),
      )
    }
    try {
      // An async listener (Express 5) rejects instead of throwing.
      watchRejection(handler(pair.req, pair.res), fail)
    } catch (err) {
      fail(err)
    }
    return pair.response
  }
  return Object.assign(fetchFn, { fetch: fetchFn })
}

/**
 * Run one or more Node/Express-style `(req, res, next)` middlewares inside either a Nifra hook
 * (`app.onRequest(...)` / route handler) or a plain Fetch pipeline. Short-circuits with a `Response`
 * when middleware ends `res`, propagates headers/status to `c.set` when calling `next()`, and rejects
 * when `next(err)` is invoked.
 */
export function fromNodeMiddleware(
  ...middlewares: readonly NodeMiddleware[]
): (target: Request | NodeMiddlewareContextLike) => Promise<Response | undefined> {
  return async (target: Request | NodeMiddlewareContextLike): Promise<Response | undefined> => {
    const context = "req" in target ? target : undefined
    const request = "req" in target ? target.req : target
    const pair = createNodeCompat(request)

    let settled = false
    return new Promise<Response | undefined>((resolve, reject) => {
      const cleanup = (outcome?: Response): void => {
        if (settled) return
        settled = true
        if (outcome !== undefined) {
          resolve(outcome)
          return
        }
        if (context?.set !== undefined) {
          if (pair.res.statusCode !== 200) context.set.status = pair.res.statusCode
          const outHeaders = pair.res.getHeaders()
          for (const [k, v] of Object.entries(outHeaders)) {
            if (v !== undefined) {
              if (k.toLowerCase() === "set-cookie") {
                context.set._cookies ??= []
                context.set._cookies.push(...(Array.isArray(v) ? v.map(String) : [String(v)]))
              } else {
                context.set.headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v)
              }
            }
          }
        }
        resolve(undefined)
      }

      const fail = (error: unknown): void => {
        if (settled) return
        settled = true
        reject(error)
      }
      void pair.response.then(cleanup, fail)

      let idx = 0
      // Separate from `settled`: a published head settles the response while the chain still runs.
      let chainDone = false
      const abort = (caught: unknown): void => {
        chainDone = true
        const error =
          caught instanceof Error ? caught : new Error("Node middleware failed", { cause: caught })
        if (failExchange(pair, error)) fail(error)
      }
      const step = (err?: unknown): void => {
        if (chainDone || pair.res.writableEnded || pair.socket.destroyed) return
        if (err !== undefined) {
          abort(err)
          return
        }
        const mw = middlewares[idx++]
        if (mw === undefined) {
          chainDone = true
          // A published head is the response: passing through would drop it.
          if (!pair.socket.headPublished) cleanup(undefined)
          return
        }
        try {
          watchRejection(mw(pair.req, pair.res, step), abort)
        } catch (caught) {
          abort(caught)
        }
      }

      step()
    })
  }
}
