const bigintAsText = (_key: string, value: unknown): unknown =>
  typeof value === "bigint" ? value.toString() : value

/** Serialize JSON with a decimal-string fallback for bigint values. */
export function jsonText(value: unknown): string {
  try {
    return JSON.stringify(value)
  } catch (error) {
    return retried(value, error)
  }
}

/** Write `value` again, each `bigint` as text, after `JSON.stringify(value)` threw `error`; any other
 * failure rethrows `error`. */
export function retried(value: unknown, error: unknown): string {
  if (!(error instanceof TypeError)) throw error
  try {
    return JSON.stringify(value, bigintAsText)
  } catch {
    // A cycle or a throwing `toJSON` fails this pass too; the first error is the one to report.
    throw error
  }
}
