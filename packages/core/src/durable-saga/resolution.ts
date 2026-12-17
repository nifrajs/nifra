import { assertToken, cloneValue, ERROR_CODE } from "../internal/durable-shared.ts"
import type {
  SagaDefinition,
  SagaRecord,
  SagaState,
  SagaStepRecord,
} from "../internal/durable-types.ts"
import {
  assertSagaDefinition,
  type SagaAmbiguityResolution,
  SagaResolutionError,
} from "./definition.ts"
import type { createSagaSession } from "./session.ts"

/** Bind provider decisions to the same conditional writes as execution. */
export function createResolver({ load, save, withStep }: ReturnType<typeof createSagaSession>) {
  const resolveAmbiguity = async <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    resolution: SagaAmbiguityResolution,
  ): Promise<SagaRecord> => {
    assertSagaDefinition(definition)
    assertToken(sagaId, "saga id", 128)
    if (typeof resolution !== "object" || resolution === null)
      throw new TypeError("saga resolution must be an object")
    if (
      (resolution.kind === "execution" &&
        resolution.outcome !== "committed" &&
        resolution.outcome !== "not-committed") ||
      (resolution.kind === "compensation" &&
        resolution.outcome !== "compensated" &&
        resolution.outcome !== "not-compensated") ||
      (resolution.kind !== "execution" && resolution.kind !== "compensation")
    ) {
      throw new TypeError("saga resolution kind or outcome is invalid")
    }
    assertToken(resolution.step, "saga resolution step", 128)
    assertToken(resolution.effectId, "saga resolution effect id", 64)
    let record = await load(sagaId)
    if (record.definition !== definition.name) throw new TypeError("saga definition mismatch")
    const index = record.steps.findIndex((step) => step.name === resolution.step)
    if (index < 0) throw new SagaResolutionError(sagaId, resolution.step, "does not exist")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step was found or indexed inside the validated steps array.
    const current = record.steps[index] as SagaStepRecord

    let step: SagaStepRecord
    let state: SagaState
    if (resolution.kind === "execution") {
      if (current.effectId !== resolution.effectId)
        throw new SagaResolutionError(sagaId, resolution.step, "execution effect id does not match")
      if (current.state !== "executing" && current.state !== "ambiguous")
        throw new SagaResolutionError(
          sagaId,
          resolution.step,
          `is not awaiting an execution resolution (${current.state})`,
        )
      const { errorCode: _errorCode, result: _result, ...base } = current
      if (resolution.outcome === "committed") {
        step = { ...base, state: "committed", result: cloneValue(resolution.result) }
        state = "running"
      } else {
        const errorCode = resolution.errorCode ?? "not_committed"
        if (!ERROR_CODE.test(errorCode)) throw new TypeError("saga resolution errorCode is invalid")
        step = { ...base, state: "failed", errorCode }
        state = "compensating"
      }
    } else {
      if (current.compensationEffectId !== resolution.effectId)
        throw new SagaResolutionError(
          sagaId,
          resolution.step,
          "compensation effect id does not match",
        )
      if (current.state !== "compensating")
        throw new SagaResolutionError(
          sagaId,
          resolution.step,
          `is not awaiting a compensation resolution (${current.state})`,
        )
      const { errorCode: _errorCode, nextAttemptAt: _nextAttemptAt, ...base } = current
      step = {
        ...base,
        state: resolution.outcome === "compensated" ? "compensated" : "compensation-failed",
      }
      state =
        resolution.outcome === "not-compensated" &&
        current.attempts >= (definition.retry?.maxAttempts ?? 3)
          ? "manual-review"
          : "compensating"
    }
    record = await save(record, withStep(record, index, Object.freeze(step), state))
    return record
  }
  return resolveAmbiguity
}
