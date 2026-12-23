/**
 * Automatic `.nifra/blood-contracts/contracts.blood` synchronization and `.blood/` store
 * hygiene checks for `nifra check` and `nifra contracts snapshot`.
 *
 * Only activates when the project opts into `@nifrajs/web-blood` (has `package.blood`,
 * `workspace.blood`, declares `@nifrajs/web-blood` in `package.json`, or already has
 * `.nifra/blood-contracts/contracts.blood`).
 */
import { execFileSync } from "node:child_process"
import type { ProjectEvidenceSnapshot } from "@nifrajs/core/evidence"
import { reflectedRoutesFromEvidence } from "@nifrajs/core/evidence"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import { generateBloodRouteContracts, type RouteContractInput } from "@nifrajs/web-blood/contracts"
import {
  type ContractsSyncResult,
  optsIntoContracts,
  syncGeneratedContract,
} from "./internal/contract-sync.ts"
import { reflectedRoutesToRustInputs } from "./rust-contracts.ts"

export const BLOOD_CONTRACTS_FILE = ".nifra/blood-contracts/contracts.blood"

export type BloodContractsSyncResult = ContractsSyncResult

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

/** Returns true if `cwd` is a Blood/WASM Nifra project that should receive Blood contract codegen. */
export function hasBloodUiProject(cwd: string): boolean {
  return optsIntoContracts(
    cwd,
    [BLOOD_CONTRACTS_FILE, "package.blood", "workspace.blood"],
    "@nifrajs/web-blood",
  )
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
  const inputs = reflectedRoutesToBloodInputs(routes)
  return syncGeneratedContract(
    cwd,
    options.outFile ?? BLOOD_CONTRACTS_FILE,
    generateBloodRouteContracts(inputs),
    inputs.length,
    options.checkOnly === true,
  )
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
    const out = execFileSync("git", ["ls-files", "--", ".blood", ":(glob)**/.blood/**"], {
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
        "Untrusted `.blood/` compiler store files are tracked in Git. Run `git rm -r --cached -- ':(glob)**/.blood/**'` and add `.blood/` to `.gitignore`.",
    }
  } catch {
    return { ok: true, trackedFiles: [] }
  }
}
