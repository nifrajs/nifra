import { isAuthenticatedRequest, markAuthenticatedRequest } from "@nifrajs/kit/auth"
import { FrameworkError } from "@nifrajs/kit/errors"
import { isSameOriginRequest } from "@nifrajs/kit/internal/same-origin"
import { carryToCopy } from "@nifrajs/kit/server/request-local"
import {
  type HandlerResult,
  NODE_BRIDGE_MARKER_KEYS,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { PluginHost } from "@nifrajs/kit/types"
import type { McpRuntime } from "./mcp-hook.ts"
import type { FetchMount } from "./native.ts"
import type { MaybePromise } from "./request-types.ts"
import type { AnyServer, DefinePluginResult, NifraPlugin } from "./server.ts"
import type { SseRuntime } from "./sse-hook.ts"
import type { WebSocketUpgradeOutcome } from "./websocket.ts"
import type { WsRuntime } from "./ws-hook.ts"

export { INSTALL_RESPONSE_OBSERVER } from "@nifrajs/kit/response-observer"
export {
  BUN_NATIVE_REQUEST_SAFE,
  type RawOnRequest,
  type RawOnResponse,
  type RawOnResponseFinalized,
  TRUSTED_ORIGINS,
} from "@nifrajs/kit/web-hooks"

export type {
  ContextPlugin,
  DefinePluginResult,
  IdentityPlugin,
  MethodRoutesPlugin,
  NifraPlugin,
  PluginTypeCollapsed,
  ServerTypeUnpinned,
  WithMethodRoutes,
} from "./server.ts"

export const BODY_RESPONSE = (response: Response | ResponseResult): Response | ResponseResult =>
  response
export const BODY_ERROR = (error: unknown): Promise<never> => Promise.reject(error)
export const DEFAULT_DRAIN_MS = 10_000
export const DRAIN_POLL_MS = 10
export const STOP_HOOK_TIMEOUT_MS = 5_000
export const BUN_IDLE_TIMEOUT_SEC = 10
export const wsSameOrigin = isSameOriginRequest

export type EmptyContext = NonNullable<unknown>
export type EnvOf<Ctx> = Ctx extends { readonly env: infer E } ? E : unknown
export type ContextlessHandler = () => MaybePromise<HandlerResult>
export const functionToString = Function.prototype.toString
export const CONTEXTLESS_ARROW = /^(?:async\s*)?\(\s*\)\s*(?::[\s\S]*?)?=>/
export type ErasedHandler = (ctx: never) => MaybePromise<HandlerResult>

export const WS_PASS: WebSocketUpgradeOutcome = { kind: "pass" }
export const DEFAULT_WS_UPGRADE_TIMEOUT_MS = 10_000
export function requireWsRuntime(runtime: WsRuntime | undefined): WsRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "WS_RUNTIME_MISSING",
      "app.ws() needs the WebSocket runtime, which ships as an opt-in plugin so no-WebSocket apps stay lean. Add `.use(websocket())` from `@nifrajs/core/ws` before declaring WS routes.",
    )
  }
  return runtime
}
export type SseMethodOf<S> = S extends { readonly body: StandardSchemaV1 } ? "POST" : "GET"
export function requireSseRuntime(runtime: SseRuntime | undefined): SseRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "SSE_RUNTIME_MISSING",
      "app.sse() needs the streaming runtime, which ships as a subpath so non-SSE apps stay lean. Add `.use(streaming())` (from `@nifrajs/core/sse`) at your server setup.",
    )
  }
  return runtime
}
export function requireMcpRuntime(runtime: McpRuntime | undefined): McpRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "MCP_RUNTIME_MISSING",
      "MCP declarations ship as an opt-in runtime so ordinary HTTP apps stay lean. Add `.use(mcp())` (from `@nifrajs/core/mcp`) at your server setup.",
    )
  }
  return runtime
}

export function normalizeMountPrefix(path: string): string {
  if (!path.startsWith("/") || path.includes("?") || path.includes("#")) {
    throw new TypeError("mountFetch path must be an absolute pathname without a query or hash")
  }
  const withoutWildcard = path.endsWith("/*") ? path.slice(0, -2) : path
  if (withoutWildcard.includes("*") || withoutWildcard.includes(":")) {
    throw new TypeError("mountFetch path must be a literal prefix, optionally ending in /*")
  }
  if (withoutWildcard.length === 0) return "/"
  return withoutWildcard.length > 1 && withoutWildcard.endsWith("/")
    ? withoutWildcard.slice(0, -1)
    : withoutWildcard
}
export function underMountPrefix(pathname: string, prefix: string): boolean {
  return prefix === "/" || pathname === prefix || pathname.startsWith(`${prefix}/`)
}
export function mountPriorityOf(priority: number | undefined): number {
  if (priority === undefined) return 0
  if (!Number.isSafeInteger(priority)) {
    throw new TypeError("mount priority must be a safe integer")
  }
  return priority
}
export function compareMounts<Env>(a: FetchMount<Env>, b: FetchMount<Env>): number {
  return b.priority - a.priority || b.path.length - a.path.length || a.order - b.order
}
export function stripMountPrefix(request: Request, prefix: string): Request {
  if (prefix === "/") return request
  const url = new URL(request.url)
  const rest = url.pathname.slice(prefix.length)
  url.pathname = rest === "" ? "/" : rest
  const childRequest = new Request(url.href, request)
  if (isAuthenticatedRequest(request)) markAuthenticatedRequest(childRequest)
  carryToCopy(request, childRequest)
  return childRequest
}

