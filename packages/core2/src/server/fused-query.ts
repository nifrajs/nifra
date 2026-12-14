import type { FusedWebRunner, InternalHandler } from "../internal/route-execution.ts"
import type { StandardResult, StandardSchemaV1 } from "../schema/standard.ts"
import { fusedContext, respondFused } from "./fused-web.ts"
import { queryObjectOf } from "./query.ts"
import type { MaybePromise, RawContext } from "./request-types.ts"
import { toResponse } from "./respond.ts"
import { bareError } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { CONTEXT_SEARCH } from "./runtime-core.ts"
import { plainValidationError } from "./validation.ts"

/** The fused Web lane for routes with path params and/or a query schema: validate + handler + respond
 * in one closure, with no lifecycle promise when the validators and handler are sync. */
export function buildFusedQueryWeb<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  decorations: Record<PropertyKey, unknown> | undefined,
  querySchema: StandardSchemaV1 | undefined,
  paramsSchema: StandardSchemaV1 | undefined,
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
  const runHandler = (ctx: RawContext, value: unknown): MaybePromise<Response> => {
    if (querySchema !== undefined) ctx.query = value
    let result: unknown
    try {
      result = handler(ctx)
    } catch (err) {
      return logError(err, ctx)
    }
    if (result instanceof Promise) {
      return result.then(
        (settled) => respondFused(state, settled, ctx, state.onResponseHooks.length === 0),
        (err) => logError(err, ctx),
      )
    }
    return respondFused(state, result, ctx, state.onResponseHooks.length === 0)
  }
  const runQuery = (ctx: RawContext): MaybePromise<Response> => {
    if (querySchema === undefined) return runHandler(ctx, undefined)
    let validation: MaybePromise<StandardResult<unknown>>
    try {
      validation = querySchema["~standard"].validate(queryObjectOf(ctx[CONTEXT_SEARCH]))
    } catch (err) {
      return logError(err, ctx)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) =>
          settled.issues !== undefined
            ? state.wrapWebResponse(plainValidationError(settled.issues))
            : runHandler(ctx, settled.value),
        (err) => logError(err, ctx),
      )
    }
    if (validation.issues !== undefined)
      return state.wrapWebResponse(plainValidationError(validation.issues))
    return runHandler(ctx, validation.value)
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
    if (paramsSchema === undefined) return runQuery(ctx)
    let validation: MaybePromise<StandardResult<unknown>>
    try {
      validation = paramsSchema["~standard"].validate(ctx.params)
    } catch (err) {
      return logError(err, ctx)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) => {
          if (settled.issues !== undefined)
            return state.wrapWebResponse(plainValidationError(settled.issues))
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
          ctx.params = settled.value as Record<string, string>
          return runQuery(ctx)
        },
        (err) => logError(err, ctx),
      )
    }
    if (validation.issues !== undefined)
      return state.wrapWebResponse(plainValidationError(validation.issues))
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
    ctx.params = validation.value as Record<string, string>
    return runQuery(ctx)
  }
}
