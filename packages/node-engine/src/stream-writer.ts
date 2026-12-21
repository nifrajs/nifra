/** Buffered, chunked, and streaming HTTP response writers for unbatched engine outcomes. */
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import {
  type HeaderRecord,
  JSON_CONTENT_TYPE,
  MAX_CONTENT_LENGTH,
  type RustUvServer,
} from "./abi.ts"
import { declaredContentLength, isBodyless, validateAndBuildFlatHeaders } from "./headers.ts"
import type { RustBatchSource } from "./source.ts"

export interface StreamWriterDeps {
  readonly uvServer: RustUvServer
  readonly bufferedResponseLimit: number
  readonly streamChunkBytes: number
  readonly jsonTemplate: (status: number) => number
  readonly textTemplate: (status: number) => number
  readonly finish: (source: RustBatchSource) => void
  readonly fail: (source: RustBatchSource, error: unknown) => void
}

export interface StreamWriter {
  readonly writeBuffered: (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    body: string | Uint8Array | null,
    isHead: boolean,
    defaultType: string | undefined,
    headLength?: number,
  ) => void
  readonly pumpBuffer: (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    bytes: Uint8Array,
    defaultType: string | undefined,
    len: number,
  ) => Promise<void>
  readonly pumpStream: (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    stream: ReadableStream<Uint8Array>,
    defaultType?: string,
    bodyLength?: number,
  ) => Promise<void>
  readonly writeComplexOutcome: (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
    defaultBodyType?: string,
  ) => void
}

