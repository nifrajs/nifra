/**
 * Unified zero-code L5 formal verification auto-extractor (`autoExtractProjectProofs`).
 *
 * Composes Phase 1 (directive-free discovery & schema lowering), Phase 2 (backend SMT policies,
 * route contracts, and pure sagas), Phase 3 (UI state machines and predictive capabilities),
 * and optional `tla` (`aidenybai/tla-ts`) stateful TypeScript model checking.
 */

import type {
  AnyProofDefinition,
  BoundaryAxiom,
  EquivalenceProofDefinition,
} from "@nifrajs/verify-core"
import { extractBackendProofs } from "./backend-extract.ts"
import { extractDiffEquivalenceProofs } from "./diff-equivalence.ts"
import {
  type DiscoveredProject,
  type DiscoverProjectOptions,
  discoverVerifiableModules,
} from "./discover.ts"
import { checkSqlTenantScope, type SqlTenantScopeResult } from "./sql-scope.ts"
import {
  extractTlaProofs,
  isTlaAvailable,
  type TlaExtractResult,
  type TlaModelProofDefinition,
} from "./tla-adapter.ts"
import { extractUiProofs } from "./ui-extract.ts"

export {
  type BackendExtractOptions,
  type BackendExtractResult,
  extractBackendProofs,
} from "./backend-extract.ts"
export { extractDiffEquivalenceProofs } from "./diff-equivalence.ts"
export {
  type DiscoveredFunction,
  type DiscoveredInterface,
  type DiscoveredModule,
  type DiscoveredProject,
  type DiscoveredTypeAlias,
  type DiscoverProjectOptions,
  discoverVerifiableModules,
} from "./discover.ts"
export {
  buildResponseBoundPostcondition,
  jsonSchemaToDomain,
  schemaToDomainRecord,
  synthesizeRepresentativeInputs,
} from "./schema-to-domain.ts"
export { type PureSliceResult, slicePureDecisionCore } from "./slice.ts"
export {
  checkSqlTenantScope,
  type SqlTenantScopeOptions,
  type SqlTenantScopeResult,
} from "./sql-scope.ts"
export {
  classifyTlaError,
  defineTlaModelProof,
  detectTlaPackageVersion,
  extractTlaProofs,
  isTlaAvailable,
  type TlaErrorClassification,
  type TlaExtractResult,
  type TlaModelProofDefinition,
  type TlaProofRunReport,
  type TlaVerifyOptions,
  verifyTlaModel,
} from "./tla-adapter.ts"
export { extractUiProofs, type UiExtractOptions, type UiExtractResult } from "./ui-extract.ts"

export type AnyAutoProofDefinition =
  | AnyProofDefinition
  | TlaModelProofDefinition
  | EquivalenceProofDefinition

export interface AutoExtractOptions extends DiscoverProjectOptions {
  /** Reflected Nifra app (`server()`) instance, when available. */
  readonly source?: unknown
  /** Existing manual proof IDs so auto-extracted proofs never collide with explicit ones. */
  readonly existingProofIds?: ReadonlySet<string>
  /** Optional model-checker backend preference. Default: `"auto"`. */
  readonly modelChecker?: "auto" | "nifra-bmc" | "tla-ts"
  /** Optional override for resolving the `tla` package (used in isolated tests). */
  readonly tlaModuleSpecifier?: string
  /** Auto-inferred invariant names to exclude (Track 1B). */
  readonly excludeInvariants?: readonly string[]
  /** Module relative paths exempted from Drizzle SQL tenant-scope checks (Track 2B). */
  readonly allowCrossTenantQueries?: readonly string[]
  /** Optional git base ref (e.g. `"origin/main"`) for differential equivalence extraction (Track 1A). */
  readonly diffBaseRef?: string
}

export interface AutoExtractCoverage {
  readonly modulesScanned: number
  readonly pureModulesFound: number
  readonly routesDiscovered: number
  readonly routesAutoProved: number
  readonly stateMachinesAutoProved: number
  readonly predictiveCapabilitiesAutoProved: number
  readonly tlaModelsAutoProved: number
  readonly diffEquivalenceProofs: number
  readonly sqlScopeChecks: number
  readonly autoProofCount: number
  readonly skipped: readonly string[]
}

