/** Engine Request subclasses and per-request control exports (trailers, 1xx hints, mTLS certs). */
import { Readable } from "node:stream"
import { SOURCE } from "./node-compat.ts"
import type { PeerCertificateInfo } from "./options.ts"
import type { RustBatchSource } from "./source.ts"

export type SourcedRequest = Request & { [SOURCE]?: RustBatchSource }

/**
 * A request whose `signal` is created when first read. Passing a signal to the `Request` constructor
 * links it through undici's dependent-signal machinery, which costs more than the rest of the
 * construction; a handler that never reads `req.signal` should not pay for it.
 */
export class EngineRequest extends Request {}
// Defined on the prototype: TypeScript refuses an accessor over the lib's `signal` property.
Object.defineProperty(EngineRequest.prototype, "signal", {
  configurable: true,
  enumerable: true,
  get(this: SourcedRequest): AbortSignal {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every engine-built request is tagged with its source right after construction
    return (this[SOURCE] as RustBatchSource).abortSignal()
  },
})

// A clone is built by the platform from the request's internal signal, which this class never
// connects to the connection; its signal reads from the source as the original's does.
Object.defineProperty(EngineRequest.prototype, "clone", {
  configurable: true,
  writable: true,
  value(this: SourcedRequest): Request {
    const copy: SourcedRequest = Object.getPrototypeOf(EngineRequest.prototype).clone.call(this)
    const source = this[SOURCE]
    if (source !== undefined) {
      copy[SOURCE] = source
      Object.defineProperty(copy, "signal", {
        configurable: true,
        enumerable: true,
        get: () => source.abortSignal(),
      })
    }
    return copy
  },
})

for (const name of ["arrayBuffer", "bytes", "text", "json", "blob", "formData"]) {
  const native: unknown = Reflect.get(Request.prototype, name)
  if (typeof native !== "function") continue
  Object.defineProperty(EngineRequest.prototype, name, {
    configurable: true,
    writable: true,
    value(this: Request): unknown {
      if (this.body?.locked && !this.bodyUsed) {
        return Promise.reject(new TypeError("Body is unusable: Body is locked"))
      }
      return native.call(this)
    },
  })
}

export const limitBody = (request: Request): void => {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the tag is optional, so an untagged Request reads as undefined
  ;(request as SourcedRequest)[SOURCE]?.limitBody()
}

/**
 * A request over a streamed body. Its own readers keep the whole body, so they are bounded; reading
 * `body` is not, and nor are a route's capped reads, which shadow these and carry their own limit.
 */
export class StreamedRequest extends EngineRequest {}

// `clone` is here too: a clone has the plain readers, so its source is limited as it is made. Each
// wraps the `EngineRequest` method, so a clone still gets the connection's signal.
for (const name of ["arrayBuffer", "bytes", "text", "json", "blob", "formData", "clone"]) {
  const native: unknown = Reflect.get(EngineRequest.prototype, name)
  if (typeof native !== "function") continue
  Object.defineProperty(StreamedRequest.prototype, name, {
    configurable: true,
    writable: true,
    value(this: Request): unknown {
      if (!(this.body?.locked ?? false)) limitBody(this)
      return native.call(this)
    },
  })
}

/** The readers of `request` that apply no limit, for a caller that applies its own. */
export const unlimitedReaders = (request: Request): Request => {
  const own: Request = Object.getPrototypeOf(request)
  return own === StreamedRequest.prototype ? Request.prototype : own
}

/** Node's own disturbance state, which also covers readers and iterators the engine never wrapped. */
function isBodyDisturbed(body: NonNullable<Request["body"]>): boolean {
  // Readable.isDisturbed accepts web streams at runtime; its typings omit the Fetch ReadableStream overload.
  return Reflect.apply(Readable.isDisturbed, Readable, [body]) === true
}

export const FORBIDDEN_FETCH_METHODS = new Set(["CONNECT", "TRACE", "TRACK"])

/**
 * Node's Fetch `new Request(url, { method })` throws on `TRACE`/`CONNECT`/`TRACK` per the Fetch
 * spec, even though raw HTTP servers (`node:http`, `Bun.serve`) deliver them into handlers.
 * Prototype-chaining onto `Request.prototype` preserves `instanceof Request` and standard getters
 * so plain `{ fetch }` handlers can answer `TRACE` (etc.) without a forced 500.
 */
