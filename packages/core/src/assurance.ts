export type {
  AssuranceAttachment,
  AssuranceDeclaration,
  AssuranceEvidence,
  AssuranceScope,
} from "@nifrajs/kit/assurance"
export { withRouteAssurance } from "@nifrajs/kit/assurance"
export { assure, NIFRA_ASSURANCE } from "./assurance/attachment.ts"
export { defineAssuranceConfig } from "./assurance/config.ts"
export type {
  ContractAuthContext,
  ContractCaseContext,
  ContractCaseKind,
  ContractExpectedResponse,
  ContractTarget,
  ContractWitness,
  InvariantExecutor,
  InvariantRunOptions,
  InvariantSetup,
  InvariantSetupResult,
  InvariantsConfig,
} from "./assurance/contracts.ts"
export { evaluateRouteAssurance, matchesAssuranceSelector } from "./assurance/evaluate.ts"
export { type AppliedInvariantSetup, applyInvariantSetup } from "./assurance/invariants.ts"
export { defineAssurancePolicy } from "./assurance/policy.ts"
export type { AssuranceRouteSelector } from "./assurance/route-selector.ts"
export type { AssuranceEvaluationOptions } from "./assurance/selectors.ts"
export type {
  AssuranceConfig,
  AssuranceFinding,
  AssuranceFindingCode,
  AssurancePolicy,
  AssuranceReport,
  AssuranceRule,
  AssuranceRulePack,
  AssuranceSizeBudget,
  AssuredRoute,
  FormalVerificationConfig,
  IdempotencyWorkload,
} from "./assurance/types.ts"
export {
  type SecurityBaselineLevel,
  type SecurityBaselineOptions,
  securityBaseline,
} from "./security/baseline.ts"
