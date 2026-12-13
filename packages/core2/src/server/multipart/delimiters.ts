import { CR, DASH, LF } from "./syntax.ts"

function failureTable(pattern: Uint8Array): Uint8Array {
  const table = new Uint8Array(pattern.length)
  for (let i = 1, k = 0; i < pattern.length; i++) {
    while (k > 0 && pattern[i] !== pattern[k]) k = table[k - 1]!
    if (pattern[i] === pattern[k]) k++
    table[i] = k
  }
  return table
}

/** What a scan for `--boundary` found: where each one starts, and how many close an empty part. */
interface Delimiters {
  readonly at: readonly number[]
  readonly empty: number
}

/** The most delimiters a scan counts: past either budget the body is refused unparsed. */
export interface DelimiterLimits {
  readonly filled: number
  readonly empty: number
}

/**
 * Whether the delimiter at `at` closes a part with no content: the blank line ending the part's
 * headers is followed at once by the CRLF that opens the delimiter. A part whose own content ends
 * in a blank line reads the same, which only spends the empty budget instead of the filled one.
 */
function closesEmptyPart(bytes: Uint8Array, at: number): boolean {
  return (
    at >= 6 &&
    bytes[at - 1] === LF &&
    bytes[at - 2] === CR &&
    bytes[at - 3] === LF &&
    bytes[at - 4] === CR &&
    bytes[at - 5] === LF &&
    bytes[at - 6] === CR
  )
}

export const overLimits = (count: number, empty: number, limits: DelimiterLimits): boolean =>
  count - empty > limits.filled || empty > limits.empty

/** Knuth-Morris-Pratt from `start`: linear in the input whatever the pattern repeats. */
function scanFrom(
  bytes: Uint8Array,
  pattern: Uint8Array,
  start: number,
  at: number[],
  countedEmpty: number,
  limits: DelimiterLimits,
): Delimiters {
  const table = failureTable(pattern)
  const size = pattern.length
  let empty = countedEmpty
  for (let i = start, k = 0; i < bytes.length; i++) {
    const byte = bytes[i]
    while (k > 0 && byte !== pattern[k]) k = table[k - 1]!
    if (byte === pattern[k]) k++
    if (k === size) {
      if (at.length > 0 && closesEmptyPart(bytes, i + 1 - size)) empty++
      at.push(i + 1 - size)
      if (overLimits(at.length, empty, limits)) break
      k = 0
    }
  }
  return { at, empty }
}

declare const Deno: unknown

const bufferIndexOf =
  typeof Deno === "undefined" && typeof Buffer === "function" ? Buffer.prototype.indexOf : undefined

/**
 * Find the non-overlapping occurrences of `pattern` (which starts with a dash), stopping once the
 * count passes `limit`. Every `--boundary` is counted wherever it sits, which is at least what any
 * parser can treat as a delimiter.
 *
 * The native search for the next dash skips binary content at memory speed. A body built to make
 * the verify loop re-read the same bytes (dashes against a boundary of dashes) spends a budget of
 * one pass over the input, then the scan continues with the linear matcher.
 */
export function scanDelimiters(
  bytes: Uint8Array,
  pattern: Uint8Array,
  limits: DelimiterLimits,
): Delimiters {
  const size = pattern.length
  const last = bytes.length - size
  const at: number[] = []
  let empty = 0
  let work = 0
  let i = 0
  while (i <= last) {
    i = bufferIndexOf === undefined ? bytes.indexOf(DASH, i) : bufferIndexOf.call(bytes, DASH, i)
    if (i === -1 || i > last) break
    let k = 1
    while (k < size && bytes[i + k] === pattern[k]) k++
    if (k === size) {
      if (at.length > 0 && closesEmptyPart(bytes, i)) empty++
      at.push(i)
      i += size
      if (overLimits(at.length, empty, limits)) break
      continue
    }
    work += k
    if (work > bytes.length) return scanFrom(bytes, pattern, i, at, empty, limits)
    i++
  }
  return { at, empty }
}
