import type { Platform } from "../context.ts"
import type { MaybePromise } from "../request-types.ts"
import type { WebSocketUpgradeOutcome } from "../websocket.ts"

/** A fetch-compatible handler used by {@link Server.mountFetch}. */
export type FetchHandler<Env = unknown> = (
  request: Request,
  platform?: Platform<Env>,
) => MaybePromise<Response>

/** A fetch app that may also participate in adapter-owned WebSocket upgrades when mounted. */
export interface MountableApp<Env = unknown> {
  readonly fetch: FetchHandler<Env>
  readonly resolveWebSocketUpgrade?: (
    request: Request,
    platform?: Platform<Env>,
  ) => MaybePromise<WebSocketUpgradeOutcome>
}

/** Options for a first-class composed mount. */
export interface MountOptions<Env = unknown> {
  /** Absolute pathname prefix, optionally ending in `/*`. */
  readonly path: string
  /** The child app. Its HTTP fetch and optional WebSocket resolver share the mount. */
  readonly app: MountableApp<Env>
  /** Rewrite the child request to remove `path` before dispatch. Default: false. */
  readonly stripPrefix?: boolean
  /** Higher values run first; ties use the most specific path, then declaration order. */
  readonly priority?: number
  /** For safe replayable methods only, try the next matching mount when this one returns 404. */
  readonly fallbackOn?: 404
  /**
   * Why this child is not analyzed, for a handler whose effects nifra cannot follow (a closure from
   * another package). Capability assurance lists a mount with a reason as a known gap; a mount
   * without one fails it, since its routes are invisible. A nifra `server()` belongs in `merge()`,
   * where its routes are analyzed. Pass an {@link OpaqueMountDeclaration} to also state the routes
   * the child serves.
   */
  readonly opaque?: string | OpaqueMountDeclaration
}

/**
 * An opaque mount's reason plus the routes it serves. Assurance lists those routes as declared, not
 * analyzed: their capabilities are the mount's word, checked against the policy but never proven.
 */
export interface OpaqueMountDeclaration {
  /** Why the child is not analyzed. A blank reason leaves the mount undeclared. */
  readonly reason: string
  readonly routes?: readonly DeclaredMountRoute[]
}

/** One route an opaque mount serves, as the app states it. */
export interface DeclaredMountRoute {
  readonly method: string
  /** The request path, from the app root, under the mount's prefix (`/api/auth/sign-in`). */
  readonly path: string
  /** Capability ids the route exercises. */
  readonly capabilities?: readonly string[]
}

/** Options for a legacy fetch-handler mount. */
export interface MountFetchOptions {
  /** Remove the mount prefix before invoking the legacy handler. Default: false. */
  readonly stripPrefix?: boolean
  /** Higher values run first; ties use the most specific path, then declaration order. */
  readonly priority?: number
  /** For safe replayable methods only, try the next matching legacy mount when it returns 404. */
  readonly fallbackOn?: 404
  /** Why this handler is not analyzed - see {@link MountOptions.opaque}. */
  readonly opaque?: string | OpaqueMountDeclaration
}

/** A callback a server awaits while it stops: `onStopping` when it begins, `onStop` after the drain. */
export type StopHook = () => MaybePromise<void>

/** How `stop()` winds a listening server down. */
export interface StopOptions {
  /** How long in-flight requests get to finish before the stop forces them closed. Default 10_000. */
  readonly drainMs?: number
  /**
   * How long the server keeps serving after `stop()` began, before it drains: the time a load
   * balancer takes to see readiness fail and route elsewhere. Default 0. Keep `delayMs + drainMs`
   * under the platform's kill grace period (`docker stop` waits 10 s, Kubernetes 30 s).
   */
  readonly delayMs?: number
}