export function createStreamWriter(deps: StreamWriterDeps): StreamWriter {
  const {
    uvServer,
    bufferedResponseLimit,
    streamChunkBytes,
    jsonTemplate,
    textTemplate,
    finish,
    fail,
  } = deps

  const writeBuffered = (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    body: string | Uint8Array | null,
    isHead: boolean,
    defaultType: string | undefined,
    headLength?: number,
  ): void => {
    source.responseStatus = status
    const bodyless = isBodyless(status)
    const flat = validateAndBuildFlatHeaders(
      status,
      headers,
      cookies,
      bodyless || body === null ? undefined : defaultType,
    )
    if (isHead && !bodyless) {
      const len =
        headLength ??
        (body === null ? 0 : typeof body === "string" ? Buffer.byteLength(body) : body.byteLength)
      flat.push("content-length", String(len))
      uvServer.respond(source.requestId, status, flat, null)
    } else {
      const buf =
        bodyless || body === null
          ? null
          : typeof body === "string"
            ? Buffer.from(body)
            : Buffer.from(body.buffer, body.byteOffset, body.byteLength)
      uvServer.respond(source.requestId, status, flat, buf)
    }
    source.headWritten = true
  }

  const pumpBuffer = async (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    bytes: Uint8Array,
    defaultType: string | undefined,
    len: number,
  ): Promise<void> => {
    const flat = validateAndBuildFlatHeaders(status, headers, cookies, defaultType)
    if (len > MAX_CONTENT_LENGTH) {
      throw new RangeError(`Content-Length ${len} is larger than the engine can frame`)
    }
    let unblock: (() => void) | undefined
    source.onAbort = () => unblock?.()
    source.onWritable = () => unblock?.()
    if (!uvServer.writeHead(source.requestId, status, flat, len)) return
    source.headWritten = true

    for (let offset = 0; offset < len && !source.aborted; offset += streamChunkBytes) {
      const chunkLen = Math.min(streamChunkBytes, len - offset)
      const buf = Buffer.from(bytes.buffer, bytes.byteOffset + offset, chunkLen)
      if (offset + chunkLen === len) {
        uvServer.end(source.requestId, buf)
        return
      }
      if (!uvServer.write(source.requestId, buf)) {
        await new Promise<void>((resolveWrite) => {
          unblock = resolveWrite
        })
      }
    }
  }

  const pumpStream = async (
    source: RustBatchSource,
    status: number,
    headers: HeaderRecord | undefined,
    cookies: readonly string[] | undefined,
    stream: ReadableStream<Uint8Array>,
    defaultType?: string,
    bodyLength?: number,
  ): Promise<void> => {
    const reader = stream.getReader()
    let unblock: (() => void) | undefined
    source.onAbort = () => {
      void reader.cancel().catch(() => {})
      unblock?.()
    }
    source.onWritable = () => unblock?.()

    const declared = bodyLength ?? declaredContentLength(headers)
    // Only a body that completes at once can still be sent, at its real length: do not wait on one.
    const unframeable = declared !== undefined && declared > MAX_CONTENT_LENGTH
    const pending: Uint8Array[] = []
    let finished = false
    // A second read that is still pending after a turn is not waited for: a route that sent its first
    // event and then waits on something external must not hold that event back.
    let carried: ReturnType<typeof reader.read> | undefined
    for (let i = 0; i < 2 && !finished; i++) {
      const read = reader.read()
      let next: Awaited<ReturnType<typeof reader.read>> | undefined
      if (!unframeable && (i === 0 || pending.length === 0)) {
        next = await read
      } else {
        next = await Promise.race([read, new Promise<undefined>((r) => setImmediate(r))])
        if (next === undefined) carried = read
      }
      if (source.aborted) return
      if (next === undefined) break
      if (next.done) finished = true
      else if (next.value.byteLength > 0) pending.push(next.value)
    }

    if (finished && (pending[0]?.byteLength ?? 0) <= bufferedResponseLimit) {
      const [first] = pending
      const only =
        first === undefined ? null : pending.length === 1 ? first : Buffer.concat(pending)
      const actual = only?.byteLength ?? 0
      if (declared !== undefined && actual !== declared) {
        throw new RangeError(
          actual > declared
            ? "response body is longer than its Content-Length"
            : "response body is shorter than its Content-Length",
        )
      }
      writeBuffered(source, status, headers, cookies, only, false, defaultType)
      return
    }

    const flat = validateAndBuildFlatHeaders(status, headers, cookies, defaultType)
    // The native writer takes a u32 and would wrap a larger value into a short, wrong length.
    if (unframeable) {
      void reader.cancel().catch(() => {})
      throw new RangeError(`Content-Length ${declared} is larger than the engine can frame`)
    }
    if (!uvServer.writeHead(source.requestId, status, flat, declared ?? null)) {
      void reader.cancel().catch(() => {})
      return
    }
    source.headWritten = true

    let sent = 0
    let done = false
    // Return the next byte offset only if the native writer needs to drain.
    const writeAvailable = (chunk: Uint8Array, startOffset: number): number | undefined => {
      for (
        let offset = startOffset;
        offset < chunk.byteLength && !source.aborted;
        offset += streamChunkBytes
      ) {
        const len = Math.min(streamChunkBytes, chunk.byteLength - offset)
        const buf = Buffer.from(chunk.buffer, chunk.byteOffset + offset, len)
        sent += len
        if (declared !== undefined && sent === declared) {
          void reader.cancel().catch(() => {})
          uvServer.end(source.requestId, buf)
          done = true
          return undefined
        }
        if (!uvServer.write(source.requestId, buf)) return offset + len
      }
      return undefined
    }
    const drainRemainder = async (chunk: Uint8Array, startOffset: number): Promise<void> => {
      let offset: number | undefined = startOffset
      while (offset !== undefined && !source.aborted) {
        await new Promise<void>((resolveWrite) => {
          unblock = resolveWrite
        })
        offset = writeAvailable(chunk, offset)
      }
    }
    const sendChunk = (chunk: Uint8Array): Promise<void> | undefined => {
      if (declared !== undefined && sent + chunk.byteLength > declared) {
        void reader.cancel().catch(() => {})
        throw new RangeError("response body is longer than its Content-Length")
      }
      const offset = writeAvailable(chunk, 0)
      return offset === undefined ? undefined : drainRemainder(chunk, offset)
    }

    for (const chunk of pending) {
      const wait = sendChunk(chunk)
      if (wait !== undefined) await wait
      if (source.aborted || done) return
    }
    for (;;) {
      const next = await (carried ?? reader.read())
      carried = undefined
      if (source.aborted) return
      if (next.done) break
      if (next.value.byteLength === 0) continue
      const wait = sendChunk(next.value)
      if (wait !== undefined) await wait
      if (source.aborted || done) return
    }
    if (declared !== undefined && sent !== declared) {
      throw new RangeError("response body is shorter than its Content-Length")
    }
    uvServer.end(source.requestId, null)
  }

  const writeComplexOutcome = (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
    defaultBodyType?: string,
  ): void => {
    if (source.aborted || source.settled) {
      if (outcome.kind === "response") void outcome.response.body?.cancel().catch(() => undefined)
      return
    }
    try {
      if (outcome.kind === "json" || outcome.kind === "body") {
        const { body, headers, status } = outcome
        source.responseStatus = status
        const cookies = outcome.kind === "json" ? outcome.cookies : undefined
        const type = outcome.kind === "json" ? JSON_CONTENT_TYPE : defaultBodyType
        const len = typeof body === "string" ? Buffer.byteLength(body) : (body?.byteLength ?? 0)
        if (
          headers === undefined &&
          cookies === undefined &&
          !isHead &&
          !isBodyless(status) &&
          len <= bufferedResponseLimit &&
          (outcome.kind === "json" || defaultBodyType === "text/plain; charset=utf-8")
        ) {
          const buf =
            body === null || body === undefined
              ? Buffer.alloc(0)
              : typeof body === "string"
                ? Buffer.from(body)
                : Buffer.from(body.buffer, body.byteOffset, body.byteLength)
          const tpl = outcome.kind === "json" ? jsonTemplate(status) : textTemplate(status)
          uvServer.respondPrepared(source.requestId, tpl, buf)
          source.headWritten = true
          finish(source)
          return
        }
        if (
          body !== null &&
          body !== undefined &&
          !isHead &&
          !isBodyless(status) &&
          len > bufferedResponseLimit
        ) {
          const bytes = typeof body === "string" ? Buffer.from(body) : body
          pumpBuffer(source, status, headers, cookies, bytes, type, len).then(
            () => finish(source),
            (err: unknown) => fail(source, err),
          )
        } else {
          writeBuffered(source, status, headers, cookies, body, isHead, type, len)
          finish(source)
        }
        return
      }
      const response = outcome.response
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        if (name !== "set-cookie") headers[name] = value
      })
      const cookies = response.headers.getSetCookie()
      const status = response.status
      source.responseStatus = status
      const stream = response.body
      if (stream === null || isBodyless(status)) {
        writeBuffered(
          source,
          status,
          headers,
          cookies,
          null,
          isHead,
          undefined,
          isHead ? declaredContentLength(headers) : undefined,
        )
        finish(source)
        return
      }
      if (isHead) {
        void stream.cancel().catch(() => {})
        writeBuffered(
          source,
          status,
          headers,
          cookies,
          null,
          true,
          undefined,
          declaredContentLength(headers) ?? 0,
        )
        finish(source)
        return
      }
      pumpStream(source, status, headers, cookies, stream).then(
        () => finish(source),
        (err: unknown) => fail(source, err),
      )
    } catch (err) {
      fail(source, err)
    }
  }

  return {
    writeBuffered,
    pumpBuffer,
    pumpStream,
    writeComplexOutcome,
  }
}
