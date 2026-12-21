/**
 * WebSocket bridge (`NifraWs` / `resolveWebSocketUpgrade`) for `@nifrajs/node-engine2`.
 * Allocated strictly on demand when `app.resolveWebSocketUpgrade` is present.
 */
import { AsyncResource } from "node:async_hooks"
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import type {
  Engine2NativeServer,
  FetchHandler,
  HeaderRecord,
  PeerCertificateInfo,
  WsDeflateOptions,
} from "./abi.ts"
import { type Engine2Source, parseHeadersBlock } from "./source.ts"
import { validateFlatHeaders } from "./stream-writer.ts"
import { parseCertChain } from "./tls.ts"

const INSTALL_NATIVE_PUBLISH = Symbol.for("@nifrajs/core/install-native-publish")

export type NifraWsData = string | Uint8Array

export interface EngineSocket {
  readonly id: number
  headers(): Headers
  query(): URLSearchParams
  remoteAddress(): string | null
  getBufferedAmount(): number
  getPeerCertificate(detailed?: boolean): PeerCertificateInfo | null
}

export interface NifraWs {
  send(data: string | ArrayBufferView | ArrayBuffer): void
  close(code?: number, reason?: string): void
  readonly readyState: number
  subscribe(topic: string): void
  unsubscribe(topic: string): void
  getBufferedAmount?(): number
  cork?(callback: () => void): void
  data: unknown
  readonly raw: EngineSocket
}

export interface WsPubSub {
  subscribe(topic: string, ws: NifraWs): void
  unsubscribe(topic: string, ws: NifraWs): void
  unsubscribeAll(ws: NifraWs): void
  [INSTALL_NATIVE_PUBLISH]?: (
    fn: (
      topic: string,
      payload: string | ArrayBufferView | ArrayBuffer,
      exclude?: NifraWs,
    ) => number,
  ) => void
}

export interface NifraWsHandler {
  open?(ws: NifraWs): void | Promise<void>
  message?(ws: NifraWs, data: NifraWsData): void | Promise<void>
  close?(ws: NifraWs, code: number, reason: string): void | Promise<void>
  drain?(ws: NifraWs): void | Promise<void>
  error?(ws: NifraWs, error: unknown): void | Promise<void>
  /** Per-route `permessage-deflate` override; absent keeps the listener's setting. */
  readonly deflate?: boolean | WsDeflateOptions
}

export type WsUpgradeOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "reject"; readonly response: Response }
  | {
      readonly kind: "upgrade"
      readonly handler: NifraWsHandler
      readonly data: unknown
      readonly pubsub: WsPubSub
      readonly protocol?: string
      readonly headers?: HeaderRecord
      readonly maxPayloadBytes?: number
      sender?(
        handler: NifraWsHandler,
        send: (payload: string | ArrayBufferView | ArrayBuffer) => void,
        onError: (error: unknown) => void,
      ): (payload: string | ArrayBufferView | ArrayBuffer) => void
    }

interface ActiveWs {
  readonly ws: Engine2Ws
  readonly handler: NifraWsHandler
  readonly pubsub: WsPubSub
  readonly maxPayloadBytes: number | undefined
  readonly asyncScope: AsyncResource | undefined
  closed: boolean
}

// Mirrors assertCloseArgs in packages/core/src/server/websocket.ts: a close the protocol forbids throws before any state changes.
function assertWsCloseArgs(code: number | undefined, reason: string | undefined): void {
  if (code === undefined) {
    if (reason !== undefined && reason !== "") {
      throw new RangeError("ws.close(): a reason needs a code")
    }
    return
  }
  if (
    !Number.isInteger(code) ||
    !(
      (code >= 1000 && code <= 1003) ||
      (code >= 1007 && code <= 1014) ||
      (code >= 3000 && code <= 4999)
    )
  ) {
    throw new RangeError(
      `ws.close(): ${code} is not a code a server may send (1000-1003, 1007-1014, 3000-4999)`,
    )
  }
  if (reason !== undefined && Buffer.byteLength(reason) > 123) {
    throw new RangeError("ws.close(): the reason is over 123 UTF-8 bytes")
  }
}

