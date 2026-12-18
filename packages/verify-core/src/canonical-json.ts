/**
 * Deterministic canonical JSON serializer (sorted object keys, no whitespace).
 *
 * Self-contained so `@nifrajs/verify-core` has zero framework or monorepo runtime dependencies.
 */

function canonicalize(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonicalize)
  const record = value as Record<string, unknown>
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(record).sort()) {
    const v = record[key]
    if (v !== undefined) sorted[key] = canonicalize(v)
  }
  return sorted
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalize(value))
}
