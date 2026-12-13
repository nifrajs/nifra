import type { EffectLifecycleObserver } from "../effect-lifecycle.ts"
import { validCapabilityId } from "../internal/capability-runtime.ts"
import { assertPositiveMs, assertToken, ERROR_CODE } from "../internal/durable-shared.ts"
import type { SagaDefinition, SagaRecord, SagaStore } from "../internal/durable-types.ts"

/** Check the definition before loading or creating a saga. */
export function assertSagaDefinition<I, C extends Record<string, unknown>>(
  definition: SagaDefinition<I, C>,
): void {
  if (typeof definition !== "object" || definition === null)
    throw new TypeError("saga definition must be an object")
  assertToken(definition.name, "saga definition", 128)
  if (definition.capability !== undefined && !validCapabilityId(definition.capability))
    throw new TypeError("saga capability is invalid")
  if (typeof definition.run !== "function") throw new TypeError("saga run must be a function")
  if (
    typeof definition.compensators !== "object" ||
    definition.compensators === null ||
    Array.isArray(definition.compensators)
  ) {
    throw new TypeError("saga compensators must be an object")
  }
  for (const [name, compensator] of Object.entries(definition.compensators)) {
    assertToken(name, "saga compensator name", 128)
    if (typeof compensator !== "function")
      throw new TypeError(`saga compensator ${name} must be a function`)
  }
  if (definition.retry !== undefined) {
    if (typeof definition.retry !== "object" || definition.retry === null)
      throw new TypeError("saga retry must be an object")
    if (definition.retry.maxAttempts !== undefined)
      assertPositiveMs(definition.retry.maxAttempts, "saga maxAttempts")
    if (
      definition.retry.backoffMs !== undefined &&
      typeof definition.retry.backoffMs !== "function"
    )
      throw new TypeError("saga backoffMs must be a function")
  }
}

/** Validate and freeze a saga definition. */
export function defineSaga<I, C extends Record<string, unknown>>(
  definition: SagaDefinition<I, C>,
): SagaDefinition<I, C> {
  assertSagaDefinition(definition)
  return Object.freeze({
    ...definition,
    compensators: Object.freeze({ ...definition.compensators }),
    ...(definition.retry === undefined
      ? undefined
      : { retry: Object.freeze({ ...definition.retry }) }),
  })
}

/** Another owner holds the lease or won a conditional write. */
export class SagaConcurrencyError extends Error {
  constructor(public readonly sagaId: string) {
    super(`saga ${sagaId}: concurrent transition rejected`)
    this.name = "SagaConcurrencyError"
  }
}
/** A step requires a provider decision before recovery can proceed. */
export class SagaAmbiguousStepError extends Error {
  constructor(
    public readonly sagaId: string,
    public readonly step: string,
    public readonly effectId: string,
  ) {
    super(`saga ${sagaId}: step ${step} has an ambiguous effect`)
    this.name = "SagaAmbiguousStepError"
  }
}

/** The resolution does not match the recorded step. */
export class SagaResolutionError extends Error {
  constructor(
    public readonly sagaId: string,
    public readonly step: string,
    message: string,
  ) {
    super(`saga ${sagaId}: step ${step} ${message}`)
    this.name = "SagaResolutionError"
  }
}
/** Throw this only when a provider conclusively proves that no effect committed. */
export class SagaStepNotCommittedError extends Error {
  constructor(public readonly code = "not_committed") {
    super("saga step conclusively did not commit")
    this.name = "SagaStepNotCommittedError"
    if (!ERROR_CODE.test(code)) throw new TypeError("saga step error code is invalid")
  }
}

/** Configure persistence, time and observation for a saga engine. */
export interface SagaEngineOptions {
  readonly store: SagaStore
  readonly now?: () => number
  readonly observer?: EffectLifecycleObserver
  /** Tests/local development only. Production sagas require a durable store. */
  readonly allowMemoryStore?: boolean
  /**
   * How long one `resume` or `compensate` call owns a saga. A second call while the lease is live
   * throws `SagaConcurrencyError` and changes nothing; every transition renews the lease, and a call
   * that died is taken over once it lapses. Default 5 minutes: longer than any one step should run.
   */
  readonly leaseMs?: number
}

/** A provider decision bound to the exact step and effect. */
export type SagaAmbiguityResolution =
  | {
      readonly kind: "execution"
      readonly step: string
      readonly effectId: string
      readonly outcome: "committed"
      /** Provider-confirmed result required by later saga steps. */
      readonly result: unknown
    }
  | {
      readonly kind: "execution"
      readonly step: string
      readonly effectId: string
      readonly outcome: "not-committed"
      readonly errorCode?: string
    }
  | {
      readonly kind: "compensation"
      readonly step: string
      readonly effectId: string
      readonly outcome: "compensated" | "not-compensated"
    }

/** Run and recover workflows with durable compensation. */
export interface SagaEngine {
  execute<I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    input: I,
    options?: { readonly signal?: AbortSignal },
  ): Promise<SagaRecord>
  resume<I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<SagaRecord>
  compensate<I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<SagaRecord>
  /**
   * Apply a provider/operator-confirmed outcome to an ambiguous durable transition. The supplied
   * effect id must match the stored execution/compensation id, preventing a stale review from
   * resolving a later operation. The caller remains responsible for authenticating and authorizing
   * the operator. Call `resume` or `compensate` after the resolution.
   */
  resolveAmbiguity<I, C extends Record<string, unknown>>(
    definition: SagaDefinition<I, C>,
    sagaId: string,
    resolution: SagaAmbiguityResolution,
  ): Promise<SagaRecord>
}

let neverAbortSignal: AbortSignal | undefined
/** Use a shared inert signal when cancellation is omitted. */
export function signalOrNever(signal?: AbortSignal): AbortSignal {
  neverAbortSignal ??= new AbortController().signal
  return signal ?? neverAbortSignal
}

/** Propagate cancellation before changing saga state. */
export function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("saga execution aborted")
  }
}
