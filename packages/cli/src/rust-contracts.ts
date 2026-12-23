/**
 * Automatic `.nifra/rust-contracts/mod.rs` synchronization for `nifra check` and
 * `nifra contracts snapshot`.
 *
 * Only activates when the project opts into `@nifrajs/web-rust` (has a `Cargo.toml`,
 * declares `@nifrajs/web-rust` in `package.json`, or already has `.nifra/rust-contracts/mod.rs`).
 */
import type { ProjectEvidenceSnapshot } from "@nifrajs/core/evidence"
import { reflectedRoutesFromEvidence } from "@nifrajs/core/evidence"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import {
  generateRouteContracts,
  type JsonSchemaNode,
  type RouteContractInput,
} from "@nifrajs/web-rust/contracts"
import {
  type ContractsSyncResult,
  optsIntoContracts,
  syncGeneratedContract,
} from "./internal/contract-sync.ts"

export const RUST_CONTRACTS_FILE = ".nifra/rust-contracts/mod.rs"

export type RustContractsSyncResult = ContractsSyncResult

function asJsonSchemaNode(value: unknown): JsonSchemaNode | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON Schema object validated as non-null plain object above
  return value as JsonSchemaNode
}

/** Converts Nifra reflected backend routes into `@nifrajs/web-rust/contracts` inputs. */
export function reflectedRoutesToRustInputs(
  routes: readonly ReflectedRoute[],
): RouteContractInput[] {
  const inputs: RouteContractInput[] = []
  for (const route of routes) {
    const schema = route.schema
    if (schema === undefined) continue
    const loader = asJsonSchemaNode(schema.response?.jsonSchema)
    const action = asJsonSchemaNode(schema.body?.jsonSchema)
    const params = asJsonSchemaNode(schema.params?.jsonSchema)
    const search = asJsonSchemaNode(schema.query?.jsonSchema)
    if (
      loader === undefined &&
      action === undefined &&
      params === undefined &&
      search === undefined
    ) {
      continue
    }
    const routeId = `${route.method.toLowerCase()} ${route.path}`
    const entry: {
      routeId: string
      loader?: JsonSchemaNode
      action?: JsonSchemaNode
      params?: JsonSchemaNode
      search?: JsonSchemaNode
    } = { routeId }
    if (loader !== undefined) entry.loader = loader
    if (action !== undefined) entry.action = action
    if (params !== undefined) entry.params = params
    if (search !== undefined) entry.search = search
    inputs.push(entry)
  }
  return inputs
}

/** Returns true if `cwd` is a Rust/WASM Nifra project that should receive Rust contract codegen. */
export function hasRustUiProject(cwd: string): boolean {
  return optsIntoContracts(cwd, [RUST_CONTRACTS_FILE, "Cargo.toml"], "@nifrajs/web-rust")
}

/**
 * Generates `.nifra/rust-contracts/mod.rs` from reflected routes. Writes only when content
 * changed (unless `checkOnly: true`, which reports `stale: true` without touching disk).
 */
export function syncRustContracts(
  cwd: string,
  routes: readonly ReflectedRoute[],
  options: { readonly checkOnly?: boolean; readonly outFile?: string } = {},
): RustContractsSyncResult {
  const inputs = reflectedRoutesToRustInputs(routes)
  return syncGeneratedContract(
    cwd,
    options.outFile ?? RUST_CONTRACTS_FILE,
    generateRouteContracts(inputs),
    inputs.length,
    options.checkOnly === true,
  )
}

/** Refreshes `.nifra/rust-contracts/mod.rs` during `nifra check` / `nifra contracts snapshot` if opted in. */
export function refreshRustContractsFromEvidence(
  cwd: string,
  evidence: ProjectEvidenceSnapshot,
): RustContractsSyncResult | undefined {
  if (!hasRustUiProject(cwd)) return undefined
  return syncRustContracts(cwd, reflectedRoutesFromEvidence(evidence))
}
