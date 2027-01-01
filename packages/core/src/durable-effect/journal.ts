import {
  type CapabilityExecutionJournal,
  validCapabilityId,
} from "../internal/capability-runtime.ts"
import { durableEffectProtocol } from "../internal/durable-effect-protocol.ts"
import { assertTimestamp, assertToken, ERROR_CODE, readClock } from "../internal/durable-shared.ts"
import type {
  DurableEffectRecord,
  DurableEffectState,
  DurableEffectStore,
} from "../internal/durable-types.ts"

/** The store refused the requested effect transition. */
export class DurableEffectTransitionError extends Error {
  constructor(
    public readonly effectId: string,
    public readonly transition: string,
  ) {
    super(`durable effect ${effectId}: ${transition} transition was rejected`)
    this.name = "DurableEffectTransitionError"
  }
}

/** Configure persistence and observation of effect transitions. */
export interface DurableEffectJournalOptions {
  readonly store: DurableEffectStore
  readonly now?: () => number
  /** Tests/local development only. Production journals require `store.durability === "durable"`. */
  readonly allowMemoryStore?: boolean
}

/** Record effect admission and outcomes with conditional writes. */
export function createDurableEffectJournal(
  options: DurableEffectJournalOptions,
): CapabilityExecutionJournal {
  if (options.store.durability !== "durable" && options.allowMemoryStore !== true) {
    throw new TypeError('durable effect journal requires store.durability === "durable"')
  }
  const clock = options.now ?? Date.now
  const now = (): number => readClock(clock, "durable effect clock")

  const current = async (effectId: string): Promise<DurableEffectRecord> => {
    assertToken(effectId, "durable effect id", 64)
    const record = await options.store.get(effectId)
    if (record === undefined) throw new DurableEffectTransitionError(effectId, "missing")
    if (
      record.effectId !== effectId ||
      typeof record.capability !== "string" ||
      !validCapabilityId(record.capability) ||
      !["admission", "executing", "committed", "failed", "unknown"].includes(record.state) ||
      !Number.isSafeInteger(record.version) ||
      record.version < 1
    ) {
      throw new TypeError(`durable effect ${effectId}: store returned an invalid record`)
    }
    assertTimestamp(record.createdAt, "durable effect createdAt")
    assertTimestamp(record.updatedAt, "durable effect updatedAt")
    if (record.createdAt > record.updatedAt)
      throw new TypeError(`durable effect ${effectId}: updatedAt precedes createdAt`)
    if (record.target !== undefined) assertToken(record.target, "stored durable effect target", 128)
    if (
      record.digest !== undefined &&
      (typeof record.digest !== "string" || !/^[0-9a-f]{64}$/u.test(record.digest))
    )
      throw new TypeError(`durable effect ${effectId}: store returned an invalid digest`)
    if (record.tenantId !== undefined)
      assertToken(record.tenantId, "stored durable effect tenantId")
    if (record.principalId !== undefined)
      assertToken(record.principalId, "stored durable effect principalId")
    if ((record.tenantId === undefined) !== (record.principalId === undefined))
      throw new TypeError(`durable effect ${effectId}: store returned a partial identity`)
    if (
      record.errorCode !== undefined &&
      (typeof record.errorCode !== "string" || !ERROR_CODE.test(record.errorCode))
    )
      throw new TypeError(`durable effect ${effectId}: store returned an invalid error code`)
    return record
  }
  const transition = async (
    effectId: string,
    from: DurableEffectState,
    to: DurableEffectState,
  ): Promise<void> => {
    const record = await current(effectId)
    const next = durableEffectProtocol.transition(record, {
      effectId,
      version: record.version,
      from,
      to,
      updatedAt: now(),
    })
    if (next === undefined) throw new DurableEffectTransitionError(effectId, `${from}->${to}`)
    const accepted = await options.store.transition({
      effectId,
      version: record.version,
      from,
      to,
      updatedAt: next.updatedAt,
    })
    if (!accepted) throw new DurableEffectTransitionError(effectId, `${from}->${to}`)
  }

  const journal: CapabilityExecutionJournal = {
    async intent(input) {
      assertToken(input.effectId, "durable effect id", 64)
      if (!validCapabilityId(input.capability))
        throw new TypeError("durable effect capability is invalid")
      if (input.target !== undefined) assertToken(input.target, "durable effect target", 128)
      if (input.digest !== undefined && !/^[0-9a-f]{64}$/u.test(input.digest))
        throw new TypeError("durable effect digest is invalid")
      if (input.identity !== undefined) {
        assertToken(input.identity.tenantId, "durable effect tenantId")
        assertToken(input.identity.principalId, "durable effect principalId")
      }
      const at = now()
      const accepted = await options.store.create(
        Object.freeze({
          effectId: input.effectId,
          capability: input.capability,
          ...(input.target === undefined ? undefined : { target: input.target }),
          ...(input.digest === undefined ? undefined : { digest: input.digest }),
          ...(input.identity === undefined
            ? undefined
            : { tenantId: input.identity.tenantId, principalId: input.identity.principalId }),
          state: "admission" as const,
          createdAt: at,
          updatedAt: at,
          version: 1,
        }),
      )
      if (!accepted) throw new DurableEffectTransitionError(input.effectId, "create")
    },
    async executing(effectId) {
      await transition(effectId, "admission", "executing")
    },
    async committed(effectId) {
      await transition(effectId, "executing", "committed")
    },
    async failed(effectId, input) {
      if (typeof input.errorCode !== "string" || !ERROR_CODE.test(input.errorCode))
        throw new TypeError("durable effect errorCode is invalid")
      const record = await current(effectId)
      const to = input.began ? "unknown" : "failed"
      // A settled record keeps its outcome: a commit whose acknowledgement was lost reaches here too.
      if (record.state !== "admission" && record.state !== "executing")
        throw new DurableEffectTransitionError(effectId, `${record.state}->${to}`)
      const next = durableEffectProtocol.transition(record, {
        effectId,
        version: record.version,
        from: record.state,
        to,
        updatedAt: now(),
        errorCode: input.errorCode,
      })
      if (next === undefined)
        throw new DurableEffectTransitionError(effectId, `${record.state}->${to}`)
      const accepted = await options.store.transition({
        effectId,
        version: record.version,
        from: record.state,
        to,
        updatedAt: next.updatedAt,
        errorCode: input.errorCode,
      })
      if (!accepted) throw new DurableEffectTransitionError(effectId, `${record.state}->${to}`)
    },
  }
  return Object.freeze(journal)
}
