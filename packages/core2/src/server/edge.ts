import {
  toFetchHandler as adapt,
  type DurableObjectNamespaceLike,
  type ExecutionContext,
  type ScheduledController,
  type ScheduledHandler,
} from "@nifrajs/kit/edge"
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
  options?: {
    scheduled?: ScheduledHandler<Env>
    /**
     * Route WebSocket upgrades to a Durable Object that holds the connections and runs the app's
     * pub/sub - enabling cross-connection broadcast (`app.publish`) on Cloudflare Workers, where a
     * stateless isolate can't. Pass the DO namespace binding from `env`; pair with `@nifrajs/workers`'
     * `createWebSocketHub(app)` (the DO class) + a `wrangler.toml` binding. Without this, WS upgrades use
     * a per-connection `WebSocketPair` (no broadcast).
     */
    webSocketHub?: (env: Env) => DurableObjectNamespaceLike
  },
): {
  fetch(request: Request, env: Env, ctx: ExecutionContext): MaybePromise<Response>
  scheduled?(controller: ScheduledController, env: Env, ctx: ExecutionContext): MaybePromise<void>
} {
  return adapt(app, options)
}
