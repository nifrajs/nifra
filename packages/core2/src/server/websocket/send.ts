import type { StandardSchemaV1, ValidationOutcome } from "../../schema/standard.ts"
import { validateStandard } from "../../schema/standard.ts"
import { decodeTransportFrame } from "../../transport-codec.ts"
import { WS_MESSAGE_DECODER } from "./decoder.ts"
import type { WebSocketHandler, WsSender } from "./types.ts"

type WebSocketSendPayload = string | ArrayBufferView | ArrayBuffer

const OUTBOUND_VALIDATION_ERROR = "outbound WebSocket frame failed sendSchema validation"

function outboundValueOf(
  payload: WebSocketSendPayload,
  transport: WebSocketHandler["transport"],
): unknown {
  const text =
    typeof payload === "string"
      ? payload
      : WS_MESSAGE_DECODER.decode(
          payload instanceof ArrayBuffer
            ? new Uint8Array(payload)
            : new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength),
        )
  return transport === undefined
    ? JSON.parse(text)
    : decodeTransportFrame(text, transport.registry, {
        ...(transport.maxBytes === undefined ? undefined : { maxBytes: transport.maxBytes }),
      })
}

/**
 * Build the socket's send function once. The disabled path returns the native sender directly, so
 * the default type-only contract adds no per-frame branch or schema work. Runtime validation is
 * deliberately synchronous: a socket `send()` cannot await an async Standard Schema without changing
 * the portable API, so an async result fails closed and is never sent.
 */
export function createWebSocketSender(
  send: (payload: WebSocketSendPayload) => void,
  schema: StandardSchemaV1 | undefined,
  enabled: boolean | undefined,
  transport: WebSocketHandler["transport"],
  onError: (error: unknown) => void,
): (payload: WebSocketSendPayload) => void {
  if (enabled !== true || schema === undefined) return send
  let reporting = false
  const reportFailure = (error: unknown): void => {
    // An error handler may try to send a diagnostic. Do not recurse forever when that diagnostic also
    // violates the same outbound contract. EVERY failure path reports through here - a path that calls
    // `onError` directly reopens that recursion for the one rejection shape it happens to cover.
    if (reporting) return
    reporting = true
    try {
      onError(error)
    } finally {
      reporting = false
    }
  }
  return (payload) => {
    let value: unknown
    try {
      value = outboundValueOf(payload, transport)
    } catch {
      reportFailure(new Error(OUTBOUND_VALIDATION_ERROR))
      return
    }

    let outcome: ValidationOutcome<unknown> | Promise<ValidationOutcome<unknown>>
    try {
      outcome = validateStandard(schema, value)
    } catch {
      reportFailure(new Error(OUTBOUND_VALIDATION_ERROR))
      return
    }
    if (outcome instanceof Promise) {
      // Do not await or send later: the portable `send()` contract is synchronous. Attach a rejection
      // handler so a validator that rejects cannot become an unhandled process-level rejection.
      outcome.catch(() => {})
      reportFailure(new Error(`${OUTBOUND_VALIDATION_ERROR}; validator must be synchronous`))
      return
    }
    if (!outcome.ok) {
      reportFailure(new Error(OUTBOUND_VALIDATION_ERROR))
      return
    }
    send(payload)
  }
}

/** {@link createWebSocketSender} configured from a route's handler: the outcome's `sender`. */
export const webSocketSender: WsSender = (handler, send, onError) =>
  createWebSocketSender(send, handler.sendSchema, handler.validateSend, handler.transport, onError)
