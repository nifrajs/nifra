import { renderBareError } from "./bare-error-lane.ts"
import { type Finalize, type FusedHooks, responseSet, type Wrap } from "./fused-validation.ts"
import type { MaybePromise, RawContext } from "./request-types.ts"
import { fusedRespond } from "./respond.ts"
import { logRequestError, runErrorHooks } from "./response-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { isResponseResult } from "./runtime-core.ts"

/** The thrown-value render of the Web fused lifecycle lanes for a route with no error hooks: a
 * `Response` is control flow, anything else is logged and answered with a plain 500. */
export function fusedWebFail<Ctx>(state: RunnerHost<Ctx>, err: unknown, ctx: RawContext): Response {
  return bareError(state, err, ctx, state.finalizeResponse, state.wrapWebResponse)
}

/** `fusedWebFail` for a fused route that may have error hooks. */
export function fusedWebRouteFail<Ctx>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  route: FusedHooks,
): MaybePromise<Response> {
  return fusedFail(state, err, ctx, route, state.finalizeResponse, state.wrapWebResponse)
}

/** The thrown-value render of a fused lifecycle route. A `Response` or `status(...)` is control flow
 * that no error hook sees, unless it cannot render, which is a fault like any other. Anything else
 * goes to the route's error hooks; with none it is logged and answered with a plain 500. */
export function fusedFail<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  route: FusedHooks,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  if (route.errors.length === 0) return bareError(state, err, ctx, finalize, wrapResponse)
  let fault = err
  if (err instanceof Response || isResponseResult(err)) {
    try {
      return finalize(err, responseSet(ctx), ctx)
    } catch (renderError) {
      fault = renderError
    }
  }
  return runErrorHooks(
    state,
    route.errors,
    undefined,
    fault,
    ctx,
    (result, set) => finalize(result, set, ctx),
    wrapResponse,
  )
}

/** `respondFused` for a fused lifecycle route, whose failures reach its error hooks. */
export function respondHooks<Ctx>(
  state: RunnerHost<Ctx>,
  result: unknown,
  ctx: RawContext,
  route: FusedHooks,
  unstamped?: boolean,
): MaybePromise<Response> {
  try {
    return fusedRespond(result, ctx, state.responseBodyTag, state.staticResponseHeaders, unstamped)
  } catch (err) {
    return fusedWebRouteFail(state, err, ctx, route)
  }
}

export function bareError<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
): T {
  // The thrown-value contract lives in `bare-error-lane.ts`, one source of truth for both this
  // lane and the fused body runner. `responseSet` and the logger are injected because they reach
  // into class state; the closure is allocated only on the throw path, never on the hot lane.
  return renderBareError(
    err,
    ctx,
    finalize,
    responseSet,
    (e, c) => logRequestError(state, e, c),
    wrapResponse,
  )
}
