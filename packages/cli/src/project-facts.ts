import type { CapabilityProjectReport } from "./capabilities-tool.ts"
import type {
  CheckAssuranceContext,
  CheckConfig,
  CheckTypecheckResult,
} from "./check-diagnostics.ts"
import type {
  ManifestDriftFinding,
  SourceFinding,
  SqlFinding,
  StaticRouteFinding,
  TransitiveServerImportFinding,
  TypedClientFinding,
  UnresolvedRoutePathFinding,
} from "./check-scan.ts"
import type { DoctorResult } from "./doctor.ts"
import type { TypeScriptSession } from "./internal/typescript-import.ts"
import type { PipelineReport } from "./pipeline-report.ts"
import type { RulePack, SourceIndex } from "./rules/index.ts"

export interface ProjectSourceFindings {
  readonly fetches: readonly TypedClientFinding[]
  /** Hand-rolled `new EventSource("/…")` / `new WebSocket("/…")` to the app's own streaming surface. */
  readonly streams: readonly TypedClientFinding[]
  readonly untypedClients: readonly SourceFinding[]
  readonly removedImports: readonly SourceFinding[]
  readonly responseRoutes: readonly SourceFinding[]
  readonly interpolatedSql: readonly SqlFinding[]
  /** Route registrations whose path is neither a literal nor a constant the scan resolves. */
  readonly routePaths: readonly UnresolvedRoutePathFinding[]
}

export interface ProjectPackageFacts {
  readonly doctor: DoctorResult
  readonly manifestDrift: readonly ManifestDriftFinding[]
}

export interface ProjectPolicyFacts {
  readonly assurance?: CheckAssuranceContext
  readonly capability?: CapabilityProjectReport
  readonly checkConfig: CheckConfig
  readonly rulePacks: readonly RulePack[]
}

export interface ContractCheckFacts {
  readonly present: boolean
  readonly vacuous: boolean
  readonly diagnostics: readonly { readonly route?: string; readonly message: string }[]
  /** `METHOD /path` of every route `backend/app.ts` serves; set only when the lock check loaded it. */
  readonly served?: readonly string[]
  /** `METHOD /path` of each authenticated route that validates its input before its auth hook runs. */
  readonly inputBeforeAuth?: readonly string[]
  readonly error?: string
  /** Set when a Blood project tracks its `.blood/` compiler store in Git. */
  readonly trackedStore?: string
}

/** Check-wide inputs that rules format into diagnostics. Scanners populate facts; rules own policy. */
export interface ProjectCheckFacts {
  readonly typecheck: CheckTypecheckResult
  readonly sqlCompilerAvailable: boolean
  /** Set when a project TypeScript install is present but outside the scanner adapter range. */
  readonly unsupportedTypeScriptVersion?: string
  /** Why component modules could not be checked: the project's TypeScript has no compiler API. */
  readonly componentCheckUnsupported?:
    | { readonly version: string; readonly message: string }
    | undefined
  /** Shared syntax/checker session for built-in rules; omitted from serialized check output. */
  readonly typescriptSession?: TypeScriptSession
  readonly checkConfigError?: string
  readonly checkConfigWarnings: readonly string[]
  readonly contracts: ContractCheckFacts
}

export interface ProjectFacts {
  readonly source: SourceIndex
  readonly routes: readonly StaticRouteFinding[]
  readonly importGraph: readonly TransitiveServerImportFinding[]
  readonly packages: ProjectPackageFacts
  readonly pipeline?: PipelineReport
  readonly policies: ProjectPolicyFacts
  readonly check: ProjectCheckFacts
  readonly sourceFindings: ProjectSourceFindings
}

export type ProjectFactsSeed = ProjectFacts

function freezeFindings<T extends object>(findings: readonly T[]): readonly T[] {
  return Object.freeze(findings.map((finding) => Object.freeze({ ...finding })))
}

/**
 * Publish the one immutable rule snapshot. The loader owns all mutable scan buffers; rules only see
 * these copied, frozen collections. Policy/config objects remain caller-owned because assurance config
 * can contain executable adapters and must not be frozen as a side effect of checking.
 */
export function freezeProjectFacts(seed: ProjectFactsSeed): ProjectFacts {
  const sourceFindings: ProjectSourceFindings = Object.freeze({
    fetches: freezeFindings(seed.sourceFindings.fetches),
    streams: freezeFindings(seed.sourceFindings.streams),
    untypedClients: freezeFindings(seed.sourceFindings.untypedClients),
    removedImports: freezeFindings(seed.sourceFindings.removedImports),
    responseRoutes: freezeFindings(seed.sourceFindings.responseRoutes),
    interpolatedSql: freezeFindings(seed.sourceFindings.interpolatedSql),
    routePaths: freezeFindings(seed.sourceFindings.routePaths),
  })
  const policies = Object.freeze({
    ...seed.policies,
    rulePacks: Object.freeze([...seed.policies.rulePacks]),
  })
  const check = Object.freeze({
    ...seed.check,
    typecheck: Object.freeze({ ...seed.check.typecheck }),
    checkConfigWarnings: Object.freeze([...seed.check.checkConfigWarnings]),
    contracts: Object.freeze({
      ...seed.check.contracts,
      diagnostics: freezeFindings(seed.check.contracts.diagnostics),
    }),
  })
  return Object.freeze({
    ...seed,
    source: Object.freeze(seed.source),
    routes: freezeFindings(seed.routes),
    importGraph: freezeFindings(seed.importGraph),
    packages: Object.freeze({
      doctor: seed.packages.doctor,
      manifestDrift: freezeFindings(seed.packages.manifestDrift),
    }),
    ...(seed.pipeline === undefined ? {} : { pipeline: Object.freeze(seed.pipeline) }),
    policies,
    check,
    sourceFindings,
  })
}
