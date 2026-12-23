export {
  BoundaryAssumptionError,
  type BoundaryValidator,
  guardBoundary,
  type StandardSchemaValidatorLike,
} from "./boundary.ts"
export {
  computeProofCacheKey,
  type ProofCacheKeyInput,
  readCachedProof,
  writeCachedProof,
} from "./cache.ts"
export { canonicalJson, sha256Hex } from "./canonical-json.ts"
export {
  type AssumedBoundaryRecord,
  type BuildProofCertificateInput,
  buildProofCertificate,
  type CertificateObligation,
  canonicalProofCertificate,
  type ProofCertificate,
  type ProofCertificateBody,
  type ProofCertificateSignature,
  type ProofCertificateSigner,
  type ProofCertificateSolvers,
  parseProofCertificate,
  parseProofCertificateSignature,
  serializeProofCertificate,
  serializeProofCertificateSignature,
  signProofCertificate,
  type VerifiedModuleDigest,
  verifyProofCertificateSignature,
} from "./certificate.ts"
export {
  formatCounterexampleEvidence,
  type VerifyDiagnostic,
  type VerifyDiagnosticCode,
  type VerifyDiagnosticFix,
  type VerifySeverity,
  verifyDiagnostic,
} from "./diagnostics.ts"
export {
  type BoundaryAxiom,
  type ContractProofDefinition,
  type ContractProofInput,
  type DischargedObligation,
  defineBoundaryAxiom,
  defineContractProof,
  definePolicyProof,
  type ObligationKind,
  type PolicyProofDefinition,
  type ProofRunReport,
  verifyContractProof,
  verifyPolicyProof,
} from "./dsl.ts"
export {
  defineStateMachine,
  type IdentityIsolationRule,
  type StateMachineCheckOptions,
  type StateMachineDefinition,
  type StateMachineLivenessRule,
  verifyStateMachine,
} from "./model-check/explorer.ts"
export {
  definePredictiveProof,
  type PredictiveCheckOptions,
  type PredictiveProofDefinition,
  verifyPredictiveCapability,
} from "./model-check/predictive-ui.ts"
export {
  defineSagaProof,
  type SagaCheckOptions,
  type SagaProofDefinition,
  type SagaStepSpec,
  verifySaga,
} from "./model-check/saga.ts"
export {
  type DiscoveredRoute,
  matchesRouteSelector,
  type RouteDiscoverer,
  type RouteSelector,
  type VerifyPreset,
} from "./preset.ts"
export {
  type AnyProofDefinition,
  type VerifyProjectOptions,
  type VerifyProjectResult,
  verifyProject,
} from "./runner.ts"
export {
  compileFunctionToSmt,
  type DomainType,
  type FlattenedDomain,
  flattenDomain,
  type SmtValue,
  v,
} from "./smt/compiler.ts"
export {
  defineEquivalenceProof,
  type EquivalenceProofDefinition,
  verifyEquivalenceProof,
} from "./smt/equivalence.ts"
export {
  getZ3Version,
  parseZ3Model,
  resolveZ3Binary,
  runZ3,
  type SmtRunOptions,
  type SmtRunResult,
  type SmtStatus,
} from "./smt/z3.ts"
export {
  checkVerifiedSubset,
  type SubsetCheckOptions,
  type SubsetCheckResult,
} from "./subset/checker.ts"
