import type { DataClassification } from "../classification.ts"
import type { ReflectedMount, ReflectedRoute } from "../reflection.ts"

/** Distinguish domain operations from operational concerns. */
export type CapabilityZone = "domain" | "operational"

/** Distinguish reads from writes in policy matching. */
export type CapabilityAccess = "read" | "write"

/** Describe the replay guarantee expected of a capability. */
export type CapabilityIdempotency = "none" | "request" | "durable"

/** Declare the policy metadata attached to a capability token. */
export interface CapabilityDefinition {
  readonly id: string
  /** Domain state is subject to HTTP method semantics; operational writes (logs/metrics) are not. */
  readonly zone: CapabilityZone
  readonly access: CapabilityAccess
  /** Evidence required when this capability may execute. Default `none`. */
  readonly idempotency?: CapabilityIdempotency
}

/** Associate source imports with required capability declarations. */
export interface CapabilityImportRule {
  /** Exact module specifier, or a trailing `/*` prefix rule. */
  readonly specifier: string
  readonly capabilities: readonly string[]
  /**
   * Allow this seam to be absent. A rule that matches no import anywhere in the project is reported
   * as `unmatched-provenance-seam` by default, because a specifier written differently from the
   * import it means to govern (`"./db/client.ts"` vs `import "./db/client"`) governs nothing and
   * every route touching that effect still passes. Set this only for a policy shared across projects
   * where some of them genuinely do not use the seam.
   */
  readonly optional?: boolean
}

/** Describe an import denied by capability policy. */
export interface ForbiddenCapabilityImport {
  /** Exact module specifier, or a trailing `/*` prefix rule. */
  readonly specifier: string
  readonly reason: string
}

/** Match routes whose capability declarations are checked together. */
export interface CapabilityRouteSelector {
  readonly methods?: readonly string[]
  readonly paths?: readonly string[]
}

/** Associate routes with their source modules. */
export interface CapabilityRouteModule {
  readonly match: CapabilityRouteSelector
  /** Project-relative modules that implement the selected routes. */
  readonly modules: readonly string[]
}

/** Specify how missing provenance affects assurance. */
export interface CapabilityProvenancePolicy {
  readonly imports: readonly CapabilityImportRule[]
  readonly forbiddenImports: readonly ForbiddenCapabilityImport[]
  /** Explicit associations for contract/generated routes that source scanning cannot locate. */
  readonly routeModules?: readonly CapabilityRouteModule[]
}

/** Group capability definitions and source rules. */
export interface CapabilityPolicy {
  readonly definitions: readonly CapabilityDefinition[]
  /** Required: capability assurance without a static provenance firewall is incomplete. */
  readonly provenance: CapabilityProvenancePolicy
  /** Default `capabilities.lock.json`. */
  readonly lockfile?: string
}

/** Identify the origin of capability evidence. */
export type CapabilityEvidenceKind = "static" | "runtime"

/** Token-only effect evidence. `source` is an adapter/module id, never request or business data. */
export interface CapabilityEvidence {
  readonly id: string
  readonly kind: CapabilityEvidenceKind
  readonly source: string
}

/** Associate capability observations with one route. */
export interface RouteCapabilityEvidence {
  readonly method: string
  readonly path: string
  /** True only when the route's reachable module graph was actually scanned. */
  readonly covered: boolean
  readonly evidence: readonly CapabilityEvidence[]
  /** The probable cause of an uncovered route, when the collector can tell. */
  readonly uncoveredReason?: string
}

/** Collect evidence for the routes under review. */
export interface CapabilityEvidenceSet {
  readonly routes: readonly RouteCapabilityEvidence[]
  /** Optional already-composed route reflection for mounted application surfaces. */
  readonly reflectedRoutes?: readonly ReflectedRoute[]
  /** The mounts reflection cannot see into, when already composed. Default: `reflectMounts(source)`. */
  readonly mounts?: readonly ReflectedMount[]
}

/** Identify the reason for a capability finding. */
export type CapabilityFindingCode =
  | "unknown-capability"
  | "provenance-uncovered"
  | "undeclared-capability-evidence"
  | "safe-method-domain-write"
  | "unconfined-write-reach"
  | "missing-request-idempotency"
  | "missing-durable-idempotency"
  | "forbidden-effect-import"
  | "provenance-truncated"
  | "unmatched-provenance-seam"
  | "opaque-mount-undeclared"

/** Explain a capability policy violation. */
export interface CapabilityFinding {
  readonly code: CapabilityFindingCode
  readonly method: string
  readonly path: string
  readonly capability?: string
  readonly message: string
}

/** Describe declarations and evidence for a checked route. */
export interface AssuredCapabilityRoute {
  readonly method: string
  readonly path: string
  readonly declared: readonly string[]
  readonly evidence: readonly CapabilityEvidence[]
  /** Declared capabilities without static/runtime evidence. Informational, never treated as proof. */
  readonly unproven: readonly string[]
  readonly covered: boolean
  /** Highest data-sensitivity the response carries, when the route declares it. */
  readonly classification?: DataClassification
  /** `"declared"` for a route an opaque mount states it serves: listed on the mount's word, never
   * analyzed. Absent on an analyzed route. */
  readonly analysis?: "declared"
}

/**
 * Part of the app that assurance knowingly does not cover: a mount declared `opaque`. Listed so the
 * report states its own boundary; it never fails the report.
 */
export interface CapabilityGap {
  readonly kind: "opaque-mount"
  /** The mount prefix with `/*`. */
  readonly path: string
  /** The declared reason. */
  readonly reason: string
}

/** Summarize capability coverage and gaps across routes. */
export interface CapabilityAssuranceReport {
  readonly ok: boolean
  readonly routes: readonly AssuredCapabilityRoute[]
  readonly findings: readonly CapabilityFinding[]
  /** Declared known gaps, present when there is at least one. */
  readonly gaps?: readonly CapabilityGap[]
}

/** Persist a route's capabilities in deterministic order. */
export interface CapabilitySnapshotRoute {
  readonly method: string
  readonly path: string
  readonly declared: readonly string[]
  readonly evidenced: readonly string[]
  readonly unproven: readonly string[]
  /** Recorded so a route that starts returning `pii`/`secret` flips the lockfile and forces a review. */
  readonly classification?: DataClassification
  readonly analysis?: "declared"
}

/** Capture the lockfile representation of a capability report. */
export interface CapabilitySnapshot {
  readonly nifraCapabilities: 1
  readonly routes: readonly CapabilitySnapshotRoute[]
}
