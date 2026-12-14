import { NIFRA_DEADLINE_HEADER, type RequestBudget } from "@nifrajs/kit/budget"
import { compileRoutePattern, type RoutePatternSegment } from "@nifrajs/kit/pattern"
import { EMPTY_PARAMS, METHODS, type Method } from "@nifrajs/kit/router/router"
import {
  hasTrustedBodyFraming,
  markTransportCap,
  markTrustedBodyFraming,
} from "@nifrajs/kit/server/body"
import { plainError } from "@nifrajs/kit/server/http"
import { carryToCopy } from "@nifrajs/kit/server/request-local"
import {
  getNeverAbortSignal,
  getUnboundedRequestBudget,
  headerOf,
} from "@nifrajs/kit/server/runtime-core"
import { applyOnResponseAndFinalize } from "@nifrajs/kit/web-hooks"
import type { CatalogRoute } from "../internal/route-catalog.ts"
import type { FusedWebRunner, RawAuthStage, RouteEntry } from "../internal/route-execution.ts"
import { crossSiteFormRefused } from "./body-lane.ts"
import type { Platform } from "./context.ts"
import { createStaticResponse, plainStaticResponse } from "./declarative-routes.ts"
import { fetchMatched, fetchMatchedHooked } from "./hot-runner.ts"
import { type PeerPlatform, PLATFORM_IDLE_TIMEOUT, PLATFORM_REQUEST } from "./request-context.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { contextlessBareError } from "./route-lanes.ts"
import type { RunnerHost } from "./runner-host.ts"
import { type EnvOf, underMountPrefix } from "./runtime-config.ts"
import type { OpaqueMountDeclaration } from "./server-types.ts"
import { needsResolving, resolveDotSegments } from "./upgrade.ts"
import type { WebSocketHandler, WebSocketUpgradeOutcome } from "./websocket.ts"
import type { BunWsData } from "./ws-bun.ts"
import type { WsRuntime } from "./ws-hook.ts"

