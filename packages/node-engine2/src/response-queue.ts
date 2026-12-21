/**
 * Shared outbound response slab queue (`outMeta`/`outData`) + template cache +
 * complex outcome writer (HEAD, bodyless, large bodies, streaming Web `Response`).
 */
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import {
  type Engine2NativeServer,
  type HeaderRecord,
  INTERNAL_ERROR_BUF,
  JSON_CONTENT_TYPE,
  type SharedBuffers,
  TEXT_CONTENT_TYPE,
} from "./abi.ts"
import type { Engine2Source } from "./source.ts"
import { pumpBuffer, writeResponseSmart } from "./stream-writer.ts"

const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const BAD_VALUE = /[^\t\x20-\x7e\x80-\xff]/
const BLOCK_TEMPLATES_MAX = 64
const EMPTY_BUF = Buffer.alloc(0)

const isBodyless = (status: number): boolean => status === 204 || status === 205 || status === 304

function isOwnedHeader(name: string): boolean {
  const lower = name.toLowerCase()
  return lower === "date" || lower === "content-length" || lower === "transfer-encoding"
}

function buildHeaderBlock(
  headers: HeaderRecord | undefined,
  cookies: readonly string[] | undefined,
  defaultType: string | undefined,
): string | undefined {
  let block = ""
  let typed = false
  if (headers !== undefined) {
    for (const name in headers) {
      if (!Object.hasOwn(headers, name)) continue
      if (!TOKEN.test(name)) return undefined
      const skip = isOwnedHeader(name)
      if (!skip && !typed && name.length === 12 && name.toLowerCase() === "content-type") {
        typed = true
      }
      const value = headers[name]
      if (typeof value === "string") {
        if (BAD_VALUE.test(value)) return undefined
        if (!skip) block += `${name}: ${value}\r\n`
      } else if (value !== undefined) {
        for (const each of value) {
          if (BAD_VALUE.test(each)) return undefined
          if (!skip) block += `${name}: ${each}\r\n`
        }
      }
    }
  }
  if (!typed && defaultType !== undefined) block += `content-type: ${defaultType}\r\n`
  if (cookies !== undefined) {
    for (const cookie of cookies) {
      if (BAD_VALUE.test(cookie)) return undefined
      block += `set-cookie: ${cookie}\r\n`
    }
  }
  return block
}

export class ResponseQueue {
  readonly tpl200Json: number
  readonly tpl200Text: number
  readonly tpl400: number
  readonly tpl413: number
  readonly tpl500: number

  private readonly server: Engine2NativeServer
  private readonly outMeta: Uint32Array
  private readonly outData: Buffer
  private readonly outSlotU32s: number
  private readonly maxOutSlots: number
  private readonly maxOutBytes: number
  private readonly report: ((err: unknown) => void) | undefined
  private readonly jsonTemplates = new Map<number, number>()
  private readonly textTemplates = new Map<number, number>()
  private readonly blockTemplates = new Map<number, Map<string, number>>()
  private blockTemplateCount = 0
  private outCount = 0
  private outOff = 0
  private flushScheduled = false

  private readonly runScheduledFlush = (): void => {
    this.flushScheduled = false
    this.flush()
  }

  constructor(
    server: Engine2NativeServer,
    bufs: SharedBuffers,
    report: ((err: unknown) => void) | undefined,
  ) {
    this.server = server
    this.outMeta = bufs.outMeta
    this.outData = bufs.outData
    this.outSlotU32s = bufs.outSlotU32s
    this.maxOutSlots = Math.floor(bufs.outMeta.length / bufs.outSlotU32s)
    this.maxOutBytes = bufs.outData.byteLength
    this.report = report

    this.tpl200Json = this.jsonTemplate(200)
    this.tpl200Text = this.textTemplate(200)
    this.tpl400 = this.textTemplate(400)
    this.tpl413 = this.jsonTemplate(413)
    this.tpl500 = this.jsonTemplate(500)
  }

  jsonTemplate(status: number): number {
    if (status === 200 && this.tpl200Json !== undefined) return this.tpl200Json
    let id = this.jsonTemplates.get(status)
    if (id === undefined) {
      id = this.server.registerTemplate(status, ["content-type", JSON_CONTENT_TYPE])
      this.jsonTemplates.set(status, id)
    }
    return id
  }

