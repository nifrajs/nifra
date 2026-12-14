import { authenticateMount } from "../internal/route-program.ts"
import { decodeRouteParams } from "../router/pattern.ts"
import { EMPTY_PARAMS } from "../router/router.ts"
import { isAuthenticatedRequest, markAuthenticatedRequest } from "./auth.ts"
import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import { thenMaybe } from "./hook-audit.ts"
import { type HookDeadline, hookDeadlineExpired } from "./hook-deadline.ts"
import { isRoutableMethod, plainError } from "./http.ts"
import { runMatched } from "./matched-runner.ts"
import { stripMountPrefix, underMountPrefix } from "./mount-prefix.ts"
import type { FetchMount, MatchedRoute } from "./native-table.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { requestOf } from "./runtime-core.ts"
import type { EnvOf } from "./runtime-flags.ts"

/**
 * Route → build context → run. Synchronous through to the handler for a **bare** route
 * (selected by its compiled plan), so a sync handler produces its result with zero promise allocations;
 * routes with validation/hooks keep the full compiled route program, unchanged.
 */
export function routeAndRun<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  matched?: MatchedRoute,
  hookDeadline?: HookDeadline,
): MaybePromise<T> {
  if (hookDeadlineExpired(hookDeadline)) return onTimeout()
  if (matched !== undefined) {
    return runMatched(
      state,
      source,
      platform,
      matched.entry,
      matched.params,
      undefined,
      finalize,
      wrapResponse,
      onTimeout,
      webFast,
      hookDeadline,
    )
  }
  // Native delimiter searches keep path/query splitting out of a character-by-character JS loop.
  // Keep the slices in locals instead of allocating the public helper's pathname/search pair.
  let pathname: string
  let search: string
  // Read the source's split ONCE. `urlParts` is an accessor on the Node request sources that
  // rescans the target and allocates a fresh pair every time it is touched, so testing it and then
  // reading each half through the accessor scanned the URL three times per request and threw two
  // of the three pairs away immediately.
  const parts = source.urlParts
  if (parts !== undefined) {
    pathname = parts.pathname
    search = parts.search
  } else {
    const rawUrl = source.url
    const schemeEnd = rawUrl.indexOf("://")
    const start = schemeEnd === -1 ? rawUrl.indexOf("/") : rawUrl.indexOf("/", schemeEnd + 3)
    if (start === -1) {
      pathname = "/"
      search = ""
    } else {
      const fragment = rawUrl.indexOf("#", start)
      const searchEnd = fragment === -1 ? rawUrl.length : fragment
      const question = rawUrl.indexOf("?", start)
      const searchStart = question !== -1 && question < searchEnd ? question : -1
      const pathEnd = searchStart === -1 ? searchEnd : searchStart
      pathname = rawUrl.slice(start, pathEnd)
      search = searchStart === -1 ? "" : rawUrl.slice(searchStart, searchEnd)
    }
  }
  // Explicit composed mounts run before the parent's route table. This is what lets an SSR shell
  // mount an API at `/api` without its catch-all page route swallowing the request. Legacy
  // `mountFetch()` stays behind typed routes and is checked in the existing branch below.
  if (state.preRouteMountCount > 0) {
    const mounted = fetchMount(state, pathname, source, platform, true)
    if (mounted !== undefined) {
      if (
        webFast &&
        wrapResponse === state.wrapWebResponse &&
        state.staticResponseHeaders === undefined
      ) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: webFast makes T a Web Response, and the wrapper would return it unchanged without static headers.
        return mounted as MaybePromise<T>
      }
      return mounted instanceof Promise
        ? mounted.then((response) => wrapResponse(response))
        : wrapResponse(mounted)
    }
  }

  const match = state.catalog.find(source.method, pathname)
  if (!match.found) {
    const mounted = fetchMount(state, pathname, source, platform, false)
    if (mounted !== undefined) {
      if (
        webFast &&
        wrapResponse === state.wrapWebResponse &&
        state.staticResponseHeaders === undefined
      ) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: webFast makes T a Web Response, and the wrapper would return it unchanged without static headers.
        return mounted as MaybePromise<T>
      }
      return mounted instanceof Promise
        ? mounted.then((response) => wrapResponse(response))
        : wrapResponse(mounted)
    }
    if (match.reason === "method-not-allowed") {
      return wrapResponse(
        // Lowercase on purpose: a plain render's headers go into the node outcome record verbatim,
        // and every other name in that record is lowercase (the Web lane normalizes either way).
        plainError(405, "method_not_allowed", { allow: match.allowed.join(", ") }),
      )
    }
    const lane = state.notFoundLane
    return lane === undefined
      ? wrapResponse(plainError(404, "not_found"))
      : lane(state, source, pathname, platform, wrapResponse, onTimeout)
  }

  // Inspect only captured values for escapes. Scanning the full pathname repeated work the router
  // already did and made every plain dynamic route pay for unrelated static path bytes.
  const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
  if (params === null) {
    return wrapResponse(plainError(400, "malformed_path"))
  }

  return runMatched(
    state,
    source,
    platform,
    match.payload,
    params,
    search,
    finalize,
    wrapResponse,
    onTimeout,
    webFast,
    hookDeadline,
  )
}

