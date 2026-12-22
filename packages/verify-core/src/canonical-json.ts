import { createHash } from "node:crypto"

/**
 * Deterministic canonical JSON serializer (sorted object keys, no whitespace).
 *
 * Self-contained so `@nifrajs/verify-core` has zero framework or monorepo runtime dependencies.
 */

function canonicalize(value: unknown): unknown {
  // JSON writes NaN and the infinities as `null` and drops functions and symbols.
  if (
    (typeof value === "number" && !Number.isFinite(value)) ||
    typeof value === "function" ||
    typeof value === "symbol"
  ) {
    throw new TypeError(`canonical JSON: cannot encode ${String(value)}`)
  }
  if (value === null || typeof value !== "object") return value
  if (Array.isArray(value)) return value.map(canonicalize)
  // A Date, Map, Set or class instance has no own keys to carry its value, so two different states
  // would encode alike.
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `canonical JSON: only plain objects and arrays can be encoded, not ${prototype.constructor?.name ?? "this object"}`,
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the prototype check above left only plain objects.
  const record = value as Record<string, unknown>
  // No prototype, so an own `__proto__` key stays a key.
  const sorted: Record<string, unknown> = Object.create(null)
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
