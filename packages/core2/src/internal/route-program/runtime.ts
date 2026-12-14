import { markAuthenticatedRequest } from "@nifrajs/kit/auth"
import {
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  isResponseResult,
  type ResponseResult,
  requestOf,
} from "@nifrajs/kit/server/runtime-core"
import type { NifraFeatureVersion } from "../../server/feature-version.ts"
import type { Registry } from "../../server/registry.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "../../server/request-types.ts"
import {
  authenticationInputOf,
  defaultAuthenticationResponse,
  isAuthenticationDecision,
  type ProgramValidationKind,
  type RouteEntry,
  type RouteProgram,
  type RouteProgramStage,
  type WrapResponse,
} from "./definition.ts"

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
  ): MaybePromise<Response | ResponseResult | undefined>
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

/** Opt-in sensitive-route lane: run authentication/policy hooks before parsing untrusted input. */
export function runAuthBeforeValidation<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  gated = false,
  deriveStart = 0,
  beforeStart = 0,
  validationStart = 0,
): ProgramResult<T> {
  try {
    if (!gated) {
      if (deriveStart === 0 && beforeStart === 0 && program.hasDecorations)
        Object.assign(ctx, program.decorations)

      for (let i = deriveStart; i < program.derives.length; i++) {
        const result = program.derives[i]!(ctx)
        if (result instanceof Promise) {
          return continueProgram(
            host,
            entry,
            program,
            source,
            ctx,
            finalize,
            wrapResponse,
            { kind: "derive", next: i + 1, policy: true },
            result,
            undefined,
          )
        }
        if (isEarly(result)) return finishEarly(host, entry, ctx, result, finalize, wrapResponse)
        Object.assign(ctx, result)
      }

      for (let i = beforeStart; i < program.beforeHandle.length; i++) {
        const result = program.beforeHandle[i]!(ctx)
        if (result instanceof Promise) {
          return continueProgram(
            host,
            entry,
            program,
            source,
            ctx,
            finalize,
            wrapResponse,
            { kind: "before", next: i + 1, policy: true },
            result,
            undefined,
          )
        }
        if (result !== undefined)
          return finishEarly(host, entry, ctx, result, finalize, wrapResponse)
      }

      // The policy hooks have passed, so the idempotency gate may buffer the body now. Not awaited:
      // the gate reports its own failures, and one the resumed program let escape must skip this catch.
      if (entry.idempotent !== undefined) {
        return runIdempotencyGate(host, entry, ctx, finalize, wrapResponse, (e, p) =>
          runAuthBeforeValidation(host, e, p, source, ctx, finalize, wrapResponse, true),
        )
      }
    }

    for (let i = validationStart; i < program.validationStages.length; i++) {
      const stage = program.validationStages[i]!
      const result =
        stage.kind === "body"
          ? host.readProgramBody(entry, source, ctx)
          : host.validateProgramStage(entry, stage, source, ctx)
      if (result instanceof Promise) {
        return continueProgram(
          host,
          entry,
          program,
          source,
          ctx,
          finalize,
          wrapResponse,
          { kind: "validation", next: i + 1, policy: true },
          result,
          undefined,
        )
      }
      if (result !== undefined) return wrapResponse(result)
    }

    // A pending outcome here already met the error boundary (continueProgram or the response
    // contract), so wrapping it in another catch would only add a promise.
    return runHooksSync(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      program.derives.length,
      program.beforeHandle.length,
      undefined,
    )
  } catch (error) {
    return host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
  }
}

type PendingPhase =
  | { readonly kind: "validation"; readonly next: number; readonly policy?: true }
  | { readonly kind: "derive"; readonly next: number; readonly policy?: true }
  | { readonly kind: "before"; readonly next: number; readonly policy?: true }
  | { readonly kind: "handler" }
  | { readonly kind: "after"; readonly next: number }

export function runSync<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  validationIndex: number,
  initial: unknown,
): ProgramResult<T> {
  const validations = program.validationStages
  for (let i = validationIndex; i < validations.length; i++) {
    const stage = validations[i]!
    const outcome =
      stage.kind === "body"
        ? host.readProgramBody(entry, source, ctx)
        : host.validateProgramStage(entry, stage, source, ctx)
    if (outcome instanceof Promise) {
      return continueProgram(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        { kind: "validation", next: i + 1 },
        outcome,
        initial,
      )
    }
    if (outcome !== undefined) return wrapResponse(outcome)
  }
  return runHooksSync(host, entry, program, source, ctx, finalize, wrapResponse, 0, 0, initial)
}

