import type { RawAuthStage, RouteEntry } from "../internal/route-execution.ts"
import type { Platform } from "./context.ts"
import type { MaybePromise } from "./request-types.ts"
import type { OpaqueMountDeclaration } from "./server-types.ts"
import type { WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"
import type { WsRuntime } from "./ws-hook.ts"

export interface WsEntry {
  readonly handler: WebSocketHandler
  readonly chain: RouteEntry
}

export type MountedFetchHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => MaybePromise<Response>

export type NativeMountHandler = (
  request: unknown,
  response: unknown,
  platform?: Platform,
) => MaybePromise<undefined | false>

export interface NativeMountSelection {
  readonly handler: NativeMountHandler
  readonly path: string
  readonly stripPrefix: boolean
}

export interface FetchMount<Env = unknown> {
  readonly path: string
  readonly handler: MountedFetchHandler<Env>
  readonly resolveWebSocketUpgrade?: (
    request: Request,
    platform?: Platform<Env>,
  ) => MaybePromise<WebSocketUpgradeOutcome>
  /** Set with the resolver: the runtime the child's WebSocket upgrades need (see `[GET_WS_RUNTIME]`). */
  readonly wsRuntime?: (seen: Set<unknown>) => WsRuntime | null | undefined
  readonly stripPrefix: boolean
  readonly priority: number
  readonly fallbackOn404: boolean
  readonly beforeRoutes: boolean
  readonly order: number
  /** The `authenticate()` stages registered before this mount, which gate it as they gate a route. */
  readonly authStages: readonly RawAuthStage[]
  /** Why this child is not analyzed (`MountOptions.opaque`), checked by reflection. */
  readonly opaque: string | OpaqueMountDeclaration | undefined
  /** The mounted app (`mount()` only), for reflection to tell a composed child from an opaque one. */
  readonly app?: object
  /** Parent request → the stripped copy a handshake check handed this child. On a pass the HTTP
   * dispatch hands over that same copy, which the child's own pass record knows, so its onRequest
   * hooks do not run a second time. */
  wsPassed?: WeakMap<Request, Request>
}

export interface MatchedRoute {
  readonly entry: RouteEntry
  readonly params: Record<string, string>
}