function toPayloadBuffer(payload: string | ArrayBufferView | ArrayBuffer): {
  readonly isBinary: boolean
  readonly buf: Buffer
} {
  if (typeof payload === "string") {
    return { isBinary: false, buf: Buffer.from(payload, "utf8") }
  }
  if (payload instanceof ArrayBuffer) {
    return { isBinary: true, buf: Buffer.from(payload) }
  }
  return {
    isBinary: true,
    buf: Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength),
  }
}

class Engine2Ws implements NifraWs {
  readyState = 1
  sentClose: { readonly code: number; readonly reason: string } | undefined
  /** The peer's close was already buffered when `open` ran: it, not a later server close, is reported. */
  peerClosedFirst = false
  data: unknown
  readonly raw: EngineSocket
  readonly send: (data: string | ArrayBufferView | ArrayBuffer) => void
  readonly #server: Engine2NativeServer
  readonly #id: number
  readonly #pubsub: WsPubSub
  #corkDepth = 0

  constructor(
    server: Engine2NativeServer,
    id: number,
    data: unknown,
    pubsub: WsPubSub,
    handler: NifraWsHandler,
    sender:
      | ((
          handler: NifraWsHandler,
          send: (payload: string | ArrayBufferView | ArrayBuffer) => void,
          onError: (error: unknown) => void,
        ) => (payload: string | ArrayBufferView | ArrayBuffer) => void)
      | undefined,
    onError: (err: unknown) => void,
    rawHeadersBlock: string,
    search: string,
    initialClientIp: string | null,
  ) {
    this.#server = server
    this.#id = id
    this.data = data
    this.#pubsub = pubsub
    let cachedHeaders: Headers | undefined
    let cachedQuery: URLSearchParams | undefined
    this.raw = {
      id,
      headers: (): Headers => {
        cachedHeaders ??= parseHeadersBlock(rawHeadersBlock)
        return cachedHeaders
      },
      query: (): URLSearchParams => {
        cachedQuery ??= new URLSearchParams(search)
        return cachedQuery
      },
      remoteAddress: (): string | null =>
        this.#server.wsGetRemoteAddress?.(this.#id) ?? initialClientIp,
      getBufferedAmount: (): number => this.getBufferedAmount(),
      getPeerCertificate: (detailed = false): PeerCertificateInfo | null => {
        const chain = this.#server.wsGetPeerCertificates?.(this.#id)
        if (chain === null || chain === undefined || chain.length === 0) return null
        return parseCertChain(chain, detailed)
      },
    }
    const rawSend = (payload: string | ArrayBufferView | ArrayBuffer): void => {
      if (this.readyState !== 1) return
      if (typeof payload === "string" && this.#server.wsSendText !== undefined) {
        this.#server.wsSendText(this.#id, payload)
        return
      }
      const { isBinary, buf } = toPayloadBuffer(payload)
      this.#server.wsSend(this.#id, isBinary, buf)
    }
    this.send = sender ? sender(handler, rawSend, onError) : rawSend
  }

  get id(): number {
    return this.#id
  }

  close(code?: number, reason?: string): void {
    assertWsCloseArgs(code, reason)
    if (this.readyState >= 2) return
    this.readyState = 2
    const sent = { code: code ?? 1000, reason: reason ?? "" }
    if (!this.peerClosedFirst) this.sentClose = sent
    this.#server.wsClose(this.#id, sent.code, sent.reason)
  }

  subscribe(topic: string): void {
    this.#server.wsSubscribe(this.#id, topic)
    this.#pubsub.subscribe(topic, this)
  }

  unsubscribe(topic: string): void {
    this.#server.wsUnsubscribe(this.#id, topic)
    this.#pubsub.unsubscribe(topic, this)
  }

  getBufferedAmount(): number {
    if (this.readyState >= 2) return 0
    return this.#server.wsGetBufferedAmount(this.#id)
  }

