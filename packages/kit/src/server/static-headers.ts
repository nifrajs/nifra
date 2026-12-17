import { markLowercaseHeaderKeys } from "./header-case.ts"

/** Valid HTTP field-name characters (RFC 9110 token). */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

const REFUSED_HEADERS: ReadonlySet<string> = new Set([
  "content-length",
  "content-type",
  "set-cookie",
  "transfer-encoding",
])

/** The per-server shapes built once from a validated static record. */
export interface StaticResponseHeaders {
  /** Lowercase-keyed and frozen: shared by every request, so no lane may mutate it. */
  readonly record: Readonly<Record<string, string>>
  /** `record` as pairs, for applying to an already-built `Headers`/`Response`. */
  readonly entries: ReadonlyArray<readonly [string, string]>

  readonly jsonHeaders: Headers
  /** `{ status: 200, headers: jsonHeaders }` - a static app's whole per-response header cost. */
  readonly jsonInit200: ResponseInit
  /** For a group: the values its enclosing scopes declared. On the group's routes its own value of
   * the same name replaces one of these, so the more specific scope wins. */
  readonly inherited?: Readonly<Record<string, string>> | undefined

  responseJsonInit200(): ResponseInit
}

/** CR, LF, or NUL in a declared value would forge extra header lines on the wire. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code === 13 || code === 10 || code === 0) return true
  }
  return false
}

/** Validate server-wide response header names and values before serving requests. */
export function normalizeStaticResponseHeaders(
  record: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const name of Object.keys(record)) {
    const value = record[name]
    if (typeof value !== "string") {
      throw new TypeError(`responseHeaders: the value of "${name}" must be a string`)
    }
    if (!HEADER_NAME.test(name)) {
      throw new TypeError(`responseHeaders: "${name}" is not a valid header name`)
    }
    if (hasControlCharacter(value)) {
      throw new TypeError(`responseHeaders: the value of "${name}" contains a control character`)
    }
    if (value !== value.trim()) {
      throw new TypeError(`responseHeaders: the value of "${name}" has leading or trailing space`)
    }
    const lower = name.toLowerCase()
    // A `__proto__` entry cannot be stored by plain assignment (the inherited setter swallows it),
    // and a header nobody can observe is worse than a refusal at wire-up.
    if (lower === "__proto__") {
      throw new TypeError('responseHeaders: "__proto__" is not a usable header name')
    }
    if (REFUSED_HEADERS.has(lower)) {
      throw new TypeError(
        `responseHeaders: "${lower}" is set per response, not statically - use c.set.headers (or c.set.cookie for set-cookie)`,
      )
    }
    out[lower] = value
  }
  return out
}

function store<V>(record: Record<string, V>, name: string, value: V): void {
  if (name === "__proto__") {
    Object.defineProperty(record, name, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    })
    return
  }
  record[name] = value
}

/** Overlay request headers on static defaults using case-insensitive collision rules. */
export function mergeStaticHeaderRecord<V>(
  statics: Readonly<Record<string, string>>,
  own: Readonly<Record<string, V>>,
  markLowercase = false,
): Record<string, V | string> {
  const merged: Record<string, V | string> = { ...statics }
  const ownNames = Object.keys(own)

  if (ownNames.length === 1) {
    const name = ownNames[0]!
    const value = own[name]!
    if (value !== undefined && name.toLowerCase() === name) {
      if (name === "__proto__") store(merged, name, value)
      else merged[name] = value
      if (markLowercase) markLowercaseHeaderKeys(merged)
      return merged
    }
  }

  let allLowercase = true
  let mixed: string[] | undefined
  for (const name of ownNames) {
    const value = own[name]!
    if (value === undefined) continue
    const lower = name.toLowerCase()
    // A later spelling of the same header replaces an earlier one, whichever case came first.
    if (mixed !== undefined) {
      for (const held of mixed) {
        if (held !== name && held.toLowerCase() === lower) delete merged[held]
      }
    }
    if (lower !== name) {
      allLowercase = false
      mixed ??= []
      mixed.push(name)
      if (Object.hasOwn(merged, lower)) delete merged[lower]
    }
    store(merged, name, value)
  }
  if (markLowercase && allLowercase) {
    markLowercaseHeaderKeys(merged)
  }
  return merged
}

/** Create a writable copy of the validated static headers. */
export function staticHeaderRecordCopy(
  statics: StaticResponseHeaders,
  markLowercase = false,
): Record<string, string | readonly string[]> {
  const copy = { ...statics.record }
  if (markLowercase) markLowercaseHeaderKeys(copy)
  return copy
}
