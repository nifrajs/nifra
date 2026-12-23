/**
 * Automatic `.nifra/blood-contracts/contracts.blood` synchronization and `.blood/` store
 * hygiene checks for `nifra check` and `nifra contracts snapshot`.
 *
 * Only activates when the project opts into `@nifrajs/web-blood` (has `package.blood`,
 * `workspace.blood`, declares `@nifrajs/web-blood` in `package.json`, or already has
 * `.nifra/blood-contracts/contracts.blood`).
 */
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import type { ProjectEvidenceSnapshot } from "@nifrajs/core/evidence"
import { reflectedRoutesFromEvidence } from "@nifrajs/core/evidence"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import { generateBloodRouteContracts, type RouteContractInput } from "@nifrajs/web-blood/contracts"
import { reflectedRoutesToRustInputs } from "./rust-contracts.ts"

export const BLOOD_CONTRACTS_FILE = ".nifra/blood-contracts/contracts.blood"

export interface BloodContractsSyncResult {
  readonly path: string
  readonly written: boolean
  readonly stale: boolean
  readonly routeCount: number
  readonly content: string
}

export interface BloodStoreHygieneResult {
  readonly ok: boolean
  readonly trackedFiles: readonly string[]
  readonly message?: string
}

/** Converts Nifra reflected backend routes into `@nifrajs/web-blood/contracts` inputs. */
export function reflectedRoutesToBloodInputs(
  routes: readonly ReflectedRoute[],
): RouteContractInput[] {
  return reflectedRoutesToRustInputs(routes)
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

/** Returns true if `cwd` is a Blood/WASM Nifra project that should receive Blood contract codegen. */
export function hasBloodUiProject(cwd: string): boolean {
  if (existsSync(join(cwd, BLOOD_CONTRACTS_FILE))) return true
  if (existsSync(join(cwd, "package.blood"))) return true
  if (existsSync(join(cwd, "workspace.blood"))) return true
  try {
    const raw = readOptionalUtf8(join(cwd, "package.json"))
    if (raw === undefined) return false
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return false
    const deps = Reflect.get(parsed, "dependencies")
    const devDeps = Reflect.get(parsed, "devDependencies")
    return (
      (typeof deps === "object" && deps !== null && Reflect.has(deps, "@nifrajs/web-blood")) ||
      (typeof devDeps === "object" &&
        devDeps !== null &&
        Reflect.has(devDeps, "@nifrajs/web-blood"))
    )
  } catch {
    return false
  }
}

/**
 * Generates `.nifra/blood-contracts/contracts.blood` from reflected routes. Writes only when
 * content changed (unless `checkOnly: true`, which reports `stale: true` without touching disk).
 */
export function syncBloodContracts(
  cwd: string,
  routes: readonly ReflectedRoute[],
  options: { readonly checkOnly?: boolean; readonly outFile?: string } = {},
): BloodContractsSyncResult {
  const relPath = options.outFile ?? BLOOD_CONTRACTS_FILE
  const resolvedCwd = resolve(cwd)
  const fullPath = resolve(resolvedCwd, relPath)
  const relCheck = relative(resolvedCwd, fullPath)
  if (relCheck.startsWith("..") || isAbsolute(relCheck)) {
    throw new Error(`@nifrajs/cli: outFile "${relPath}" must stay inside project root "${cwd}"`)
  }
  const inputs = reflectedRoutesToBloodInputs(routes)
  const content = generateBloodRouteContracts(inputs)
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

/** Refreshes `.nifra/blood-contracts/contracts.blood` during `nifra check` / `nifra contracts snapshot` if opted in. */
export function refreshBloodContractsFromEvidence(
  cwd: string,
  evidence: ProjectEvidenceSnapshot,
): BloodContractsSyncResult | undefined {
  if (!hasBloodUiProject(cwd)) return undefined
  return syncBloodContracts(cwd, reflectedRoutesFromEvidence(evidence))
}

/**
 * Verifies that untrusted `.blood/` incremental compiler store caches are not tracked in Git.
 * Returns `{ ok: true, trackedFiles: [] }` when clean or when `cwd` is not a Git repository.
 */
export function checkBloodStoreHygiene(cwd: string): BloodStoreHygieneResult {
  try {
    const out = execFileSync("git", ["ls-files", "--", ".blood", ":(glob)**/.blood"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
    const trackedFiles = out
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
    if (trackedFiles.length === 0) {
      return { ok: true, trackedFiles: [] }
    }
    return {
      ok: false,
      trackedFiles,
      message:
        "Untrusted `.blood/` compiler store files are tracked in Git. Run `git rm -r --cached .blood` and add `.blood/` to `.gitignore`.",
    }
  } catch {
    return { ok: true, trackedFiles: [] }
  }
}
