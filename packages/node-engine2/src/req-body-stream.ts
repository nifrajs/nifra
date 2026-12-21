/**
 * Streaming HTTP/1.1 request body registry with high/low-water libuv read backpressure
 * and bounded buffered-reader helpers (413 rejection on buffered reads; unbounded `req.body`).
 */
import { type Engine2NativeServer, JSON_CONTENT_TYPE, PAYLOAD_TOO_LARGE_BODY } from "./abi.ts"

export const STREAM_BODY_HIGH_WATER = 256 * 1024
export const STREAM_BODY_LOW_WATER = 128 * 1024

interface StreamEntry {
  controller: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined
  queuedBytes: number
  paused: boolean
  done: boolean
}

export function payloadTooLargeResponse(): Response {
  return new Response(PAYLOAD_TOO_LARGE_BODY, {
    status: 413,
    headers: { "content-type": JSON_CONTENT_TYPE },
  })
}

export async function readStreamBounded(
  stream: ReadableStream<Uint8Array<ArrayBuffer>>,
  maxBytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value === undefined || value.byteLength === 0) continue
      total += value.byteLength
      if (total > maxBytes) {
        void reader.cancel().catch(() => {})
        throw payloadTooLargeResponse()
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return out
}

export class RequestBodyStreamRegistry {
  private readonly entries = new Map<number, StreamEntry>()
  private readonly server: Engine2NativeServer

  constructor(server: Engine2NativeServer) {
    this.server = server
    server.setReqBodyCallback((reqId, chunk, isLast) => this.onChunk(reqId, chunk, isLast))
  }

  create(reqId: number): ReadableStream<Uint8Array<ArrayBuffer>> {
    const entry: StreamEntry = {
      controller: undefined,
      queuedBytes: 0,
      paused: false,
      done: false,
    }
    this.entries.set(reqId, entry)
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      start: (controller) => {
        entry.controller = controller
      },
      pull: () => {
        entry.queuedBytes = 0
        if (entry.paused && !entry.done) {
          entry.paused = false
          this.server.resumeRequestBody(reqId)
        }
      },
      cancel: () => {
        entry.done = true
        this.entries.delete(reqId)
        if (entry.paused) {
          entry.paused = false
          this.server.resumeRequestBody(reqId)
        }
      },
    })
  }

  private onChunk(reqId: number, chunk: Buffer, isLast: boolean): void {
    const entry = this.entries.get(reqId)
    if (entry === undefined || entry.done) return
    if (chunk.byteLength > 0 && entry.controller !== undefined) {
      const copy = new Uint8Array(chunk.byteLength)
      copy.set(chunk)
      entry.controller.enqueue(copy)
      entry.queuedBytes += copy.byteLength
      if (!isLast && !entry.paused && entry.queuedBytes >= STREAM_BODY_HIGH_WATER) {
        if (this.server.pauseRequestBody(reqId)) {
          entry.paused = true
        }
      }
    }
    if (isLast) {
      entry.done = true
      this.entries.delete(reqId)
      if (entry.paused) {
        entry.paused = false
        this.server.resumeRequestBody(reqId)
      }
      try {
        entry.controller?.close()
      } catch {
        // stream already cancelled or errored
      }
    }
  }

  retire(reqId: number): void {
    const entry = this.entries.get(reqId)
    if (entry === undefined || entry.done) return
    entry.done = true
    this.entries.delete(reqId)
    if (entry.paused) {
      entry.paused = false
      this.server.resumeRequestBody(reqId)
    }
    try {
      entry.controller?.close()
    } catch {
      // stream already cancelled or errored
    }
  }

  abort(reqId: number): void {
    const entry = this.entries.get(reqId)
    if (entry === undefined || entry.done) return
    entry.done = true
    this.entries.delete(reqId)
    try {
      entry.controller?.error(new Error("Request body aborted"))
    } catch {
      // ignore if already closed
    }
  }

  closeAll(): void {
    for (const id of Array.from(this.entries.keys())) {
      this.abort(id)
    }
  }
}

const UTF8_DECODER = new TextDecoder("utf-8")

/**
 * Override buffered convenience readers (`text`/`json`/`bytes`/`arrayBuffer`/`blob`/`formData`)
 * on a streaming `Request` to enforce `maxBodySize` with a 413 `Response` while `req.body`
 * streams unboundedly.
 */
export function applyBoundedBodyReaders(
  request: Request,
  maxBodySize: number,
  shared?: {
    readonly stream: ReadableStream<Uint8Array<ArrayBuffer>>
    readonly drain: () => Promise<Uint8Array<ArrayBuffer>>
  },
): void {
  let consumed = false
  // The engine source owns its one-shot stream: while this request still holds that stream (or
  // none, because a pending source read locked it at construction) both share one drain. A clone
  // replaces `request.body`, and its own branch is then read directly.
  const sharesSource = (body: ReadableStream | null): boolean =>
    shared !== undefined && (body === null || body === shared.stream)
  const readBounded = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const body = request.body
    const own = sharesSource(body)
    if (body === null && !own) return new Uint8Array(0)
    if (consumed || request.bodyUsed) {
      throw new TypeError("Body is unusable: Body has already been read")
    }
    if (body?.locked) {
      throw new TypeError("Body is unusable: Body is locked")
    }
    consumed = true
    if (own && shared !== undefined) return shared.drain()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: ReadableStream from RequestBodyStreamRegistry yields Uint8Array<ArrayBuffer>
    return readStreamBounded(body as ReadableStream<Uint8Array<ArrayBuffer>>, maxBodySize)
  }
  const define = (name: string, fn: () => unknown): void => {
    Object.defineProperty(request, name, {
      configurable: true,
      writable: true,
      value: fn,
    })
  }
  const owned = async (): Promise<Uint8Array<ArrayBuffer>> => {
    const bytes = await readBounded()
    return sharesSource(request.body) ? new Uint8Array(bytes) : bytes
  }
  define("bytes", () => owned())
  define("arrayBuffer", async () => (await owned()).buffer)
  define("text", async () => UTF8_DECODER.decode(await readBounded()))
  define("json", async () => JSON.parse(UTF8_DECODER.decode(await readBounded())))
  define("blob", async () => new Response(await readBounded(), { headers: request.headers }).blob())
  define("formData", async () => {
    const bytes = await readBounded()
    return new Response(bytes, { headers: request.headers }).formData()
  })
}
