/**
 * Unified zero-code L5 formal verification auto-extractor (`autoExtractProjectProofs`).
 *
 * Composes Phase 1 (directive-free discovery & schema lowering), Phase 2 (backend SMT policies,
 * route contracts, and pure sagas), Phase 3 (UI state machines and predictive capabilities),
 * and optional `tla` (`aidenybai/tla-ts`) stateful TypeScript model checking.
 */

import type { AnyProofDefinition, BoundaryAxiom } from "@nifrajs/verify-core"
import { extractBackendProofs } from "./backend-extract.ts"
import {
  type DiscoveredProject,
  type DiscoverProjectOptions,
  discoverVerifiableModules,
} from "./discover.ts"
import {
  defineTlaModelProof,
  extractTlaProofs,
  isTlaAvailable,
  type TlaExtractResult,
  type TlaModelProofDefinition,
  type TlaProofRunReport,
  type TlaVerifyOptions,
  verifyTlaModel,
} from "./tla-adapter.ts"
import { extractUiProofs } from "./ui-extract.ts"

export { extractBackendProofs, type BackendExtractOptions, type BackendExtractResult } from "./backend-extract.ts"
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
export {
  defineTlaModelProof,
  extractTlaProofs,
  isTlaAvailable,
  type TlaExtractResult,
  type TlaModelProofDefinition,
  type TlaProofRunReport,
  type TlaVerifyOptions,
  verifyTlaModel,
} from "./tla-adapter.ts"
export { extractUiProofs, type UiExtractResult } from "./ui-extract.ts"

export type AnyAutoProofDefinition = AnyProofDefinition | TlaModelProofDefinition

export interface AutoExtractOptions extends DiscoverProjectOptions {
  /** Reflected Nifra app (`server()`) instance, when available. */
  readonly source?: unknown
  /** Existing manual proof IDs so auto-extracted proofs never collide with explicit ones. */
  readonly existingProofIds?: ReadonlySet<string>
  /** Optional model-checker backend preference. Default: `"auto"`. */
  readonly modelChecker?: "auto" | "nifra-bmc" | "tla-ts"
  /** Optional override for resolving the `tla` package (used in isolated tests). */
  readonly tlaModuleSpecifier?: string
}

export interface AutoExtractCoverage {
  readonly modulesScanned: number
  readonly pureModulesFound: number
  readonly routesDiscovered: number
  readonly routesAutoProved: number
  readonly stateMachinesAutoProved: number
  readonly predictiveCapabilitiesAutoProved: number
  readonly tlaModelsAutoProved: number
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
  const [backend, ui] = await Promise.all([
    extractBackendProofs(project, options.source === undefined ? {} : { source: options.source }),
    extractUiProofs(project),
  ])

  const mode = options.modelChecker ?? "auto"
  const useTla =
    mode === "tla-ts" ||
    (mode === "auto" && (await isTlaAvailable(options.tlaModuleSpecifier ?? "tla")))
  const tla: TlaExtractResult = useTla
    ? extractTlaProofs(project)
    : Object.freeze({ proofs: Object.freeze([]), includedModules: Object.freeze([]), skipped: Object.freeze([]) })

  const existing = options.existingProofIds ?? new Set<string>()
  const seenIds = new Set<string>(existing)
  const proofs: AnyAutoProofDefinition[] = []
  for (const proof of [...backend.proofs, ...ui.proofs, ...tla.proofs]) {
    if (seenIds.has(proof.id)) continue
    seenIds.add(proof.id)
    proofs.push(proof)
  }

  const includedModules = [
    ...new Set([...backend.includedModules, ...ui.includedModules]),
  ].sort()

  const skipped = [...backend.skipped, ...ui.skipped, ...tla.skipped]

  return Object.freeze({
    project,
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze(includedModules),
    tlaModules: tla.includedModules,
    inferredBoundaries: project.inferredBoundaries,
    coverage: Object.freeze({
      modulesScanned: project.modules.length,
      pureModulesFound: project.pureModules.length,
      routesDiscovered: backend.routesDiscovered,
      routesAutoProved: backend.routesAutoProved,
      stateMachinesAutoProved: ui.stateMachinesAutoProved,
      predictiveCapabilitiesAutoProved: ui.predictiveCapabilitiesAutoProved,
      tlaModelsAutoProved: tla.proofs.length,
      autoProofCount: proofs.length,
      skipped: Object.freeze(skipped),
    }),
  })
}
