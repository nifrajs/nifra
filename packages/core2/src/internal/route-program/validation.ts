import type { RawContext, RequestSource } from "../../server/request-types.ts"
import type { RouteEntry } from "../route-execution.ts"
import { runAuthenticationStages } from "./auth.ts"
import type { RouteProgram } from "./definition.ts"
import { validateStages } from "./fast.ts"
import type { Finalize, ProgramResult, RouteProgramRuntime, WrapResponse } from "./runtime.ts"

export function runValidationBeforeAuthentication<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  return validateStages(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    authenticateValidated,
    0,
  )
}

function authenticateValidated<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  return runAuthenticationStages(host, entry, program, source, ctx, finalize, wrapResponse, 0, true)
}
