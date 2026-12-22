import { createHash } from "node:crypto"

/**
 * Deterministic canonical JSON serializer (sorted object keys, no whitespace).
 *
 * Self-contained so `@nifrajs/verify-core` has zero framework or monorepo runtime dependencies.
 */

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonicalize)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const record = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const v = record[key]
    if (v !== undefined) sorted[key] = canonicalize(v)
  }
  return sorted
}

// biome-ignore lint/plugin/noHelperCopy: @nifrajs/verify-core is a zero-dependency standalone package and cannot import @nifrajs/core.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}

// biome-ignore lint/plugin/noHelperCopy: @nifrajs/verify-core is a zero-dependency standalone package and cannot import sha256Hex from @nifrajs/core.
export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}