export function fetchMount<Ctx>(
  state: RunnerHost<Ctx>,
  pathname: string,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  beforeRoutes: boolean,
): MaybePromise<Response> | undefined {
  if (state.fetchMounts.length === 0 || !isRoutableMethod(source.method)) return undefined
  for (let i = 0; i < state.fetchMounts.length; i++) {
    const mount = state.fetchMounts[i]!
    if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path)) {
      return runFetchMount(state, mount, source, requestOf(source), platform, pathname, i + 1)
    }
  }
  return undefined
}

export function runFetchMount<Ctx>(
  state: RunnerHost<Ctx>,
  mount: FetchMount<EnvOf<Ctx>>,
  source: RequestSource,
  request: Request,
  platform: Platform<EnvOf<Ctx>> | undefined,
  pathname: string,
  next: number,
): MaybePromise<Response> {
  // Refusals from the mount's own gate never enter the child's 404 fallthrough.
  if (mount.authStages.length > 0) {
    return thenMaybe(
      authenticateMount(mount.authStages, request, platform, state.logger),
      (refusal) =>
        refusal ?? callFetchMount(state, mount, source, request, platform, pathname, next),
    )
  }
  return callFetchMount(state, mount, source, request, platform, pathname, next)
}

export function callFetchMount<Ctx>(
  state: RunnerHost<Ctx>,
  mount: FetchMount<EnvOf<Ctx>>,
  source: RequestSource,
  request: Request,
  platform: Platform<EnvOf<Ctx>> | undefined,
  pathname: string,
  next: number,
): MaybePromise<Response> {
  const reused = mount.stripPrefix ? mount.wsPassed?.get(request) : undefined
  const childRequest = mount.stripPrefix
    ? (reused ?? stripMountPrefix(request, mount.path))
    : request
  if ("trailers" in source && !("trailers" in childRequest)) {
    Object.defineProperty(childRequest, "trailers", { get: () => source.trailers })
  }
  // HTTP authentication may have marked the original since the WebSocket pass.
  if (reused !== undefined && isAuthenticatedRequest(request)) markAuthenticatedRequest(reused)

  const outcome = mount.handler(childRequest, platform)
  const method = source.method
  // A one-shot request body cannot be replayed through a second mount.
  if (!mount.fallbackOn404 || (method !== "GET" && method !== "HEAD" && method !== "OPTIONS")) {
    return outcome
  }
  return thenMaybe(outcome, (response) => {
    if (response.status !== 404) return response
    for (let i = next; i < state.fetchMounts.length; i++) {
      const candidate = state.fetchMounts[i]!
      if (
        candidate.beforeRoutes === mount.beforeRoutes &&
        underMountPrefix(pathname, candidate.path)
      ) {
        return runFetchMount(state, candidate, source, request, platform, pathname, i + 1)
      }
    }
    return response
  })
}
