/**
 * Track 4A: Content-addressed per-obligation proof cache (`.nifra/proof-cache/`).
 *
 * Caches ONLY `status: "proved"` obligations keyed by canonical SHA-256 over the obligation's
 * specHash, module SHA-256, solver engine/version, and deterministic solver options.
 * Every cache entry carries a self-integrity `entryHash` verified on read.
 */

import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import { canonicalJson } from "./canonical-json.ts"
import type { DischargedObligation, ObligationKind } from "./dsl.ts"

const CACHE_VERSION = 1
const SAFE_HEX_64 = /^[0-9a-f]{64}$/

export interface ProofCacheKeyInput {
  readonly obligationId: string
  readonly kind: ObligationKind
  readonly specHash: string
  readonly moduleSha256: string
  readonly solverEngine: string
  readonly solverVersion: string
  readonly solverOptions: Readonly<Record<string, string | number | boolean>>
}

interface StoredProofCacheEntry {
  readonly cacheVersion: 1
  readonly cacheKey: string
  readonly obligation: DischargedObligation
  readonly entryHash: string
}

function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}

function isInsideDir(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

/** Compute a deterministic 64-char hex cache key for a single formal proof obligation. */
export function computeProofCacheKey(input: ProofCacheKeyInput): string {
  return sha256Hex(
    canonicalJson({
      cacheVersion: CACHE_VERSION,
      obligationId: input.obligationId,
      kind: input.kind,
      specHash: input.specHash,
      moduleSha256: input.moduleSha256,
      solverEngine: input.solverEngine,
      solverVersion: input.solverVersion,
      solverOptions: input.solverOptions,
    }),
  )
}

/**
 * Read and integrity-check a cached proved obligation from `.nifra/proof-cache/<cacheKey>.json`.
 * Returns `undefined` on cache miss, tampering, or non-proved status.
 */
export async function readCachedProof(
  cwd: string,
  cacheKey: string,
): Promise<DischargedObligation | undefined> {
  if (!SAFE_HEX_64.test(cacheKey)) return undefined
  const cacheDir = resolve(cwd, ".nifra", "proof-cache")
  const filePath = resolve(cacheDir, `${cacheKey}.json`)
  if (!isInsideDir(cacheDir, filePath) || !existsSync(filePath)) return undefined
  try {
    const raw = await readFile(filePath, "utf8")
    const parsed = JSON.parse(raw) as Partial<StoredProofCacheEntry>
    if (
      parsed.cacheVersion !== CACHE_VERSION ||
      parsed.cacheKey !== cacheKey ||
      parsed.obligation === undefined ||
      parsed.obligation.status !== "proved" ||
      typeof parsed.entryHash !== "string"
    ) {
      return undefined
    }
    const expectedHash = sha256Hex(
      canonicalJson({
        cacheVersion: parsed.cacheVersion,
        cacheKey: parsed.cacheKey,
        obligation: parsed.obligation,
      }),
    )
    if (parsed.entryHash !== expectedHash) return undefined
    return Object.freeze({ ...parsed.obligation, solverMs: 0 })
  } catch {
    return undefined
  }
}

/**
 * Persist a `status: "proved"` obligation to `.nifra/proof-cache/<cacheKey>.json`.
 * Silently ignores non-proved obligations and read-only filesystem errors.
 */
export async function writeCachedProof(
  cwd: string,
  cacheKey: string,
  obligation: DischargedObligation,
): Promise<boolean> {
  if (!SAFE_HEX_64.test(cacheKey) || obligation.status !== "proved") return false
  const cacheDir = resolve(cwd, ".nifra", "proof-cache")
  const filePath = resolve(cacheDir, `${cacheKey}.json`)
  if (!isInsideDir(cacheDir, filePath)) return false
  try {
    await mkdir(cacheDir, { recursive: true })
    const body = {
      cacheVersion: CACHE_VERSION as const,
      cacheKey,
      obligation,
    }
    const entry: StoredProofCacheEntry = {
      ...body,
      entryHash: sha256Hex(canonicalJson(body)),
    }
    await writeFile(filePath, `${canonicalJson(entry)}\n`, "utf8")
    return true
  } catch {
    return false
  }
}
