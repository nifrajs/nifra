/** Request-local owned-effect scope used by idempotency and every capability boundary. */

import {
  createEffectEvidenceScope,
  type EffectEvidenceScope,
  type EffectScopeEvidence,
} from "../effect-scope.ts"

/** The aggregate execution state for a tracked request. */
export type RequestEffectEvidence = EffectScopeEvidence

const scopeByRequest = new WeakMap<Request, EffectEvidenceScope>()

/** Bind a fresh evidence scope to a request. */
export function beginRequestEffectTracking(request: Request): EffectEvidenceScope {
  const scope = createEffectEvidenceScope()
  scopeByRequest.set(request, scope)
  return scope
}

/** Find the evidence scope assigned to the request. */
export function requestEffectScope(request: Request): EffectEvidenceScope | undefined {
  return scopeByRequest.get(request)
}

/** Read execution evidence or an empty snapshot for an untracked request. */
export function requestEffectEvidence(request: Request): RequestEffectEvidence {
  return (
    scopeByRequest.get(request)?.evidence() ??
    Object.freeze({ began: false, committed: false, ambiguous: false })
  )
}

/** Find a handler's request-local evidence. */
export function effectScopeForContext(context: object): EffectEvidenceScope | undefined {
  const request = "req" in context ? context.req : undefined
  return request instanceof Request ? scopeByRequest.get(request) : undefined
}

/** Record the beginning or commit of a manually reported effect. */
export function markEffect(context: object, committed: boolean): void {
  const scope = effectScopeForContext(context)
  if (committed) scope?.markCommitted()
  else scope?.markBegan()
}

/** A legacy beacon cannot prove what happens after the call, so it is immediately ambiguous. */
export function markBeaconEffectBegan(context: object): void {
  effectScopeForContext(context)?.markBegan()
}

/** Record that an owned operation has begun. */
export function markEffectExecuting(context: object): void {
  effectScopeForContext(context)?.markBegan()
}

/** Record that a previously started operation committed. */
export function markEffectCommitted(context: object): void {
  effectScopeForContext(context)?.markCommitted()
}

/** Record an operation with no proven terminal outcome. */
export function markEffectAmbiguous(context: object): void {
  effectScopeForContext(context)?.markAmbiguous()
}

/** Permit a retry when no owned effect has started. */
export function markRequestSafeToRetry(context: object): void {
  const scope = effectScopeForContext(context)
  if (scope === undefined) {
    throw new Error(
      "markIdempotencySafeToRetry() requires an active route with idempotency enabled",
    )
  }
  scope.markSafeToRetry()
}

/** Check whether the request can release an idempotency reservation. */
export function requestIsSafeToRetry(request: Request): boolean {
  return scopeByRequest.get(request)?.safeToRetry() ?? false
}
