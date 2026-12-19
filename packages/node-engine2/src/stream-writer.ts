/**
 * Backpressure-aware HTTP/1.1 streaming response writers (`pumpStream`, `pumpBuffer`,
 * and `writeResponseSmart` which uses `respondBlock` for single-chunk responses so
 * they get `Content-Length` + native compression, and chunked streaming otherwise).
 */
import type { Engine2NativeServer, HeaderRecord } from "./abi.ts"
import type { Engine2Source } from "./source.ts"

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BAD_VALUE = /[^\t\x20-\x7e\x80-\xff]/
const MAX_CONTENT_LENGTH = Number.MAX_SAFE_INTEGER
const STREAM_CHUNK_BYTES = 256 * 1024
const EMPTY_BUF = Buffer.alloc(0)

function isOwnedHeader(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === "date" || lower === "content-length" || lower === "transfer-encoding"
}

export function validateFlatHeaders(
  status: number,
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  defaultType: string | undefined,
): string[] {
  if (!Number.isInteger(status) || status < 100 || status > 999) {
    throw new RangeError(`Invalid status code: ${String(status)}`)
  }
  const flat: string[] = []
  let typed = false
  if (headers !== undefined) {
    for (const name in headers) {
      if (!Object.hasOwn(headers, name)) continue
      if (!TOKEN.test(name)) throw new TypeError("Invalid character in header name")
      const skip = isOwnedHeader(name)
      if (!skip && !typed && name.length === 12 && name.toLowerCase() === "content-type") {
        typed = true
      }
      const value = headers[name]
      if (typeof value === "string") {
        if (BAD_VALUE.test(value)) throw new TypeError("Invalid character in header content")
        if (!skip) flat.push(name, value)
      } else if (value !== undefined) {
        for (const each of value) {
          if (BAD_VALUE.test(each)) throw new TypeError("Invalid character in header content")
          if (!skip) flat.push(name, each)
        }
      }
    }
  }
  if (!typed && defaultType !== undefined) flat.push("content-type", defaultType)
  if (cookies !== undefined) {
    for (const cookie of cookies) {
      if (BAD_VALUE.test(cookie)) throw new TypeError("Invalid character in header content")
      flat.push("set-cookie", cookie)
    }
  }
  return flat
}

export function declaredContentLength(headers: HeaderRecord | undefined): number | undefined {
  if (headers === undefined) return undefined
  for (const [name, value] of Object.entries(headers)) {
    if (name.length !== 14 || name.toLowerCase() !== "content-length") continue
    const text = typeof value === "string" ? value : value?.[0]
    if (text === undefined || !/^\d{1,20}$/.test(text)) return undefined
    return Number(text)
  }
  return undefined
}

function flatToBlock(flat: readonly string[]): string {
  let block = ""
  for (let i = 0; i + 1 < flat.length; i += 2) {
    block += `${flat[i]}: ${flat[i + 1]}\r\n`
  }
  return block
}

interface ByteReader {
  read(): Promise<{ done: boolean; value?: Uint8Array | undefined }>
  cancel(): Promise<void>
}

/** A body that ends before it is sent must still match its declared length, as the streamed path enforces. */
function assertBufferedLength(declared: number | undefined, actual: number): void {
  if (declared === undefined || declared === actual) return
  throw new RangeError(
    actual > declared
      ? "response body is longer than its Content-Length"
      : "response body is shorter than its Content-Length",
  )
}

async function drainReader(
  server: Engine2NativeServer,
  source: Engine2Source,
  reader: ByteReader,
  declared: number | undefined,
  initialChunks: readonly Uint8Array[],
  setUnblock: (fn: (() => void) | undefined) => void,
): Promise<void> {
  let sent = 0
  const writeChunkBytes = async (chunk: Uint8Array): Promise<boolean> => {
    if (chunk.byteLength === 0) return false
    if (declared !== undefined && sent + chunk.byteLength > declared) {
      void reader.cancel().catch(() => {})
      throw new RangeError("response body is longer than its Content-Length")
    }
    for (
      let offset = 0;
      offset < chunk.byteLength && !source.aborted;
      offset += STREAM_CHUNK_BYTES
    ) {
      const len = Math.min(STREAM_CHUNK_BYTES, chunk.byteLength - offset)
      const buf = Buffer.from(chunk.buffer, chunk.byteOffset + offset, len)
      sent += len
      if (declared !== undefined && sent === declared) {
        void reader.cancel().catch(() => {})
        server.end(source.requestId, buf)
        return true
      }
      if (!server.write(source.requestId, buf) && !source.aborted) {
        await new Promise<void>((resolve) => {
          setUnblock(resolve)
        })
      }
    }
    return false
  }

  for (const initial of initialChunks) {
    if (await writeChunkBytes(initial)) return
    if (source.aborted) return
  }
  for (;;) {
    const next = await reader.read()
    if (source.aborted) return
    if (next.done) break
    if (next.value !== undefined && (await writeChunkBytes(next.value))) return
  }
  if (declared !== undefined && sent !== declared) {
    throw new RangeError("response body is shorter than its Content-Length")
  }
  server.end(source.requestId, null)
}

async function writeHeadWait(
  server: Engine2NativeServer,
  source: Engine2Source,
  status: number,
  flat: string[],
  contentLength: number | null,
  setUnblock: (fn: (() => void) | undefined) => void,
): Promise<boolean> {
  for (;;) {
    source.captureTrailers()
    const r = server.writeHead(source.requestId, status, flat, contentLength)
    if (r === 1) return true
    if (r === 0 || source.aborted) return false
    await new Promise<void>((resolve) => {
      setUnblock(resolve)
    })
    setUnblock(undefined)
    if (source.aborted) return false
  }
}

