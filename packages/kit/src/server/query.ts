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

/** Slots and longest key of the reused-key table. Request keys are client-chosen, so both bound it. */
const KEY_SLOTS = 512
const KEY_MAX_LENGTH = 64
const KEYS: string[] = new Array<string>(KEY_SLOTS).fill("")

/** `source.slice(from, to)`, answering with the string an earlier request produced when the text is
 * the same. A record write hashes a freshly sliced key, which costs several times comparing it with
 * the one already hashed. One character keys are skipped: engines keep those strings themselves. */
export function reusedKey(source: string, from: number, to: number): string {
  const length = to - from
  if (length < 2) return source.slice(from, to)
  const slot =
    ((source.charCodeAt(from) << 4) ^ (source.charCodeAt(to - 1) << 1) ^ length) & (KEY_SLOTS - 1)
  const known = KEYS[slot]!
  if (known.length === length && source.startsWith(known, from)) return known
  const key = source.slice(from, to)
  if (length <= KEY_MAX_LENGTH) KEYS[slot] = key
  return key
}

/** Accumulate into a NULL-PROTOTYPE record (every call site below creates one): with no inherited
 * `constructor`/`toString`/`__proto__` accessors, a hostile key is just an own data key - the
 * promotion logic can't collide with `Object.prototype` members, and `__proto__` needs no special
 * case (direct assignment on a null-proto object creates an own property). */
function setQueryValue(out: Record<string, QueryValue>, key: string, value: string): void {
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
  const length = search.length
  if (start >= length) return EMPTY_QUERY

  // Native single-character searches avoid a JS pass over every unencoded value byte.
  const hasEncoding = search.includes("+", start) || search.includes("%", start)
  const out: Record<string, QueryValue> = Object.create(null)
  let pos = start
  do {
    let end = search.indexOf("&", pos)
    if (end === -1) end = length
    if (end > pos) {
      // Bounded by the segment, so a run of bare segments (`a&a&a...`) stays linear; keys are short,
      // so the loop also beats an `indexOf` call.
      let split = pos
      while (split < end && search.charCodeAt(split) !== 61 /* = */) split++
      if (!hasEncoding) {
        setQueryValue(out, reusedKey(search, pos, split), search.slice(split + 1, end))
      } else {
        let key: string
        let value: string
        try {
          key = decodeSegment(search.slice(pos, split))
          value = decodeSegment(search.slice(split + 1, end))
        } catch {
          return replacedQuery(search)
        }
        setQueryValue(out, key, value)
      }
    }
    pos = end + 1
  } while (pos < length)
  return out
}

/** A malformed percent escape or UTF-8 sequence: match WHATWG `URLSearchParams` replacement. */
function replacedQuery(search: string): Record<string, QueryValue> {
  const out: Record<string, QueryValue> = Object.create(null)
  new URLSearchParams(search).forEach((v, k) => {
    setQueryValue(out, k, v)
  })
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
