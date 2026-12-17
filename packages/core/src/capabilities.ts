export { evaluateCapabilityAssurance } from "./capabilities/assess.ts"
export { executeCapability } from "./capabilities/execute.ts"
export {
  CapabilityAdmissionAbortedError,
  CapabilityDeniedError,
  type CapabilityExecutionContext,
  type CapabilityExecutionOptions,
  type CapabilityExecutor,
  CapabilityInterceptorProtocolError,
  CapabilityInterceptorTimeoutError,
  CapabilityJournalTransitionError,
  type CapabilityOutcomeOptions,
  type UseCapabilityOptions,
} from "./capabilities/execution.ts"
export { recordCapabilityOutcome, useCapability } from "./capabilities/guard.ts"
export { narrowCapabilityContext } from "./capabilities/interceptors.ts"
export { attachCapabilityJournal, capabilityJournalOf } from "./capabilities/journal.ts"
export { defineCapabilityPolicy } from "./capabilities/policy.ts"
export { declaredCapabilities, snapshotCapabilities } from "./capabilities/snapshot.ts"

export type {
  AssuredCapabilityRoute,
  CapabilityAccess,
  CapabilityAssuranceReport,
  CapabilityDefinition,
  CapabilityEvidence,
  CapabilityEvidenceKind,
  CapabilityEvidenceSet,
  CapabilityFinding,
  CapabilityFindingCode,
  CapabilityGap,
  CapabilityIdempotency,
  CapabilityImportRule,
  CapabilityPolicy,
  CapabilityProvenancePolicy,
  CapabilityRouteModule,
  CapabilityRouteSelector,
  CapabilitySnapshot,
  CapabilitySnapshotRoute,
  CapabilityZone,
  ForbiddenCapabilityImport,
  RouteCapabilityEvidence,
} from "./capabilities/types.ts"

export type { EffectLifecycleObserver } from "./effect-lifecycle.ts"

export type {
  AroundCapabilityOptions,
  CapabilityApprovalGate,
  CapabilityApprovalInput,
  CapabilityExecutionIdentity,
  CapabilityExecutionJournal,
  CapabilityInterceptor,
  CapabilityInterceptorEvent,
  CapabilityInterceptorNext,
  CapabilityUseEvent,
} from "./internal/capability-runtime.ts"
export { validCapabilityId } from "./internal/capability-runtime.ts"