export interface AutoExtractReport {
  readonly project: DiscoveredProject
  readonly proofs: readonly AnyAutoProofDefinition[]
  readonly includedModules: readonly string[]
  /** Modules verified by the TLA-ts backend (hashed in Proof Certificate; checked by TLA-ts subset). */
  readonly tlaModules: readonly string[]
  readonly inferredBoundaries: readonly BoundaryAxiom[]
  readonly sqlScope: SqlTenantScopeResult
  readonly coverage: AutoExtractCoverage
}

/**
 * Automatically extract backend and UI formal proof obligations from a Nifra project
 * with zero extra user-authored proof code.
 */
export async function autoExtractProjectProofs(
  cwd: string,
  options: AutoExtractOptions = {},
): Promise<AutoExtractReport> {
  const project = await discoverVerifiableModules(cwd, options)
  const [backend, ui, diffResult] = await Promise.all([
    extractBackendProofs(project, {
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(options.source === undefined ? {} : { source: options.source }),
      ...(options.excludeInvariants === undefined
        ? {}
        : { excludeInvariants: options.excludeInvariants }),
    }),
    extractUiProofs(
      project,
      options.excludeInvariants === undefined
        ? {}
        : { excludeInvariants: options.excludeInvariants },
    ),
    options.diffBaseRef === undefined
      ? Promise.resolve(Object.freeze({ proofs: Object.freeze([]), skipped: Object.freeze([]) }))
      : Promise.resolve(extractDiffEquivalenceProofs(project, options.diffBaseRef)),
  ])

  const sqlScope = checkSqlTenantScope(
    project,
    options.allowCrossTenantQueries === undefined
      ? {}
      : { allowCrossTenantQueries: options.allowCrossTenantQueries },
  )

  const mode = options.modelChecker ?? "auto"
  const useTla =
    mode === "tla-ts" ||
    (mode === "auto" && (await isTlaAvailable(options.tlaModuleSpecifier ?? "tla")))
  const tla: TlaExtractResult = useTla
    ? extractTlaProofs(project)
    : Object.freeze({
        proofs: Object.freeze([]),
        includedModules: Object.freeze([]),
        skipped: Object.freeze([]),
      })

  const existing = options.existingProofIds ?? new Set<string>()
  const seenIds = new Set<string>(existing)
  const proofs: AnyAutoProofDefinition[] = []
  for (const proof of [...backend.proofs, ...ui.proofs, ...tla.proofs, ...diffResult.proofs]) {
    if (seenIds.has(proof.id)) continue
    seenIds.add(proof.id)
    proofs.push(proof)
  }

  // A module that only a diff proof speaks about is verified too, and the certificate hashes it.
  const includedModules = [
    ...new Set([
      ...backend.includedModules,
      ...ui.includedModules,
      ...diffResult.proofs.map((proof) => proof.module),
    ]),
  ].sort()

  const skipped = [...backend.skipped, ...ui.skipped, ...tla.skipped, ...diffResult.skipped]

  return Object.freeze({
    project,
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze(includedModules),
    tlaModules: tla.includedModules,
    inferredBoundaries: project.inferredBoundaries,
    sqlScope,
    coverage: Object.freeze({
      modulesScanned: project.modules.length,
      pureModulesFound: project.pureModules.length,
      routesDiscovered: backend.routesDiscovered,
      routesAutoProved: backend.routesAutoProved,
      stateMachinesAutoProved: ui.stateMachinesAutoProved,
      predictiveCapabilitiesAutoProved: ui.predictiveCapabilitiesAutoProved,
      tlaModelsAutoProved: tla.proofs.length,
      diffEquivalenceProofs: diffResult.proofs.length,
      sqlScopeChecks: sqlScope.obligations.length,
      autoProofCount: proofs.length,
      skipped: Object.freeze(skipped),
    }),
  })
}
