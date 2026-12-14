import type {
  FusedBodyRunner,
  FusedWebRunner,
  InternalHandler,
  RawAfterHandle,
  RawBeforeHandle,
  RawDerive,
} from "../internal/route-execution.ts"
import type { RouteSchema } from "./context.ts"
import { buildFusedBodyWeb } from "./fused-body.ts"
import {
  compileFusedValidationStages,
  type FusedHooks,
  runFusedValidationStages,
  sharedStages,
  WEB_STAGES,
} from "./fused-validation.ts"
import { fusedContext, respondFused } from "./fused-web.ts"
import type { MaybePromise, RawContext } from "./request-types.ts"
import { fusedWebFail, fusedWebRouteFail } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { isResponseResult } from "./runtime-core.ts"
import { fusedWebStages } from "./web-stages.ts"

/**
 * Keep the common one-derive/one-before shape bound to its hooks. Inline its synchronous path to
 * avoid stage calls; retain helper closures only for promise continuations.
 */
export function buildFusedLifecycleWebSingle<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  derive: RawDerive,
  before: RawBeforeHandle,
  after: RawAfterHandle | undefined,
  maxBodyBytes: number,
): FusedWebRunner {
  const finishAfter = (transformed: unknown, ctx: RawContext): MaybePromise<Response> => {
    if (transformed instanceof Promise)
      return transformed.then(
        (value) => respondFused(state, value, ctx, state.onResponseHooks.length === 0),
        (err) => fusedWebFail(state, err, ctx),
      )
    return respondFused(state, transformed, ctx, state.onResponseHooks.length === 0)
  }
  const runAfter =
    after === undefined
      ? (result: unknown, ctx: RawContext): MaybePromise<Response> =>
          respondFused(state, result, ctx, state.onResponseHooks.length === 0)
      : (result: unknown, ctx: RawContext): MaybePromise<Response> => {
          let transformed: unknown
          try {
            transformed = after(result, ctx)
          } catch (err) {
            return fusedWebFail(state, err, ctx)
          }
          return finishAfter(transformed, ctx)
        }

  const runHandler = (ctx: RawContext): MaybePromise<Response> => {
    let result: unknown
    try {
      result = handler(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx),
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    return runAfter(result, ctx)
  }

  const runBefore = (ctx: RawContext): MaybePromise<Response> => {
    let early: unknown
    try {
      early = before(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (early instanceof Promise) return resumeBefore(early, ctx)
    if (early === undefined) return runHandler(ctx)
    return respondFused(state, early, ctx)
  }

  const resumeBefore = (early: Promise<unknown>, ctx: RawContext) =>
    early.then(
      (settled) => (settled === undefined ? runHandler(ctx) : respondFused(state, settled, ctx)),
      (err) => fusedWebFail(state, err, ctx),
    )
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

    let derived: unknown
    try {
      derived = derive(ctx)
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }
    if (derived instanceof Promise) {
      return derived.then(
        (settled) => {
          if (isResponseResult(settled) || settled instanceof Response)
            return respondFused(state, settled, ctx)
          try {
            Object.assign(ctx, settled)
          } catch (err) {
            return fusedWebFail(state, err, ctx)
          }
          return runBefore(ctx)
        },
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    if (isResponseResult(derived) || derived instanceof Response)
      return respondFused(state, derived, ctx)

    let early: unknown
    let result: unknown
    let transformed: unknown
    let handlerPromise: Promise<unknown> | undefined
    try {
      Object.assign(ctx, derived)
      early = before(ctx)
      if (early === undefined) {
        result = handler(ctx)
        if (result instanceof Promise) handlerPromise = result
        else if (after !== undefined) transformed = after(result, ctx)
      }
    } catch (err) {
      return fusedWebFail(state, err, ctx)
    }

    if (early instanceof Promise) return resumeBefore(early, ctx)
    if (early !== undefined) return respondFused(state, early, ctx)
    if (handlerPromise !== undefined) {
      return handlerPromise.then(
        (value) =>
          after === undefined
            ? respondFused(state, value, ctx, state.onResponseHooks.length === 0)
            : runAfter(value, ctx),
        (err) => fusedWebFail(state, err, ctx),
      )
    }
    if (after === undefined)
      return respondFused(state, result, ctx, state.onResponseHooks.length === 0)
    return finishAfter(transformed, ctx)
  }
}

export function buildFusedLifecycleWeb<Ctx>(
  state: RunnerHost<Ctx>,
  route: FusedHooks,
  runner: FusedBodyRunner,
  schema: RouteSchema | undefined,
  maxBodyBytes: number,
): FusedWebRunner {
  if (schema?.body !== undefined) return buildFusedBodyWeb(state, runner)
  const validationStages = compileFusedValidationStages(schema)
  if (
    validationStages.length === 0 &&
    route.errors.length === 0 &&
    route.decorations === undefined &&
    route.derives.length === 1 &&
    route.befores.length === 1 &&
    route.afters.length <= 1
  ) {
    const derive = route.derives[0]
    const before = route.befores[0]
    if (derive !== undefined && before !== undefined) {
      return buildFusedLifecycleWebSingle(
        state,
        route.handler,
        derive,
        before,
        route.afters[0],
        maxBodyBytes,
      )
    }
  }
  const runDerive = sharedStages(WEB_STAGES, state, route, (d, b, a) =>
    fusedWebStages(state, d, b, a),
  )
  const decorations = route.decorations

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
    if (validationStages.length === 0) return runDerive(ctx, route, 0)
    return runFusedValidationStages(
      validationStages,
      source,
      ctx,
      state.wrapWebResponse,
      (err) => fusedWebRouteFail(state, err, ctx, route),
      () => runDerive(ctx, route, 0),
    )
  }
}
