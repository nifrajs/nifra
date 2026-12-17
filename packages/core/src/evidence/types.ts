import type { AssuranceEvidence, AssuranceFinding, AssuranceReport } from "../assurance.ts"
import type {
  AssuredCapabilityRoute,
  CapabilityAssuranceReport,
  CapabilityEvidence,
  CapabilityFinding,
} from "../capabilities.ts"
import type { ResponseClassification } from "../classification.ts"
import type {
  JsonSchema,
  ReflectedMount,
  ReflectedRoute,
  ReflectedSchemaField,
} from "../reflection.ts"

/** Describe one serializable schema position. */
export interface ProjectEvidenceSchemaPart {
  readonly jsonSchema?: JsonSchema
  readonly fields?: readonly ReflectedSchemaField[]
  /** The media types a body schema reads through a parser of its own. */
  readonly mediaTypes?: readonly string[]
  /** Set when the schema reads text values with `t.query`'s string coercion. */
  readonly coerces?: true
}

/** Group schema evidence for one route. */
export interface ProjectEvidenceSchema {
  /** Set only when the route chose it; absent means the default for its auth stages. */
  readonly validationOrder?: "validate-before-auth" | "auth-before-validation"
  readonly bodyLimit?: number | "unlimited"
  readonly bodyLimitReason?: string
  readonly headers?: ProjectEvidenceSchemaPart
  readonly cookies?: ProjectEvidenceSchemaPart
  readonly body?: ProjectEvidenceSchemaPart
  readonly query?: ProjectEvidenceSchemaPart
  readonly params?: ProjectEvidenceSchemaPart
  readonly response?: ProjectEvidenceSchemaPart
  readonly errors?: Readonly<Record<string, ProjectEvidenceSchemaPart>>
  readonly sse?: ProjectEvidenceSchemaPart
  /** Set when an `onValidationError` hook answers the route's validation failures. */
  readonly validationErrorHook?: true
}

/** Locate the source of a route declaration. */
export interface ProjectEvidenceSourceLocation {
  readonly file: string
  readonly line?: number
  readonly column?: number
}

/** Capture the contract and metadata of a registered route. */
export interface ProjectEvidenceRoute {
  readonly method: string
  readonly path: string
  readonly schema?: ProjectEvidenceSchema
  readonly responseContract?: "warn" | "enforce"
  readonly assurance?: readonly AssuranceEvidence[]
  readonly capabilities?: readonly string[]
  readonly family?: boolean
  readonly classification?: ResponseClassification
  readonly tool?: ReflectedRoute["tool"]
  readonly source?: readonly ProjectEvidenceSourceLocation[]
}

/** Capture the assurance decision for a route. */
export interface ProjectEvidenceAssuranceRoute {
  readonly method: string
  readonly path: string
  readonly rule?: string
  readonly evidence: readonly AssuranceEvidence[]
  readonly missing: readonly string[]
  readonly forbidden: readonly string[]
}

/** Preserve assurance results alongside project evidence. */
export interface ProjectEvidenceAssurance {
  readonly ok: boolean
  readonly routes: readonly ProjectEvidenceAssuranceRoute[]
  readonly findings: readonly AssuranceFinding[]
}

/** Capture a route's declared and evidenced capabilities. */
export interface ProjectEvidenceCapabilityRoute {
  readonly method: string
  readonly path: string
  readonly declared: readonly string[]
  readonly evidence: readonly CapabilityEvidence[]
  readonly unproven: readonly string[]
  readonly covered: boolean
  readonly classification?: AssuredCapabilityRoute["classification"]
}

/** Preserve capability coverage alongside project evidence. */
export interface ProjectEvidenceCapabilities {
  readonly ok: boolean
  readonly routes: readonly ProjectEvidenceCapabilityRoute[]
  readonly findings: readonly CapabilityFinding[]
}

/** One deterministic, persistence-safe view of a project's public and trust-relevant facts. */
export interface ProjectEvidenceSnapshot {
  readonly version: 1
  readonly routes: readonly ProjectEvidenceRoute[]
  /** Mounted children whose routes are not in `routes`, present when there is at least one. */
  readonly mounts?: readonly ReflectedMount[]
  readonly assurance?: ProjectEvidenceAssurance
  readonly capabilities?: ProjectEvidenceCapabilities
}

/** Select optional reports to include in an evidence snapshot. */
export interface ProjectEvidenceOptions {
  readonly assurance?: AssuranceReport
  readonly capabilities?: CapabilityAssuranceReport
  /**
   * An existing reflection pass. Supplying it lets several offline projections share one pass
   * without asking the runtime source for `.routes()` again. Validators are consumed only while
   * building the token-only snapshot and never cross this seam.
   */
  readonly routes?: readonly ReflectedRoute[]
  /** Optional static source locations keyed by `${METHOD}\n${path}`. */
  readonly sourceLocations?: ReadonlyMap<string, readonly ProjectEvidenceSourceLocation[]>
  /** An existing mount reflection, like `routes`. Default: `reflectMounts(source)`. */
  readonly mounts?: readonly ReflectedMount[]
}

/** One token-only evidence snapshot in a composed application surface. */
export interface ProjectEvidenceCompositionPart {
  readonly evidence: ProjectEvidenceSnapshot
  /** Public pathname prefix to add when the child receives a stripped mount request. */
  readonly pathPrefix?: string
}
