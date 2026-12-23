import { createHash } from "node:crypto"

/**
 * Deterministic canonical JSON serializer (sorted object keys, no whitespace).
 *
 * Self-contained so `@nifrajs/verify-core` has zero framework or monorepo runtime dependencies.
 */

function plainRecord(value: object): Record<string, unknown> {
  // A Date, Map, Set or class instance has no own keys to carry its value, so two different states
  // would encode alike.
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(
      `canonical JSON: only plain objects and arrays can be encoded, not ${prototype.constructor?.name ?? "this object"}`,
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the prototype check above left only plain objects.
  return value as Record<string, unknown>
}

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
  const record = plainRecord(value)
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

/**
 * Identity of a model-checker state. Unlike {@link canonicalJson} it keeps what an invariant can
 * still observe: `undefined` members, `-0`, array holes and extra properties, and a null prototype.
 * The result is a key, not JSON.
 */
export function canonicalStateKey(value: unknown): string {
  if (value === undefined) return "undefined"
  if (Object.is(value, -0)) return "-0"
  if (value === null || typeof value !== "object") return canonicalJson(value)
  if (Array.isArray(value)) {
    const keys = Object.keys(value)
    if (keys.length === value.length && keys.every((key, index) => key === String(index))) {
      return `[${value.map(canonicalStateKey).join(",")}]`
    }
    // A hole or a named property: list what is really there, after the length.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: an array's own keys are read as record members.
    return `[${value.length};${memberKeys(value as unknown as Record<string, unknown>, keys)}]`
  }
  const record = plainRecord(value)
  const prefix = Object.getPrototypeOf(record) === null ? "null" : ""
  return `${prefix}{${memberKeys(record, Object.keys(record))}}`
}

function memberKeys(record: Record<string, unknown>, keys: string[]): string {
  return keys
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalStateKey(record[key])}`)
    .join(",")
}

// biome-ignore lint/plugin/noHelperCopy: @nifrajs/verify-core is a zero-dependency standalone package and cannot import sha256Hex from @nifrajs/core.
export function sha256Hex(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex")
}