export async function pumpBuffer(
  server: Engine2NativeServer,
  source: Engine2Source,
  status: number,
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  bytes: Uint8Array,
  defaultType: string | undefined,
): Promise<void> {
  const len = bytes.byteLength
  if (len > MAX_CONTENT_LENGTH) {
    throw new RangeError(`Content-Length ${len} is larger than the engine can frame`)
  }
  const flat = validateFlatHeaders(status, headers, cookies, defaultType)
  let unblock: (() => void) | undefined
  source.onAbort = () => unblock?.()
  source.onWritable = () => unblock?.()
  if (
    !(await writeHeadWait(server, source, status, flat, len, (fn) => {
      unblock = fn
    }))
  ) {
    return
  }
  source.headWritten = true
  if (len === 0) {
    server.end(source.requestId, null)
    return
  }

  for (let offset = 0; offset < len && !source.aborted; offset += STREAM_CHUNK_BYTES) {
    const chunkLen = Math.min(STREAM_CHUNK_BYTES, len - offset)
    const buf = Buffer.from(bytes.buffer, bytes.byteOffset + offset, chunkLen)
    if (offset + chunkLen === len) {
      server.end(source.requestId, buf)
      return
    }
    if (!server.write(source.requestId, buf) && !source.aborted) {
      await new Promise<void>((resolve) => {
        unblock = resolve
      })
    }
  }
}

export async function pumpStream(
  server: Engine2NativeServer,
  source: Engine2Source,
  status: number,
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  stream: ReadableStream<Uint8Array>,
  defaultType?: string,
  bodyLength?: number,
): Promise<void> {
  const reader = stream.getReader()
  let unblock: (() => void) | undefined
  source.onAbort = () => {
    void reader.cancel().catch(() => {})
    unblock?.()
  }
  source.onWritable = () => unblock?.()

  const declared = bodyLength ?? declaredContentLength(headers)
  if (declared !== undefined && declared > MAX_CONTENT_LENGTH) {
    void reader.cancel().catch(() => {})
    throw new RangeError(`Content-Length ${declared} is larger than the engine can frame`)
  }

  const flat = validateFlatHeaders(status, headers, cookies, defaultType)
  if (
    !(await writeHeadWait(server, source, status, flat, declared ?? null, (fn) => {
      unblock = fn
    }))
  ) {
    void reader.cancel().catch(() => {})
    return
  }
  source.headWritten = true
  await drainReader(server, source, reader, declared, [], (fn) => {
    unblock = fn
  })
}

export async function writeResponseSmart(
  server: Engine2NativeServer,
  source: Engine2Source,
  status: number,
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  stream: ReadableStream<Uint8Array>,
  maxBufferedBytes: number,
): Promise<void> {
  const declared = declaredContentLength(headers)
  if (declared !== undefined && declared > MAX_CONTENT_LENGTH) {
    void stream.cancel().catch(() => {})
    throw new RangeError(`Content-Length ${declared} is larger than the engine can frame`)
  }
  const flat = validateFlatHeaders(status, headers, cookies, undefined)
  const reader = stream.getReader()
  let unblock: (() => void) | undefined
  source.onAbort = () => {
    void reader.cancel().catch(() => {})
    unblock?.()
  }
  source.onWritable = () => unblock?.()

  const first = await reader.read()
  if (source.aborted) return
  if (first.done) {
    assertBufferedLength(declared, 0)
    source.captureTrailers()
    server.respondBlock(source.requestId, status, flatToBlock(flat), EMPTY_BUF)
    return
  }
  if (
    declared !== undefined &&
    first.value.byteLength === declared &&
    declared <= maxBufferedBytes
  ) {
    const buf = Buffer.from(first.value.buffer, first.value.byteOffset, first.value.byteLength)
    void reader.cancel().catch(() => {})
    source.captureTrailers()
    server.respondBlock(source.requestId, status, flatToBlock(flat), buf)
    return
  }
  let pendingRead: Promise<{ done: boolean; value?: Uint8Array | undefined }> | undefined
  if (first.value.byteLength <= maxBufferedBytes) {
    const nextRead = reader.read()
    const race = await Promise.race([
      nextRead,
      new Promise<"pending">((resolve) => queueMicrotask(() => resolve("pending"))),
    ])
    if (source.aborted) {
      nextRead.catch(() => {})
      return
    }
    if (race !== "pending") {
      if (race.done) {
        assertBufferedLength(declared, first.value.byteLength)
        const buf = Buffer.from(first.value.buffer, first.value.byteOffset, first.value.byteLength)
        source.captureTrailers()
        server.respondBlock(source.requestId, status, flatToBlock(flat), buf)
        return
      }
      if (
        !(await writeHeadWait(server, source, status, flat, declared ?? null, (fn) => {
          unblock = fn
        }))
      ) {
        void reader.cancel().catch(() => {})
        return
      }
      source.headWritten = true
      const initials = race.value !== undefined ? [first.value, race.value] : [first.value]
      await drainReader(server, source, reader, declared, initials, (fn) => {
        unblock = fn
      })
      return
    }
    pendingRead = nextRead
  }
  if (
    !(await writeHeadWait(server, source, status, flat, declared ?? null, (fn) => {
      unblock = fn
    }))
  ) {
    void reader.cancel().catch(() => {})
    return
  }
  source.headWritten = true
  if (pendingRead !== undefined) {
    await drainReader(
      server,
      source,
      {
        read: () => {
          if (pendingRead !== undefined) {
            const p = pendingRead
            pendingRead = undefined
            return p
          }
          return reader.read()
        },
        cancel: () => reader.cancel(),
      },
      declared,
      [first.value],
      (fn) => {
        unblock = fn
      },
    )
    return
  }
  await drainReader(server, source, reader, declared, [first.value], (fn) => {
    unblock = fn
  })
}
