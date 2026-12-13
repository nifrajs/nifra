/** Accept absolute paths that stay on the same origin after browser normalization. */
export function isSameOriginPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false
  // Scanned by character code rather than matched by regex: no control characters have to be written
  // into a pattern, and the check is a single pass over a short string.
  for (let i = 1; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code === 0x5c /* \ */ || code <= 0x1f || code === 0x7f) return false
  }
  return (
    !(value.includes(".") || value.includes("%")) ||
    !new URL(value, "http://n.invalid").pathname.startsWith("//")
  )
}
