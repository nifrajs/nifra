/** WebSocket upgrade handling, lifecycle management, and event scope isolation. */
import { AsyncResource } from "node:async_hooks"
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import {
  JSON_CONTENT_TYPE,
  type RustUvServer,
  type RustWsDeflateOptions,
  WS_CLOSED,
  WS_CLOSING,
  WS_OPEN,
} from "./abi.ts"
import { assertCloseArgs, exceedsPayloadCap } from "./generated/ws-close.ts"
import type { NifraWs, NifraWsData, WsUpgradeOutcome } from "./generated/ws-types.ts"
import type { EngineSocket, FetchHandler, ServeOptions } from "./options.ts"
import { toRustWsDeflate } from "./options-helpers.ts"
import type { RustBatchSource } from "./source.ts"
import { buildPeerCertificate } from "./tls.ts"

export type WsUpgrade = Extract<WsUpgradeOutcome, { readonly kind: "upgrade" }>

export interface RustWsEntry {
  readonly nifra: NifraWs
  readonly upgrade: WsUpgrade
  state: number
  sentClose: readonly [number, string] | undefined
  readonly safe: (call: () => void | Promise<void>) => void
  readonly reportError: (error: unknown) => void
  readonly closeSocket: (code?: number, reason?: string) => void
}

export interface WsManagerDeps {
  readonly app: FetchHandler
  readonly uvServer: RustUvServer
  readonly resolveWs: FetchHandler["resolveWebSocketUpgrade"]
  readonly onConnect: ServeOptions["onConnect"]
  readonly serveScope: AsyncResource
  readonly isClosed: () => boolean
  readonly isNativePubsub: () => boolean
  readonly finish: (source: RustBatchSource) => void
  readonly fail: (source: RustBatchSource, error: unknown) => void
  readonly writeComplexOutcome: (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
    defaultBodyType?: string,
  ) => void
  readonly dispatchConnect: (
    source: RustBatchSource,
    handler: NonNullable<ServeOptions["onConnect"]>,
  ) => void
  readonly dispatchHttp: (source: RustBatchSource, isHead?: boolean) => void
}

export interface WsManager {
  readonly wsSockets: Map<number, RustWsEntry>
  readonly upgradeSocket: (source: RustBatchSource) => void
  readonly runInWsEventScope: (fn: () => void) => void
  readonly openWs: (id: number, upgrade: WsUpgrade) => void
  readonly finishSocket: (socketId: number, code: number, peerReason: string) => void
  readonly onOpen: (socketId: number) => void
  readonly onMessage: (socketId: number, data: string | ArrayBuffer) => void
  readonly onClose: (socketId: number, code: number, peerReason: string) => void
  readonly onDrain: (socketId: number) => void
}