  cork(callback: () => void): void {
    if (this.readyState !== 1) {
      callback()
      return
    }
    if (this.#corkDepth === 0) {
      this.#server.wsCorkBegin(this.#id)
    }
    this.#corkDepth++
    try {
      callback()
    } finally {
      this.#corkDepth--
      if (this.#corkDepth === 0) {
        this.#server.wsCorkEnd(this.#id)
      }
    }
  }
}

type EarlyWsEvent =
  | {
      readonly kind: "message"
      readonly wsId: number
      readonly isBinary: boolean
      readonly payload: Buffer
    }
  | {
      readonly kind: "close"
      readonly wsId: number
      readonly code: number
      readonly reason: string
    }
  | { readonly kind: "drain"; readonly wsId: number }

export class WsRegistry {
  readonly #server: Engine2NativeServer
  readonly #app: FetchHandler
  readonly #sockets = new Map<number, ActiveWs>()
  #acceptingEvents: EarlyWsEvent[] | undefined
  #closing = false
  readonly #installedPubSubs = new WeakSet<WsPubSub>()
  readonly #report: ((err: unknown) => void) | undefined

  constructor(
    server: Engine2NativeServer,
    app: FetchHandler,
    report: ((err: unknown) => void) | undefined,
  ) {
    this.#server = server
    this.#app = app
    this.#report = report
    server.setWsCallbacks(
      (wsId, isBinary, payload) => this.#onMessage(wsId, isBinary, payload),
      (wsId, code, reason) => this.#onClose(wsId, code, reason),
      (wsId) => this.#onDrain(wsId),
    )
  }

  get activeCount(): number {
    return this.#sockets.size
  }

  #ensureNativePublish(pubsub: WsPubSub): void {
    if (this.#installedPubSubs.has(pubsub)) return
    this.#installedPubSubs.add(pubsub)
    const installer = pubsub[INSTALL_NATIVE_PUBLISH]
    if (typeof installer === "function") {
      installer.call(pubsub, (topic, payload, exclude) => {
        const excludeId = exclude instanceof Engine2Ws ? exclude.id : null
        if (typeof payload === "string" && this.#server.wsPublishText !== undefined) {
          return this.#server.wsPublishText(topic, payload, excludeId)
        }
        const { isBinary, buf } = toPayloadBuffer(payload)
        return this.#server.wsPublish(topic, isBinary, buf, excludeId)
      })
    }
  }

