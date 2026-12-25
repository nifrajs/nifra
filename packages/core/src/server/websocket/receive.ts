import {
  DEFAULT_MAX_JSON_DEPTH,
  guardDecodedValue,
  type ProtoPoisoning,
  parseJsonGuarded,
} from "@nifrajs/kit/server/proto-guard"
import { isResponseResult } from "@nifrajs/kit/server/runtime-core"
import type { ValidationOutcome } from "@nifrajs/kit/standard"
import { validateStandard } from "@nifrajs/kit/standard"
import { decodeTransportFrame } from "../../transport-codec.ts"
import { WS_MESSAGE_DECODER } from "./decoder.ts"
import type {
  MaybePromise,
  NifraWebSocket,
  WebSocketContext,
  WebSocketData,
  WebSocketHandler,
} from "./types.ts"

/** `upgrade()`'s acceptance, wrapped so a handshake's route chain tells it from an early result such
 * as a guard's `Response` or a rejected auth stage. */
class HandshakeAccepted {
  readonly data: unknown
  constructor(data: unknown) {
    this.data = data
  }
}

const acceptHandshake = (value: unknown): unknown =>
  value instanceof Response || isResponseResult(value) ? value : new HandshakeAccepted(value)

/** The step a handshake's route chain ends in: the route's `upgrade()`, or an acceptance without data. */
export function handshakeUpgradeStep(
  handler: WebSocketHandler,
): (ctx: WebSocketContext) => unknown {
  return (ctx) => {
    const data = handler.upgrade?.(ctx)
    return data instanceof Promise ? data.then(acceptHandshake) : acceptHandshake(data)
  }
}

/** The acceptance a handshake's route chain ended in, or `undefined` when the chain refused it. */
export function acceptedHandshake(result: unknown): { readonly data: unknown } | undefined {
  return result instanceof HandshakeAccepted ? result : undefined
}

export function wrapWebSocketMessageValidation(
  handler: WebSocketHandler,
  protoPoisoning: ProtoPoisoning = "reject",
  maxJsonDepth: number = DEFAULT_MAX_JSON_DEPTH,
): WebSocketHandler {
  const schema = handler.messageSchema
  if (schema === undefined) return handler
  // The handler is type-erased here; the user's `message` really accepts the schema's validated output
  // (typed at the real call site), so widen its param to `unknown` for the internal call.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The route pairs this callback with the schema that validates its input.
  const userMessage = handler.message as
    | ((ws: NifraWebSocket, data: unknown) => MaybePromise<void>)
    | undefined
  const onInvalid = handler.onInvalidMessage
  const validatingMessage = (ws: NifraWebSocket, raw: WebSocketData): MaybePromise<void> => {
    let parsed: unknown
    try {
      const text = typeof raw === "string" ? raw : WS_MESSAGE_DECODER.decode(raw)
      parsed =
        handler.transport === undefined
          ? parseJsonGuarded(text, protoPoisoning, maxJsonDepth)
          : guardDecodedValue(
              decodeTransportFrame(text, handler.transport.registry, {
                ...(handler.transport.maxBytes === undefined
                  ? undefined
                  : { maxBytes: handler.transport.maxBytes }),
              }),
              protoPoisoning,
              handler.transport.acceptRegExp === true,
            )
    } catch {
      return onInvalid?.(ws, [{ message: "invalid JSON" }], raw)
    }
    const outcome = validateStandard(schema, parsed)
    const finish = (o: ValidationOutcome<unknown>): MaybePromise<void> =>
      o.ok ? userMessage?.(ws, o.value) : onInvalid?.(ws, o.issues, raw)
    return outcome instanceof Promise ? outcome.then(finish) : finish(outcome)
  }
  // The wrapped `message` takes the raw frame (adapters pass that) and produces the typed value
  // internally; the stored handler is type-erased, so the signature is sound.
  return { ...handler, message: validatingMessage }
}
