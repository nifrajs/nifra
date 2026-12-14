import type { FusedBodyRunner } from "../internal/route-execution.ts"
import type { StandardResult } from "../schema/standard.ts"
import type { RouteSchema } from "./context.ts"
import {
  compileFusedValidationStages,
  type Finalize,
  type FusedHooks,
  NODE_STAGES,
  runFusedValidationStages,
  sharedStages,
  type Wrap,
} from "./fused-validation.ts"
import { fusedContext } from "./fused-web.ts"
import { fusedNodeStages } from "./node-stages.ts"
import { readBodyFramedNow } from "./request-context.ts"
import type { MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import { fusedFail } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { plainValidationError } from "./validation.ts"

/**
 * The Node-direct twin of `buildFusedLifecycleWeb`: the same steps, finalizing through the
 * caller's own `finalize` (the Node outcome on the direct lane) instead of building a `Response`, so
 * the `!webFast` dispatcher runs these routes in one frame rather than the generic program. A
 * terminal `finalize` throw (an unstringifiable handler return on the Node lane) is caught as
 * `finishLifecycleContract` catches it; the body's 415/400 renders take `wrapResponse` directly.
 */
export function buildFusedLifecycleRunner<Ctx>(
  state: RunnerHost<Ctx>,
  route: FusedHooks,
  schema: RouteSchema | undefined,
  maxBodyBytes: number,
): FusedBodyRunner {
  const validationStages = compileFusedValidationStages(schema)
  const bodySchema = schema?.body
  const runDerive = sharedStages(NODE_STAGES, state, route, (d, b, a) =>
    fusedNodeStages(state, d, b, a),
  )
  const decorations = route.decorations

  type Continue = <T>(
    source: RequestSource,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ) => MaybePromise<T>
  const start =
    (stages: typeof validationStages, next: Continue): FusedBodyRunner =>
    (source, params, search, signal, budget, platform, nativeContext, finalize, wrapResponse) => {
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
      if (stages.length === 0) return next(source, ctx, finalize, wrapResponse)
      return runFusedValidationStages(
        stages,
        source,
        ctx,
        wrapResponse,
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
        () => next(source, ctx, finalize, wrapResponse),
      )
    }
  if (bodySchema === undefined)
    return start(validationStages, (_, ctx, finalize, wrapResponse) =>
      runDerive(ctx, route, finalize, wrapResponse, 0),
    )
  const queryIndex =
    schema?.query === undefined ? validationStages.length : validationStages.length - 1
  const beforeBodyStages = validationStages.slice(0, queryIndex)
  const afterBodyStages = validationStages.slice(queryIndex)
  const runAfterBody = <T>(
    source: RequestSource,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> =>
    afterBodyStages.length === 0
      ? runDerive(ctx, route, finalize, wrapResponse, 0)
      : runFusedValidationStages(
          afterBodyStages,
          source,
          ctx,
          wrapResponse,
          (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          () => runDerive(ctx, route, finalize, wrapResponse, 0),
        )

  const onParsed = <T>(
    source: RequestSource,
    parsed: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
    try {
      validation = bodySchema["~standard"].validate(parsed)
    } catch (err) {
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) => {
          if (settled.issues !== undefined)
            return wrapResponse(plainValidationError(settled.issues))
          ctx.body = settled.value
          return runAfterBody(source, ctx, finalize, wrapResponse)
        },
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
      )
    }
    if (validation.issues !== undefined)
      return wrapResponse(plainValidationError(validation.issues))
    ctx.body = validation.value
    return runAfterBody(source, ctx, finalize, wrapResponse)
  }
  const readBody = <T>(
    source: RequestSource,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> =>
    readBodyFramedNow(
      source,
      maxBodyBytes,
      state.protoPoisoning,
      (parsed) => onParsed(source, parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
      bodySchema,
      state.formOrigins,
    )

  return start(beforeBodyStages, readBody)
}
