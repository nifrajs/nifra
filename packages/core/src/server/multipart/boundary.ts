import { BACKSLASH, isBlank, QUOTE, SEMICOLON, TOKEN } from "./syntax.ts"

const MEDIA_TYPE = "multipart/form-data"

const BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=?]{1,70}$/

/**
 * The boundary of a `multipart/form-data` content type. `undefined` when the media type is another
 * one, `null` when it is multipart but its parameters are malformed, repeat `boundary`, or carry a
 * boundary outside the RFC 2046 alphabet.
 */
export function boundaryOf(contentType: string): string | null | undefined {
  const semi = contentType.indexOf(";")
  const essence = (semi === -1 ? contentType : contentType.slice(0, semi)).trim().toLowerCase()
  if (essence !== MEDIA_TYPE) return undefined
  if (semi === -1) return null

  const end = contentType.length
  let boundary: string | undefined
  let i = semi
  while (i < end) {
    i++ // past the `;`
    while (i < end && isBlank(contentType.charCodeAt(i))) i++
    if (i >= end) break
    const eq = contentType.indexOf("=", i)
    if (eq === -1) return null
    const name = contentType.slice(i, eq)
    if (!TOKEN.test(name)) return null
    i = eq + 1
    let value: string
    if (contentType.charCodeAt(i) === QUOTE) {
      let close = i + 1
      while (close < end && contentType.charCodeAt(close) !== QUOTE) {
        close += contentType.charCodeAt(close) === BACKSLASH ? 2 : 1
      }
      if (close >= end) return null
      // Kept raw: an escaped character is outside the boundary alphabet, so it fails the test below.
      value = contentType.slice(i + 1, close)
      i = close + 1
      while (i < end && isBlank(contentType.charCodeAt(i))) i++
      if (i < end && contentType.charCodeAt(i) !== SEMICOLON) return null
    } else {
      const next = contentType.indexOf(";", i)
      const stop = next === -1 ? end : next
      value = contentType.slice(i, stop).trimEnd()
      i = stop
    }
    if (name.toLowerCase() !== "boundary") continue
    if (boundary !== undefined || !BOUNDARY.test(value)) return null
    boundary = value
  }
  return boundary ?? null
}
