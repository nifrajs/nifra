import { toFetchHandler as adapt, type WorkerModule, type WorkerOptions } from "@nifrajs/kit/edge"
import type { MaybePromise, Platform } from "@nifrajs/kit/types"
import type { WebSocketUpgradeOutcome } from "./websocket.ts"

export type {
  DurableObjectNamespaceLike,
  ExecutionContext,
  ScheduledController,
  ScheduledHandler,
} from "@nifrajs/kit/edge"

/** Forward the platform bindings and installed WebSocket runtime to the shared adapter. */
export function toFetchHandler<Env = unknown>(
  app: {
    fetch(request: Request, platform?: Platform<Env>): MaybePromise<Response>
    resolveWebSocketUpgrade?(
      request: Request,
      platform?: Platform<Env>,
    ): MaybePromise<WebSocketUpgradeOutcome>
  },
  options?: WorkerOptions<Env>,
): WorkerModule<Env> {
  return adapt(app, options)
}
