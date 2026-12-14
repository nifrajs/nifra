import type { RouteEntry } from "../internal/route-execution.ts"
import type { ProgramValidationKind } from "../internal/route-program.ts"
import type { StandardIssue, StandardResult, StandardSchemaV1 } from "../schema/standard.ts"
import { UNLIMITED_BODY_BYTES } from "./body.ts"
import type { Context } from "./context.ts"
import { readBodyFramedNow } from "./request-context.ts"
import type { MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { ResponseResult } from "./runtime-core.ts"
import { BODY_ERROR, BODY_RESPONSE } from "./runtime-defaults.ts"
import { plainValidationError } from "./validation.ts"

export function readAndValidateBody<Ctx>(
  state: RunnerHost<Ctx>,
  req: RequestSource,
  entry: RouteEntry,
  ctx: RawContext,
  bodySchema: StandardSchemaV1 = entry.schema!.body!,
  bodyLimit: number | undefined = entry.bodyLimit,
): MaybePromise<Response | ResponseResult | undefined> {
  // Keep the generic lifecycle body stage on the same framed parser/continuation as the body-only
  // lane. This avoids an async wrapper that first awaits parsing and then starts validation in a
  // second continuation, while retaining the exact bounded-read, content-type, and poisoning
  // contracts shared by every body route.
  const validate = (parsed: unknown): MaybePromise<Response | ResponseResult | undefined> => {
    // Reject outside the parser's JSON catch so a custom validator throw reaches onError.
    try {
      const validation = bodySchema["~standard"].validate(parsed)
      return validation instanceof Promise
        ? validation.then((result) => applyLifecycleValidation(state, entry, result, ctx, "body"))
        : applyLifecycleValidation(state, entry, validation, ctx, "body")
    } catch (error) {
      return Promise.reject(error)
    }
  }
  return readBodyFramedNow(
    req,
    bodyLimit ?? UNLIMITED_BODY_BYTES,
    state.protoPoisoning,
    validate,
    BODY_RESPONSE,
    BODY_ERROR,
    bodySchema,
    state.formOrigins,
  )
}

/** Apply validation and its recovery hook on the generic lifecycle lane. Recovery is completed
 * before derives/beforeHandle run, matching the body-only and query-only execution lanes. */
export function applyLifecycleValidation<Ctx>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  result: StandardResult<unknown>,
  ctx: RawContext,
  kind: ProgramValidationKind,
): MaybePromise<Response | ResponseResult | undefined> {
  if (result.issues === undefined) {
    const validated: Record<ProgramValidationKind, unknown> = ctx
    validated[kind] = result.value
    return undefined
  }
  const hook = entry.schema?.onValidationError ?? state.defaultOnValidationError
  if (hook === undefined) return plainValidationError(result.issues)
  const assign = (value: unknown): void => {
    const validated: Record<ProgramValidationKind, unknown> = ctx
    validated[kind] = value
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validator hook sees the public view of the same live request context.
  const attempted = hook(result.issues, ctx as RawContext & Context, kind)
  if (attempted instanceof Promise) {
    return attempted.then((recovery) =>
      finishLifecycleValidationRecovery(entry, kind, result.issues!, recovery, assign),
    )
  }
  return finishLifecycleValidationRecovery(entry, kind, result.issues, attempted, assign)
}

export function finishLifecycleValidationRecovery(
  entry: RouteEntry,
  kind: ProgramValidationKind,
  issues: ReadonlyArray<StandardIssue>,
  recovery: unknown,
  assign: (value: unknown) => void,
): MaybePromise<Response | ResponseResult | undefined> {
  if (recovery === undefined) return plainValidationError(issues)
  if (recovery instanceof Response) return recovery
  const retried = entry.schema![kind]!["~standard"].validate(recovery)
  if (retried instanceof Promise) {
    return retried.then((settled) => {
      if (settled.issues !== undefined) return plainValidationError(settled.issues)
      assign(settled.value)
      return undefined
    })
  }
  if (retried.issues !== undefined) return plainValidationError(retried.issues)
  assign(retried.value)
  return undefined
}
