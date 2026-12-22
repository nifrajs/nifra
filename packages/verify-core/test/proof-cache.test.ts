import { afterEach, describe, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { computeProofCacheKey, readCachedProof, writeCachedProof } from "../src/index.ts"

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe("Track 4A: content-addressed proof cache", () => {
  test("caches proved obligations by content key and rejects tampered cache files", async () => {
    const dir = await makeTempDir("nifra-cache-")
    const key = computeProofCacheKey({
      obligationId: "policy.canEdit#noCrossTenant",
      kind: "smt-authz",
      specHash: "def456",
      moduleSha256: "abc123",
      solverEngine: "z3",
      solverVersion: "Z3 5.5.0",
      solverOptions: { rlimit: 500_000, seed: 1 },
    })

    expect(await readCachedProof(dir, key)).toBeUndefined()

    const wrote = await writeCachedProof(dir, key, {
      id: "policy.canEdit#noCrossTenant",
      kind: "smt-authz",
      module: "src/authz.ts",
      specHash: "def456",
      status: "proved",
      solverMs: 12,
    })
    expect(wrote).toBe(true)

    const hit = await readCachedProof(dir, key)
    expect(hit?.status).toBe("proved")
    expect(hit?.id).toBe("policy.canEdit#noCrossTenant")

    // Tampering with the cache entry must fail SHA-256 entryHash verification
    const cachePath = join(dir, ".nifra", "proof-cache", `${key}.json`)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const raw = JSON.parse(await readFile(cachePath, "utf8")) as Record<string, unknown>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    raw.obligation = { ...(raw.obligation as Record<string, unknown>), id: "tampered" }
    await writeFile(cachePath, JSON.stringify(raw), "utf8")
    expect(await readCachedProof(dir, key)).toBeUndefined()
  })
})