function runHooksSync<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  deriveIndex: number,
  beforeIndex: number,
  initial: unknown,
): ProgramResult<T> {
  for (let i = deriveIndex; i < program.derives.length; i++) {
    const outcome = program.derives[i]!(ctx)
    if (outcome instanceof Promise) {
      return continueProgram(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        { kind: "derive", next: i + 1 },
        outcome,
        initial,
      )
    }
    if (isEarly(outcome)) return finishEarly(host, entry, ctx, outcome, finalize, wrapResponse)
    Object.assign(ctx, outcome)
  }
  for (let i = beforeIndex; i < program.beforeHandle.length; i++) {
    const outcome = program.beforeHandle[i]!(ctx)
    if (outcome instanceof Promise) {
      return continueProgram(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        { kind: "before", next: i + 1 },
        outcome,
        initial,
      )
    }
    if (outcome !== undefined) return finishEarly(host, entry, ctx, outcome, finalize, wrapResponse)
  }

  const output = program.handler(ctx)
  if (output instanceof Promise) {
    return continueProgram(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      { kind: "handler" },
      output,
      initial,
    )
  }
  return runAfterSync(host, entry, program, source, ctx, finalize, wrapResponse, 0, output)
}

function runAfterSync<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  afterIndex: number,
  result: unknown,
): ProgramResult<T> {
  for (let i = afterIndex; i < program.afterHandle.length; i++) {
    const outcome = program.afterHandle[i]!(result, ctx)
    if (outcome instanceof Promise) {
      return continueProgram(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        { kind: "after", next: i + 1 },
        outcome,
        result,
      )
    }
    result = outcome
  }
  return host.finishProgramResult(entry, ctx, result, finalize, wrapResponse)
}

async function continueProgram<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  pendingPhase: PendingPhase,
  pending: Promise<unknown>,
  initial: unknown,
): Promise<T> {
  try {
    const settled = await pending
    let result = initial
    if (pendingPhase.kind === "validation") {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The validation continuation receives only an early response or undefined.
      if (settled !== undefined) return wrapResponse(settled as Response | ResponseResult)
    } else if (pendingPhase.kind === "derive") {
      if (isEarly(settled)) return finishEarly(host, entry, ctx, settled, finalize, wrapResponse)
      Object.assign(ctx, settled)
    } else if (pendingPhase.kind === "before") {
      if (settled !== undefined)
        return finishEarly(host, entry, ctx, settled, finalize, wrapResponse)
    } else if (pendingPhase.kind === "handler") {
      result = settled
    } else {
      result = settled
    }
    const outcome = runAsyncStages(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      pendingPhase,
      result,
    )
    return outcome instanceof Promise ? await outcome : outcome
  } catch (error) {
    return await host.handleProgramError(entry, error, ctx, finalize, wrapResponse)
  }
}

function runAsyncStages<T>(
  host: RouteProgramRuntime,
  entry: RouteEntry,
  program: RouteProgram,
  source: RequestSource,
  ctx: RawContext,
  finalize: Finalize<T>,
  wrapResponse: WrapResponse<T>,
  pendingPhase: PendingPhase,
  result: unknown,
): ProgramResult<T> {
  // After an actual async boundary, resume the same sync runner until the next pending stage.
  // Sync hooks and finalization need no async function wrapper or additional microtask turn.
  if (pendingPhase.kind === "validation") {
    if (pendingPhase.policy) {
      return runAuthBeforeValidation(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        true,
        0,
        0,
        pendingPhase.next,
      )
    }
    return runSync(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      pendingPhase.next,
      result,
    )
  }
  if (pendingPhase.kind === "derive" || pendingPhase.kind === "before") {
    if (pendingPhase.policy) {
      return runAuthBeforeValidation(
        host,
        entry,
        program,
        source,
        ctx,
        finalize,
        wrapResponse,
        false,
        pendingPhase.kind === "derive" ? pendingPhase.next : program.derives.length,
        pendingPhase.kind === "before" ? pendingPhase.next : 0,
      )
    }
    return runHooksSync(
      host,
      entry,
      program,
      source,
      ctx,
      finalize,
      wrapResponse,
      pendingPhase.kind === "derive" ? pendingPhase.next : program.derives.length,
      pendingPhase.kind === "before" ? pendingPhase.next : 0,
      result,
    )
  }
  return runAfterSync(
    host,
    entry,
    program,
    source,
    ctx,
    finalize,
    wrapResponse,
    pendingPhase.kind === "after" ? pendingPhase.next : 0,
    result,
  )
}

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
  let outcome: MaybePromise<import("@nifrajs/kit/auth").AuthenticationResult<unknown>>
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
  result: import("@nifrajs/kit/auth").AuthenticationResult<unknown>,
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