export function createWsManager(deps: WsManagerDeps): WsManager {
  const {
    app,
    uvServer,
    resolveWs,
    onConnect,
    serveScope,
    isClosed,
    isNativePubsub,
    finish,
    fail,
    writeComplexOutcome,
    dispatchConnect,
    dispatchHttp,
  } = deps

  const wsSockets = new Map<number, RustWsEntry>()
  let openingWs: WsUpgrade | undefined

  const upgradeSocket = (source: RustBatchSource): void => {
    if (isClosed()) {
      uvServer.respond(
        source.requestId,
        503,
        ["content-type", JSON_CONTENT_TYPE],
        Buffer.from('{"ok":false,"error":"shutting_down"}'),
      )
      source.headWritten = true
      finish(source)
      return
    }
    const settle = (outcome: WsUpgradeOutcome): void => {
      if (source.aborted || source.settled) {
        if (outcome.kind === "reject") void outcome.response.body?.cancel().catch(() => undefined)
        return
      }
      try {
        if (outcome.kind === "pass") {
          if (source.method === "CONNECT" && onConnect !== undefined) {
            dispatchConnect(source, onConnect)
          } else {
            dispatchHttp(source)
          }
        } else if (outcome.kind === "reject") {
          writeComplexOutcome(source, { kind: "response", response: outcome.response }, false)
        } else if (isClosed()) {
          // The resolver settled after shutdown swept the sockets: this one would miss the sweep.
          uvServer.respond(
            source.requestId,
            503,
            ["content-type", JSON_CONTENT_TYPE],
            Buffer.from('{"ok":false,"error":"shutting_down"}'),
          )
          source.headWritten = true
          finish(source)
        } else {
          openingWs = outcome
          let socketId: number
          try {
            const deflateOverride: RustWsDeflateOptions | null =
              outcome.handler.deflate === undefined
                ? null
                : outcome.handler.deflate === false
                  ? { enabled: false }
                  : (toRustWsDeflate(outcome.handler.deflate) ?? null)
            socketId = uvServer.upgradeToWebSocket(source.requestId, deflateOverride)
          } finally {
            openingWs = undefined
          }
          if (socketId < 0) {
            uvServer.respond(
              source.requestId,
              400,
              ["content-type", JSON_CONTENT_TYPE],
              Buffer.from('{"ok":false,"error":"bad_request"}'),
            )
            source.headWritten = true
          }
          finish(source)
        }
      } catch (err) {
        fail(source, err)
      }
    }
    try {
      if (resolveWs === undefined) throw new TypeError("no WebSocket upgrade seam")
      const wsRequest = source.isH2
        ? new Request(source.url, {
            headers: (() => {
              const h = new Headers(source.headers)
              h.set("upgrade", "websocket")
              return h
            })(),
            signal: source.abortSignal(),
          })
        : source.request
      const outcome = resolveWs.call(app, wsRequest, source)
      if (outcome instanceof Promise) {
        outcome.then(settle, (err: unknown) => {
          if (!source.aborted && !source.settled) fail(source, err)
        })
      } else {
        settle(outcome)
      }
    } catch (err) {
      fail(source, err)
    }
  }

  // Native code calls these with no store of its own, and one socket's events share a native
  // resource: each starts from the `serve()` store in a resource nothing else runs in.
  const runInWsEventScope = (fn: () => void): void => {
    serveScope.runInAsyncScope(() => {
      new AsyncResource("nifra.node-engine.ws-event").runInAsyncScope(fn)
    })
  }

  const openWs = (id: number, upgrade: WsUpgrade): void => {
    const { handler, data, pubsub } = upgrade
    const rawSend = (payload: string | ArrayBufferView | ArrayBuffer): void => {
      if (entry.state !== WS_OPEN) return
      if (typeof payload === "string") {
        uvServer.wsSendText(id, payload)
      } else if (payload instanceof ArrayBuffer) {
        uvServer.wsSend(id, Buffer.from(payload), true)
      } else {
        uvServer.wsSend(
          id,
          Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength),
          true,
        )
      }
    }
    const closeSocket = (code = 1000, reason?: string): void => {
      if (entry.state !== WS_OPEN) return
      entry.state = WS_CLOSING
      entry.sentClose = [code, reason ?? ""]
      uvServer.wsClose(id, code, reason ?? "")
    }
    // `error` is an event of its own: nothing the failed handler entered reaches it.
    const reportError = (error: unknown): void => {
      if (handler.error === undefined) return
      runInWsEventScope(() => {
        try {
          const settled = handler.error?.(nifra, error)
          if (settled instanceof Promise) settled.catch(() => {})
        } catch {
          // ignore error handler failures
        }
      })
    }
    const safe = (call: () => void | Promise<void>): void => {
      try {
        const settled = call()
        if (settled instanceof Promise) settled.catch(reportError)
      } catch (error) {
        reportError(error)
      }
    }
    const handle: EngineSocket = {
      id,
      headers: () => {
        const flat = uvServer.wsGetHeaders(id)
        const h = new Headers()
        for (let i = 0; i < flat.length; i += 2) h.append(flat[i] ?? "", flat[i + 1] ?? "")
        return h
      },
      query: () => uvServer.wsGetQuery(id),
      remoteAddress: () => uvServer.wsGetRemoteAddress(id) ?? undefined,
      getBufferedAmount: () => (entry.state === WS_OPEN ? uvServer.wsGetBufferedAmount(id) : 0),
      getPeerCertificate: (detailed = false) =>
        buildPeerCertificate(uvServer.wsGetPeerCertificates(id), detailed),
    }
    const nifra: NifraWs = {
      send: upgrade.sender === undefined ? rawSend : upgrade.sender(handler, rawSend, reportError),
      close: (code, reason) => {
        assertCloseArgs(code, reason)
        closeSocket(code, reason)
      },
      get readyState() {
        return entry.state
      },
      subscribe: (topic) => {
        if (isNativePubsub()) {
          if (entry.state === WS_OPEN) uvServer.wsSubscribe(id, topic)
        } else {
          pubsub.subscribe(topic, nifra)
        }
      },
      unsubscribe: (topic) => {
        if (isNativePubsub()) uvServer.wsUnsubscribe(id, topic)
        else pubsub.unsubscribe(topic, nifra)
      },
      getBufferedAmount: () => handle.getBufferedAmount(),
      cork: (callback) => {
        if (entry.state !== WS_OPEN || !uvServer.wsCorkBegin(id)) {
          callback()
          return
        }
        try {
          callback()
        } finally {
          uvServer.wsCorkEnd(id)
        }
      },
      data,
      raw: handle,
    }
    const entry: RustWsEntry = {
      nifra,
      upgrade,
      state: WS_OPEN,
      sentClose: undefined,
      safe,
      reportError,
      closeSocket,
    }
    wsSockets.set(id, entry)
    runInWsEventScope(() => safe(() => handler.open?.(nifra)))
  }

  const finishSocket = (socketId: number, code: number, peerReason: string): void => {
    const entry = wsSockets.get(socketId)
    if (entry === undefined) return
    wsSockets.delete(socketId)
    entry.state = WS_CLOSED
    const { handler, pubsub } = entry.upgrade
    if (!isNativePubsub()) {
      try {
        pubsub.unsubscribeAll(entry.nifra)
      } catch (error) {
        entry.reportError(error)
      }
    }
    const [finalCode, finalReason] = entry.sentClose ?? [
      code,
      peerReason || (code === 1009 ? "message too large" : ""),
    ]
    entry.safe(() => handler.close?.(entry.nifra, finalCode, finalReason))
  }

  const onOpen = (socketId: number): void => {
    if (openingWs !== undefined) {
      openWs(socketId, openingWs)
    }
  }

  const onMessage = (socketId: number, data: string | ArrayBuffer): void => {
    const entry = wsSockets.get(socketId)
    if (entry === undefined || entry.state !== WS_OPEN) return
    const { handler, maxPayloadBytes } = entry.upgrade
    if (maxPayloadBytes !== undefined && exceedsPayloadCap(data, maxPayloadBytes)) {
      runInWsEventScope(() => entry.closeSocket(1009, "message too large"))
      return
    }
    const payload: NifraWsData = typeof data === "string" ? data : new Uint8Array(data)
    runInWsEventScope(() => entry.safe(() => handler.message?.(entry.nifra, payload)))
  }

  const onClose = (socketId: number, code: number, peerReason: string): void => {
    const entry = wsSockets.get(socketId)
    if (entry === undefined) {
      finishSocket(socketId, code, peerReason)
      return
    }
    runInWsEventScope(() => finishSocket(socketId, code, peerReason))
  }

  const onDrain = (socketId: number): void => {
    const entry = wsSockets.get(socketId)
    if (entry === undefined || entry.state !== WS_OPEN) return
    const { handler } = entry.upgrade
    runInWsEventScope(() => entry.safe(() => handler.drain?.(entry.nifra)))
  }

  return {
    wsSockets,
    upgradeSocket,
    runInWsEventScope,
    openWs,
    finishSocket,
    onOpen,
    onMessage,
    onClose,
    onDrain,
  }
}
