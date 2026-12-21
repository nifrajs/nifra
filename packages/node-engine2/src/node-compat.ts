import { IncomingMessage, type OutgoingHttpHeaders, ServerResponse } from "node:http"
import type { Socket } from "node:net"
import { Duplex } from "node:stream"
import type { FetchHandler, PeerCertificateInfo } from "./abi.ts"
import { getRequestSource } from "./requests.ts"
import type { Engine2Source } from "./source.ts"
import { getPeerCertificate } from "./tls.ts"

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
const MAX_COMPAT_HEAD_BYTES = 64 * 1024
const BODYLESS_STATUSES = new Set([204, 205, 304])

interface CompatOutput {
  head(status: number, statusText: string, headers: Headers): void
  body(bytes: Buffer, callback: (error?: Error | null) => void): void
  end(): void
}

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

type NodeName = Record<string, string | string[]>

/** `tls.PeerCertificate` as Node reports it: names are objects, not the engine's flat strings. */
export type NodePeerCertificate = Omit<
  PeerCertificateInfo,
  "subject" | "issuer" | "issuerCertificate"
> & { subject: NodeName; issuer: NodeName; issuerCertificate?: NodePeerCertificate }

/** `CN=a\nO=b` into `{ CN: "a", O: "b" }`; a repeated key becomes an array, as in Node. */
function parseDistinguishedName(dn: string): NodeName {
  const out: NodeName = Object.create(null)
  for (const line of dn.split("\n")) {
    const eq = line.indexOf("=")
    if (eq <= 0) continue
    const key = line.slice(0, eq)
    const value = line.slice(eq + 1)
    const prev = out[key]
    out[key] = prev === undefined ? value : Array.isArray(prev) ? [...prev, value] : [prev, value]
  }
  return out
}

function toNodeCertificate(info: PeerCertificateInfo): NodePeerCertificate {
  const { subject, issuer, issuerCertificate, ...rest } = info
  return {
    ...rest,
    subject: parseDistinguishedName(subject),
    issuer: parseDistinguishedName(issuer),
    ...(issuerCertificate !== undefined && {
      issuerCertificate: toNodeCertificate(issuerCertificate),
    }),
  }
}

/**
 * Minimal `net.Socket` / `tls.TLSSocket`-compatible Duplex stream backing Node's
 * `IncomingMessage` and `ServerResponse` inside `@nifrajs/node-engine2`.
 */
export class CompatSocket extends Duplex {
  readonly remoteAddress: string | undefined
  readonly remoteFamily: string | undefined
  readonly remotePort = 0
  readonly encrypted: boolean
  readonly authorized: boolean
  private readonly request: Request
  private readonly source: Engine2Source | undefined
  private readonly output: CompatOutput | undefined
  private headBuffer: Buffer | undefined = Buffer.alloc(0)
  private chunked: ChunkedOutput | undefined

  constructor(
    remoteAddress: string | undefined,
    encrypted: boolean,
    request: Request,
    source: Engine2Source | undefined,
    output?: CompatOutput,
  ) {
    super()
    this.remoteAddress = remoteAddress
    this.remoteFamily =
      remoteAddress === undefined ? undefined : remoteAddress.includes(":") ? "IPv6" : "IPv4"
    this.encrypted = encrypted
    this.request = request
    this.source = source
    this.authorized = getPeerCertificate(request) != null
    this.output = output
  }

  getPeerCertificate(detailed = false): NodePeerCertificate | NonNullable<unknown> {
    const info = getPeerCertificate(this.request, detailed)
    return info === null ? {} : toNodeCertificate(info)
  }

  override _read(): void {}

