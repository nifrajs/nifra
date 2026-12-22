/** Shared output slab queue and prepared response template cache for batched engine replies. */
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import { JSON_CONTENT_TYPE, type RustBatchBuffers, type RustUvServer } from "./abi.ts"
import { BLOCK_TEMPLATES_MAX, headerBlock, isBodyless } from "./headers.ts"

export type ErrorReporter = ((error: unknown) => void) | undefined

export function defaultOutcomeContentType(
  outcome: NodeServeOutcome,
  isHead: boolean,
): string | undefined {
  return outcome.kind === "body" && outcome.headers === undefined && !isHead
    ? "text/plain; charset=utf-8"
    : undefined
}

export interface ResponseQueue {
  readonly tpl400: number
  readonly tpl413: number
  readonly tpl500: number
  readonly tpl501: number
  readonly jsonTemplate: (status: number) => number
  readonly textTemplate: (status: number) => number
  readonly blockTemplate: (status: number, block: string) => number | undefined
  readonly flush: () => void
  readonly flushSoon: () => void
  readonly queueSync: (reqId: number, templateId: number, body: string | Uint8Array) => boolean
  readonly queueBlock: (
    reqId: number,
    status: number,
    block: string,
    body: string | Uint8Array,
  ) => boolean
  readonly queueOutcome: (reqId: number, outcome: NodeServeOutcome, isHead: boolean) => boolean
}

