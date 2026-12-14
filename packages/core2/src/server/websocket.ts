import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { createWebSocketSender } from "./websocket/send.ts"
import type {
  MaybePromise,
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  WebSocketData,
  WebSocketHandler,
} from "./websocket/types.ts"

/** Normalize a received binary frame to `Uint8Array` (text frames stay `string`). */
function toBinary(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw)
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength)
  return new Uint8Array(0) // unknown (e.g. an unconverted Blob) - adapters set binaryType to avoid this
}

/**
 * Wire a standard server-side `WebSocket` to a nifra {@link WebSocketHandler}, returning the portable
 * {@link NifraWebSocket}. Shared by the Deno and Workers bridges. `openNow` fires `open` immediately
 * (Workers, where the socket is already open after `accept()`); otherwise `open` waits for the socket's
 * `open` event (Deno). Lifecycle callbacks are error-isolated - a throw (or async rejection) routes to
 * `error()` and never tears the process down; binary frames are normalized to `Uint8Array`.
 */
export function attachWebSocket<
  Data = unknown,
  Env = unknown,
  Schema extends StandardSchemaV1 | undefined = undefined,
  Send extends StandardSchemaV1 | undefined = undefined,
>(
  socket: StandardWebSocket,
  handler: WebSocketHandler<Data, Env, Schema, Send>,
  data: unknown,
  options: { openNow: boolean; pubsub: TopicAdapter; maxPayloadBytes?: number | undefined },
): NifraWebSocket<Data> {
  const { pubsub } = options
  let ws!: NifraWebSocket<Data>
  const reportError = (error: unknown): void => {
    if (handler.error === undefined) return
    try {
      const r = handler.error(ws, error)
      if (r instanceof Promise) r.catch(() => {})
    } catch {
      /* the error handler itself failed - last resort, swallow */
    }
  }
  const send = createWebSocketSender(
    (payload) => socket.send(payload),
    handler.sendSchema,
    handler.validateSend,
    handler.transport,
    reportError,
  )
  // The runtime's close event carries the peer's echo, which may drop the reason; `close` is given
  // the server's own close when the server closed first, as on Bun.
  let sentClose: readonly [number, string] | undefined
  // A close with no code is 1000 here as on Bun, whose close() cannot send one without a status.
  const closeSocket = (code = 1000, reason?: string): void => {
    if (sentClose === undefined && socket.readyState <= 1) sentClose = [code, reason ?? ""]
    socket.close(code, reason)
  }
  ws = {
    send,
    close: (code, reason) => {
      assertCloseArgs(code, reason)
      closeSocket(code, reason)
    },
    get readyState() {
      return socket.readyState
    },
    subscribe: (topic) => pubsub.subscribe(topic, ws),
    unsubscribe: (topic) => pubsub.unsubscribe(topic, ws),
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The adapter forwards the route data from this upgrade.
    data: data as Data,
    raw: socket,
  }
  const safe = (call: () => MaybePromise<void>): void => {
    try {
      const r = call()
      if (r instanceof Promise) r.catch(reportError)
    } catch (error) {
      reportError(error)
    }
  }
  // Deliver binary as ArrayBuffer (→ Uint8Array) rather than Blob, where the runtime allows it.
  if ("binaryType" in socket) socket.binaryType = "arraybuffer"
  const maxPayloadBytes = options.maxPayloadBytes
  socket.addEventListener("message", (event: { readonly data: unknown }) => {
    const raw = event.data
    const payload: WebSocketData = typeof raw === "string" ? raw : toBinary(raw)
    // The runtime hands over each message whole, so this bounds what reaches the handler, not what
    // the runtime buffered to deliver it.
    if (maxPayloadBytes !== undefined && exceedsPayloadCap(payload, maxPayloadBytes)) {
      closeSocket(1009, "message too large")
      return
    }
    safe(() => {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The route pairs this callback with the schema that validates its input.
      const message = handler.message as
        | ((socket: NifraWebSocket<Data>, value: WebSocketData) => MaybePromise<void>)
        | undefined
      return message?.call(handler, ws, payload)
    })
  })
  socket.addEventListener(
    "close",
    (event: { readonly code?: number; readonly reason?: string }) => {
      try {
        pubsub.unsubscribeAll(ws)
      } catch (error) {
        reportError(error)
      }
      const [code, reason] = sentClose ?? [event.code ?? 1005, event.reason ?? ""]
      safe(() => handler.close?.(ws, code, reason))
    },
  )
  socket.addEventListener("error", (event: unknown) => reportError(event))
  if (options.openNow) {
    safe(() => handler.open?.(ws))
  } else {
    socket.addEventListener("open", () => safe(() => handler.open?.(ws)))
  }
  return ws
}

