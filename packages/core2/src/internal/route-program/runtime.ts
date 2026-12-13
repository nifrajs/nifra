import {
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  isResponseResult,
  type ResponseResult,
} from "../../server/runtime-core.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "../../server/server.ts"
import type { RouteEntry } from "../route-execution.ts"
import type { ProgramValidationKind, RouteProgram, RouteProgramStage } from "./definition.ts"

export interface RouteProgramRuntime {
  validateProgramStage(
    entry: RouteEntry,
    stage: Extract<RouteProgramStage, { kind: ProgramValidationKind }>,
    source: RequestSource,
    ctx: RawContext,
  ): MaybePromise<Response | ResponseResult | undefined>
  readProgramBody(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
  ): Promise<Response | ResponseResult | undefined>
  handleProgramError<T>(
    entry: RouteEntry,
    error: unknown,
    ctx: RawContext,
    finalize: Finalize<T>,
    wrapResponse: WrapResponse<T>,
    fallback?: () => T,
  ): MaybePromise<T>
  finishProgramResult<T>(
    entry: RouteEntry,
    ctx: RawContext,
    result: unknown,
    finalize: Finalize<T>,
    wrapResponse: WrapResponse<T>,
  ): MaybePromise<T>
  /** Installed by `idempotency()`, and present whenever a route resolved idempotency. */
  readonly idempotencyRuntime: {
    gate<T>(
      entry: RouteEntry,
      ctx: RawContext,
      wrapResponse: WrapResponse<T>,
      resume: IdempotencyResume<T>,
      fail: (error: unknown) => MaybePromise<T>,
    ): Promise<T>
  }
}

/**
 * The rest of a program after the idempotency gate. The gate continues it with the request it
 * buffered, and with a replay entry and program when the key already holds a response.
 */
export type IdempotencyResume<T> = (entry: RouteEntry, program: RouteProgram) => ProgramResult<T>

/** Idempotency infrastructure failures use the same boundary as the resumed route program. */
export function runIdempotencyGate<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  resume: IdempotencyResume<T>,
): Promise<T> {
  return host.idempotencyRuntime.gate(entry, ctx, wrapResponse, resume, (error) =>
    host.handleProgramError(entry, error, ctx, finalize, wrapResponse),
  )
}

export function responseSet(ctx: RawContext): CtxSet {
  return ctx[CONTEXT_SET]() ?? EMPTY_RESPONSE_CONTROLS
}

export function isEarly(value: unknown): value is Response | ResponseResult {
  return value instanceof Response || isResponseResult(value)
}

/** A hook's early reply. A `status(...)` or `c.json(...)` one is held to the route's response
 * contract like the handler's. */
export function finishEarly<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  ctx: RawContext,
  value: unknown,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
): ProgramResult<T> {
  return entry.responseContract !== undefined &&
    (value === ctx.jsonReply || isResponseResult(value))
    ? host.finishProgramResult(entry, ctx, value, finalize, wrapResponse)
    : finalize(value, responseSet(ctx), ctx)
}

export type ProgramResult<T> = MaybePromise<T>

/** Serialize a handler result with its current response controls. */
export type Finalize<T> = (result: unknown, set: CtxSet, ctx?: RawContext) => T
/** Adapt a response that has already been rendered. */
export type WrapResponse<T> = (response: Response | ResponseResult) => T
