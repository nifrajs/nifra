import type {
  CapabilityApprovalGate,
  CapabilityApprovalInput,
  CapabilityExecutionJournal,
} from "../internal/capability-runtime.ts"
import type { EffectCost, EffectPhase } from "../ledger.ts"

/**
 * Optional effect-ledger fields for one `useCapability` beacon. Token-only by design: an adapter
 * names *what* it touched and *how much resource* it used - never the value it read or wrote.
 */
export interface UseCapabilityOptions {
  /** Adapter/resource token recorded on the ledger entry (`repo:orders`). */
  readonly target?: string
  /** Dimensionless resource counters recorded on the ledger entry. */
  readonly cost?: EffectCost
  /** Keyed payload digest (see `computeEffectDigest`). */
  readonly digest?: string
}

/** Supply outcome metadata for a previously recorded use. */
export interface CapabilityOutcomeOptions extends UseCapabilityOptions {
  /** An outcome can only be recorded after the intent beacon succeeded. */
  readonly phase: Exclude<EffectPhase, "intent">
  /** Outcome error as a bounded token code. */
  readonly error?: { readonly code: string }
}

/** Durable controls consumed by `executeCapability`; none of these fields enter the effect ledger. */
export interface CapabilityExecutionOptions extends UseCapabilityOptions {
  readonly approval?: CapabilityApprovalInput & { readonly gate: CapabilityApprovalGate }
  readonly journal?: CapabilityExecutionJournal
}

/** Context passed to the owned effect callback. Use the signal for cancellation-aware I/O. */
export interface CapabilityExecutionContext {
  readonly effectId: string
  readonly signal: AbortSignal
}

/** Execute a capability under its admission and lifecycle hooks. */
export type CapabilityExecutor<T> = (execution: CapabilityExecutionContext) => T | PromiseLike<T>

/** A capability admission policy returned without calling `next()`. */
export class CapabilityDeniedError extends Error {
  constructor(
    public readonly capability: string,
    public readonly effectId: string,
  ) {
    super(`capability assurance: ${capability} was denied by an async interceptor`)
    this.name = "CapabilityDeniedError"
  }
}

/** A capability admission policy exceeded its configured bound. */
export class CapabilityInterceptorTimeoutError extends Error {
  constructor(
    public readonly capability: string,
    public readonly effectId: string,
    public readonly timeoutMs: number,
  ) {
    super(`capability assurance: ${capability} admission timed out after ${timeoutMs}ms`)
    this.name = "CapabilityInterceptorTimeoutError"
  }
}

/** The request was cancelled while capability admission was pending. */
export class CapabilityAdmissionAbortedError extends Error {
  constructor(
    public readonly capability: string,
    public readonly effectId: string,
  ) {
    super(`capability assurance: ${capability} admission was aborted`)
    this.name = "CapabilityAdmissionAbortedError"
  }
}

/** An interceptor called its one-shot `next()` continuation more than once, or after it returned. */
export class CapabilityInterceptorProtocolError extends Error {
  constructor(
    public readonly capability: string,
    public readonly effectId: string,
  ) {
    super(
      `capability assurance: ${capability} interceptor called next() more than once or after it returned`,
    )
    this.name = "CapabilityInterceptorProtocolError"
  }
}

/** The effect may have committed, but its durable terminal transition could not be recorded. */
export class CapabilityJournalTransitionError extends Error {
  constructor(
    public readonly capability: string,
    public readonly effectId: string,
    public readonly transition: "committed",
  ) {
    super(`capability assurance: ${capability} durable ${transition} transition failed`)
    this.name = "CapabilityJournalTransitionError"
  }
}