/**
 * Name + ergonomics for a plugin that **adds typed context** (`derive`/`decorate`). `app.use(myPlugin)`
 * applies it once; a second `use` of the same name is skipped (idempotent), so plugins can depend on each
 * other without double-registering hooks.
 *
 * ```ts
 * export const requestId = definePlugin("requestId", (app: typeof api) =>
 *   app.derive(() => ({ requestId: uuid() })),
 * )
 * app.use(requestId)   // downstream handlers see c.requestId
 * ```
 *
 * This helper only threads types when the caller pins the input server type - by annotating the
 * parameter as above, or with explicit type arguments. With a bare `(app) => ...` arrow `app` infers as
 * `AnyServer`, which would widen the caller's whole route registry to `any`; that case now returns
 * {@link PluginTypeCollapsed}, so `.use()` fails to compile with one error at the call site rather than
 * producing a typed client full of `any`. Prefer a definer that cannot collapse at all:
 *
 * - adds context via `derive`/`decorate` -> {@link defineContextPlugin}
 * - mounts routes/hooks and adds NO context -> {@link defineRouterPlugin} ({@link defineIdentityPlugin})
 */
export function definePlugin<
  In extends PluginHost = AnyServer,
  Out extends PluginHost = In,
  // Retain a generic identity callback while the core overload contextually types inline arrows.
  Apply extends (app: In) => Out = (app: In) => Out,
>(
  name: string,
  apply: Apply & ((app: In) => Out),
): Apply extends <Host extends PluginHost>(app: Host) => Host
  ? Apply & { readonly pluginName?: string }
  : DefinePluginResult<In, Out>
export function definePlugin<In extends PluginHost, Out extends PluginHost>(
  name: string,
  apply: (app: In) => Out,
): NifraPlugin<In, Out> {
  return Object.assign(apply, { pluginName: name })
}

/** Install the idempotency runtime on a server (called by the `idempotency()` plugin). */
export const INSTALL_IDEMPOTENCY: unique symbol = Symbol.for("@nifrajs/core/install-idempotency")

/** Install the effect-ledger runtime on a server (called by the `effectLedger()` plugin). */
export const INSTALL_EFFECT_LEDGER: unique symbol = Symbol.for(
  "@nifrajs/core/install-effect-ledger",
)

/** Install the MCP runtime on a server (called by the `mcp()` plugin). */
export const INSTALL_MCP: unique symbol = Symbol.for("@nifrajs/core/install-mcp")

/** Install the SSE streaming runtime on a server (called by the `sse()` plugin). */
export const INSTALL_SSE: unique symbol = Symbol.for("@nifrajs/core/install-sse")

/** Install the Node-direct renderer on a server (called by the `nodeDirect()` plugin). */
export const INSTALL_NODE_DIRECT: unique symbol = Symbol.for("@nifrajs/core/install-node-direct")

/** Log an error an adapter caught past `fetch`, through the app's own logger. */
export const REPORT_ERROR: unique symbol = Symbol.for("@nifrajs/core/report-error")

/** Install the not-found lane on a server (called by the `notFound()` plugin). */
export const INSTALL_NOT_FOUND: unique symbol = Symbol.for("@nifrajs/core/install-not-found")

/** Install the WebSocket runtime on a server (called by the `websocket()` plugin). */
export const INSTALL_WS: unique symbol = Symbol.for("@nifrajs/core/install-ws")

/** Read the installed WebSocket runtime when a server is composed into another server. */
export const GET_WS_RUNTIME: unique symbol = Symbol.for("@nifrajs/core/get-ws-runtime")

/** Install the response-contract runtime on a server (called by the `responseContract()` plugin). */
export const INSTALL_RESPONSE_CONTRACT: unique symbol = Symbol.for(
  "@nifrajs/core/install-response-contract",
)

/** Install the response-observer adapters on a server. */
/** Resolve a native mount for an adapter that can keep the request on its own stream lane. */
export const RESOLVE_NODE_MOUNT: unique symbol = Symbol.for(
  NODE_BRIDGE_MARKER_KEYS.resolveNodeMount,
)

/** Run a server's `onStopping` or `onStop` hooks; see `Server.stop()`. */
export const SERVER_LIFECYCLE: unique symbol = Symbol.for("@nifrajs/core/server-lifecycle")

/** Marker on a mounted handler that knows how to serve a native Node request/response. */
export const NODE_NATIVE_MOUNT: unique symbol = Symbol.for("@nifrajs/core/node-native-mount")
