import { NIFRA_DEADLINE_HEADER, type RequestBudget } from "../budget.ts"
import type { FusedWebRunner, RouteEntry } from "../internal/route-execution.ts"
import { EMPTY_PARAMS } from "../router/router.ts"
import { contextlessBareError } from "./bare-runner.ts"
import { markTransportCap, markTrustedBodyFraming } from "./body.ts"
import { crossSiteFormRefused } from "./body-lane.ts"
import type { Platform } from "./context.ts"
import { fetchMatched, fetchMatchedHooked } from "./dispatch.ts"
import { plainError } from "./http.ts"
import type { BunNativeHandler, BunPeerServer, BunRequestWithParams } from "./native-table.ts"
import { hasUnroutedParam, searchOfNativeRequest, unroutedParam } from "./native-target.ts"
import type { PeerPlatform } from "./request-context.ts"
import type { MaybePromise } from "./request-types.ts"
import { applyOnResponseAndFinalize } from "./response-finalization.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { EnvOf } from "./runtime-flags.ts"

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