export const RawMethodRequest: new (
  source: RustBatchSource,
  signal: AbortSignal,
  body: Request["body"],
) => Request = /* @__PURE__ */ (() => {
  const NativeRequest = globalThis.Request
  class RawMethodRequest implements Request {
    readonly method: string
    readonly url: string
    readonly headers: Headers
    readonly signal: AbortSignal
    readonly cache: Request["cache"] = "default"
    readonly credentials: Request["credentials"] = "same-origin"
    readonly destination: Request["destination"] = ""
    readonly integrity = ""
    readonly keepalive = false
    readonly mode: Request["mode"] = "cors"
    readonly redirect: Request["redirect"] = "follow"
    readonly referrer = "about:client"
    readonly referrerPolicy: Request["referrerPolicy"] = ""
    readonly duplex = "half" as const
    declare readonly textStream: Request["textStream"]
    private bodyConsumed = false
    private bodyValue: Request["body"]
    private readonly source: RustBatchSource

    constructor(source: RustBatchSource, signal: AbortSignal, body: Request["body"]) {
      this.source = source
      this.method = source.method
      this.url = source.url
      this.headers = source.headers
      this.signal = signal
      this.bodyValue = body
    }

    get body(): Request["body"] {
      return this.bodyValue
    }

    get bodyUsed(): boolean {
      return this.bodyValue !== null && (this.bodyConsumed || isBodyDisturbed(this.bodyValue))
    }

    private consume(): Response {
      if (this.bodyValue === null) {
        return new Response(null, { headers: this.headers })
      }
      if (this.bodyConsumed || isBodyDisturbed(this.bodyValue)) {
        throw new TypeError("Body is unusable: Body has already been read")
      }
      if (this.bodyValue.locked) {
        throw new TypeError("Body is unusable: Body is locked")
      }
      this.source.limitBody()
      this.bodyConsumed = true
      return new Response(this.bodyValue, { headers: this.headers })
    }

    async arrayBuffer(): Promise<ArrayBuffer> {
      return this.consume().arrayBuffer()
    }

    async bytes(): Promise<Uint8Array<ArrayBuffer>> {
      return new Uint8Array(await this.arrayBuffer())
    }

    async text(): Promise<string> {
      return this.consume().text()
    }

    async json(): Promise<unknown> {
      return this.consume().json()
    }

    async blob(): Promise<Blob> {
      return this.consume().blob()
    }

    async formData(): Promise<Awaited<ReturnType<Request["formData"]>>> {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Bun's and Node's web FormData have the same runtime API.
      return this.consume().formData() as ReturnType<Request["formData"]>
    }

    clone(): Request {
      if (this.bodyUsed || (this.bodyValue?.locked ?? false)) {
        throw new TypeError("Request body is already used")
      }
      const [original, copy] = this.bodyValue?.tee() ?? [null, null]
      this.bodyValue = original
      return new RawMethodRequest(this.source, this.signal, copy)
    }
  }
  Object.setPrototypeOf(RawMethodRequest.prototype, NativeRequest.prototype)
  return RawMethodRequest
})()

/**
 * HTTP/2 only: set the fields the response to `request` ends with, replacing any set before. Call it
 * before the body ends, with the `Request` the engine made (`c.req` in a nifra route), not a copy.
 * `false`, and nothing is set, on HTTP/1.1, once the response is complete, or when a name or value
 * cannot be a trailer.
 */
export function setResponseTrailers(
  request: Request,
  trailers: Readonly<Record<string, string>>,
): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the tag is optional, so an untagged Request reads as undefined
  return (request as SourcedRequest)[SOURCE]?.setTrailers(trailers) ?? false
}

/**
 * Send an HTTP `1xx` informational response (such as `103 Early Hints`) before the final response
 * is sent for `request`. Supports HTTP/1.1 (including pipelining) and HTTP/2.
 */
export function writeInformational(
  request: Request,
  status: number,
  headers: Readonly<Record<string, string | readonly string[]>> = {},
): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the tag is optional, so an untagged Request reads as undefined
  return (request as SourcedRequest)[SOURCE]?.writeInformational(status, headers) ?? false
}

/**
 * Send a `103 Early Hints` informational response before the final response for `request`.
 */
export function writeEarlyHints(
  request: Request,
  hints: Readonly<Record<string, string | readonly string[]>>,
): boolean {
  return writeInformational(request, 103, hints)
}

/**
 * Return the client certificate presented on an mTLS connection for `request`, or `null` when
 * the request did not arrive over TLS with a client certificate.
 */
export function getPeerCertificate(request: Request, detailed = false): PeerCertificateInfo | null {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the tag is optional, so an untagged Request reads as undefined
  return (request as SourcedRequest)[SOURCE]?.getPeerCertificate(detailed) ?? null
}