  tryUpgrade(
    source: Engine2Source,
    _isHead: boolean,
    onPass: () => void,
    onReject: (response: Response) => void,
    onFail: (error: unknown) => void,
    inflight: Map<number, Engine2Source>,
  ): void {
    const resolver = this.#app.resolveWebSocketUpgrade
    if (resolver === undefined) {
      onPass()
      return
    }
    const handleOutcome = (outcome: WsUpgradeOutcome): void => {
      if (source.aborted || source.settled) return
      if (outcome.kind === "pass") {
        onPass()
        return
      }
      if (outcome.kind === "reject") {
        onReject(outcome.response)
        return
      }
      if (this.#closing) {
        onReject(new Response("Service Unavailable", { status: 503 }))
        return
      }
      const rawHeadersBlock = this.#server.getHeaders(source.requestId)
      const search = source.search
      const initialIp = source.clientIp ?? null
      const flatHeaders =
        outcome.headers !== undefined
          ? validateFlatHeaders(source.isH2 ? 200 : 101, outcome.headers, undefined, undefined)
          : null
      const earlyEvents: EarlyWsEvent[] = []
      const prevAccepting = this.#acceptingEvents
      this.#acceptingEvents = earlyEvents
      let wsId: number | null
      try {
        wsId = this.#server.wsUpgrade(
          source.requestId,
          outcome.protocol ?? null,
          flatHeaders,
          deflateOverride(outcome.handler.deflate),
        )
      } finally {
        this.#acceptingEvents = prevAccepting
      }
      if (wsId === null) {
        onReject(new Response("Bad WebSocket Upgrade", { status: 400 }))
        return
      }
      source.settled = true
      source.responseStatus = source.isH2 ? 200 : 101
      inflight.delete(source.requestId)
      // A base the handlers never enter: each event runs in its own child of it, so what one
      // handler stores with `enterWith` is gone before the next event.
      const scope = source.asyncScope?.runInAsyncScope(() => new AsyncResource(WS_SCOPE_NAME))
      source.release()
      let ws: Engine2Ws
      let entry: ActiveWs
      try {
        this.#ensureNativePublish(outcome.pubsub)

        const reportWsError = (err: unknown): void => {
          const active = this.#sockets.get(wsId)
          if (active?.handler.error) {
            this.#invoke(
              active,
              () => active.handler.error?.(active.ws, err),
              (failure) => this.#report?.(failure),
            )
          } else {
            this.#report?.(err)
          }
        }
        ws = new Engine2Ws(
          this.#server,
          wsId,
          outcome.data,
          outcome.pubsub,
          outcome.handler,
          outcome.sender,
          reportWsError,
          rawHeadersBlock,
          search,
          initialIp,
        )
        entry = {
          ws,
          handler: outcome.handler,
          pubsub: outcome.pubsub,
          maxPayloadBytes: outcome.maxPayloadBytes,
          asyncScope: scope,
          closed: false,
        }
        this.#sockets.set(wsId, entry)
      } catch (err) {
        this.#sockets.delete(wsId)
        this.#server.wsClose(wsId, 1011, "WebSocket setup failed")
        onFail(err)
        return
      }
      if (outcome.handler.open) {
        ws.peerClosedFirst = earlyEvents.some((ev) => ev.kind === "close" && ev.wsId === wsId)
        this.#invoke(entry, () => outcome.handler.open?.(ws))
      }
      for (const ev of earlyEvents) {
        if (ev.wsId !== wsId) continue
        if (ev.kind === "message") this.#onMessage(ev.wsId, ev.isBinary, ev.payload)
        else if (ev.kind === "drain") this.#onDrain(ev.wsId)
        else this.#onClose(ev.wsId, ev.code, ev.reason)
      }
    }

    try {
      const clientIp = source.clientIp
      const result = resolver.call(
        this.#app,
        source.isH2 && source.method === "CONNECT" ? h2WebSocketRequest(source) : source.request,
        clientIp !== undefined ? { clientIp } : undefined,
      )
      if (result instanceof Promise) {
        inflight.set(source.requestId, source)
        result.then((outcome) => {
          try {
            handleOutcome(outcome)
          } catch (err) {
            onFail(err)
          }
        }, onFail)
      } else {
        handleOutcome(result)
      }
    } catch (err) {
      onFail(err)
    }
  }

  closeAll(): void {
    this.#closing = true
    const entries = [...this.#sockets.entries()]
    this.#sockets.clear()
    for (const [id, entry] of entries) {
      entry.ws.readyState = 3
      // A close the application already sent keeps its code and reason through shutdown.
      const sent = entry.ws.sentClose
      const code = sent?.code ?? 1001
      const reason = sent?.reason ?? "Server shutting down"
      if (!entry.closed) {
        entry.closed = true
        this.#dropTopics(entry)
        const fn = entry.handler.close
        if (fn !== undefined) {
          this.#invoke(entry, () => fn.call(entry.handler, entry.ws, code, reason))
        }
      }
      try {
        this.#server.wsClose(id, code, reason)
      } catch (err) {
        this.#report?.(err)
      }
    }
  }

  #onMessage(wsId: number, isBinary: boolean, payload: Buffer): void {
    if (this.#acceptingEvents !== undefined && !this.#sockets.has(wsId)) {
      this.#acceptingEvents.push({ kind: "message", wsId, isBinary, payload: Buffer.from(payload) })
      return
    }
    const entry = this.#sockets.get(wsId)
    if (entry === undefined || entry.closed || entry.ws.readyState !== 1) return
    if (entry.maxPayloadBytes !== undefined && payload.byteLength > entry.maxPayloadBytes) {
      entry.ws.close(1009, "Message too big")
      return
    }
    const fn = entry.handler.message
    if (fn === undefined) return
    const data: NifraWsData = isBinary
      ? new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
      : payload.toString("utf8")
    this.#invoke(entry, () => fn.call(entry.handler, entry.ws, data))
  }

  #onDrain(wsId: number): void {
    if (this.#acceptingEvents !== undefined && !this.#sockets.has(wsId)) {
      this.#acceptingEvents.push({ kind: "drain", wsId })
      return
    }
    const entry = this.#sockets.get(wsId)
    if (entry === undefined || entry.closed) return
    const fn = entry.handler.drain
    if (fn !== undefined) {
      this.#invoke(entry, () => fn.call(entry.handler, entry.ws))
    }
  }

  #onClose(wsId: number, code: number, reason: string): void {
    if (this.#acceptingEvents !== undefined && !this.#sockets.has(wsId)) {
      this.#acceptingEvents.push({ kind: "close", wsId, code, reason })
      return
    }
    const entry = this.#sockets.get(wsId)
    if (entry === undefined || entry.closed) return
    entry.closed = true
    entry.ws.readyState = 3
    this.#sockets.delete(wsId)
    this.#dropTopics(entry)
    const fn = entry.handler.close
    if (fn !== undefined) {
      const sent = entry.ws.sentClose
      const finalCode = sent?.code ?? code
      const finalReason = sent?.reason ?? reason
      this.#invoke(entry, () => fn.call(entry.handler, entry.ws, finalCode, finalReason))
    }
  }

  #dropTopics(entry: ActiveWs): void {
    try {
      entry.pubsub.unsubscribeAll(entry.ws)
    } catch (err) {
      this.#callErrorHook(entry, err)
    }
  }

  #callErrorHook(entry: ActiveWs, err: unknown): void {
    if (!entry.handler.error) {
      this.#report?.(err)
      return
    }
    try {
      const res = entry.handler.error(entry.ws, err)
      if (res instanceof Promise) {
        res.catch((e: unknown) => this.#report?.(e))
      }
    } catch (e) {
      this.#report?.(e)
    }
  }

  /** Run a handler in its own event scope; its failure goes to `onFailure`, the error hook by default. */
  #invoke(
    entry: ActiveWs,
    fn: () => void | Promise<void>,
    onFailure: (err: unknown) => void = (err) => this.#callErrorHook(entry, err),
  ): void {
    const run = (): void => {
      try {
        const res = fn()
        if (res instanceof Promise) {
          res.catch(onFailure)
        }
      } catch (err) {
        onFailure(err)
      }
    }
    if (entry.asyncScope !== undefined) {
      entry.asyncScope.runInAsyncScope(runInChildScope, undefined, run)
    } else {
      run()
    }
  }
}

const WS_SCOPE_NAME = "nifra.node-engine2.ws"

/** Runs `fn` in a fresh resource created inside the current scope, which inherits its store. */
function runInChildScope(fn: () => void): void {
  new AsyncResource(WS_SCOPE_NAME).runInAsyncScope(fn)
}

/** The per-route `deflate` setting as the native upgrade takes it; `undefined` keeps the listener's. */
function deflateOverride(
  deflate: boolean | WsDeflateOptions | undefined,
): WsDeflateOptions | undefined {
  if (deflate === undefined) return undefined
  return typeof deflate === "boolean" ? { enabled: deflate } : deflate
}

/** RFC 8441 carries the handshake as `CONNECT` with `:protocol`; the core resolver reads a `GET` with `Upgrade`. */
function h2WebSocketRequest(source: Engine2Source): Request {
  const headers = new Headers(source.headers)
  headers.set("upgrade", "websocket")
  headers.set("connection", "Upgrade")
  // The handshake request follows the stream: a client reset aborts a pending resolver.
  return new Request(source.url, { method: "GET", headers, signal: source.abortSignal() })
}

export type WsOutcomeSettler = (
  source: Engine2Source,
  outcome: NodeServeOutcome,
  isHead: boolean,
) => void
