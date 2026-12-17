import {
  type EffectLifecycleObserver,
  type EffectLifecycleStage,
  type EffectTraceParent,
  type EmitEffectLifecycleInput,
  emitEffectLifecycle,
} from "./effect-lifecycle.ts"
import { validCapabilityId } from "./internal/capability-runtime.ts"
import type { Draft } from "./internal/draft.ts"
import { type EffectMetadata, normalizeEffectMetadata } from "./ledger.ts"

function notify(
  observers: readonly EffectLifecycleObserver[],
  trace: EffectTraceParent | undefined,
  event: Draft<EmitEffectLifecycleInput>,
) {
  if (trace !== undefined) event.trace = trace
  emitEffectLifecycle(observers, event)
}

const ERROR_CODE = /^[a-z][a-z0-9_.-]{0,63}$/

/** Summarize whether work began, committed or has an uncertain outcome. */
export interface EffectScopeEvidence {
  readonly began: boolean
  readonly committed: boolean
  readonly ambiguous: boolean
}

/** Immutable metadata available throughout one effect attempt. */
export interface OwnedEffectContext extends EffectMetadata {
  readonly effectId: string
  readonly capability: string
  readonly stage: Exclude<EffectLifecycleStage, "admission" | "reconciliation">
  readonly signal: AbortSignal
  readonly attempt?: number
}

/** Persist changes in the execution state of an owned effect. */
export interface OwnedEffectTransitions<T> {
  intent?(context: OwnedEffectContext): void | PromiseLike<void>
  executing?(context: OwnedEffectContext): void | PromiseLike<void>
  committed?(context: OwnedEffectContext, result: T): void | PromiseLike<void>
  failed?(
    context: OwnedEffectContext,
    input: { readonly began: boolean; readonly errorCode: string; readonly error: unknown },
  ): void | PromiseLike<void>
}

/** Configure admission and observation for one attempt. */
export interface OwnedEffectRunOptions<T> extends EffectMetadata {
  readonly effectId?: string
  readonly capability: string
  readonly stage?: Exclude<EffectLifecycleStage, "admission" | "reconciliation">
  readonly signal?: AbortSignal
  readonly attempt?: number
  readonly trace?: EffectTraceParent
  /** Per-run observers, combined with the scope's observers. */
  readonly observers?: readonly EffectLifecycleObserver[]
  /** Optional admission boundary executed before the effect is marked as begun. */
  readonly admit?: (context: OwnedEffectContext) => void | PromiseLike<void>
  readonly transitions?: OwnedEffectTransitions<T>
  readonly errorCode?: string | ((error: unknown, began: boolean) => string)
  /** Classify a caught execution failure when the caller can prove it is terminal. */
  readonly failurePhase?: (error: unknown, began: boolean) => "failed" | "ambiguous"
}

/** Configure cancellation, identifiers and observers shared by related effects. */
export interface EffectScopeOptions {
  readonly observers?: readonly EffectLifecycleObserver[]
  readonly signal?: AbortSignal
  readonly effectId?: () => string
}

/** Track execution evidence across operations in one request. */
export interface EffectEvidenceScope {
  evidence(): EffectScopeEvidence
  /** Legacy/manual effects cannot prove a terminal outcome and therefore become ambiguous. */
  markBegan(): void
  /** Pair a prior manual `markBegan()` with a proven commit. */
  markCommitted(): void
  /** Preserve uncertainty when a caller loses the terminal outcome. */
  markAmbiguous(): void
  /** Settle one begun effect as a proven terminal failure without claiming it committed. */
  markFailed(): void
  /**
   * Declare that the enclosing request may release its idempotency reservation if it returns a
   * server error before any owned effect begins.
   */
  markSafeToRetry(): void
  /** True only while the retry declaration remains backed by evidence that no effect began. */
  safeToRetry(): boolean
}

/** Run effects and report aggregate evidence for the owning request. */
export interface EffectScope extends EffectEvidenceScope {
  run<T>(
    options: OwnedEffectRunOptions<T>,
    execute: (context: OwnedEffectContext) => T | PromiseLike<T>,
  ): Promise<T>
}

let neverSignal: AbortSignal | undefined
function signalOrNever(signal?: AbortSignal): AbortSignal {
  neverSignal ??= new AbortController().signal
  return signal ?? neverSignal
}

function assertEffectId(value: string): void {
  if (!/^[!-~]{1,64}$/u.test(value))
    throw new TypeError("effect id must be a bounded printable token")
}

function codeFor(
  configured: OwnedEffectRunOptions<unknown>["errorCode"],
  error: unknown,
  began: boolean,
): string {
  const code =
    typeof configured === "function"
      ? configured(error, began)
      : (configured ?? (began ? "execution_failed" : "admission_failed"))
  if (typeof code !== "string" || !ERROR_CODE.test(code))
    throw new TypeError("effect errorCode is invalid")
  return code
}

