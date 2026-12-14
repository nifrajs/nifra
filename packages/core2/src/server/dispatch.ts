import type { RouteEntry } from "../internal/route-execution.ts"
import { admitGated } from "./admission.ts"
import { NIFRA_PLATFORM_CLIENT_IP_DERIVED, resolveClientIp } from "./client-ip.ts"
import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import { sealHookAudit, unsealedHookAudits } from "./hook-audit.ts"
import { isRoutableMethod } from "./http.ts"
import { runMatched } from "./matched-runner.ts"
import { takeResponseRequest } from "./node-context.ts"
import { canUseNodeRequestHooks, runWithNodeRequest } from "./node-request.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { applyOnResponseAndFinalize } from "./response-finalization.ts"
import { routeAndRun } from "./routing.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { requestOf } from "./runtime-core.ts"
import type { EnvOf } from "./runtime-flags.ts"
import { runWithOnRequest } from "./web-request.ts"

export function fetchSource<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  // Seal once on the first request so test servers (no `listen()`) still get the dead-hook check.
  // After that it is one integer compare; the literal stays so a production define drops the branch.
  if (unsealedHookAudits !== 0 && process.env.NODE_ENV !== "production")
    sealHookAudit(state, state.catalog.size, state.wsRoutes.length, state.logger)
  // Off path (default): straight through - one property check, no closure, no promise.
  if (state.capacityGate === undefined) return fetchSourceInner(state, source, platform)
  return admitGated(state, requestOf(source), () => fetchSourceInner(state, source, platform))
}

export function fetchSourceInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  // Non-`async` on purpose: `dispatch` may return a `Response` *synchronously* (the bare-route fast
  // path, selected by the compiled execution plan), and an `async fetch` would wrap every such result in a redundant
  // promise + microtask. Returning `Response | Promise<Response>` matches Web/edge handlers, while
  // `await app.fetch(...)` continues to work exactly as before.
  const outcome = dispatch<Ctx, Response>(
    state,
    source,
    platform,
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
  )
  return finishWebRequest(state, source, outcome)
}

/** Web response path when Bun already matched the route. The lifecycle and response hooks remain
 * exactly the same as `fetchSource`; only portable URL scanning + trie lookup are skipped. */
export function fetchMatched<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform,
): MaybePromise<Response> {
  if (state.capacityGate === undefined) {
    return fetchMatchedInner(state, source, entry, params, platform)
  }
  return admitGated(state, requestOf(source), () =>
    fetchMatchedInner(state, source, entry, params, platform),
  )
}

/** `fetchMatched` for an app whose `onRequest` hooks run before the route does: the hooks see
 * the request first, and the route Bun matched runs unless one of them replaced the request. */
export function fetchMatchedHooked<Ctx>(
  state: RunnerHost<Ctx>,
  source: Request,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  if (state.capacityGate === undefined) {
    return fetchMatchedHookedInner(state, source, entry, params, platform)
  }
  return admitGated(state, source, () =>
    fetchMatchedHookedInner(state, source, entry, params, platform),
  )
}

export function fetchMatchedHookedInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: Request,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform<EnvOf<Ctx>>,
): MaybePromise<Response> {
  const outcome = runWithOnRequest<Ctx, Response>(
    state,
    source,
    trustedPlatform(state, source, platform),
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
    { entry, params },
  )
  return finishWebRequest(state, source, outcome)
}

export function fetchMatchedInner<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  entry: RouteEntry,
  params: Record<string, string>,
  platform: Platform,
): MaybePromise<Response> {
  const outcome = runMatched(
    state,
    source,
    platform,
    entry,
    params,
    undefined,
    state.finalizeResponse,
    state.wrapWebResponse,
    state.webResponseTimeout,
    true,
  )
  if (state.onResponseHooks.length === 0 && state.onResponseFinalizedHooks.length === 0) {
    return outcome
  }
  return outcome instanceof Promise
    ? outcome.then((response) => applyOnResponseAndFinalize(state, response, requestOf(source)))
    : applyOnResponseAndFinalize(state, outcome, requestOf(source))
}

export function finishWebRequest<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  outcome: MaybePromise<Response>,
): MaybePromise<Response> {
  if (state.onResponseHooks.length === 0 && state.onResponseFinalizedHooks.length === 0) {
    return outcome
  }
  return outcome instanceof Promise
    ? outcome.then((response) =>
        applyOnResponseAndFinalize(state, response, takeResponseRequest(state, source)),
      )
    : applyOnResponseAndFinalize(state, outcome, takeResponseRequest(state, source))
}

export function dispatch<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
): MaybePromise<T> {
  // Resolve the trust declaration into the platform's `clientIp` ONCE, here at the shared funnel, so
  // `c.clientIp` (and every hook/derive downstream) sees the derived caller. No config ⇒ the raw
  // socket peer the adapter supplied passes through untouched (a one-property no-op on the hot path).
  // A platform an enclosing nifra server already resolved (an in-process call from an SSR loader)
  // keeps its `clientIp`: the synthesized request carries none of the visitor's forwarding headers.
  const resolved = trustedPlatform(state, source, platform)
  // onRequest hooks may be async, so a hooked app takes the async path; with no hooks (the common
  // case) routing stays synchronous, letting a bare route resolve with no lifecycle promise at all.
  // A token no route can be registered under skips the hooks as well: it cannot match, so routing
  // answers it 404 or 405 and no hook reads a method string it would misjudge.
  if (state.onRequestHooks.length === 0 || !isRoutableMethod(source.method)) {
    return routeAndRun(state, source, resolved, finalize, wrapResponse, onTimeout, webFast)
  }
  const hooked = state.wsHookedPasses?.get(source)
  if (hooked !== undefined) {
    const request = requestOf(source)
    state.wsHookedPasses?.delete(request)
    state.responseRequests.set(request, hooked)
    return routeAndRun(state, hooked, resolved, finalize, wrapResponse, onTimeout, webFast)
  }
  if (!webFast && canUseNodeRequestHooks(state)) {
    return runWithNodeRequest(state, source, resolved, finalize, wrapResponse, onTimeout)
  }
  return runWithOnRequest(state, source, resolved, finalize, wrapResponse, onTimeout, webFast)
}

export function trustedPlatform<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
): Platform<EnvOf<Ctx>> | undefined {
  return state.clientIpTrust === undefined ||
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The derived address marker is private to the platform adapter and absent on raw bindings.
    (platform as { [NIFRA_PLATFORM_CLIENT_IP_DERIVED]?: unknown } | undefined)?.[
      NIFRA_PLATFORM_CLIENT_IP_DERIVED
    ] === true
    ? platform
    : deriveClientIp(state, source, platform)
}

/**
 * The shared lifecycle, generic over how the final value is rendered: `finalize` turns a handler's
 * result + `set` into the output `T` (`toResponse` → a Web `Response`; `toNodeOutcome` → node-direct
 * primitives), `wrapResponse` lifts an early/error `Response` into that same `T`, and `onTimeout`
 * produces the 503. The Web `fetch` and `resolveNode` are thin callers over this one routing +
 * context + lifecycle implementation - no duplication across the trust boundary.
 */
/** Apply the `clientIp` trust declaration to the adapter's raw socket peer, returning a platform
 * whose `clientIp` is the derived caller. Only called when a trust declaration is configured. */
export function deriveClientIp<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform<EnvOf<Ctx>> | undefined,
): Platform<EnvOf<Ctx>> | undefined {
  const derived = resolveClientIp(platform?.clientIp, requestOf(source), state.clientIpTrust)
  return { ...platform, clientIp: derived }
}
