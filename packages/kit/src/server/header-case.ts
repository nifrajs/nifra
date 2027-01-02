import { NODE_BRIDGE_MARKER_KEYS } from "./runtime-core.ts"

const LOWERCASE_HEADER_KEYS = Symbol.for(NODE_BRIDGE_MARKER_KEYS.lowercaseHeaderKeys)

/** True when the name contains an ASCII `A`-`Z`, i.e. is not already the wire spelling. */
export function hasUpperAscii(name: string): boolean {
  for (let i = 0; i < name.length; i++) {
    const code = name.charCodeAt(i)
    if (code >= 65 && code <= 90) return true
  }
  return false
}

/** True when every name in the record is already the lowercase wire spelling. */
export function headerKeysAllLowercase(record: Readonly<Record<string, unknown>>): boolean {
  const keys = Object.keys(record)
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!
    // The native comparison settles an already-lowercase name at half the cost of the loop.
    if (key.toLowerCase() !== key && hasUpperAscii(key)) return false
  }
  return true
}

/** Record the {@link LOWERCASE_HEADER_KEYS} proof on a record the caller has just verified. */
export function markLowercaseHeaderKeys(record: Record<string, unknown>): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The symbol records a proof independently of the string header values.
  ;(record as Record<symbol, unknown>)[LOWERCASE_HEADER_KEYS] = true
}

/** True when this record carries the proof - never a claim the reader has to re-check. */
export function hasLowercaseHeaderKeysMark(record: Readonly<Record<string, unknown>>): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The symbol records a proof independently of the string header values.
  return (record as Record<symbol, unknown>)[LOWERCASE_HEADER_KEYS] === true
}