/** Lightweight aggregate evidence shared by request idempotency and full owned-effect runners. */
export function createEffectEvidenceScope(): EffectEvidenceScope {
  const aggregate = { began: false, committed: false }
  let uncertain = 0
  let retryDeclared = false
  return Object.freeze({
    evidence() {
      return Object.freeze({ ...aggregate, ambiguous: uncertain > 0 })
    },
    markBegan() {
      aggregate.began = true
      retryDeclared = false
      uncertain++
    },
    markCommitted() {
      aggregate.began = true
      aggregate.committed = true
      if (uncertain > 0) uncertain--
    },
    markAmbiguous() {
      aggregate.began = true
      retryDeclared = false
      if (uncertain === 0) uncertain = 1
    },
    markFailed() {
      aggregate.began = true
      retryDeclared = false
      if (uncertain > 0) uncertain--
    },
    markSafeToRetry() {
      if (aggregate.began) {
        throw new Error("cannot mark an idempotent request safe to retry after an effect began")
      }
      retryDeclared = true
    },
    safeToRetry() {
      return retryDeclared && !aggregate.began
    },
  })
}

/** Create an isolated owner for external effects and their lifecycle events. */
export function createEffectScope(
  options: EffectScopeOptions = {},
  evidenceScope: EffectEvidenceScope = createEffectEvidenceScope(),
): EffectScope {
  const observers = Object.freeze([...(options.observers ?? [])])
  const idFor = options.effectId ?? crypto.randomUUID.bind(crypto)

  const scope: EffectScope = {
    async run<T>(
      input: OwnedEffectRunOptions<T>,
      execute: (context: OwnedEffectContext) => T | PromiseLike<T>,
    ) {
      if (typeof execute !== "function")
        throw new TypeError("owned effect executor must be a function")
      if (!validCapabilityId(input.capability))
        throw new TypeError("owned effect capability is invalid")
      const effectId = input.effectId ?? idFor()
      assertEffectId(effectId)
      const metadata = normalizeEffectMetadata(input)
      const signal = input.signal ?? options.signal ?? signalOrNever()
      const stage = input.stage ?? "execution"
      if (
        input.attempt !== undefined &&
        (!Number.isSafeInteger(input.attempt) || input.attempt < 1)
      )
        throw new RangeError("owned effect attempt must be a positive safe integer")
      const context: Draft<OwnedEffectContext> = {
        effectId,
        capability: input.capability,
        stage,
        signal,
        ...metadata,
      }
      if (input.attempt !== undefined) context.attempt = input.attempt
      Object.freeze(context)
      const runObservers =
        input.observers === undefined
          ? observers
          : Object.freeze([...observers, ...input.observers])
      let began = false
      const startedAt = performance.now()
      try {
        if (signal.aborted) throw signal.reason
        await input.transitions?.intent?.(context)
        if (input.admit !== undefined) {
          notify(runObservers, input.trace, {
            ...context,
            stage: "admission",
            phase: "started",
          })
          await input.admit(context)
          notify(runObservers, input.trace, {
            ...context,
            stage: "admission",
            phase: "succeeded",
            durationMs: Math.max(0, performance.now() - startedAt),
          })
        }
        if (signal.aborted) throw signal.reason
        await input.transitions?.executing?.(context)
        began = true
        evidenceScope.markBegan()
        const executionStartedAt = performance.now()
        notify(runObservers, input.trace, {
          ...context,
          phase: "started",
        })
        const result = await execute(context)
        await input.transitions?.committed?.(context, result)
        evidenceScope.markCommitted()
        notify(runObservers, input.trace, {
          ...context,
          phase: "succeeded",
          durationMs: Math.max(0, performance.now() - executionStartedAt),
        })
        return result
      } catch (error) {
        // A misconfigured `errorCode` or `failurePhase` is thrown only once the effect is settled
        // with the defaults: thrown here, it left the durable record unfinished.
        let misconfigured: { readonly error: unknown } | undefined
        let errorCode = began ? "execution_failed" : "admission_failed"
        let failurePhase: "failed" | "ambiguous" = began ? "ambiguous" : "failed"
        try {
          errorCode = codeFor(input.errorCode, error, began)
          const phase = input.failurePhase?.(error, began) ?? failurePhase
          if (phase !== "failed" && phase !== "ambiguous") {
            throw new TypeError("owned effect failurePhase returned an invalid phase")
          }
          failurePhase = phase
        } catch (invalid) {
          misconfigured = { error: invalid }
        }
        try {
          await input.transitions?.failed?.(context, { began, errorCode, error })
        } catch {
          // Preserve the owned effect's cause. Reconciliation sees the unfinished durable state.
        }
        if (began && failurePhase === "failed") evidenceScope.markFailed()
        notify(runObservers, input.trace, {
          ...context,
          stage: began ? stage : input.admit === undefined ? stage : "admission",
          phase: began ? failurePhase : "failed",
          durationMs: Math.max(0, performance.now() - startedAt),
          errorCode,
        })
        throw misconfigured === undefined ? error : misconfigured.error
      }
    },
    evidence: () => evidenceScope.evidence(),
    markBegan: () => evidenceScope.markBegan(),
    markCommitted: () => evidenceScope.markCommitted(),
    markAmbiguous: () => evidenceScope.markAmbiguous(),
    markFailed: () => evidenceScope.markFailed(),
    markSafeToRetry: () => evidenceScope.markSafeToRetry(),
    safeToRetry: () => evidenceScope.safeToRetry(),
  }
  return Object.freeze(scope)
}
