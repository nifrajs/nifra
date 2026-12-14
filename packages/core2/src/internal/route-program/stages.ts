import type { RawContext, RequestSource } from "../../server/request-types.ts"
import type { ResponseResult } from "../../server/runtime-core.ts"
import type { RouteEntry } from "../route-execution.ts"
import type { RouteProgram } from "./definition.ts"
import type { Finalize, WrapResponse } from "./runtime.ts"
import {
  finishEarly,
  isEarly,
  type ProgramResult,
  type RouteProgramRuntime,
  runIdempotencyGate,
} from "./runtime.ts"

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
