import type { RouteEntry } from "../internal/route-execution.ts"
import type { StandardIssue, StandardResult } from "../schema/standard.ts"
import type { Context } from "./context.ts"
import { responseSet, type Wrap } from "./fused-validation.ts"
import { plainError } from "./http.ts"
import type { MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import { handleLifecycleError } from "./response-errors.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import type { ResponseResult } from "./runtime-core.ts"
import { plainValidationError } from "./validation.ts"
import { readAndValidateBody } from "./validation-recovery.ts"

/** Validate + run the handler for the bodyOnly path - shared by the inline fast path and the
 * streaming fallback. A method (not per-request closures) so the hot path allocates nothing
 * beyond the one `.then` continuation. */
export function finishBodyOnly<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  parsed: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  try {
    const bodySchema = entry.schema!.body!
    const validation = bodySchema["~standard"].validate(parsed)
    if (validation instanceof Promise) {
      return awaitValidation(state, entry, "body", validation, ctx, finalize, wrapResponse)
    }
    const outcome = applyValidatedInput(
      state,
      entry,
      "body",
      validation,
      ctx,
      finalize,
      wrapResponse,
    )
    return outcome instanceof Promise
      ? outcome.catch((err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse))
      : outcome
  } catch (err) {
    return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
  }
}

export function executeHandler<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse?: (response: Response | ResponseResult) => T,
): MaybePromise<T> {
  if (entry.hasDecorations) Object.assign(ctx, entry.decorations)
  const handlerOutput = entry.handler(ctx)
  if (handlerOutput instanceof Promise) {
    return handlerOutput.then(
      (value) => finalize(value, responseSet(ctx), ctx),
      (err) => {
        if (wrapResponse) {
          return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
        }
        throw err
      },
    )
  }
  return finalize(handlerOutput, responseSet(ctx), ctx)
}

export function handleValidationErrorRecovery<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  recovery: unknown,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  originalIssues: ReadonlyArray<StandardIssue>,
  kind: "body" | "query",
): MaybePromise<T> {
  if (recovery !== undefined) {
    if (recovery instanceof Response) {
      return wrapResponse(recovery)
    }
    if (kind === "body" && entry.schema?.body) {
      const validation = entry.schema.body["~standard"].validate(recovery)
      if (validation instanceof Promise) {
        return validation.then((settled) => {
          if (settled.issues !== undefined)
            return wrapResponse(plainValidationError(settled.issues))
          ctx.body = settled.value
          return executeHandler(state, entry, ctx, finalize)
        })
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      ctx.body = validation.value
      return executeHandler(state, entry, ctx, finalize)
    }
    if (kind === "query" && entry.schema?.query) {
      const validation = entry.schema.query["~standard"].validate(recovery)
      if (validation instanceof Promise) {
        return validation.then(
          (settled) => {
            if (settled.issues !== undefined)
              return wrapResponse(plainValidationError(settled.issues))
            ctx.query = settled.value
            return executeHandler(state, entry, ctx, finalize, wrapResponse)
          },
          (err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
        )
      }
      if (validation.issues !== undefined)
        return wrapResponse(plainValidationError(validation.issues))
      ctx.query = validation.value
      return executeHandler(state, entry, ctx, finalize, wrapResponse)
    }
  }
  return wrapResponse(plainValidationError(originalIssues))
}

export function awaitValidation<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  kind: "body" | "query",
  validation: Promise<StandardResult<unknown>>,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  return validation.then(
    (result) => {
      try {
        const outcome = applyValidatedInput(state, entry, kind, result, ctx, finalize, wrapResponse)
        return outcome instanceof Promise
          ? outcome.catch((err) =>
              handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
            )
          : outcome
      } catch (err) {
        return handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse)
      }
    },
    (err) => handleLifecycleError(state, entry, err, ctx, finalize, wrapResponse),
  )
}

export function applyValidatedInput<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  kind: "body" | "query",
  result: StandardResult<unknown>,
  ctx: RawContext,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
): MaybePromise<T> {
  if (result.issues !== undefined) {
    const hook = entry.schema?.onValidationError ?? state.defaultOnValidationError
    if (hook) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validator hook sees the public view of the same live request context.
      const recovery = hook(result.issues, ctx as RawContext & Context, kind)
      if (recovery instanceof Promise) {
        return recovery.then((rec) =>
          handleValidationErrorRecovery(
            state,
            entry,
            rec,
            ctx,
            finalize,
            wrapResponse,
            result.issues!,
            kind,
          ),
        )
      }
      return handleValidationErrorRecovery(
        state,
        entry,
        recovery,
        ctx,
        finalize,
        wrapResponse,
        result.issues,
        kind,
      )
    }
    return wrapResponse(plainValidationError(result.issues))
  }
  ctx[kind] = result.value
  return kind === "body"
    ? executeHandler(state, entry, ctx, finalize)
    : executeHandler(state, entry, ctx, finalize, wrapResponse)
}

/** Preserve the existing bounded body reader and its fail-closed framing/prototype checks. */
export function readProgramBody<Ctx>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  source: RequestSource,
  ctx: RawContext,
): MaybePromise<Response | ResponseResult | undefined> {
  const bodySchema = entry.program.bodySchema
  if (bodySchema === undefined) return Promise.resolve(plainError(415, "unsupported_media_type"))
  return readAndValidateBody(state, source, entry, ctx, bodySchema, entry.program.bodyLimit)
}