export const UNROUTED_CHAR = /[^!$%&'()*+,\-./0-9:;=?@A-Z[\]_a-z|~]/
export const unroutedParam = (value: string | undefined): boolean =>
  value !== undefined && (value === "." || value === ".." || UNROUTED_CHAR.test(value))
export function searchOfNativeRequest(url: string): string {
  const question = url.indexOf("?")
  const fragment = url.indexOf("#")
  return question < 0 || (fragment >= 0 && question > fragment)
    ? ""
    : url.slice(question, fragment < 0 ? undefined : fragment)
}
export function hasUnroutedParam(params: Record<string, string>): boolean {
  for (const key in params) {
    if (unroutedParam(params[key])) return true
  }
  return false
}
export const rawRequestTargets = typeof Reflect.get(globalThis, "Deno") !== "undefined"
export const unparsedBunTargets = typeof Bun !== "undefined"
export function withResolvedTarget(req: Request, url: string): Request | undefined {
  let rebuilt: Request
  try {
    rebuilt = new Request(url, req)
  } catch {
    return undefined
  }
  // The same body, so the same framing: a runtime still delimited it.
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(rebuilt)
  carryToCopy(req, rebuilt)
  return rebuilt
}
export function resolvedSource(req: Request, url: string): RequestSource {
  const source: RequestSource = {
    method: req.method,
    url,
    get headers() {
      return req.headers
    },
    header: (name) => headerOf(req, name),
    get body() {
      return req.body
    },
    get arrayBuffer() {
      return req.arrayBuffer.bind(req)
    },
    get json() {
      return req.json.bind(req)
    },
    bytes: () => req.bytes(),
    request: req,
  }
  if (hasTrustedBodyFraming(req)) markTrustedBodyFraming(source)
  return source
}
export const HOST_AUTHORITY = /^(?:\[[0-9a-f:.%]+\]|[\w.-]+)(?::(\d{1,5}))?$/i
export let lastValidHost: string | null = null
export const invalidHost = (host: string): boolean => {
  if (host === lastValidHost) return false
  const authority = HOST_AUTHORITY.exec(host)
  if (authority === null) return true
  if (authority[1] !== undefined && Number(authority[1]) > 65_535) return true
  if (host.charCodeAt(0) === 91 /* [ */ && !URL.canParse(`http://${host}/`)) return true
  lastValidHost = host
  return false
}
export const requestTarget = (
  req: Request,
  validateHost: boolean,
  normalizeTarget: boolean,
): string | boolean => {
  if (rawRequestTargets) {
    const host = validateHost ? headerOf(req, "host") : null
    if (host !== null && invalidHost(host)) return true
    if (!normalizeTarget || !needsResolving(req.url)) return false
    // Deno can preserve an unparseable absolute URL when Host is malformed. Do not route its
    // unresolved dot segments through the raw-target fallback.
    if (!URL.canParse(req.url, "http://localhost")) return true
    return resolveDotSegments(req.url)
  }
  if (!(unparsedBunTargets && (validateHost || needsResolving(req.url)))) return false
  const host = headerOf(req, "host")
  if (host !== null && invalidHost(host)) {
    // Bun served it anyway: it could not read the Host, so it left the target unparsed, or it
    // built the URL on it - sent twice (joined with ", ", the URL on the first; RFC 9112 section
    // 3.2 answers 400), percent-encoded (%61.example routed as a.example), or with a
    // sub-delimiter (a!b). A request built in process keeps the URL its caller built, unless Bun
    // would have built it so.
    const routed = URL.parse(req.url)?.host
    return routed === undefined || URL.parse(`//${host.split(", ")[0]}`, req.url)?.host === routed
  }
  // A request built in process carries an absolute URL whatever its headers say.
  return (
    host === null &&
    req.url.charCodeAt(0) === 47 /* / */ &&
    resolveDotSegments(`http://localhost${req.url}`)
  )
}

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

function isNativeMethod(method: string): method is Method {
  const supported: readonly string[] = BUN_TABLE_METHODS
  return supported.includes(method)
}
export function buildBunNativeRoutes<Ctx>(
  state: RunnerHost<Ctx>,
  fallback: BunNativeHandler,
  peer: PeerPlatform,
  platformFor?: (request: Request, server: BunPeerServer) => Platform<EnvOf<Ctx>>,
  mayUseStaticResponse = false,
): BunNativeRoutes | undefined {
  const hooked = state.onRequestHooks.length > 0 && !state.bunNativeRequestHooksSafe
  if (
    (hooked && platformFor === undefined) ||
    // A hook may rewrite a handshake onto a socket path, which only the dispatcher's upgrade check follows.
    (hooked && state.wsRoutes.length > 0) ||
    state.mountsTakeUpgrades()
  ) {
    return undefined
  }

  const routes: BunNativeRoutes = Object.create(null)
  const mayUseFusedNative =
    !hooked &&
    state.requestTimeoutMs === 0 &&
    (state.onResponseHooks.length === 0 || state.bunNativeResponseHeadersOnly) &&
    state.onResponseFinalizedHooks.length === 0 &&
    // The capacity gate must wrap every request; the fused lane bypasses fetchMatched, so enabling
    // admission drops fusion (native matching stays) and routes through the gated matched lane.
    state.capacityGate === undefined
  const unboundedSignal = mayUseFusedNative ? getNeverAbortSignal() : undefined
  const unboundedBudget = mayUseFusedNative ? getUnboundedRequestBudget() : undefined
  let count = 0
  const all = state.catalog.entries()
  const preRouteMounts = state.fetchMounts.filter((mount) => mount.beforeRoutes)
  // A path with a wildcard or a part-literal segment cannot go in the table: Bun reads `/:name.json`
  // as one parameter named `name.json`. These are filed under each run of static segments they
  // start with, which is where a table path they could outrank looks for them.
  const under = new Map<string, CatalogRoute["pattern"]["segments"][]>()
  const fileUnder = (segments: CatalogRoute["pattern"]["segments"]): void => {
    let prefix = ""
    for (const segment of segments) {
      let bucket = under.get(prefix)
      if (bucket === undefined) {
        bucket = []
        under.set(prefix, bucket)
      }
      bucket.push(segments)
      if (segment.kind !== "static") break
      prefix += `/${segment.value}`
    }
  }
  // A handshake is a GET the portable dispatcher gives to a socket route before any HTTP route, so a
  // socket path is outside the table like a wildcard path, and a GET route a request may share with
  // one stays with the dispatcher.
  const sockets = state.wsRoutes.map((route) => compileRoutePattern(route.path).segments)
  for (const segments of sockets) fileUnder(segments)
  const lead = all.map((route) => {
    const segments = route.pattern.segments
    const plain = segments.every((segment) => segment.kind === "static" || segment.kind === "param")
    if (!plain) fileUnder(segments)
    let prefix = ""
    for (const segment of segments) {
      if (segment.kind !== "static") break
      prefix += `/${segment.value}`
    }
    // Mounts take every method under their literal prefix before route matching. A parameter may
    // fill the rest of that prefix, but a static route ending above the mount cannot reach it.
    // Conservative by design: only the leading static run proves a dynamic route disjoint.
    const mayHitMount = preRouteMounts.some(
      (mount) =>
        underMountPrefix(prefix, mount.path) ||
        (route.pattern.paramNames.length > 0 &&
          (prefix === "" || underMountPrefix(mount.path, prefix))),
    )
    return plain && !mayHitMount ? prefix : undefined
  })
  // A preflight hook is intentionally handled by the fallback fetch path. Keeping OPTIONS out
  // of the native lane means Bun dispatches it through CORS's onRequest hook even when the
  // same path has native GET/POST handlers.
  const preflightOnFallback = state.onRequestHooks.length > 0 && state.bunNativeRequestHooksSafe
  // Where Bun could pass a request down: the methods served natively on a path with a parameter,
  // as segment count + method. Two table paths match one request only at the same segment count.
  const below = new Set<string>()
  const tableAt = (
    path: string,
    segments: readonly RoutePatternSegment[],
  ): BunNativeMethodTable => {
    const key = bunTablePath(path, segments)
    routes[key] ??= Object.create(null)
    return routes[key]!
  }
  for (let i = 0; i < all.length; i++) {
    const route = all[i]!
    const { method, path, pattern, entry } = route
    const run = lead[i]
    // The route is served from the table unless its path cannot be there, Bun's table has no slot
    // for its method, or a path outside the table outranks it: Bun would hand this route a request
    // the portable router gives to that one. An idempotent route stays off it too: its lanes run on
    // a buffered copy of the request, and Bun names the peer only of the request it delivered, so
    // the platform the table shares could not answer `c.clientIp` there.
    if (
      run === undefined ||
      entry.idempotent !== undefined ||
      !isNativeMethod(method) ||
      (preflightOnFallback && method === "OPTIONS") ||
      under.get(run)?.some((other) => outranks(other, pattern.segments)) ||
      (method === "GET" && sockets.some((socket) => mayShareRequest(socket, pattern.segments)))
    ) {
      continue
    }
    const staticResponse = plainStaticResponse(route)
    if (
      mayUseStaticResponse &&
      staticResponse !== undefined &&
      (method === "GET" || method === "HEAD" || method === "POST") &&
      // Bun 1.3 can misframe null-body status codes in its native static table.
      staticResponse.status !== 204 &&
      staticResponse.status !== 205 &&
      staticResponse.status !== 304
    ) {
      tableAt(path, pattern.segments)[method] = createStaticResponse(staticResponse)
      count += 1
      continue
    }
    const paramNames = pattern.paramNames
    const fused = mayUseFusedNative ? entry.execution.fusedWeb : undefined
    const handler = compileBunNativeHandler(
      state,
      entry,
      method,
      paramNames,
      fused,
      unboundedSignal,
      unboundedBudget,
      peer,
      fallback,
      hooked ? platformFor : undefined,
    )
    // The table matched the target as sent; one `fetch` refuses or rewrites goes through it. Left
    // off, `validateHost` costs nothing here: the table holds no wildcard, a `..` parameter falls
    // back, and reading the Host on every request measured about 6% of a bare route.
    tableAt(path, pattern.segments)[method] = state.validateHost
      ? (request, server) =>
          requestTarget(request, true, state.normalizeTarget)
            ? fallback(request, server)
            : handler(request, server)
      : handler
    count += 1
    if (paramNames.length > 0) {
      below.add(pattern.segments.length + method)
      if (method === "GET") below.add(`${pattern.segments.length}HEAD`)
    }
  }
  if (count === 0) return undefined
  // RFC 9110 §9.3.2: a GET route answers HEAD with identical status + headers (Bun strips the
  // body on the wire). Alias the compiled GET handler under HEAD so HEAD stays on the native
  // lane instead of falling through to the portable dispatcher; the router applies the same
  // fallback there, so both lanes agree. An explicit HEAD registration wins via the ??=.
  for (const path of Object.keys(routes)) {
    const methods = routes[path]!
    if (methods.GET !== undefined) methods.HEAD ??= methods.GET
  }
  // Bun picks among the paths its table holds for the request's method, so a path with no entry
  // for the method lets the request through to a less specific one. The portable router stops at
  // the most specific path and answers 405. Every path the table could hold therefore gets the
  // portable dispatcher under each method a less specific path might serve.
  for (let i = 0; i < all.length; i++) {
    if (lead[i] === undefined) continue
    const { path, pattern } = all[i]!
    for (const method of BUN_TABLE_METHODS) {
      if (below.has(pattern.segments.length + method))
        tableAt(path, pattern.segments)[method] ??= fallback
    }
  }
  return routes
}

function nativeParams(request: BunRequestWithParams) {
  return request.params ?? EMPTY_PARAMS
}

/** Adapt one route's compiled execution plan to Bun's already-matched request shape. Route
 * semantics remain in the plan; this closure only supplies native params and deadline fallback. */
export function compileBunNativeHandler<Ctx>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  method: string,
  paramNames: readonly string[],
  fused: FusedWebRunner | undefined,
  signal: AbortSignal | undefined,
  budget: RequestBudget | undefined,
  peer: PeerPlatform,
  fallback: BunNativeHandler,
  hookedPlatform?: (request: Request, server: BunPeerServer) => Platform<EnvOf<Ctx>>,
): BunNativeHandler {
  // This callback is reached only from Bun's compiled native route table. Bun has already parsed
  // the HTTP framing, so the JSON lane may retain its native fused `json()` parse without weakening
  // the portable/adapted source contract (those sources are never marked). Bun hands a GET or
  // HEAD slot no body, so it skips the symbol write on every request.
  const markFramed =
    method === "GET" || method === "HEAD" ? (): void => undefined : markTrustedBodyFraming
  // The direct native lanes bypass `runMatched`, so the route's transport byte cap must be
  // marked here too - otherwise a Bun `listen()` fused route would leave direct `c.req` body
  // reads uncapped. The fallback branches go through `fetchMatched` -> `runMatched`, which marks.
  const bodyLimit =
    entry.schema?.body === undefined || entry.program.authBeforeValidation
      ? entry.bodyLimit
      : undefined
  const hasQuerySchema = entry.schema?.query !== undefined
  // For a fused GET or HEAD with zero or one route parameter, read the match from Bun and call
  // the plan directly when there's no framing, origin guard, deadline, or response hook to apply.
  if (
    fused !== undefined &&
    signal !== undefined &&
    budget !== undefined &&
    (method === "GET" || method === "HEAD") &&
    paramNames.length <= 1 &&
    hookedPlatform === undefined &&
    state.onResponseHooks.length === 0 &&
    !state.acceptInboundDeadlines &&
    !entry.formOriginGuard
  ) {
    const key = paramNames[0]
    return (request, server) => {
      const params = key === undefined ? EMPTY_PARAMS : nativeParams(request)
      if (key !== undefined && unroutedParam(params[key])) return fallback(request, server)
      try {
        return fused(
          request,
          params,
          hasQuerySchema ? searchOfNativeRequest(request.url) : undefined,
          signal,
          budget,
          peer,
          true,
        )
      } catch (err) {
        return contextlessBareError(
          state,
          err,
          request,
          params,
          undefined,
          signal,
          budget,
          peer,
          state.wrapWebResponse,
        )
      }
    }
  }

  // The complete plan already preserves general validation, hooks, recovery, around, and ledgers.
  // When native admission is safe, use it directly even if the route has no closed-shape fusion.
  // Idempotency still needs runMatched's request preparation and is excluded from the table.
  const unguarded: FusedWebRunner | undefined =
    fused ??
    (signal && budget
      ? (source, params, search, activeSignal, activeBudget, platform, nativeContext) =>
          entry.execution.run(
            state,
            entry,
            source,
            params,
            search,
            activeSignal,
            activeBudget,
            platform,
            nativeContext,
            state.finalizeResponse,
            state.wrapWebResponse,
          )
      : undefined)
  const inner: FusedWebRunner | undefined =
    unguarded === undefined || !entry.formOriginGuard
      ? unguarded
      : (source, params, search, fusedSignal, fusedBudget, platform, nativeContext) =>
          crossSiteFormRefused(source, state.formOrigins)
            ? state.wrapWebResponse(plainError(403, "forbidden_origin"))
            : unguarded(source, params, search, fusedSignal, fusedBudget, platform, nativeContext)
  // The cap is never marked on a GET or HEAD, the only methods a GET or HEAD slot is handed, so those
  // slots skip the wrapper and its read of the method on every request.
  const capped: FusedWebRunner | undefined =
    inner === undefined || bodyLimit === undefined || method === "GET" || method === "HEAD"
      ? inner
      : (source, params, search, fusedSignal, fusedBudget, platform, nativeContext) => {
          const method = source.method
          if (method !== "GET" && method !== "HEAD") markTransportCap(source, bodyLimit)
          return inner(source, params, search, fusedSignal, fusedBudget, platform, nativeContext)
        }
  const nativeResponseHooks = state.onResponseHooks.length > 0 && state.bunNativeResponseHeadersOnly
  const runNative = (request: Request, params: Record<string, string>): MaybePromise<Response> => {
    let outcome: MaybePromise<Response>
    try {
      outcome = capped!(
        request,
        params,
        hasQuerySchema ? searchOfNativeRequest(request.url) : undefined,
        signal!,
        budget!,
        peer,
        true,
      )
    } catch (err) {
      // A synchronous render throw, as in runMatchedLanes.
      outcome = contextlessBareError(
        state,
        err,
        request,
        params,
        undefined,
        signal!,
        budget!,
        peer,
        state.wrapWebResponse,
      )
    }
    // With no hooks to run, Bun can consume the original Response or Promise directly.
    if (!nativeResponseHooks) return outcome
    return outcome instanceof Promise
      ? outcome.then((response) => applyOnResponseAndFinalize(state, response, request))
      : applyOnResponseAndFinalize(state, outcome, request)
  }
  if (paramNames.length === 0) {
    if (hookedPlatform !== undefined) {
      return (request, server) => {
        markFramed(request)
        return fetchMatchedHooked(
          state,
          request,
          entry,
          EMPTY_PARAMS,
          hookedPlatform(request, server),
        )
      }
    }
    if (capped === undefined) {
      return (request) => {
        markFramed(request)
        return fetchMatched(state, request, entry, EMPTY_PARAMS, peer)
      }
    }
    if (state.acceptInboundDeadlines) {
      return (request) => {
        markFramed(request)
        return request.headers.get(NIFRA_DEADLINE_HEADER) !== null
          ? fetchMatched(state, request, entry, EMPTY_PARAMS, peer)
          : runNative(request, EMPTY_PARAMS)
      }
    }
    return (request) => {
      markFramed(request)
      return runNative(request, EMPTY_PARAMS)
    }
  }

  const malformed =
    paramNames.length === 1
      ? (params: Record<string, string>) => unroutedParam(params[paramNames[0]!])
      : hasUnroutedParam
  if (hookedPlatform !== undefined) {
    return (request, server) => {
      markFramed(request)
      const params = nativeParams(request)
      if (malformed(params)) return fallback(request, server)
      return fetchMatchedHooked(state, request, entry, params, hookedPlatform(request, server))
    }
  }
  if (capped === undefined) {
    return (request, server) => {
      markFramed(request)
      const params = nativeParams(request)
      if (malformed(params)) return fallback(request, server)
      return fetchMatched(state, request, entry, params, peer)
    }
  }
  if (state.acceptInboundDeadlines) {
    return (request, server) => {
      markFramed(request)
      const params = nativeParams(request)
      if (malformed(params)) return fallback(request, server)
      return request.headers.get(NIFRA_DEADLINE_HEADER) !== null
        ? fetchMatched(state, request, entry, params, peer)
        : runNative(request, params)
    }
  }
  return (request, server) => {
    markFramed(request)
    const params = nativeParams(request)
    if (malformed(params)) return fallback(request, server)
    return runNative(request, params)
  }
}
