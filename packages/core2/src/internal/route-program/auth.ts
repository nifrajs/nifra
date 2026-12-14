import { markAuthenticatedRequest } from "../../server/auth.ts"
import type { MaybePromise, RawContext, RequestSource } from "../../server/request-types.ts"
import { requestOf } from "../../server/runtime-core.ts"
import type { RouteEntry } from "../route-execution.ts"
import type { RouteProgram } from "./definition.ts"
import { runFastAuthenticatedHandler, validateStages } from "./fast.ts"
import {
  authenticationInputOf,
  defaultAuthenticationResponse,
  isAuthenticationDecision,
} from "./identity.ts"
import type { Finalize, WrapResponse } from "./runtime.ts"
import {
  type ProgramResult,
  type RouteProgramRuntime,
  responseSet,
  runIdempotencyGate,
} from "./runtime.ts"
import { runSync } from "./stages.ts"

/** A failed stage still answers 503, but its cause takes the handler-error path (onError, else the
 * logger) instead of vanishing. */
function failAuthentication<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  error: unknown,
): ProgramResult<T> {
  return host.handleProgramError(entry, error, ctx, finalize, wrapResponse, () =>
    finalize(defaultAuthenticationResponse("unavailable"), responseSet(ctx), ctx),
  )
}

export function runAuthenticationStages<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  start = 0,
  validationComplete = false,
): ProgramResult<T> {
  if (start >= program.authStages.length) {
    // Auth-first: the idempotency gate buffers the body, so it waits for every stage to pass. It
    // resumes on an entry without the gate, so the program does not meet it twice.
    if (entry.idempotent !== undefined && !validationComplete) {
      return runIdempotencyGate(host, entry, ctx, finalize, wrapResponse, (e, p) =>
        runAuthenticationStages(
          host,
          e,
          p,
          source,
          ctx,
          finalize,
          wrapResponse,
          p.authStages.length,
        ),
      )
    }
    if (program.authFastLane) {
      const validationIndex = validationComplete ? program.validationStages.length : 0
      return validateStages(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        runFastAuthenticatedHandler,
        validationIndex,
      )
    }
    return validationComplete
      ? runSync(
          host,
          entry,
          program,
          source,
          ctx,
          finalize,
          wrapResponse,
          program.validationStages.length,
          undefined,
        )
      : runValidatedProgram(host, entry, program, source, ctx, finalize, wrapResponse)
  }
  const input = authenticationInputOf(source, ctx)
  const stage = program.authStages[start]!
  let outcome: MaybePromise<import("../../server/auth.ts").AuthenticationResult<unknown>>
  try {
    outcome = stage.run(input)
  } catch (error) {
    return failAuthentication(host, entry, ctx, finalize, wrapResponse, error)
  }
  if (outcome instanceof Promise) {
    return outcome.then(
      (settled) => {
        // The rest of the program runs inside this callback: a derive or handler that throws
        // synchronously would otherwise reject the request instead of reaching onError.
        try {
          return finishAuthentication(
            host,
            entry,
            program,
            source,
            ctx,
            finalize,
            wrapResponse,
            settled,
            start + 1,
            validationComplete,
          )
        } catch (error) {
          return host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
        }
      },
      (error) => failAuthentication(host, entry, ctx, finalize, wrapResponse, error),
    )
  }
  return finishAuthentication(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    outcome,
    start + 1,
    validationComplete,
  )
}

function finishAuthentication<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  result: import("../../server/auth.ts").AuthenticationResult<unknown>,
  next: number,
  validationComplete = false,
): ProgramResult<T> {
  if (!isAuthenticationDecision(result)) {
    const id = program.authStages[next - 1]!.id
    const error = new TypeError(`authenticate() stage "${id}" returned an invalid decision`)
    return failAuthentication(host, entry, ctx, finalize, wrapResponse, error)
  }
  if (result.kind === "rejected") {
    const response = result.response ?? defaultAuthenticationResponse(result.reason)
    return finalize(response, responseSet(ctx), ctx)
  }
  Object.defineProperty(ctx, "principal", {
    value: result.principal,
    enumerable: true,
    configurable: true,
    writable: false,
  })
  markAuthenticatedRequest(requestOf(source))
  return runAuthenticationStages(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    next,
    validationComplete,
  )
}
function runValidatedProgram<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  if (program.hasDecorations) Object.assign(ctx, program.decorations)
  return runSync(host, entry, program, source, ctx, finalize, wrapResponse, 0, undefined)
}
