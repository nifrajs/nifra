import type { RequestBudget } from "../budget.ts"
import type { FusedWebRunner, InternalHandler } from "../internal/route-execution.ts"
import type { Platform } from "./context.ts"
import { RequestContext } from "./request-context.ts"
import type { RawContext, RequestSource } from "./request-types.ts"
import { fusedRespond, fusedRespondNoSet, toResponse } from "./respond.ts"
import { bareError } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { requestOf } from "./runtime-core.ts"
import type { ContextlessHandler } from "./runtime-flags.ts"

/** Bare-route error rendering - identical to the compiled route program's catch minus the (absent) onError
 * loop: a thrown `Response` is returned as deliberate control flow; anything else is logged + 500. */
/**
 * Build a route's fused Web renderer. Composition happens once at
 * registration; the returned closure is what every request to the route runs. Behavior is
 * byte-identical to the generic `runBare`/`runContextlessBare` + `toResponse` pair - same
 * decoration order, same error routing (thrown `Response` = control flow; anything else logs and
 * 500s), same respond semantics (the lifecycle parity suite pins it).
 */
export function buildFusedWeb<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  decorations: Record<PropertyKey, unknown> | undefined,
  contextless: boolean,
  maxBodyBytes: number,
): FusedWebRunner {
  // Same thrown-value contract as the generic lane (`bare-error-lane.ts` via `bareError`); the fused
  // lane only injects its renderer, so a thrown `status(...)` and the flat 500 fold in static headers
  // through `wrapWebResponse`. One source of truth for the error surface, no per-lane copy to drift.
  const logError = (err: unknown, ctx: RawContext): Response =>
    bareError(
      state,
      err,
      ctx,
      (result, set) => state.wrapWebResponse(toResponse(result, set)),
      state.wrapWebResponse,
    )
  if (contextless && decorations === undefined) {
    // `() => ...` can't observe the context - skip allocating one entirely (errors still build
    // one for the structured log, exactly like runContextlessBare).
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The zero-parameter check above allows calling this handler without allocating a context.
    const contextlessHandler = handler as ContextlessHandler
    const fail = (
      err: unknown,
      source: RequestSource,
      params: Record<string, string>,
      search: string | undefined,
      signal: AbortSignal,
      budget: RequestBudget,
      platform: Platform | undefined,
      nativeContext: boolean,
    ): Response =>
      logError(
        err,
        nativeContext
          ? RequestContext.native(
              source,
              params,
              search,
              maxBodyBytes,
              platform,
              state.protoPoisoning,
            )
          : new RequestContext(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              maxBodyBytes,
              state.protoPoisoning,
            ),
      )
    return (source, params, search, signal, budget, platform, nativeContext) => {
      let result: unknown
      try {
        result = contextlessHandler()
      } catch (err) {
        return fail(err, source, params, search, signal, budget, platform, nativeContext)
      }
      if (result instanceof Promise) {
        return result.then(
          (value) => {
            // A synchronous render throw reaches runMatchedLanes; this one would reject.
            try {
              return fusedRespondNoSet(
                value,
                state.responseBodyTag,
                state.staticResponseHeaders,
                state.onResponseHooks.length === 0,
                state.onResponseHooks.length === 0 ? undefined : requestOf(source),
              )
            } catch (err) {
              return fail(err, source, params, search, signal, budget, platform, nativeContext)
            }
          },
          (err) => fail(err, source, params, search, signal, budget, platform, nativeContext),
        )
      }
      return fusedRespondNoSet(
        result,
        state.responseBodyTag,
        state.staticResponseHeaders,
        state.onResponseHooks.length === 0,
        state.onResponseHooks.length === 0 ? undefined : requestOf(source),
      )
    }
  }
  return (source, params, search, signal, budget, platform, nativeContext) => {
    const ctx = fusedContext(
      state,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      maxBodyBytes,
    )
    if (decorations !== undefined) Object.assign(ctx, decorations)
    let result: unknown
    try {
      result = handler(ctx)
    } catch (err) {
      return logError(err, ctx)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => respondFused(state, value, ctx, state.onResponseHooks.length === 0),
        (err) => logError(err, ctx),
      )
    }
    return fusedRespond(
      result,
      ctx,
      state.responseBodyTag,
      state.staticResponseHeaders,
      state.onResponseHooks.length === 0,
    )
  }
}

/** A fused Web lane's render in an async continuation, where a result that cannot be rendered
 * must fail like a handler throw; a synchronous render throw reaches `runMatchedLanes`. */
export function fusedContext<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  nativeContext: boolean,
  maxBodyBytes: number,
): RequestContext {
  return nativeContext
    ? RequestContext.native(source, params, search, maxBodyBytes, platform, state.protoPoisoning)
    : new RequestContext(
        source,
        params,
        search,
        signal,
        budget,
        platform,
        maxBodyBytes,
        state.protoPoisoning,
      )
}

export function respondFused<Ctx>(
  state: RunnerHost<Ctx>,
  result: unknown,
  ctx: RawContext,
  unstamped?: boolean,
): Response {
  try {
    return fusedRespond(result, ctx, state.responseBodyTag, state.staticResponseHeaders, unstamped)
  } catch (err) {
    return bareError(
      state,
      err,
      ctx,
      (value, set) => state.wrapWebResponse(toResponse(value, set)),
      state.wrapWebResponse,
    )
  }
}
