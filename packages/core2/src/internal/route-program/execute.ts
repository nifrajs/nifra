import type { NifraFeatureVersion } from "../../server/feature-version.ts"
import type { Registry } from "../../server/registry.ts"
import type { RawContext, RequestSource } from "../../server/request-types.ts"
import type { RouteEntry } from "../route-execution.ts"
import { runAuthenticationStages } from "./auth.ts"
import type { RouteProgram } from "./definition.ts"
import type { Finalize, WrapResponse } from "./runtime.ts"
import { type ProgramResult, type RouteProgramRuntime, runIdempotencyGate } from "./runtime.ts"
import { runAuthBeforeValidation, runSync } from "./stages.ts"
import { runValidationBeforeAuthentication } from "./validation.ts"

/** Execute the general program. The first synchronous stage sequence stays synchronous. */
export function executeRouteProgram<T, _R extends Registry, _Ctx>(
  runtime: { readonly __nifraCoreVersion: NifraFeatureVersion },
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
  const host = runtime as typeof runtime & RouteProgramRuntime
  // An auth-first program meets the idempotency gate once authentication has passed, so the gate
  // never buffers a body for a caller it would refuse. Every other program meets it first.
  if (entry.idempotent !== undefined && !program.authBeforeValidation) {
    return runIdempotencyGate(host, entry, ctx, finalize, wrapResponse, (e, p) =>
      executeRouteProgram(runtime, e, p, source, ctx, finalize, wrapResponse),
    )
  }
  try {
    if (program.authStages.length > 0) {
      if (program.hasDecorations) Object.assign(ctx, program.decorations)
      return program.authBeforeValidation
        ? runAuthenticationStages(host, entry, program, source, ctx, finalize, wrapResponse)
        : runValidationBeforeAuthentication(
            host,
            entry,
            program,
            source,
            ctx,
            finalize,
            wrapResponse,
          )
    }
    if (program.validationOrder === "auth-before-validation") {
      return runAuthBeforeValidation(host, entry, program, source, ctx, finalize, wrapResponse)
    }
    if (program.hasDecorations) Object.assign(ctx, program.decorations)
    return runSync(host, entry, program, source, ctx, finalize, wrapResponse, 0, undefined)
  } catch (error) {
    return host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
  }
}