export function createResponseQueue(
  uvServer: RustUvServer,
  bufs: RustBatchBuffers,
  bufferedResponseLimit: number,
  report: ErrorReporter,
): ResponseQueue {
  const jsonTemplates = new Map<number, number>()
  const textTemplates = new Map<number, number>()
  const blockTemplates = new Map<number, Map<string, number>>()
  let blockTemplateCount = 0

  let tpl200Json = -1
  let tpl200Text = -1

  const jsonTemplate = (status: number): number => {
    if (status === 200 && tpl200Json >= 0) return tpl200Json
    let id = jsonTemplates.get(status)
    if (id === undefined) {
      id = uvServer.prepareResponse(status, ["content-type", JSON_CONTENT_TYPE])
      jsonTemplates.set(status, id)
    }
    return id
  }

  // A reply that carries the same few header lines every time (a JSON content type on a text body,
  // a cache policy) is prepared once and queued by id, as a reply with no headers is, so the engine
  // does not re-read the same block per request. Bounded: a field that varies must not grow it.
  const blockTemplate = (status: number, block: string): number | undefined => {
    const known = blockTemplates.get(status)?.get(block)
    if (known !== undefined) return known
    if (blockTemplateCount >= BLOCK_TEMPLATES_MAX) return undefined
    const flat: string[] = []
    for (const line of block.split("\r\n")) {
      if (line === "") continue
      const colon = line.indexOf(": ")
      if (colon < 1) return undefined
      flat.push(line.slice(0, colon), line.slice(colon + 2))
    }
    const id = uvServer.prepareResponse(status, flat)
    let byBlock = blockTemplates.get(status)
    if (byBlock === undefined) {
      byBlock = new Map()
      blockTemplates.set(status, byBlock)
    }
    byBlock.set(block, id)
    blockTemplateCount += 1
    return id
  }

  const textTemplate = (status: number): number => {
    if (status === 200 && tpl200Text >= 0) return tpl200Text
    let id = textTemplates.get(status)
    if (id === undefined) {
      id = uvServer.prepareResponse(status, ["content-type", "text/plain; charset=utf-8"])
      textTemplates.set(status, id)
    }
    return id
  }

  // The shared out slab: a sync outcome fills it during `onBatch`, which flushes at its end; an outcome
  // that settles later (a body still being read) fills it from a microtask, flushed at the end of that
  // microtask checkpoint, so a POST costs one batched native call like a GET and not one call each.
  const outMeta = bufs.outMeta
  const outData = bufs.outData
  const outSlotU32s = bufs.outSlotU32s
  const maxOutBytes = outData.byteLength
  let outCount = 0
  let outOff = 0
  let flushScheduled = false

  const flush = (): void => {
    if (outCount === 0) return
    // A throw here would reach no handler and end the process. The slots are dropped either way.
    try {
      uvServer.flushResponses(outCount)
    } catch (error) {
      report?.(error)
    }
    outCount = 0
    outOff = 0
  }

  const queueSync = (reqId: number, templateId: number, body: string | Uint8Array): boolean => {
    const room = maxOutBytes - outOff
    // A conservative bound keeps the small string fast path to one UTF-8 pass.
    const fits = typeof body === "string" ? body.length * 3 <= room : body.byteLength <= room
    if ((outCount + 1) * outSlotU32s > outMeta.length || !fits) {
      const len = typeof body === "string" ? Buffer.byteLength(body) : body.byteLength
      if (len > room || (outCount + 1) * outSlotU32s > outMeta.length) flush()
      if (len > maxOutBytes) return false
    }
    const len = typeof body === "string" ? outData.write(body, outOff, "utf8") : body.byteLength
    if (typeof body !== "string") outData.set(body, outOff)
    const ob = outCount * outSlotU32s
    outMeta[ob] = reqId
    outMeta[ob + 1] = templateId
    outMeta[ob + 2] = outOff
    outMeta[ob + 3] = len
    outMeta[ob + 4] = 0
    outOff += len
    outCount += 1
    return true
  }

  /** `queueSync` for a response with its own header lines; `block` is never empty. */
  const queueBlock = (
    reqId: number,
    status: number,
    block: string,
    body: string | Uint8Array,
  ): boolean => {
    const bodyUnits = typeof body === "string" ? body.length * 3 : body.byteLength
    const bound = block.length + bodyUnits
    if ((outCount + 1) * outSlotU32s > outMeta.length || bound > maxOutBytes - outOff) {
      flush()
      if (bound > maxOutBytes) return false
    }
    // Field values are latin-1 on the wire; `headerBlock` has refused anything wider.
    const blockLen = outData.write(block, outOff, "latin1")
    const bodyAt = outOff + blockLen
    const len = typeof body === "string" ? outData.write(body, bodyAt, "utf8") : body.byteLength
    if (typeof body !== "string") outData.set(body, bodyAt)
    const ob = outCount * outSlotU32s
    outMeta[ob] = reqId
    outMeta[ob + 1] = status
    outMeta[ob + 2] = outOff
    outMeta[ob + 3] = len
    outMeta[ob + 4] = blockLen
    outOff = bodyAt + len
    outCount += 1
    return true
  }

  const flushSoon = (): void => {
    if (flushScheduled) return
    flushScheduled = true
    queueMicrotask(() => {
      flushScheduled = false
      flush()
    })
  }

  const outcomeBodyBytes = (body: string | Uint8Array | null | undefined): number => {
    if (body === null || body === undefined) return 0
    if (typeof body === "string") {
      return body.length * 3 <= bufferedResponseLimit ? body.length * 3 : Buffer.byteLength(body)
    }
    return body.byteLength
  }

  /** Queues a plain json or text outcome into the out slab; `false` when it needs the full writer. */
  const queueOutcome = (reqId: number, outcome: NodeServeOutcome, isHead: boolean): boolean => {
    if (isHead || outcome.kind === "response") return false
    const { status, headers } = outcome
    if (isBodyless(status)) return false
    const cookies = outcome.kind === "json" ? outcome.cookies : undefined
    const body = outcome.body ?? ""
    if (outcomeBodyBytes(body) > bufferedResponseLimit) return false
    if (headers === undefined && cookies === undefined) {
      const template = outcome.kind === "json" ? jsonTemplate(status) : textTemplate(status)
      return queueSync(reqId, template, body)
    }
    if (!Number.isInteger(status) || status < 100 || status > 999) return false
    const type = outcome.kind === "json" ? JSON_CONTENT_TYPE : undefined
    const block = headerBlock(headers, cookies, type)
    // An empty block would read as a templated slot.
    if (block === undefined || block === "") return false
    if (cookies === undefined) {
      const template = blockTemplate(status, block)
      if (template !== undefined) return queueSync(reqId, template, body)
    }
    return queueBlock(reqId, status, block, body)
  }

  tpl200Json = jsonTemplate(200)
  tpl200Text = textTemplate(200)
  const tpl400 = textTemplate(400)
  const tpl413 = jsonTemplate(413)
  const tpl500 = jsonTemplate(500)
  const tpl501 = jsonTemplate(501)

  return {
    tpl400,
    tpl413,
    tpl500,
    tpl501,
    jsonTemplate,
    textTemplate,
    blockTemplate,
    flush,
    flushSoon,
    queueSync,
    queueBlock,
    queueOutcome,
  }
}
