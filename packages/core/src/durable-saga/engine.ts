import { createEffectScope } from "../effect-scope.ts"
import {
  addDuration,
  assertPositiveMs,
  assertToken,
  cloneValue,
  readClock,
} from "../internal/durable-shared.ts"
import type {
  SagaDefinition,
  SagaRecord,
  SagaRunContext,
  SagaStepRecord,
} from "../internal/durable-types.ts"
import {
  assertSagaDefinition,
  SagaAmbiguousStepError,
  SagaConcurrencyError,
  type SagaEngine,
  type SagaEngineOptions,
  SagaStepNotCommittedError,
  signalOrNever,
  throwIfAborted,
} from "./definition.ts"
import { createResolver } from "./resolution.ts"
import { createSagaSession } from "./session.ts"

/** Bind execution and recovery to a durable saga store. */
export function createSagaEngine(options: SagaEngineOptions): SagaEngine {
  if (options.store.durability !== "durable" && options.allowMemoryStore !== true)
    throw new TypeError('saga engine requires store.durability === "durable"')
  const clock = options.now ?? Date.now
  const now = (): number => readClock(clock, "saga clock")
  const observer = options.observer
  const leaseMs = options.leaseMs ?? 300_000
  assertPositiveMs(leaseMs, "saga leaseMs")

  const session = createSagaSession(options, now, leaseMs)
  const { load, save, withStep, claim, loadOwned, withFreshOwner, loadFor } = session
  const resolveAmbiguity = createResolver(session)
  const effectScope = createEffectScope({
    ...(observer === undefined ? undefined : { observers: [observer] }),
  })

  const compensate = <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    runOptions: { readonly signal?: AbortSignal } = {},
  ): Promise<SagaRecord> =>
    withFreshOwner(sagaId, (owner) =>
      compensateOwned(definition, sagaId, signalOrNever(runOptions.signal), owner),
    )

  const compensateOwned = async <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    signal: AbortSignal,
    owner: string,
  ): Promise<SagaRecord> => {
    let record = await loadFor(definition, sagaId, signal)
    if (record.state === "completed" || record.state === "compensated") return record
    record = await claim(record, owner)
    if (
      record.steps.some(
        (step) =>
          step.state === "ambiguous" || step.state === "executing" || step.state === "compensating",
      )
    ) {
      if (record.state !== "manual-review")
        record = await save(record, { ...record, state: "manual-review", updatedAt: now() })
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The same predicate matched before the state-only transition.
      const ambiguous = record.steps.find(
        (step) =>
          step.state === "ambiguous" || step.state === "executing" || step.state === "compensating",
      ) as SagaStepRecord
      throw new SagaAmbiguousStepError(
        sagaId,
        ambiguous.name,
        ambiguous.state === "compensating" ? ambiguous.compensationEffectId : ambiguous.effectId,
      )
    }
    if (record.state !== "compensating")
      record = await save(record, { ...record, state: "compensating", updatedAt: now() })
    const maxAttempts = definition.retry?.maxAttempts ?? 3
    assertPositiveMs(maxAttempts, "saga maxAttempts")
    const backoff =
      definition.retry?.backoffMs ??
      ((attempt: number) => Math.min(60_000, 100 * 2 ** (attempt - 1)))

    for (let index = record.steps.length - 1; index >= 0; index--) {
      throwIfAborted(signal)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step was found or indexed inside the validated steps array.
      let step = record.steps[index] as SagaStepRecord
      if (step.state === "compensated" || step.state === "failed") continue
      if (step.state !== "committed" && step.state !== "compensation-failed") continue
      if (step.nextAttemptAt !== undefined && step.nextAttemptAt > now()) return record
      const compensator = definition.compensators[step.name]
      if (typeof compensator !== "function") {
        record = await save(record, { ...record, state: "manual-review", updatedAt: now() })
        return record
      }
      if (step.attempts >= maxAttempts) {
        if (record.state !== "manual-review")
          record = await save(record, { ...record, state: "manual-review", updatedAt: now() })
        return record
      }
      const attempt = step.attempts + 1
      const { errorCode: _errorCode, nextAttemptAt: _nextAttemptAt, ...stepBase } = step
      step = { ...stepBase, state: "compensating", attempts: attempt }
      let transitionError: unknown
      try {
        await effectScope.run(
          {
            effectId: step.compensationEffectId,
            capability: definition.capability ?? "saga.compensate",
            stage: "compensation",
            signal,
            attempt,
            failurePhase: () => "failed",
            errorCode: () => "compensation_failed",
            transitions: {
              async executing() {
                record = await save(record, withStep(record, index, step))
              },
              async committed() {
                step = { ...step, state: "compensated" }
                record = await save(record, withStep(record, index, step))
              },
              async failed() {
                const exhausted = attempt >= maxAttempts
                try {
                  const delay = exhausted ? undefined : backoff(attempt)
                  if (delay !== undefined && (!Number.isSafeInteger(delay) || delay < 0))
                    throw new RangeError("saga backoff must return a non-negative safe integer")
                  const failed: SagaStepRecord = {
                    ...step,
                    state: "compensation-failed",
                    errorCode: "compensation_failed",
                    ...(delay === undefined
                      ? undefined
                      : { nextAttemptAt: addDuration(now(), delay, "saga next retry") }),
                  }
                  record = await save(
                    record,
                    withStep(record, index, failed, exhausted ? "manual-review" : "compensating"),
                  )
                } catch (error) {
                  transitionError = error
                  const failed: SagaStepRecord = {
                    ...step,
                    state: "compensation-failed",
                    errorCode: "invalid_retry_policy",
                  }
                  record = await save(record, withStep(record, index, failed, "manual-review"))
                }
              },
            },
          },
          async (owned) => {
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step stores the arguments for the compensator registered under its name.
            await compensator(cloneValue(step.compensationArgs) as C[string], {
              effectId: owned.effectId,
              sagaId,
              attempt,
              signal: owned.signal,
            })
          },
        )
      } catch {
        if (transitionError !== undefined) throw transitionError
        return record
      }
    }
    return await save(record, { ...record, state: "compensated", updatedAt: now() })
  }

  const resume = <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    runOptions: { readonly signal?: AbortSignal } = {},
  ): Promise<SagaRecord> =>
    withFreshOwner(sagaId, (owner) => resumeOwned(definition, sagaId, runOptions, owner))

  const resumeOwned = async <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    runOptions: { readonly signal?: AbortSignal },
    owner: string,
  ): Promise<SagaRecord> => {
    const signal = signalOrNever(runOptions.signal)
    let record = await loadFor(definition, sagaId, signal)
    if (record.state !== "running") return record
    record = await claim(record, owner)
    const context: SagaRunContext<C> = {
      async step(name, compensationArgs, execute) {
        throwIfAborted(signal)
        assertToken(name, "saga step", 128)
        if (typeof execute !== "function")
          throw new TypeError("saga step execute must be a function")
        if (typeof definition.compensators[name] !== "function")
          throw new TypeError(`saga step ${name} has no compensator`)
        record = await loadOwned(sagaId, owner)
        if (record.state !== "running") throw new SagaConcurrencyError(sagaId)
        const existingIndex = record.steps.findIndex((step) => step.name === name)
        if (existingIndex >= 0) {
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step was found or indexed inside the validated steps array.
          const existing = record.steps[existingIndex] as SagaStepRecord
          if (existing.state === "committed")
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: A committed step replays the result recorded by this named executor.
            return cloneValue(existing.result) as Awaited<ReturnType<typeof execute>>
          if (existing.state === "executing" || existing.state === "ambiguous") {
            record = await save(record, { ...record, state: "manual-review", updatedAt: now() })
            throw new SagaAmbiguousStepError(sagaId, name, existing.effectId)
          }
          throw new Error(`saga ${sagaId}: step ${name} cannot resume from ${existing.state}`)
        }
        const effectId = crypto.randomUUID()
        const step: SagaStepRecord = Object.freeze({
          name,
          effectId,
          compensationEffectId: crypto.randomUUID(),
          state: "executing" as const,
          compensationArgs: cloneValue(compensationArgs),
          attempts: 0,
        })
        return await effectScope.run(
          {
            effectId,
            capability: definition.capability ?? "saga.execute",
            stage: "execution",
            signal,
            failurePhase: (error) =>
              error instanceof SagaStepNotCommittedError ? "failed" : "ambiguous",
            errorCode: (error, began) =>
              error instanceof SagaStepNotCommittedError
                ? error.code
                : began
                  ? "execution_unknown"
                  : "aborted_before_execution",
            transitions: {
              async intent() {
                record = await save(record, {
                  ...record,
                  steps: Object.freeze([...record.steps, step]),
                  updatedAt: now(),
                })
              },
              async committed(_owned, result) {
                record = await loadOwned(sagaId, owner)
                const index = record.steps.findIndex((candidate) => candidate.effectId === effectId)
                if (index < 0) throw new SagaConcurrencyError(sagaId)
                const committed = {
                  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step was found or indexed inside the validated steps array.
                  ...(record.steps[index] as SagaStepRecord),
                  state: "committed" as const,
                  result: cloneValue(result),
                }
                record = await save(record, withStep(record, index, committed))
              },
              async failed(_owned, failure) {
                record = await loadOwned(sagaId, owner)
                const index = record.steps.findIndex((candidate) => candidate.effectId === effectId)
                // The step was never recorded: its intent write lost a race, so it never ran.
                if (index < 0) throw new SagaConcurrencyError(sagaId)
                // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The step was found or indexed inside the validated steps array.
                const stored = record.steps[index] as SagaStepRecord
                // The commit write landed and its acknowledgement was lost: keep it, so rollback sees it.
                if (stored.state === "committed") return
                const known = failure.error instanceof SagaStepNotCommittedError || !failure.began
                const failed = {
                  ...stored,
                  state: known ? ("failed" as const) : ("ambiguous" as const),
                  errorCode:
                    failure.error instanceof SagaStepNotCommittedError
                      ? failure.error.code
                      : failure.began
                        ? "execution_unknown"
                        : "aborted_before_execution",
                }
                record = await save(
                  record,
                  withStep(record, index, failed, known ? "compensating" : "manual-review"),
                )
              },
            },
          },
          (owned) => execute({ effectId: owned.effectId, signal: owned.signal }),
        )
      },
    }
    try {
      throwIfAborted(signal)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The stored input belongs to the matching saga definition.
      await definition.run(context, cloneValue(record.input) as I)
      record = await loadOwned(sagaId, owner)
      if (record.state === "running")
        record = await save(record, { ...record, state: "completed", updatedAt: now() })
      return record
    } catch (error) {
      // Another call holds the saga, or won a write this one lost: what ran is that call's to
      // finish or roll back, and compensating here would undo it.
      if (error instanceof SagaConcurrencyError) throw error
      record = await load(sagaId)
      if (record.state === "manual-review" || record.owner !== owner) throw error
      await compensateOwned(definition, sagaId, signal, owner)
      throw error
    }
  }

  const engine: SagaEngine = {
    async execute<I, C extends Record<string, unknown>>(
      definition: SagaDefinition<I, C>,
      sagaId: string,
      input: I,
      runOptions: { readonly signal?: AbortSignal } = {},
    ) {
      assertSagaDefinition(definition)
      assertToken(sagaId, "saga id", 128)
      throwIfAborted(signalOrNever(runOptions.signal))
      const at = now()
      const accepted = await options.store.create(
        Object.freeze({
          sagaId,
          definition: definition.name,
          state: "running" as const,
          input: cloneValue(input),
          steps: Object.freeze([]),
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      )
      if (!accepted) throw new Error(`saga ${sagaId}: already exists`)
      return await resume(definition, sagaId, runOptions)
    },
    resume,
    compensate,
    resolveAmbiguity,
  }
  return Object.freeze(engine)
}
