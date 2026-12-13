import { durableSagaProtocol } from "../internal/durable-saga-protocol.ts"
import {
  addDuration,
  assertTimestamp,
  assertToken,
  ERROR_CODE,
} from "../internal/durable-shared.ts"
import type { SagaDefinition, SagaRecord, SagaStepRecord } from "../internal/durable-types.ts"
import {
  assertSagaDefinition,
  SagaConcurrencyError,
  type SagaEngineOptions,
  throwIfAborted,
} from "./definition.ts"

/** Coordinate conditional writes and ownership for one engine. */
export function createSagaSession(options: SagaEngineOptions, now: () => number, leaseMs: number) {
  const load = async (sagaId: string): Promise<SagaRecord> => {
    const record = await options.store.get(sagaId)
    if (record === undefined) throw new Error(`saga ${sagaId}: not found`)
    if (
      record.sagaId !== sagaId ||
      !["running", "compensating", "completed", "compensated", "manual-review"].includes(
        record.state,
      ) ||
      !Array.isArray(record.steps) ||
      !Number.isSafeInteger(record.version) ||
      record.version < 1
    ) {
      throw new TypeError(`saga ${sagaId}: store returned an invalid record`)
    }
    assertToken(record.definition, "stored saga definition", 128)
    if (record.owner !== undefined) {
      assertToken(record.owner, "stored saga owner", 64)
      if (record.leaseUntil === undefined)
        throw new TypeError(`saga ${sagaId}: store returned an owner without a lease`)
      assertTimestamp(record.leaseUntil, "stored saga leaseUntil")
    }
    assertTimestamp(record.createdAt, "stored saga createdAt")
    assertTimestamp(record.updatedAt, "stored saga updatedAt")
    if (record.createdAt > record.updatedAt)
      throw new TypeError(`saga ${sagaId}: updatedAt precedes createdAt`)
    const names = new Set<string>()
    const effectIds = new Set<string>()
    for (const step of record.steps) {
      assertToken(step.name, "stored saga step", 128)
      assertToken(step.effectId, "stored saga effect id", 64)
      assertToken(step.compensationEffectId, "stored saga compensation effect id", 64)
      if (
        ![
          "executing",
          "committed",
          "failed",
          "ambiguous",
          "compensating",
          "compensation-failed",
          "compensated",
        ].includes(step.state) ||
        !Number.isSafeInteger(step.attempts) ||
        step.attempts < 0 ||
        names.has(step.name) ||
        effectIds.has(step.effectId) ||
        effectIds.has(step.compensationEffectId)
      ) {
        throw new TypeError(`saga ${sagaId}: store returned an invalid step record`)
      }
      names.add(step.name)
      effectIds.add(step.effectId)
      effectIds.add(step.compensationEffectId)
      if (step.nextAttemptAt !== undefined)
        assertTimestamp(step.nextAttemptAt, "stored saga nextAttemptAt")
      if (step.errorCode !== undefined && !ERROR_CODE.test(step.errorCode))
        throw new TypeError(`saga ${sagaId}: store returned an invalid error code`)
    }
    return record
  }
  const save = async (
    current: SagaRecord,
    update: Omit<SagaRecord, "version">,
  ): Promise<SagaRecord> => {
    const next = durableSagaProtocol.transition(current, {
      sagaId: current.sagaId,
      version: current.version,
      record: Object.freeze({
        ...update,
        // Every transition the owner writes renews its lease.
        ...(update.owner === undefined
          ? undefined
          : { leaseUntil: addDuration(now(), leaseMs, "saga leaseUntil") }),
        version: current.version + 1,
      }),
    })
    if (next === undefined) throw new SagaConcurrencyError(current.sagaId)
    if (
      !(await options.store.compareAndSet({
        sagaId: current.sagaId,
        version: current.version,
        record: next,
      }))
    )
      throw new SagaConcurrencyError(current.sagaId)
    return next
  }
  const withStep = (
    record: SagaRecord,
    index: number,
    step: SagaStepRecord,
    state = record.state,
  ): Omit<SagaRecord, "version"> => durableSagaProtocol.withStep(record, index, step, state, now())
  /** Take the saga for `owner`, or throw `SagaConcurrencyError` while another call's lease is live. */
  const claim = async (record: SagaRecord, owner: string): Promise<SagaRecord> => {
    if (record.owner === owner) return record
    if (record.owner !== undefined && record.leaseUntil !== undefined && record.leaseUntil > now())
      throw new SagaConcurrencyError(record.sagaId)
    return await save(record, { ...record, owner, updatedAt: now() })
  }

  /** Give the saga up so the next call need not wait out the lease. */
  const release = async (sagaId: string, owner: string): Promise<void> => {
    try {
      const record = await load(sagaId)
      if (record.owner !== owner) return
      const { owner: _owner, leaseUntil: _leaseUntil, ...released } = record
      await save(record, { ...released, updatedAt: now() })
    } catch {
      // A release that fails leaves the lease to lapse; the next call then takes the saga over.
    }
  }

  /** The saga as `owner` holds it; once another call took it over, `owner` must stop writing. */
  const loadOwned = async (sagaId: string, owner: string): Promise<SagaRecord> => {
    const record = await load(sagaId)
    if (record.owner !== owner) throw new SagaConcurrencyError(sagaId)
    return record
  }

  /** Run `owned` under a fresh owner id, then give the saga up however it ended. */
  const withFreshOwner = async (
    sagaId: string,
    owned: (owner: string) => Promise<SagaRecord>,
  ): Promise<SagaRecord> => {
    const owner = crypto.randomUUID()
    try {
      return await owned(owner)
    } finally {
      await release(sagaId, owner)
    }
  }

  /** The stored saga, once `definition` and `sagaId` are well formed and `signal` has not fired. */
  const loadFor = async <I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    signal: AbortSignal,
  ): Promise<SagaRecord> => {
    assertSagaDefinition(definition)
    assertToken(sagaId, "saga id", 128)
    throwIfAborted(signal)
    const record = await load(sagaId)
    if (record.definition !== definition.name) throw new TypeError("saga definition mismatch")
    return record
  }

  return { load, save, withStep, claim, loadOwned, withFreshOwner, loadFor }
}