  override _write(
    chunk: Buffer | Uint8Array | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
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
          if (head.byteLength > MAX_COMPAT_HEAD_BYTES) {
            this.headBuffer = undefined
            callback(new Error("Node response header block too large"))
            return
          }
          this.headBuffer = head
          callback()
          return
        }
        if (end > MAX_COMPAT_HEAD_BYTES) {
          this.headBuffer = undefined
          callback(new Error("Node response header block too large"))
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
        if (status < 200 && status !== 101) {
          const infoHeaders: Record<string, string | string[]> = Object.create(null)
          for (const field of fields) {
            const colon = field.indexOf(":")
            if (colon < 1) {
              callback(new Error("Invalid Node response header"))
              return
            }
            const name = field.slice(0, colon)
            const value = field.slice(colon + 1).trim()
            const prev = infoHeaders[name]
            if (prev === undefined) {
              infoHeaders[name] = value
            } else if (Array.isArray(prev)) {
              prev.push(value)
            } else {
              infoHeaders[name] = [prev, value]
            }
          }
          this.source?.writeInformational(status, infoHeaders)
          this.headBuffer = Buffer.alloc(0)
          if (bytes.byteLength === 0) break
          continue
        }
        const headers = new Headers()
        for (const field of fields) {
          const colon = field.indexOf(":")
          if (colon < 1) {
            callback(new Error("Invalid Node response header"))
            return
          }
          headers.append(field.slice(0, colon), field.slice(colon + 1).trim())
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

  setTimeout(): this {
    return this
  }

  setNoDelay(): this {
    return this
  }

  setKeepAlive(): this {
    return this
  }

  address(): {
    readonly address: string | undefined
    readonly family: string | undefined
    readonly port: number
  } {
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

/**
 * Trailer fields as the native layer takes them: a repeated name keeps every value, in order, and
 * the map has no prototype, so a field named `__proto__` is an ordinary key.
 */
function normalizeTrailers(
  headers: OutgoingHttpHeaders | readonly [string, string][],
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = Object.create(null)
  const add = (name: string, value: string): void => {
    const held = out[name]
    if (held === undefined) out[name] = value
    else if (typeof held === "string") out[name] = [held, value]
    else held.push(value)
  }
  if (Array.isArray(headers)) {
    for (const entry of headers) {
      const k = entry[0]
      const v = entry[1]
      if (typeof k === "string" && v !== undefined) add(k, String(v))
    }
    return out
  }
  for (const [k, v] of Object.entries(headers)) {
    if (v === undefined) continue
    if (Array.isArray(v)) for (const each of v) add(k, String(each))
    else add(k, String(v))
  }
  return out
}

/**
 * Create a genuine Node `IncomingMessage` and `ServerResponse` pair wired to a Web `Request`
 * (and underlying `@nifrajs/node-engine2` request metadata when served by `serve()`).
 */
export function createNodeCompat(request: Request): NodeCompatPair {
  const source = getRequestSource(request)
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
  const socket = new CompatSocket(
    source?.clientIp,
    source !== undefined ? source.isTls : parsedUrl.protocol === "https:",
    request,
    source,
    {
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
    },
  )
  const onSocketFailure = (error: Error): void => {
    if (committedHeaders === undefined) response.reject(error)
    controller?.error(error)
    controller = undefined
    unwindWrite(error)
  }
  socket.on("error", onSocketFailure)
  socket.once("close", () => onSocketFailure(new Error("Node response socket closed")))

  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion lint/plugin/noChainedTypeAssertions: IncomingMessage uses the stream methods and peer fields provided by CompatSocket; Rust owns the real socket.
  const req = new IncomingMessage(socket as unknown as Socket)
  req.method = request.method
  req.url =
    source !== undefined
      ? `${source.pathname}${source.search}`
      : `${parsedUrl.pathname}${parsedUrl.search}`
  req.httpVersion = source?.isH2 ? "2.0" : "1.1"
  req.httpVersionMajor = source?.isH2 ? 2 : 1
  req.httpVersionMinor = source?.isH2 ? 0 : 1

  req.headers = Object.create(null)
  const rawHeaders: string[] = []
  request.headers.forEach((value, name) => {
    rawHeaders.push(name, value)
    const prev = req.headers[name]
    if (prev === undefined) {
      req.headers[name] = name === "set-cookie" ? [value] : value
    } else if (Array.isArray(prev)) {
      prev.push(value)
    } else if (name === "set-cookie") {
      req.headers[name] = [prev, value]
    } else {
      req.headers[name] = `${prev}, ${value}`
    }
  })
  req.rawHeaders = rawHeaders
  if (source?.isH2) {
    Object.defineProperty(req, "trailers", {
      configurable: true,
      enumerable: true,
      get() {
        const copy: Record<string, string> = Object.create(null)
        for (const [k, v] of Object.entries(source.trailers)) copy[k] = v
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
      // The source keeps a GET or HEAD body out of its `Request`; the Node stream still owes it.
      const body =
        source !== undefined && (request.method === "GET" || request.method === "HEAD")
          ? source.body
          : request.body
      reader ??= body?.getReader()
      while (reader !== undefined && !req.destroyed) {
        const next = await reader.read()
        if (next.done) break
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
    if (!socket.writableEnded) socket.end()
    // Node's server ends the readable side and then announces the response `close` itself.
    if (!socket.destroyed && !socket.readableEnded) {
      socket.push(null)
      socket.resume()
    }
  })

  if (source !== undefined) {
    res.writeEarlyHints = (hints, callback) => {
      source.writeInformational(103, hints)
      callback?.()
    }
    const origAddTrailers = ServerResponse.prototype.addTrailers
    res.addTrailers = function addCompatTrailers(
      this: ServerResponse,
      headers: OutgoingHttpHeaders | readonly [string, string][],
    ): void {
      source.setResponseTrailers(normalizeTrailers(headers))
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

/**
 * Wrap a Node `http.RequestListener` (e.g. Express) into a Web `FetchHandler` + fetch function.
 */
function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  )
}

export function fromNodeHandler(
  handler: NodeRequestListener,
): FetchHandler & ((request: Request) => Promise<Response>) {
  const fetchFn = (request: Request): Promise<Response> => {
    const pair = createNodeCompat(request)
    try {
      const result: unknown = handler(pair.req, pair.res)
      if (isPromiseLike(result)) {
        void Promise.resolve(result).catch((err: unknown) => {
          pair.socket.destroy(
            err instanceof Error ? err : new Error("Node handler failed", { cause: err }),
          )
        })
      }
    } catch (err) {
      pair.socket.destroy(
        err instanceof Error ? err : new Error("Node handler failed", { cause: err }),
      )
    }
    return pair.response
  }
  return Object.assign(fetchFn, { fetch: fetchFn })
}

/**
 * Run one or more Node/Express-style `(req, res, next)` middlewares inside a Nifra hook or Fetch pipeline.
 */
export function fromNodeMiddleware(
  ...middlewares: readonly NodeMiddleware[]
): (target: Request | NodeMiddlewareContextLike) => Promise<Response | undefined> {
  return async (target: Request | NodeMiddlewareContextLike): Promise<Response | undefined> => {
    const context = "req" in target ? target : undefined
    const request = "req" in target ? target.req : target
    const pair = createNodeCompat(request)

    let settled = false
    // The response can be published (a first write) while the chain still has middleware to run.
    let chainStopped = false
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
        chainStopped = true
        if (settled) return
        settled = true
        reject(error)
      }
      void pair.response.then(cleanup, fail)

      let idx = 0
      const step = (err?: unknown): void => {
        if (chainStopped || pair.res.writableEnded) return
        if (err !== undefined && err !== null) {
          const error =
            err instanceof Error ? err : new Error("Node middleware failed", { cause: err })
          fail(error)
          pair.socket.destroy(error)
          return
        }
        const mw = middlewares[idx++]
        if (mw === undefined) {
          chainStopped = true
          // A response already committed settles through `pair.response`; reporting a pass-through
          // here would race that and drop it.
          if (pair.res.headersSent) return
          cleanup(undefined)
          return
        }
        try {
          const result: unknown = mw(pair.req, pair.res, step)
          if (isPromiseLike(result)) {
            void Promise.resolve(result).catch((caught: unknown) => {
              const error =
                caught instanceof Error
                  ? caught
                  : new Error("Node middleware failed", { cause: caught })
              fail(error)
              pair.socket.destroy(error)
            })
          }
        } catch (caught) {
          const error =
            caught instanceof Error
              ? caught
              : new Error("Node middleware failed", { cause: caught })
          fail(error)
          pair.socket.destroy(error)
        }
      }

      step()
    })
  }
}
