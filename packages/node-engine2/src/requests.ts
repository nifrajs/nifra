/**
 * Lazy-signal `EngineRequest`, `RawMethodRequest` (for TRACE/CONNECT/TRACK),
 * and per-request informational (`1xx` / `103 Early Hints`) helpers.
 */
import { applyBoundedBodyReaders } from "./req-body-stream.ts"
import type { Engine2Source } from "./source.ts"

export const SOURCE = Symbol.for("@nifrajs/node-engine2/source")
export const MAX_BODY_LIMIT = Symbol.for("@nifrajs/node-engine2/max-body-limit")

export type SourcedRequest = Request & { [SOURCE]?: Engine2Source; [MAX_BODY_LIMIT]?: number }

/**
 * Request subclass whose `signal` is allocated lazily on first access so
 * routes that never read `req.signal` avoid undici's dependent-signal overhead.
 */
export class EngineRequest extends Request {}

Object.defineProperty(EngineRequest.prototype, "signal", {
  configurable: true,
  enumerable: true,
  get(this: SourcedRequest): AbortSignal {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every EngineRequest is tagged with its Engine2Source on construction
    return (this[SOURCE] as Engine2Source).abortSignal()
  },
})

function cloneEngineRequest(req: SourcedRequest): Request {
  const copy: SourcedRequest = Object.getPrototypeOf(EngineRequest.prototype).clone.call(req)
  const source = req[SOURCE]
  if (source !== undefined) {
    copy[SOURCE] = source
    Object.defineProperty(copy, "signal", {
      configurable: true,
      enumerable: true,
      get: () => source.abortSignal(),
    })
  }
  const maxBody = req[MAX_BODY_LIMIT]
  if (maxBody !== undefined) {
    copy[MAX_BODY_LIMIT] = maxBody
    applyBoundedBodyReaders(copy, maxBody)
  }
  Object.defineProperty(copy, "clone", {
    configurable: true,
    writable: true,
    value(this: SourcedRequest): Request {
      return cloneEngineRequest(this)
    },
  })
  return copy
}

Object.defineProperty(EngineRequest.prototype, "clone", {
  configurable: true,
  writable: true,
  value(this: SourcedRequest): Request {
    return cloneEngineRequest(this)
  },
})

export const FORBIDDEN_FETCH_METHODS = new Set(["CONNECT", "TRACE", "TRACK"])

/**
 * Node's `new Request(url, { method })` throws on `TRACE`/`CONNECT`/`TRACK` per the Fetch
 * spec, whereas raw HTTP servers deliver them to handlers. Prototype-chaining onto
 * `Request.prototype` preserves `instanceof Request`.
 */
export const RawMethodRequest: new (
  source: Engine2Source,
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
    private readonly source: Engine2Source
    private bodyConsumed = false
    private bodyDisturbed = false
    private bodyValue: Request["body"]

    constructor(
      source: Engine2Source,
      signal: AbortSignal,
      body: Request["body"],
      headers?: Headers,
    ) {
      this.source = source
      this.method = source.method
      this.url = source.url
      this.headers = new Headers(headers ?? source.headers)
      this.signal = signal
      this.bodyValue = this.trackBody(body)
    }

    private trackBody(body: Request["body"]): Request["body"] {
      if (body === null) return null
      const markDisturbed = (): void => {
        this.bodyDisturbed = true
      }
      const origGetReader = body.getReader.bind(body)
      const origCancel = body.cancel.bind(body)
      Object.defineProperty(body, "getReader", {
        configurable: true,
        writable: true,
        value: (...args: Parameters<ReadableStream["getReader"]>) => {
          const reader = origGetReader(...args)
          const origRead = reader.read
          const origReaderCancel = reader.cancel
          Object.defineProperty(reader, "read", {
            configurable: true,
            writable: true,
            value: (...readArgs: unknown[]) => {
              markDisturbed()
              return Reflect.apply(origRead, reader, readArgs)
            },
          })
          Object.defineProperty(reader, "cancel", {
            configurable: true,
            writable: true,
            value: (reason?: unknown) => {
              markDisturbed()
              return Reflect.apply(origReaderCancel, reader, [reason])
            },
          })
          return reader
        },
      })
      Object.defineProperty(body, "cancel", {
        configurable: true,
        writable: true,
        value: (reason?: unknown) => {
          markDisturbed()
          return origCancel(reason)
        },
      })
      return body
    }

    get body(): Request["body"] {
      return this.bodyValue
    }

    get bodyUsed(): boolean {
      return this.bodyValue !== null && (this.bodyConsumed || this.bodyDisturbed)
    }

    private consume(): Response {
      if (this.bodyValue === null) {
        return new Response(null, { headers: this.headers })
      }
      if (this.bodyConsumed || this.bodyDisturbed) throw new TypeError("Body already used")
      if (this.bodyValue.locked) throw new TypeError("Body is locked")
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
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Bun and Node Web FormData share identical runtime API
      return this.consume().formData() as ReturnType<Request["formData"]>
    }

    clone(): Request {
      if (this.bodyUsed) throw new TypeError("Request body is already used")
      const [original, copy] = this.bodyValue?.tee() ?? [null, null]
      this.bodyValue = this.trackBody(original)
      const cloned: SourcedRequest = new RawMethodRequest(
        this.source,
        this.signal,
        copy,
        this.headers,
      )
      cloned[SOURCE] = this.source
      const maxBody = (this as SourcedRequest)[MAX_BODY_LIMIT]
      if (maxBody !== undefined) {
        cloned[MAX_BODY_LIMIT] = maxBody
        applyBoundedBodyReaders(cloned, maxBody)
      }
      return cloned
    }
  }
  Object.setPrototypeOf(RawMethodRequest.prototype, NativeRequest.prototype)
  return RawMethodRequest
})()

/** Read the internal `Engine2Source` attached to an engine2 `Request`, if any. */
export function getRequestSource(request: Request): Engine2Source | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: optional engine source symbol tag
  return (request as SourcedRequest)[SOURCE]
}

/** Send an HTTP `1xx` informational response (e.g. `103 Early Hints`) before the final head. */
export function writeInformational(
  request: Request,
  status: number,
  headers: Readonly<Record<string, string | readonly string[]>> = {},
): boolean {
  return getRequestSource(request)?.writeInformational(status, headers) ?? false
}

/** Send a `103 Early Hints` informational response before the final response for `request`. */
export function writeEarlyHints(
  request: Request,
  hints: Readonly<Record<string, string | readonly string[]>>,
): boolean {
  return writeInformational(request, 103, hints)
}

/** Attach HTTP/2 trailing headers to be sent after the final DATA frame for `request`. */
export function setResponseTrailers(
  request: Request,
  trailers: Readonly<Record<string, string | readonly string[]>>,
): boolean {
  return getRequestSource(request)?.setResponseTrailers(trailers) ?? false
}

/** Read HTTP/2 request trailers delivered on `request` (empty object for HTTP/1.1). */
export function getRequestTrailers(request: Request): Readonly<Record<string, string>> {
  return getRequestSource(request)?.trailers ?? {}
}
