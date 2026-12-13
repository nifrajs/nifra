import type { SagaRecord, SagaState, SagaStepRecord, SagaStore } from "./durable-types.ts"

/** Describe a versioned saga transition. */
export type DurableSagaTransitionInput = Parameters<SagaStore["compareAndSet"]>[0]

/** Define the storage rules for saga transitions. */
export interface DurableSagaProtocol {
  transition(
    current: SagaRecord | undefined,
    input: DurableSagaTransitionInput,
  ): SagaRecord | undefined
  withStep(
    record: SagaRecord,
    index: number,
    step: SagaStepRecord,
    state: SagaState,
    updatedAt: number,
  ): Omit<SagaRecord, "version">
}

function transitionSaga(
  current: SagaRecord | undefined,
  input: DurableSagaTransitionInput,
): SagaRecord | undefined {
  if (
    input.record.version !== input.version + 1 ||
    // A record filed under another saga's key could never load again, and scans would act on its id.
    input.record.sagaId !== input.sagaId ||
    (current !== undefined &&
      (current.sagaId !== input.sagaId || current.version !== input.version))
  ) {
    return undefined
  }
  return Object.freeze({ ...input.record })
}

function withSagaStep(
  record: SagaRecord,
  index: number,
  step: SagaStepRecord,
  state: SagaState,
  updatedAt: number,
): Omit<SagaRecord, "version"> {
  return {
    ...record,
    state,
    steps: Object.freeze(
      record.steps.map((candidate, candidateIndex) =>
        candidateIndex === index ? Object.freeze(step) : candidate,
      ),
    ),
    updatedAt,
  }
}

/** Apply the saga transition rules shared by storage backends. */
export const durableSagaProtocol: DurableSagaProtocol = Object.freeze({
  transition: transitionSaga,
  withStep: withSagaStep,
})
