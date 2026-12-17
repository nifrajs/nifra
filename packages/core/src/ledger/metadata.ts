import { validCapabilityId } from "../internal/capability-runtime.ts"
import type { Draft } from "../internal/draft.ts"
import type { EffectCost, EffectMetadata } from "./types.ts"

/** Per-request entry bound. Generous for real handlers, small enough to stop a runaway loop. */
export const DEFAULT_MAX_ENTRIES = 1_000

/** Most cost axes one entry may carry. */
export const MAX_COST_AXES = 8

/** Maximum length of an effect target token. */
export const TARGET_MAX_LENGTH = 128

/** Grammar for a payload-free error identifier. */
export const ERROR_CODE = /^[a-z][a-z0-9_.-]{0,63}$/

const DIGEST_HEX = /^[0-9a-f]{64}$/

/** Check a bounded token for printable ASCII characters. */
export function printableToken(value: string, maxLength: number): boolean {
  if (typeof value !== "string" || value.length === 0 || value.length > maxLength) return false
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 33 || code > 126) return false
  }
  return true
}

// `RegExp.test` stringifies its argument, so a check on a token's shape must first check it is a string.
/** Check for a lowercase hexadecimal SHA-256 digest. */
export const validDigest = (value: string): boolean =>
  typeof value === "string" && DIGEST_HEX.test(value)

/** Validate cost axes and freeze an independent copy. */
export function validateCost(cost: EffectCost): EffectCost {
  if (Object(cost) !== cost || Array.isArray(cost)) {
    throw new TypeError("effect ledger: invalid cost")
  }
  const keys = Object.keys(cost)
  if (keys.length > MAX_COST_AXES) {
    throw new TypeError(`effect ledger: more than ${MAX_COST_AXES} cost axes`)
  }
  for (const key of keys) {
    if (!validCapabilityId(key)) {
      throw new TypeError(`effect ledger: invalid cost axis ${JSON.stringify(key)}`)
    }
    const value = cost[key]
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      throw new TypeError(`effect ledger: invalid cost axis ${key}`)
    }
  }
  return Object.freeze({ ...cost })
}

/** Validate, copy, and freeze token-only effect metadata before it reaches a ledger or policy hook. */
export function normalizeEffectMetadata(input: EffectMetadata): EffectMetadata {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new TypeError("effect ledger: effect metadata must be an object")
  }
  if (input.target !== undefined && !printableToken(input.target, TARGET_MAX_LENGTH)) {
    throw new TypeError("effect ledger: invalid target")
  }
  if (input.digest !== undefined && !validDigest(input.digest)) {
    throw new TypeError("effect ledger: invalid digest")
  }
  const metadata: Draft<EffectMetadata> = {}
  if (input.target !== undefined) metadata.target = input.target
  if (input.cost !== undefined) metadata.cost = validateCost(input.cost)
  if (input.digest !== undefined) metadata.digest = input.digest
  return Object.freeze(metadata)
}
