import { internParseKey } from "./query.ts"

const safeDecode = (v: string): string => {
  // No `%` ⇒ nothing to decode - skip the call AND its try frame (profiled: cookie values are
  // overwhelmingly plain; this was ~3% of a realistic request).
  if (!v.includes("%")) return v
  try {
    return decodeURIComponent(v)
  } catch {
    return v // a malformed %-escape from a hostile/garbage cookie must not throw (it'd 500 the request)
  }
}

/** Parse a request `Cookie` header into a name→value map (values URL-decoded). Unparseable pairs are
 * skipped rather than throwing - a junk `Cookie` header shouldn't fail the request.
 *
 * Hand-rolled index walk instead of `split(";")` + `trim()` chains: those allocated an array + up
 * to three substrings per pair and showed up at ~6% of a realistic (auth + cookie) request. Same
 * semantics, two slices per pair, no intermediate array. Duplicate names use the first value
 * deterministically; security-sensitive callers can use {@link hasDuplicateCookie} and fail closed. */
export function parseCookies(header: string | null | undefined): Record<string, string> {
  // Null-prototype: cookie NAMES come straight from the untrusted header, so a cookie named
  // `constructor`/`__proto__`/`toString` must be an inert own key, not a shadow of a prototype
  // member. Matches the query/form/params parsers (all `Object.create(null)`); values are always
  // strings so global pollution was never possible, but this keeps the whole request-parse layer
  // consistent and safe to treat as a plain dictionary.
  const out: Record<string, string> = Object.create(null)
  if (header) scanCookies(header, out)
  return out
}

/** True when a raw Cookie header contains the same exact cookie name more than once. */
export function hasDuplicateCookie(header: string | null | undefined, targetName: string): boolean {
  return !!header && targetName.length > 0 && scanCookies(header, undefined, targetName)
}

function scanCookies(
  header: string,
  out: Record<string, string> | undefined,
  targetName = "",
): boolean {
  let found = false
  const len = header.length
  let pos = 0
  // The first "=" at or after the segment, kept while it lies in a later one, so a run of bare
  // segments does not rescan the rest of the header each time. -1: none left.
  let eq = header.indexOf("=")
  while (pos < len) {
    let end = header.indexOf(";", pos)
    if (end === -1) end = len
    // trim() equivalent on the segment, without allocating the untrimmed slice
    let start = pos
    while (start < end && header.charCodeAt(start) === 32) start++
    let stop = end
    while (stop > start && header.charCodeAt(stop - 1) === 32) stop--
    if (eq !== -1 && eq < start) eq = header.indexOf("=", start)
    if (eq > start && eq < stop) {
      // name: trim trailing spaces before '='; value: trim leading spaces after it
      let nameEnd = eq
      while (nameEnd > start && header.charCodeAt(nameEnd - 1) === 32) nameEnd--
      if (out === undefined) {
        if (nameEnd - start === targetName.length && header.startsWith(targetName, start)) {
          if (found) return true
          found = true
        }
        pos = end + 1
        continue
      }
      let valueStart = eq + 1
      while (valueStart < stop && header.charCodeAt(valueStart) === 32) valueStart++
      if (nameEnd > start) {
        const name = header.slice(start, nameEnd)
        let value: string
        if (
          stop - valueStart >= 2 &&
          header.charCodeAt(valueStart) === 34 /* " */ &&
          header.charCodeAt(stop - 1) === 34
        ) {
          value = header.slice(valueStart + 1, stop - 1)
        } else {
          value = header.slice(valueStart, stop)
        }
        // Interned: cookie names repeat across requests, and V8 pays ~300ns to internalize a
        // fresh sliced key on a null-proto store (see internParseKey).
        const key = internParseKey(name)
        // Cookie headers can contain same-name cookies from different paths/domains. Do not let a
        // later value silently replace the first one: session/auth callers can separately reject the
        // ambiguity, while ordinary callers get deterministic first-value semantics.
        if (!Object.hasOwn(out, key)) out[key] = safeDecode(value)
      }
    }
    pos = end + 1
  }
  return false
}
