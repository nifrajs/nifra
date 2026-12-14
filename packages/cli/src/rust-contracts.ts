/**
 * Automatic `.nifra/rust-contracts/mod.rs` synchronization for `nifra check` and
 * `nifra contracts snapshot`.
 *
 * Only activates when the project opts into `@nifrajs/web-rust` (has a `Cargo.toml`,
 * declares `@nifrajs/web-rust` in `package.json`, or already has `.nifra/rust-contracts/mod.rs`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import type { ProjectEvidenceSnapshot } from "@nifrajs/core/evidence"
import { reflectedRoutesFromEvidence } from "@nifrajs/core/evidence"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import {
  generateRouteContracts,
  type JsonSchemaNode,
  type RouteContractInput,
} from "@nifrajs/web-rust/contracts"

export const RUST_CONTRACTS_FILE = ".nifra/rust-contracts/mod.rs"

export interface RustContractsSyncResult {
  readonly path: string
  readonly written: boolean
  readonly stale: boolean
  readonly routeCount: number
  readonly content: string
}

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

function readOptionalUtf8(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") {
      return undefined
    }
    throw error
  }
}

/** Returns true if `cwd` is a Rust/WASM Nifra project that should receive Rust contract codegen. */
export function hasRustUiProject(cwd: string): boolean {
  if (existsSync(join(cwd, RUST_CONTRACTS_FILE))) return true
  if (existsSync(join(cwd, "Cargo.toml"))) return true
  try {
    const raw = readOptionalUtf8(join(cwd, "package.json"))
    if (raw === undefined) return false
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return false
    const deps = Reflect.get(parsed, "dependencies")
    const devDeps = Reflect.get(parsed, "devDependencies")
    return (
      (typeof deps === "object" && deps !== null && Reflect.has(deps, "@nifrajs/web-rust")) ||
      (typeof devDeps === "object" && devDeps !== null && Reflect.has(devDeps, "@nifrajs/web-rust"))
    )
  } catch {
    return false
  }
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
  const relPath = options.outFile ?? RUST_CONTRACTS_FILE
  const fullPath = join(cwd, relPath)
  const inputs = reflectedRoutesToRustInputs(routes)
  const content = generateRouteContracts(inputs)
  const existing = readOptionalUtf8(fullPath)
  const stale = existing !== content

  if (!stale || options.checkOnly === true) {
    return {
      path: relPath,
      written: false,
      stale,
      routeCount: inputs.length,
      content,
    }
  }

  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, "utf8")
  return {
    path: relPath,
    written: true,
    stale: false,
    routeCount: inputs.length,
    content,
  }
}

/** Refreshes `.nifra/rust-contracts/mod.rs` during `nifra check` / `nifra contracts snapshot` if opted in. */
export function refreshRustContractsFromEvidence(
  cwd: string,
  evidence: ProjectEvidenceSnapshot,
): RustContractsSyncResult | undefined {
  if (!hasRustUiProject(cwd)) return undefined
  return syncRustContracts(cwd, reflectedRoutesFromEvidence(evidence))
}