  textTemplate(status: number): number {
    if (status === 200 && this.tpl200Text !== undefined) return this.tpl200Text
    let id = this.textTemplates.get(status)
    if (id === undefined) {
      id = this.server.registerTemplate(status, ["content-type", TEXT_CONTENT_TYPE])
      this.textTemplates.set(status, id)
    }
    return id
  }

  private blockTemplate(status: number, block: string): number | undefined {
    const known = this.blockTemplates.get(status)?.get(block)
    if (known !== undefined) return known
    if (this.blockTemplateCount >= BLOCK_TEMPLATES_MAX) return undefined
    const flat: string[] = []
    for (const line of block.split("\r\n")) {
      if (line === "") continue
      const colon = line.indexOf(": ")
      if (colon < 1) return undefined
      flat.push(line.slice(0, colon), line.slice(colon + 2))
    }
    const id = this.server.registerTemplate(status, flat)
    let byBlock = this.blockTemplates.get(status)
    if (byBlock === undefined) {
      byBlock = new Map()
      this.blockTemplates.set(status, byBlock)
    }
    byBlock.set(block, id)
    this.blockTemplateCount += 1
    return id
  }

  flush(): void {
    if (this.outCount === 0) return
    try {
      this.server.flushResponses(this.outCount)
    } catch (error) {
      this.report?.(error)
    }
    this.outCount = 0
    this.outOff = 0
  }

  flushSoon(): void {
    if (this.flushScheduled) return
    this.flushScheduled = true
    queueMicrotask(this.runScheduledFlush)
  }

  queueSync(reqId: number, templateId: number, body: string | Uint8Array): boolean {
    let len: number
    if (typeof body === "string") {
      const room = this.maxOutBytes - this.outOff
      if (this.outCount >= this.maxOutSlots || body.length * 3 > room) {
        const exact = Buffer.byteLength(body)
        if (exact > this.maxOutBytes) return false
        if (this.outCount >= this.maxOutSlots || exact > room) this.flush()
      }
      len = this.outData.write(body, this.outOff, "utf8")
    } else {
      len = body.byteLength
      if (len > this.maxOutBytes) return false
      if (this.outCount >= this.maxOutSlots || len > this.maxOutBytes - this.outOff) {
        this.flush()
      }
      this.outData.set(body, this.outOff)
    }
    const ob = this.outCount * this.outSlotU32s
    const meta = this.outMeta
    meta[ob] = reqId
    meta[ob + 1] = templateId
    meta[ob + 2] = this.outOff
    meta[ob + 3] = len
    meta[ob + 4] = 0
    this.outOff += len
    this.outCount += 1
    return true
  }

  private queueBlock(
    reqId: number,
    status: number,
    block: string,
    body: string | Uint8Array,
  ): boolean {
    const bodyUnits = typeof body === "string" ? body.length * 3 : body.byteLength
    const bound = block.length + bodyUnits
    if (this.outCount >= this.maxOutSlots || bound > this.maxOutBytes - this.outOff) {
      this.flush()
      if (bound > this.maxOutBytes) return false
    }
    const blockLen = this.outData.write(block, this.outOff, "latin1")
    const bodyAt = this.outOff + blockLen
    const len =
      typeof body === "string" ? this.outData.write(body, bodyAt, "utf8") : body.byteLength
    if (typeof body !== "string") this.outData.set(body, bodyAt)
    const ob = this.outCount * this.outSlotU32s
    const meta = this.outMeta
    meta[ob] = reqId
    meta[ob + 1] = status
    meta[ob + 2] = this.outOff
    meta[ob + 3] = len
    meta[ob + 4] = blockLen
    this.outOff = bodyAt + len
    this.outCount += 1
    return true
  }

