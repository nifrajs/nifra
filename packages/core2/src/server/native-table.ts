import type { CatalogRoute } from "../internal/route-catalog.ts"
import type { RawAuthStage, RouteEntry } from "../internal/route-execution.ts"
import type { RoutePatternSegment } from "../router/pattern.ts"
import { METHODS, type Method } from "../router/router.ts"
import type { Platform } from "./context.ts"
import { type PeerPlatform, PLATFORM_IDLE_TIMEOUT, PLATFORM_REQUEST } from "./request-context.ts"
import type { MaybePromise } from "./request-types.ts"
import type { OpaqueMountDeclaration } from "./server-types.ts"
import type { WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"
import type { BunWsData } from "./ws-bun.ts"
import type { WsRuntime } from "./ws-hook.ts"
export interface WsEntry {
  readonly handler: WebSocketHandler
  readonly chain: RouteEntry
}
export interface BunPeerServer {
  requestIP(request: Request): { readonly address: string } | null
  timeout(request: Request, seconds: number): void
}
export interface BunUpgradeServer extends BunPeerServer {
  upgrade(request: Request, options?: { data?: BunWsData }): boolean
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
export type IdleTimeoutSetter = NonNullable<PeerPlatform[typeof PLATFORM_IDLE_TIMEOUT]>
export class BunPeerPlatform implements PeerPlatform {
  readonly #server: BunPeerServer
  #resolved = false
  #address: string | undefined
  // Own fields, so the copy a `clientIp` trust declaration makes (`{ ...platform }`) keeps them.
  declare readonly [PLATFORM_IDLE_TIMEOUT]: IdleTimeoutSetter
  declare readonly [PLATFORM_REQUEST]: Request

  constructor(server: BunPeerServer, req: Request, setIdleTimeout: IdleTimeoutSetter) {
    this.#server = server
    this[PLATFORM_IDLE_TIMEOUT] = setIdleTimeout
    this[PLATFORM_REQUEST] = req
  }

  // Bun's requestIP() costs ~0.5 us per call, about 7% of a bare GET's server time. Keep the
  // documented raw-peer c.clientIp behavior, but resolve it lazily: most routes never read c.clientIp,
  // so they should not pay for the socket lookup on every request. A getter also
  // preserves middleware that inspects the platform argument directly and trust-mode routes, which
  // resolve the value in deriveClientIp before the handler runs.
  get clientIp(): string | undefined {
    if (!this.#resolved) {
      this.#resolved = true
      this.#address = this.#server.requestIP(this[PLATFORM_REQUEST])?.address
    }
    return this.#address
  }
}
export type BunNativeHandler = (request: Request, server: BunPeerServer) => MaybePromise<Response>
export type BunNativeRouteValue = BunNativeHandler | Response
export type BunNativeMethodTable = Partial<Record<Method, BunNativeRouteValue>>
export const BUN_TABLE_METHODS: readonly Method[] = METHODS.filter((method) => method !== "QUERY")
export type BunNativeRoutes = Record<string, BunNativeMethodTable>
export type BunRequestWithParams = Request & { readonly params?: Record<string, string> }
export function outranks(
  other: CatalogRoute["pattern"]["segments"],
  route: CatalogRoute["pattern"]["segments"],
): boolean {
  let ahead = false
  for (let i = 0; i < route.length; i++) {
    const theirs = other[i]
    if (theirs === undefined) return false
    if (theirs.kind === "wildcard") return ahead
    const ours = route[i]!
    if (ours.kind === "static") {
      if (theirs.kind === "static" ? theirs.value !== ours.value : !ahead) return false
    } else if (theirs.kind !== "param") ahead = true
  }
  return ahead && other.length === route.length
}
export function mayShareRequest(
  a: CatalogRoute["pattern"]["segments"],
  b: CatalogRoute["pattern"]["segments"],
): boolean {
  const shared = Math.min(a.length, b.length)
  for (let i = 0; i < shared; i++) {
    const left = a[i]!
    const right = b[i]!
    if (left.kind === "wildcard" || right.kind === "wildcard") return true
    if (left.kind === "static" && right.kind === "static" && left.value !== right.value)
      return false
  }
  return a.length === b.length
}
export function bunTablePath(path: string, segments: readonly RoutePatternSegment[]): string {
  if (!/[^ -~]/.test(path)) return path
  let key = ""
  for (const segment of segments) {
    if (segment.kind === "static") key += `/${segment.value}`
    else if (segment.kind === "param") key += `/:${segment.name}`
  }
  return key
}
