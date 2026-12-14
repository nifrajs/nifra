import type {
  FusedBodyRunner,
  FusedWebRunner,
  InternalHandler,
} from "../internal/route-execution.ts"
import type { StandardResult, StandardSchemaV1 } from "../schema/standard.ts"
import { type Finalize, responseSet, type Wrap } from "./fused-validation.ts"
import { fusedContext } from "./fused-web.ts"
import { readBodyFramedNow } from "./request-context.ts"
import type { MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import { bareError } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { HandlerResult } from "./runtime-core.ts"
import { plainValidationError } from "./validation.ts"

/** Compile the eligible body route's params → parser → validator → handler continuation once. The
 * bounded parser remains shared with the generic lane; only the route-invariant entry lookups and
 * lifecycle dispatch disappear from the common synchronous-validator/synchronous-handler case. */
export function buildFusedBodyRunner<Ctx>(
  state: RunnerHost<Ctx>,
  handler: InternalHandler,
  bodySchema: StandardSchemaV1,
  paramsSchema: StandardSchemaV1 | undefined,
  decorations: Record<PropertyKey, unknown> | undefined,
  maxBodyBytes: number,
): FusedBodyRunner {
  const logError = <T>(
    err: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): T => bareError(state, err, ctx, finalize, wrapResponse)

  const runHandler = <T>(
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    if (decorations !== undefined) Object.assign(ctx, decorations)
    let output: MaybePromise<HandlerResult>
    try {
      output = handler(ctx)
    } catch (err) {
      return logError(err, ctx, finalize, wrapResponse)
    }
    if (output instanceof Promise) {
      return output.then(
        (result) => {
          try {
            return finalize(result, responseSet(ctx), ctx)
          } catch (err) {
            return logError(err, ctx, finalize, wrapResponse)
          }
        },
        (err) => logError(err, ctx, finalize, wrapResponse),
      )
    }
    try {
      return finalize(output, responseSet(ctx), ctx)
    } catch (err) {
      return logError(err, ctx, finalize, wrapResponse)
    }
  }

  const runValidated = <T>(
    result: StandardResult<unknown>,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    if (result.issues !== undefined) return wrapResponse(plainValidationError(result.issues))
    ctx.body = result.value
    return runHandler(ctx, finalize, wrapResponse)
  }

  const runParsed = <T>(
    parsed: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    let validation: ReturnType<(typeof bodySchema)["~standard"]["validate"]>
    try {
      validation = bodySchema["~standard"].validate(parsed)
    } catch (err) {
      return logError(err, ctx, finalize, wrapResponse)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) => {
          try {
            return runValidated(settled, ctx, finalize, wrapResponse)
          } catch (err) {
            return logError(err, ctx, finalize, wrapResponse)
          }
        },
        (err) => logError(err, ctx, finalize, wrapResponse),
      )
    }
    try {
      return runValidated(validation, ctx, finalize, wrapResponse)
    } catch (err) {
      return logError(err, ctx, finalize, wrapResponse)
    }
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
      (parsed) => runParsed(parsed, ctx, finalize, wrapResponse),
      wrapResponse,
      (err) => logError(err, ctx, finalize, wrapResponse),
      bodySchema,
      state.formOrigins,
    )

  return (
    source,
    params,
    search,
    signal,
    budget,
    platform,
    nativeContext,
    finalize,
    wrapResponse,
  ) => {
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
    if (paramsSchema === undefined) return readBody(source, ctx, finalize, wrapResponse)
    let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
    try {
      validation = paramsSchema["~standard"].validate(ctx.params)
    } catch (err) {
      return logError(err, ctx, finalize, wrapResponse)
    }
    if (validation instanceof Promise) {
      return validation.then(
        (settled) => {
          if (settled.issues !== undefined)
            return wrapResponse(plainValidationError(settled.issues))
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
          ctx.params = settled.value as Record<string, string>
          return readBody(source, ctx, finalize, wrapResponse)
        },
        (err) => logError(err, ctx, finalize, wrapResponse),
      )
    }
    if (validation.issues !== undefined)
      return wrapResponse(plainValidationError(validation.issues))
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route's params schema defines this validated output; RawContext erases its route-specific type.
    ctx.params = validation.value as Record<string, string>
    return readBody(source, ctx, finalize, wrapResponse)
  }
}

/** Web adapter wrapper for the shared body runner. Node passes its native finalizer directly through
 * the execution plan, while Web needs the live context to preserve lazy `c.set` controls. */
export function buildFusedBodyWeb<Ctx>(
  state: RunnerHost<Ctx>,
  body: FusedBodyRunner,
): FusedWebRunner {
  return (source, params, search, signal, budget, platform, nativeContext) =>
    body(
      source,
      params,
      search,
      signal,
      budget,
      platform,
      nativeContext,
      state.finalizeResponse,
      state.wrapWebResponse,
    )
}
