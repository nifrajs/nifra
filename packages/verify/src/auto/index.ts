/**
 * Unified zero-code L5 formal verification auto-extractor (`autoExtractProjectProofs`).
 *
 * Composes Phase 1 (directive-free discovery & schema lowering), Phase 2 (backend SMT policies,
 * route contracts, and write-capability sagas), and Phase 3 (UI state machines and predictive
 * capabilities) so Nifra projects reach L5 without writing manual proof boilerplate.
 */

import type { AnyProofDefinition, BoundaryAxiom } from "@nifrajs/verify-core"
import { extractBackendProofs } from "./backend-extract.ts"
import {
  type DiscoveredProject,
  type DiscoverProjectOptions,
  discoverVerifiableModules,
} from "./discover.ts"
import { extractUiProofs } from "./ui-extract.ts"

export {
  type BackendExtractOptions,
  type BackendExtractResult,
  extractBackendProofs,
} from "./backend-extract.ts"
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
export { extractUiProofs, type UiExtractResult } from "./ui-extract.ts"

export interface AutoExtractOptions extends DiscoverProjectOptions {
  /** Reflected Nifra app (`server()`) instance, when available. */
  readonly source?: unknown
  /** Existing manual proof IDs so auto-extracted proofs never collide with explicit ones. */
  readonly existingProofIds?: ReadonlySet<string>
}

export interface AutoExtractCoverage {
  readonly modulesScanned: number
  readonly pureModulesFound: number
  readonly routesDiscovered: number
  readonly routesAutoProved: number
  readonly stateMachinesAutoProved: number
  readonly predictiveCapabilitiesAutoProved: number
  readonly autoProofCount: number
  readonly skipped: readonly string[]
}

export interface AutoExtractReport {
  readonly project: DiscoveredProject
  readonly proofs: readonly AnyProofDefinition[]
  readonly includedModules: readonly string[]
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

  const existing = options.existingProofIds ?? new Set<string>()
  const seenIds = new Set<string>(existing)
  const proofs: AnyProofDefinition[] = []
  for (const proof of [...backend.proofs, ...ui.proofs]) {
    if (seenIds.has(proof.id)) continue
    seenIds.add(proof.id)
    proofs.push(proof)
  }

  const includedModules = [...new Set([...backend.includedModules, ...ui.includedModules])].sort()

  const skipped = [...backend.skipped, ...ui.skipped]

  return Object.freeze({
    project,
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze(includedModules),
    inferredBoundaries: project.inferredBoundaries,
    coverage: Object.freeze({
      modulesScanned: project.modules.length,
      pureModulesFound: project.pureModules.length,
      routesDiscovered: backend.routesDiscovered,
      routesAutoProved: backend.routesAutoProved,
      stateMachinesAutoProved: ui.stateMachinesAutoProved,
      predictiveCapabilitiesAutoProved: ui.predictiveCapabilitiesAutoProved,
      autoProofCount: proofs.length,
      skipped: Object.freeze(skipped),
    }),
  })
}
