import type { CatalogRoute } from "../internal/route-catalog.ts"
import { compileRoutePattern, type RoutePatternSegment } from "../router/pattern.ts"
import type { Method } from "../router/router.ts"
import type { Platform } from "./context.ts"
import { plainStaticResponse } from "./declarative-routes.ts"
import { underMountPrefix } from "./mount-prefix.ts"
import { compileBunNativeHandler } from "./native.ts"
import {
  BUN_TABLE_METHODS,
  type BunNativeHandler,
  type BunNativeMethodTable,
  type BunNativeRoutes,
  type BunPeerServer,
  bunTablePath,
  mayShareRequest,
  outranks,
} from "./native-table.ts"
import { requestTarget } from "./native-target.ts"
import type { PeerPlatform } from "./request-context.ts"
import type { RunnerHost } from "./runner-host.ts"
import { getNeverAbortSignal, getUnboundedRequestBudget } from "./runtime-core.ts"
import type { EnvOf } from "./runtime-flags.ts"
import { createStaticResponse } from "./static-response.ts"

function isNativeMethod(method: string): method is Method {
  const supported: readonly string[] = BUN_TABLE_METHODS
  return supported.includes(method)
}
export function buildBunNativeRoutes<Ctx>(
  state: RunnerHost<Ctx>,
  fallback: BunNativeHandler,
  peer: PeerPlatform,
  platformFor?: (request: Request, server: BunPeerServer) => Platform<EnvOf<Ctx>>,
  allowStaticResponses = true,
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
  // A response value skips every request callback, so every policy that could inspect it must be
  // absent. `transportMayAnswer` (declarative-routes.ts) states the same gate for uWS; a test keeps
  // the two equal. It is repeated here because sharing it adds bytes to every app's bundle.
  const mayUseStaticResponse =
    allowStaticResponses &&
    !state.validateHost &&
    !state.normalizeTarget &&
    state.requestTimeoutMs === 0 &&
    !state.acceptInboundDeadlines &&
    state.capacityGate === undefined &&
    state.onRequestHooks.length === 0 &&
    state.onResponseHooks.length === 0 &&
    state.onResponseFinalizedHooks.length === 0 &&
    state.staticResponseHeaders === undefined &&
    state.responseBodyTag === undefined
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
