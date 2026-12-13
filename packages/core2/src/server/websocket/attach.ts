import type { StandardSchemaV1 } from "../../schema/standard.ts"
import { assertCloseArgs, exceedsPayloadCap } from "./limits.ts"
import { createWebSocketSender } from "./send.ts"
import type {
  MaybePromise,
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  WebSocketData,
  WebSocketHandler,
} from "./types.ts"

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