/** Bun, Node, Deno and workerd from about 2026 expose `Buffer`, whose native `byteLength` sizes text
 * without copying it; a Worker on an older compatibility date has none. */
const UTF8_BUFFER: { byteLength(text: string): number } | undefined = Reflect.get(
  globalThis,
  "Buffer",
)

/** Whether a message is over `cap` UTF-8 bytes, without copying a text one: each UTF-16 unit takes
 * 1-3 bytes (a surrogate pair 4 for its 2, a lone surrogate the 3 of U+FFFD), so only a length
 * between those bounds is counted. */
export function exceedsPayloadCap(
  message: string | ArrayBuffer | Uint8Array,
  cap: number,
): boolean {
  if (typeof message !== "string") return message.byteLength > cap
  const units = message.length
  if (units > cap) return true
  if (units * 3 <= cap) return false
  if (UTF8_BUFFER === undefined) return utf8ExceedsCap(message, cap)
  return UTF8_BUFFER.byteLength(message) > cap
}

/** `exceedsPayloadCap`'s count where the runtime has no `Buffer`, one UTF-16 unit at a time. */
export function utf8ExceedsCap(message: string, cap: number): boolean {
  const units = message.length
  let bytes = 0
  for (let i = 0; i < units; i++) {
    const unit = message.charCodeAt(i)
    if (unit >= 0xd800 && unit <= 0xdbff && (message.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      bytes += 4
      i++
    } else bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3
    if (bytes > cap) return true
  }
  return false
}

/**
 * Refuse a close RFC 6455 forbids before the runtime sees it: a code outside 1000-1003, 1007-1014 and
 * 3000-4999, a reason over 123 UTF-8 bytes, or a reason without a code. Runtimes disagreed on such a
 * close - Bun and Deno sent it, Node's `ws` threw after marking the socket closing, which left it
 * half-open, and workerd threw - so every adapter throws this `RangeError` first and the socket stays
 * open.
 */
export function assertCloseArgs(code: number | undefined, reason: string | undefined): void {
  if (code === undefined) {
    if (reason !== undefined && reason !== "")
      throw new RangeError("ws.close(): a reason needs a code")
    return
  }
  if (
    !Number.isInteger(code) ||
    !(
      (code >= 1000 && code <= 1003) ||
      (code >= 1007 && code <= 1014) ||
      (code >= 3000 && code <= 4999)
    )
  )
    throw new RangeError(
      `ws.close(): ${code} is not a code a server may send (1000-1003, 1007-1014, 3000-4999)`,
    )
  if (reason !== undefined && exceedsPayloadCap(reason, 123))
    throw new RangeError("ws.close(): the reason is over 123 UTF-8 bytes")
}

export {
  acceptedHandshake,
  handshakeUpgradeStep,
  wrapWebSocketMessageValidation,
} from "./websocket/receive.ts"
export { createWebSocketSender, webSocketSender } from "./websocket/send.ts"
export { TopicRegistry } from "./websocket/topics.ts"
export type {
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  WebSocketContext,
  WebSocketData,
  WebSocketHandler,
  WebSocketUpgradeOutcome,
  WsAttach,
  WsSender,
} from "./websocket/types.ts"
