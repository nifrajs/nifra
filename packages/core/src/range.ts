/** A closed interval of byte offsets. */
export interface ByteRange {
  readonly start: number
  readonly end: number
}

/** Distinguish an ignored range header from a satisfiable or unsatisfiable request. */
export type ByteRangeResult =
  | { readonly kind: "none" }
  | { readonly kind: "unsatisfiable" }
  | { readonly kind: "satisfiable"; readonly ranges: readonly ByteRange[] }

const INTEGER = /^(?:0|[1-9]\d*)$/
const MAX_RANGE_HEADER_LENGTH = 16 * 1024
const MAX_RANGE_SPECIFIERS = 16

function validSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new RangeError("parseByteRange: size must be a non-negative safe integer")
  }
}

/**
 * `bytes=<digits>-<digits>`, the one form clients send, answered with a single scan; `undefined`
 * for anything else, which the general path below answers. The answers must stay the general path's:
 * test/range.test.ts compares both against a frozen copy of it.
 */
function parseSingleRange(value: string, size: number): ByteRangeResult | undefined {
  const length = value.length
  // `| 0x20` folds only ASCII case, which is all the general path's /bytes/i matches.
  if (
    length < 7 ||
    value.charCodeAt(5) !== 0x3d ||
    (value.charCodeAt(0) | 0x20) !== 0x62 ||
    (value.charCodeAt(1) | 0x20) !== 0x79 ||
    (value.charCodeAt(2) | 0x20) !== 0x74 ||
    (value.charCodeAt(3) | 0x20) !== 0x65 ||
    (value.charCodeAt(4) | 0x20) !== 0x73
  ) {
    return undefined
  }
  let dash = -1
  for (let index = 6; index < length; index++) {
    const code = value.charCodeAt(index)
    if (code === 0x2d) {
      if (dash !== -1) return undefined
      dash = index
    } else if (code < 0x30 || code > 0x39) {
      return undefined
    }
  }
  if (dash === -1) return undefined
  const leftDigits = dash - 6
  const rightDigits = length - dash - 1
  // INTEGER: no leading zero.
  if (
    (leftDigits > 1 && value.charCodeAt(6) === 0x30) ||
    (rightDigits > 1 && value.charCodeAt(dash + 1) === 0x30)
  ) {
    return { kind: "none" }
  }
  let start: number
  let end: number
  if (leftDigits === 0) {
    // A suffix with no length, or a zero one, is ignored.
    if (rightDigits === 0 || (rightDigits === 1 && value.charCodeAt(dash + 1) === 0x30)) {
      return { kind: "none" }
    }
    const suffix = Number(value.slice(dash + 1))
    start = suffix >= size ? 0 : size - suffix
    end = size - 1
  } else {
    start = Number(value.slice(6, dash))
    end = rightDigits === 0 ? size - 1 : Math.min(Number(value.slice(dash + 1)), size - 1)
  }
  if (start > end || start >= size || size === 0) return { kind: "unsatisfiable" }
  return { kind: "satisfiable", ranges: [{ start, end }] }
}

/**
 * Parse an HTTP `Range: bytes=...` header against a known representation size.
 *
 * Three outcomes, and the distinction matters to the caller's status code: `none` means the header
 * was absent or syntactically invalid and must be ignored (200), `unsatisfiable` means a well-formed
 * range-set selected nothing (416), `satisfiable` carries the coalesced ranges (206).
 */
export function parseByteRange(value: string | null, size: number): ByteRangeResult {
  validSize(size)
  if (value === null) return { kind: "none" }
  // Bound the input before the regex runs, not after: an oversized header must never reach the
  // matcher in the first place.
  if (value.length > MAX_RANGE_HEADER_LENGTH) return { kind: "none" }
  const single = parseSingleRange(value, size)
  if (single !== undefined) return single
  const match = /^bytes\s*=\s*(\S.*)$/i.exec(value)
  if (match === null) return { kind: "none" }
  const source = match[1]!
  let separators = 0
  for (let comma = source.indexOf(","); comma !== -1; comma = source.indexOf(",", comma + 1)) {
    if (++separators >= MAX_RANGE_SPECIFIERS) return { kind: "none" }
  }

  const ranges: ByteRange[] = []
  let validRangeSpec = false
  for (const raw of source.split(",")) {
    const item = raw.trim()
    const dash = item.indexOf("-")
    if (dash < 0) continue
    const left = item.slice(0, dash).trim()
    const right = item.slice(dash + 1).trim()
    if (left === "" && (!INTEGER.test(right) || right === "0")) continue
    if (left !== "" && !INTEGER.test(left)) continue
    if (right !== "" && !INTEGER.test(right)) continue
    validRangeSpec = true

    let start: number
    let end: number
    if (left === "") {
      const suffix = Number(right)
      start = suffix >= size ? 0 : size - suffix
      end = size - 1
    } else {
      start = Number(left)
      end = right === "" ? size - 1 : Math.min(Number(right), size - 1)
    }
    if (start > end || start >= size || size === 0) continue
    ranges.push({ start, end })
  }

  // A syntactically invalid Range header is ignored; a valid range-set with no overlap is 416.
  if (ranges.length === 0) return validRangeSpec ? { kind: "unsatisfiable" } : { kind: "none" }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: ByteRange[] = []
  for (const range of ranges) {
    const previous = merged[merged.length - 1]
    if (previous !== undefined && range.start <= previous.end + 1) {
      merged[merged.length - 1] = { start: previous.start, end: Math.max(previous.end, range.end) }
    } else {
      merged.push(range)
    }
  }
  return { kind: "satisfiable", ranges: merged }
}