  queueOutcome(reqId: number, outcome: NodeServeOutcome, isHead: boolean): boolean {
    if (isHead || outcome.kind === "response") return false
    const { status, headers } = outcome
    if (isBodyless(status)) return false
    const cookies = outcome.kind === "json" ? outcome.cookies : undefined
    const body = outcome.body ?? ""
    if (headers === undefined && cookies === undefined) {
      const tpl =
        outcome.kind === "json"
          ? status === 200
            ? this.tpl200Json
            : this.jsonTemplate(status)
          : status === 200
            ? this.tpl200Text
            : this.textTemplate(status)
      return this.queueSync(reqId, tpl, body)
    }
    if (!Number.isInteger(status) || status < 100 || status > 999) return false
    const type = outcome.kind === "json" ? JSON_CONTENT_TYPE : undefined
    const block = buildHeaderBlock(headers, cookies, type)
    if (block === undefined || block === "") return false
    if (cookies === undefined) {
      const tpl = this.blockTemplate(status, block)
      if (tpl !== undefined) return this.queueSync(reqId, tpl, body)
    }
    return this.queueBlock(reqId, status, block, body)
  }

  respondInternalError(reqId: number): void {
    this.server.respondPrepared(reqId, this.tpl500, INTERNAL_ERROR_BUF)
  }

  writeComplexOutcome(
    source: Engine2Source,
    outcome: NodeServeOutcome,
    isHead: boolean,
    onDone: (source: Engine2Source) => void,
    onError: (source: Engine2Source, err: unknown) => void,
  ): void {
    if (source.aborted || source.settled) {
      // The client is gone, but a producer behind the body may hold an upstream connection or a
      // timer that only `cancel()` releases.
      if (outcome.kind === "response") void outcome.response.body?.cancel().catch(() => undefined)
      return
    }
    try {
      if (outcome.kind === "json" || outcome.kind === "body") {
        const { status, headers, body } = outcome
        const cookies = outcome.kind === "json" ? outcome.cookies : undefined
        const defaultType =
          outcome.kind === "json"
            ? JSON_CONTENT_TYPE
            : headers === undefined
              ? TEXT_CONTENT_TYPE
              : undefined
        source.responseStatus = status
        const bodyless = isBodyless(status) || isHead
        const buf =
          bodyless || body === null || body === undefined
            ? EMPTY_BUF
            : typeof body === "string"
              ? Buffer.from(body)
              : Buffer.from(body.buffer, body.byteOffset, body.byteLength)
        if (!bodyless && buf.byteLength > this.maxOutBytes) {
          pumpBuffer(this.server, source, status, headers, cookies, buf, defaultType).then(
            () => onDone(source),
            (err: unknown) => onError(source, err),
          )
          return
        }
        // A HEAD response keeps the representation's type; only its body bytes are dropped.
        let block = buildHeaderBlock(
          headers,
          cookies,
          isBodyless(status) || body === null ? undefined : defaultType,
        )
        if (block === undefined) {
          throw new TypeError("Invalid response header")
        }
        if (isHead && !isBodyless(status)) {
          const knownLen =
            body === null || body === undefined
              ? undefined
              : typeof body === "string"
                ? Buffer.byteLength(body)
                : body.byteLength
          if (knownLen !== undefined) block += `content-length: ${knownLen}\r\n`
        }
        source.captureTrailers()
        this.server.respondBlock(source.requestId, status, block, buf)
        onDone(source)
        return
      }

      const response = outcome.response
      const status = response.status
      source.responseStatus = status
      const headers: Record<string, string> = {}
      response.headers.forEach((value, name) => {
        if (name !== "set-cookie") headers[name] = value
      })
      const cookies = response.headers.getSetCookie()
      if (response.body === null || isBodyless(status) || isHead) {
        if (isHead) void response.body?.cancel().catch(() => undefined)
        let block = buildHeaderBlock(headers, cookies, undefined)
        if (block === undefined) throw new TypeError("Invalid response header")
        const hasKnownCl = headers["content-length"] !== undefined
        if (isHead && !isBodyless(status) && hasKnownCl) {
          block += `content-length: ${headers["content-length"]}\r\n`
        }
        const wireStatus =
          isHead && !isBodyless(status) && !hasKnownCl && response.body !== null
            ? status | 0x8000
            : status
        source.captureTrailers()
        this.server.respondBlock(source.requestId, wireStatus, block, EMPTY_BUF)
        onDone(source)
        return
      }
      writeResponseSmart(
        this.server,
        source,
        status,
        headers,
        cookies,
        response.body,
        this.maxOutBytes,
      ).then(
        () => onDone(source),
        (err: unknown) => onError(source, err),
      )
    } catch (err) {
      onError(source, err)
    }
  }
}
