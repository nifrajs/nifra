import type { RawContext, RequestSource } from "../../server/request-types.ts"
import type { ResponseResult } from "../../server/runtime-core.ts"
import type { RouteEntry } from "../route-execution.ts"
import type { RouteProgram } from "./definition.ts"
import type { Finalize, ProgramResult, RouteProgramRuntime, WrapResponse } from "./runtime.ts"

type AfterValidation<T> = (
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
) => ProgramResult<T>

/** Continue with the selected handler or authentication stage after every validator settles. */
export function validateStages<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  next: AfterValidation<T>,
  validationIndex: number,
): ProgramResult<T> {
  for (let i = validationIndex; i < program.validationStages.length; i++) {
    const stage = program.validationStages[i]!
    const outcome =
      stage.kind === "body"
        ? host.readProgramBody(entry, source, ctx)
        : host.validateProgramStage(entry, stage, source, ctx)
    if (outcome instanceof Promise) {
      return continueValidation(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        next,
        i + 1,
        outcome,
      )
    }
    if (outcome !== undefined) return wrapResponse(outcome)
  }
  return next(host, entry, program, source, ctx, finalize, wrapResponse)
}

async function continueValidation<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  next: AfterValidation<T>,
  validationIndex: number,
  pending: Promise<Response | ResponseResult | undefined>,
): Promise<T> {
  try {
    const settled = await pending
    if (settled !== undefined) return wrapResponse(settled)
    const outcome = validateStages(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      next,
      validationIndex,
    )
    return outcome instanceof Promise ? await outcome : outcome
  } catch (error) {
    return await host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
  }
}

export function runFastAuthenticatedHandler<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  _source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  let result: unknown
  try {
    result = program.handler(ctx)
  } catch (error) {
    return host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
  }
  if (result instanceof Promise) {
    return result.then(
      (value) => host.finishProgramResult(entry, ctx, value, finalize, wrapResponse),
      (error) => host.handleProgramError(entry, error, ctx, finalize, wrapResponse),
    )
  }
  return host.finishProgramResult(entry, ctx, result, finalize, wrapResponse)
}
