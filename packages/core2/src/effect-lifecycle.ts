import { validCapabilityId } from "./internal/capability-runtime.ts"
import type { Draft } from "./internal/draft.ts"
import { type EffectMetadata, normalizeEffectMetadata } from "./ledger.ts"

/** A bounded, payload-free stage in an effect's lifecycle. */
export type EffectLifecycleStage = "admission" | "execution" | "compensation" | "reconciliation"

/** The transition observed within one execution stage. */
export type EffectLifecyclePhase = "started" | "succeeded" | "failed" | "ambiguous"

/** Trace-parent tokens copied structurally from an installed tracing plugin. */
export interface EffectTraceParent {
  readonly traceId: string
  readonly spanId: string
  readonly sampled: boolean
}

/**
 * Token-only lifecycle evidence. There is deliberately no payload, argument, result, error message,
 * request, or context field, so observation adapters cannot accidentally export business data.
 */
export interface EffectLifecycleEvent extends EffectMetadata {
  readonly effectId: string
  readonly capability: string
  readonly stage: EffectLifecycleStage
  readonly phase: EffectLifecyclePhase
  readonly at: number
  readonly durationMs?: number
  readonly attempt?: number
  readonly errorCode?: string
  readonly trace?: EffectTraceParent
}

/** Observation is fail-open: a broken sink must never change effect behavior. */
export type EffectLifecycleObserver = (event: EffectLifecycleEvent) => void

const ERROR_CODE = /^[a-z][a-z0-9_.-]{0,63}$/

/** Read a validated trace parent from an instrumented context. */
export function effectTraceParentOf(context: object): EffectTraceParent | undefined {
  const trace = "trace" in context ? context.trace : undefined
  if (
    trace === null ||
    typeof trace !== "object" ||
    !("traceId" in trace) ||
    !("spanId" in trace) ||
    !("sampled" in trace)
  )
    return undefined
  if (
    typeof trace.traceId !== "string" ||
    !/^[0-9a-f]{32}$/.test(trace.traceId) ||
    typeof trace.spanId !== "string" ||
    !/^[0-9a-f]{16}$/.test(trace.spanId) ||
    typeof trace.sampled !== "boolean"
  ) {
    return undefined
  }
  return Object.freeze({ traceId: trace.traceId, spanId: trace.spanId, sampled: trace.sampled })
}

/** Metadata available when reporting an effect transition. */
export interface EmitEffectLifecycleInput extends EffectMetadata {
  readonly effectId: string
  readonly capability: string
  readonly stage: EffectLifecycleStage
  readonly phase: EffectLifecyclePhase
  readonly at?: number
  readonly durationMs?: number
  readonly attempt?: number
  readonly errorCode?: string
  readonly trace?: EffectTraceParent
}

/** @internal Validate, freeze, and fan out one token-only event. */
export function emitEffectLifecycle(
  observers: readonly EffectLifecycleObserver[],
  input: EmitEffectLifecycleInput,
): void {
  if (observers.length === 0) return
  if (!validCapabilityId(input.capability) || !/^[!-~]{1,64}$/u.test(input.effectId)) return
  let metadata: EffectMetadata
  try {
    metadata = normalizeEffectMetadata(input)
  } catch {
    return
  }
  const at = input.at ?? Date.now()
  if (!Number.isFinite(at) || at < 0) return
  if (
    input.durationMs !== undefined &&
    (!Number.isFinite(input.durationMs) || input.durationMs < 0)
  ) {
    return
  }
  if (input.attempt !== undefined && (!Number.isSafeInteger(input.attempt) || input.attempt < 1)) {
    return
  }
  if (
    input.errorCode !== undefined &&
    (typeof input.errorCode !== "string" || !ERROR_CODE.test(input.errorCode))
  )
    return
  const event: Draft<EffectLifecycleEvent> = {
    effectId: input.effectId,
    capability: input.capability,
    stage: input.stage,
    phase: input.phase,
    at,
  }
  if (input.durationMs !== undefined) event.durationMs = input.durationMs
  if (input.attempt !== undefined) event.attempt = input.attempt
  if (input.errorCode !== undefined) event.errorCode = input.errorCode
  if (metadata.target !== undefined) event.target = metadata.target
  if (metadata.cost !== undefined) event.cost = Object.freeze({ ...metadata.cost })
  if (metadata.digest !== undefined) event.digest = metadata.digest
  if (input.trace !== undefined) event.trace = input.trace
  Object.freeze(event)
  for (const observer of observers) {
    try {
      observer(event)
    } catch {
      // Observation is deliberately fail-open.
    }
  }
}
