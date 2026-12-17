import type { RequestSource } from "../types.ts"
import { readBoundedBytes } from "./body.ts"
import { mediaEssence } from "./form-origin.ts"
import { plainError, urlPartsOf } from "./http.ts"
import { type ResponseResult, TEXT_DECODER } from "./runtime-core.ts"

/** Return the query portion of a normalized request URL including its leading question mark. */
export function searchOf(url: string): string {
  return urlPartsOf(url).search
}

/** A single query value or all values of a repeated key. */
export type QueryValue = string | string[]

const FRESH_KEY_STORE_IS_CHEAP = typeof globalThis.Bun !== "undefined"
const PARSE_KEY_INTERN = new Map<string, string>()
const PARSE_KEY_INTERN_CAP = 2048
const PARSE_KEY_MAX_LENGTH = 64

/** Reuse short keys on V8 to avoid internalizing a freshly sliced string on every record write. */
export function internParseKey(key: string): string {
  if (FRESH_KEY_STORE_IS_CHEAP) return key
  const hit = PARSE_KEY_INTERN.get(key)
  if (hit !== undefined) return hit
  if (key.length > PARSE_KEY_MAX_LENGTH || PARSE_KEY_INTERN.size >= PARSE_KEY_INTERN_CAP) return key
  PARSE_KEY_INTERN.set(key, key)
  return key
}

/** Accumulate into a NULL-PROTOTYPE record (every call site below creates one): with no inherited
 * `constructor`/`toString`/`__proto__` accessors, a hostile key is just an own data key - the
 * promotion logic can't collide with `Object.prototype` members, and `__proto__` needs no special
 * case (direct assignment on a null-proto object creates an own property). */
function setQueryValue(out: Record<string, QueryValue>, rawKey: string, value: string): void {
  const key = internParseKey(rawKey)
  const existing = out[key]
  if (existing === undefined) {
    out[key] = value
  } else if (typeof existing === "string") {
    out[key] = [existing, value]
  } else {
    existing.push(value)
  }
}

function decodeSegment(segment: string): string {
  const spaced = segment.includes("+") ? segment.replaceAll("+", " ") : segment
  return spaced.includes("%") ? decodeURIComponent(spaced) : spaced
}

// Shared empty result for no-query requests: frozen + null-prototype (same shape contract as the
// populated path), allocated once instead of per request.
const EMPTY_QUERY: Record<string, QueryValue> = Object.freeze(Object.create(null))

/** Parse repeated query keys into arrays on a null-prototype record. */
export function queryObjectOf(search: string): Record<string, QueryValue> {
  const start = search.charCodeAt(0) === 63 /* ? */ ? 1 : 0
  if (start >= search.length) return EMPTY_QUERY

  // Native single-character searches avoid a JS pass over every unencoded value byte.
  const hasEncoding = search.includes("+", start) || search.includes("%", start)
  let out: Record<string, QueryValue> = Object.create(null)
  try {
    let pos = start
    while (pos < search.length) {
      const amp = search.indexOf("&", pos)
      const end = amp === -1 ? search.length : amp
      if (end > pos) {
        // Bounded by the segment, so a run of bare segments (`a&a&a...`) stays linear; keys are short,
        // so the loop also beats an `indexOf` call.
        let split = pos
        while (split < end && search.charCodeAt(split) !== 61 /* = */) split++
        const key = search.slice(pos, split)
        const value = search.slice(split + 1, end)
        setQueryValue(
          out,
          hasEncoding ? decodeSegment(key) : key,
          hasEncoding ? decodeSegment(value) : value,
        )
      }
      if (amp === -1) break
      pos = amp + 1
    }
  } catch {
    // Malformed percent escape or UTF-8 sequence: match WHATWG URLSearchParams replacement behavior.
    out = Object.create(null)
    new URLSearchParams(search).forEach((v, k) => {
      setQueryValue(out, k, v)
    })
  }
  return out
}

// SP and HTAB can pad the subtype before parameters, but a space inside a suffix is invalid.
const URL_ENCODED = /^application\/x-www-form-urlencoded(?:;|$)/
const LOWERCASE_JSON = /^application\/(?:json|[^ ;]*\+json)[ \t]*(?:;|$)/

/** Match a JSON media type or structured JSON suffix without searching the parameters. */
export function isJsonMediaType(contentType: string): boolean {
  // The spellings common clients send, by exact match.
  if (
    contentType === "application/json" ||
    contentType === "application/json; charset=utf-8" ||
    contentType === "application/json;charset=UTF-8"
  ) {
    return true
  }
  if (LOWERCASE_JSON.test(contentType)) return true
  const essence = mediaEssence(contentType)
  return (
    essence === "application/json" ||
    (essence.startsWith("application/") && essence.endsWith("+json") && !essence.includes(" "))
  )
}

/** `application/x-www-form-urlencoded`, with or without parameters, in any case (RFC 9110 8.3.1). */
export function isUrlEncodedForm(contentType: string): boolean {
  if (URL_ENCODED.test(contentType)) return true
  const essence = mediaEssence(contentType)
  return essence === "application/x-www-form-urlencoded"
}

/** Decode a URL-encoded form under the same byte limits as JSON. */
export async function readBoundedForm(
  req: RequestSource,
  maxBytes: number,
): Promise<Record<string, QueryValue> | ResponseResult> {
  const read = await readBoundedBytes(req, maxBytes)
  if (!read.ok) return plainError(read.status, read.error)
  // A form body is parsed like a query string, so a leading "?" is dropped: a body of just "?" is an
  // empty form (see "an empty urlencoded body is a fresh object").
  const form = queryObjectOf(TEXT_DECODER.decode(read.bytes))
  // A body belongs to its request and stays writable; the shared empty query is frozen.
  return form === EMPTY_QUERY ? Object.create(null) : form
}
