/**
 * Cookie primitives - parse a request `Cookie` header, serialize a `Set-Cookie`, and sign/verify a
 * value with HMAC-SHA256 via **WebCrypto** (`crypto.subtle`), so they're portable across Bun, Node,
 * Deno, and workerd with no `node:crypto` dependency. Pure + runtime-agnostic: `c.cookies` (read) and
 * `c.set.cookie` (write) build on these, and `@nifrajs/auth` builds sessions on top.
 */

import { requireSecretBytes } from "../internal/secret.ts"
import { internParseKey } from "./query.ts"

/** Attributes for a `Set-Cookie`. `expires` is a `Date`; `maxAge` is in **seconds**. */
export interface CookieOptions {
  /** Lifetime in seconds. `0` (with a past `expires`) deletes the cookie. */
  readonly maxAge?: number
  readonly expires?: Date
  readonly path?: string
  readonly domain?: string
  readonly secure?: boolean
  readonly httpOnly?: boolean
  readonly sameSite?: "strict" | "lax" | "none"
  readonly partitioned?: boolean
}

// RFC 6265 cookie-name token: visible ASCII minus separators/whitespace/controls.
const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const MAX_COOKIE_BYTES = 4096 // browsers cap a cookie near 4 KB - reject oversized before the wire

/**
 * RFC 6265bis cookie-name prefix, matched **case-insensitively** the way browsers match it -
 * `__secure-x` triggers the same enforcement as `__Secure-x`. `undefined` for unprefixed names.
 * Writers (set AND delete) must satisfy the prefix contract or the user agent silently discards
 * the whole `Set-Cookie`.
 */
export function cookieNamePrefix(name: string): "secure" | "host" | undefined {
  // Both prefixes start `__`; two charCode probes keep unprefixed names (the common case) free.
  if (name.charCodeAt(0) !== 95 /* _ */ || name.charCodeAt(1) !== 95) return undefined
  const lowered = name.toLowerCase()
  if (lowered.startsWith("__secure-")) return "secure"
  if (lowered.startsWith("__host-")) return "host"
  return undefined
}

/** True if `v` contains a character illegal in a cookie attribute (control char or `;` separator) -
 * the header-injection guard for dev-supplied `Path`/`Domain`. */
const hasIllegalChar = (v: string): boolean => {
  for (let i = 0; i < v.length; i++) {
    const code = v.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0x3b /* ; */) return true
  }
  return false
}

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
  if (!header) return out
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
  return out
}

/** True when a raw Cookie header contains the same exact cookie name more than once. */
export function hasDuplicateCookie(header: string | null | undefined, targetName: string): boolean {
  if (!header || targetName.length === 0) return false
  let found = false
  const len = header.length
  let pos = 0
  // Kept across segments as in parseCookies.
  let eq = header.indexOf("=")
  while (pos < len) {
    let end = header.indexOf(";", pos)
    if (end === -1) end = len
    let start = pos
    while (start < end && header.charCodeAt(start) === 32) start++
    let stop = end
    while (stop > start && header.charCodeAt(stop - 1) === 32) stop--
    if (eq !== -1 && eq < start) eq = header.indexOf("=", start)
    if (eq > start && eq < stop) {
      let nameEnd = eq
      while (nameEnd > start && header.charCodeAt(nameEnd - 1) === 32) nameEnd--
      if (nameEnd - start === targetName.length && header.startsWith(targetName, start)) {
        if (found) return true
        found = true
      }
    }
    pos = end + 1
  }
  return false
}

/**
 * Serialize a `Set-Cookie` header value. Pure - applies **no** security defaults (the caller, e.g.
 * `c.set.cookie`, layers `HttpOnly`/`Secure`/`SameSite` on). Throws on an invalid cookie name, a
 * header-injecting `Path`/`Domain`, a non-integer `maxAge`, a `__Secure-`/`__Host-` name whose
 * attributes violate its prefix contract, or an oversized result - a serialization bug should fail
 * loudly, not silently emit a cookie the browser drops.
 */
export function serializeCookie(name: string, value: string, options: CookieOptions = {}): string {
  if (!COOKIE_NAME.test(name)) {
    throw new Error(
      `[nifra] invalid cookie name ${JSON.stringify(name)}: must be an RFC 6265 token`,
    )
  }
  // Enforce the prefix contract: a violating cookie would be silently discarded by the user
  // agent (or worse, only by SOME user agents, leaving the rest accepting a cookie whose prefix
  // promises protections it doesn't have).
  const prefix = cookieNamePrefix(name)
  if (prefix !== undefined) {
    if (options.secure !== true) {
      throw new Error(
        `[nifra] cookie ${JSON.stringify(name)}: ${prefix === "host" ? "__Host-" : "__Secure-"} requires Secure`,
      )
    }
    if (prefix === "host") {
      if (options.domain !== undefined) {
        throw new Error(`[nifra] cookie ${JSON.stringify(name)}: __Host- forbids Domain`)
      }
      if (options.path !== "/") {
        throw new Error(`[nifra] cookie ${JSON.stringify(name)}: __Host- requires Path=/`)
      }
    }
  }
  let str = `${name}=${encodeURIComponent(value)}`
  if (options.maxAge !== undefined) {
    if (!Number.isInteger(options.maxAge)) {
      throw new Error("[nifra] cookie maxAge must be an integer number of seconds")
    }
    str += `; Max-Age=${options.maxAge}`
  }
  if (options.domain !== undefined) {
    if (hasIllegalChar(options.domain))
      throw new Error("[nifra] cookie Domain contains an illegal character")
    str += `; Domain=${options.domain}`
  }
  if (options.path !== undefined) {
    if (hasIllegalChar(options.path))
      throw new Error("[nifra] cookie Path contains an illegal character")
    str += `; Path=${options.path}`
  }
  if (options.expires !== undefined) str += `; Expires=${options.expires.toUTCString()}`
  if (options.httpOnly === true) str += "; HttpOnly"
  if (options.secure === true) str += "; Secure"
  if (options.partitioned === true) str += "; Partitioned"
  if (options.sameSite !== undefined) {
    str += `; SameSite=${options.sameSite === "strict" ? "Strict" : options.sameSite === "none" ? "None" : "Lax"}`
  }
  if (str.length > MAX_COOKIE_BYTES) {
    throw new Error(
      `[nifra] cookie ${JSON.stringify(name)} is ${str.length}B, over the ${MAX_COOKIE_BYTES}B limit`,
    )
  }
  return str
}

const TEXT = new TextEncoder()

// Imported once per secret: every signed-cookie read and write, and every auth session check, signs or
// verifies. Bounded, since a secret can come from per-tenant configuration.
const HMAC_KEYS = new Map<string, Promise<CryptoKey>>()
const MAX_HMAC_KEYS = 64

const importHmacKey = (secret: string): Promise<CryptoKey> => {
  const cached = HMAC_KEYS.get(secret)
  if (cached !== undefined) return cached
  // Reject a weak secret at the choke point both signing and verification flow through (so signed
  // cookies AND @nifrajs/auth sessions, which delegate here via signValue/unsignValue, are covered).
  requireSecretBytes(secret, "signed-cookie")
  const key = crypto.subtle.importKey(
    "raw",
    TEXT.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  )
  if (HMAC_KEYS.size >= MAX_HMAC_KEYS) HMAC_KEYS.clear()
  HMAC_KEYS.set(secret, key)
  key.catch(() => HMAC_KEYS.delete(secret))
  return key
}

const toBase64Url = (buf: ArrayBuffer): string => {
  // Indexed, not `for...of`: iterating a typed array runs the iterator protocol per byte, and at a
  // 32-byte HMAC digest that is 238ns on Bun and 174ns on Node - a third of the whole encode.
  let bin = ""
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!)
  return btoa(bin)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/={1,2}$/, "")
}

const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/

// Returns `Uint8Array<ArrayBuffer>` (not the generic `Uint8Array<ArrayBufferLike>`) so it satisfies
// WebCrypto's `BufferSource` parameter under TS 5.7+'s typed-array generics. Reject non-canonical
// encodings: base64 decoders otherwise accept alternate final characters whose unused padding bits
// decode to the same bytes, which lets a visibly changed signed cookie verify as if it were original.
const fromBase64Url = (s: string): Uint8Array<ArrayBuffer> | null => {
  if (s.length === 0 || s.length % 4 === 1 || !BASE64URL_RE.test(s)) return null
  const remainder = s.length % 4
  const last = BASE64URL_ALPHABET.indexOf(s[s.length - 1]!)
  // Two or three base64 characters leave four or two unused low bits respectively. The encoder above
  // always emits those bits as zero; accepting anything else creates a second spelling of the same
  // byte sequence.
  if ((remainder === 2 && (last & 0x0f) !== 0) || (remainder === 3 && (last & 0x03) !== 0))
    return null
  try {
    const padded = s + "=".repeat((4 - remainder) % 4)
    const bin = atob(padded.replace(/-/g, "+").replace(/_/g, "/"))
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  } catch {
    return null // not valid base64 - treat as a bad signature
  }
}

/**
 * A signing secret, or a rotation list of them. With a list, **the first secret signs** and
 * verification accepts **any** entry - so rotation is: prepend the new secret, keep the old one
 * until every cookie signed by it has expired, then drop it. An empty list throws.
 */
export type CookieSecret = string | readonly string[]

const firstSecret = (secret: CookieSecret): string => {
  if (typeof secret === "string") return secret
  const first = secret[0]
  if (first === undefined) throw new Error("[nifra] signed-cookie: secret list cannot be empty")
  return first
}

const appendSignature = async (
  value: string,
  data: Uint8Array<ArrayBuffer>,
  secret: CookieSecret,
): Promise<string> => {
  const key = await importHmacKey(firstSecret(secret))
  const sig = await crypto.subtle.sign("HMAC", key, data)
  return `${value}.${toBase64Url(sig)}`
}

const verifySignature = async (
  signed: string,
  secret: CookieSecret,
  dataFor: (value: string) => Uint8Array<ArrayBuffer>,
): Promise<string | null> => {
  const dot = signed.lastIndexOf(".")
  if (dot < 0) return null
  const value = signed.slice(0, dot)
  const sig = fromBase64Url(signed.slice(dot + 1))
  if (sig === null) return null
  const data = dataFor(value)
  if (typeof secret === "string") {
    // Hot path (single secret) - no array allocation.
    const key = await importHmacKey(secret)
    const ok = await crypto.subtle.verify("HMAC", key, sig, data)
    return ok ? value : null
  }
  if (secret.length === 0) throw new Error("[nifra] signed-cookie: secret list cannot be empty")
  for (const s of secret) requireSecretBytes(s, "signed-cookie")
  for (const s of secret) {
    const key = await importHmacKey(s)
    if (await crypto.subtle.verify("HMAC", key, sig, data)) return value
  }
  return null
}

/**
 * Append an HMAC-SHA256 signature to a value → `value.signature` (base64url). With a
 * {@link CookieSecret} rotation list, signs with the first secret. The signature covers the value
 * alone; for a cookie use {@link signCookie}, which also covers the cookie name.
 */
export function signValue(value: string, secret: CookieSecret): Promise<string> {
  return appendSignature(value, TEXT.encode(value), secret)
}

/**
 * Verify a `value.signature` produced by {@link signValue} and return the value, or `null` if the
 * signature is missing, malformed, or doesn't match. Verification is **constant-time**
 * (`crypto.subtle.verify`), so a wrong signature can't be discovered byte-by-byte via timing.
 *
 * With a {@link CookieSecret} rotation list, tries each secret in order and accepts the first
 * match. Every listed secret must meet the 32-byte floor - a weak entry throws even when an
 * earlier secret would have matched, so a rotation list can't quietly carry a weak key. (Which
 * rotation generation matched is not attacker-meaningful, so the early exit between secrets leaks
 * nothing useful; each individual comparison stays constant-time.)
 */
export function unsignValue(signed: string, secret: CookieSecret): Promise<string | null> {
  // An empty value does not verify here.
  if (signed.lastIndexOf(".") === 0) return Promise.resolve(null)
  return verifySignature(signed, secret, (value) => TEXT.encode(value))
}

// 0xFF never occurs in UTF-8: no `signValue` input yields these bytes, and the boundary is unique.
const cookieBytes = (name: string, value: string): Uint8Array<ArrayBuffer> => {
  const head = TEXT.encode(name)
  const tail = TEXT.encode(value)
  const bytes = new Uint8Array(head.length + 1 + tail.length)
  bytes.set(head)
  bytes[head.length] = 0xff
  bytes.set(tail, head.length + 1)
  return bytes
}

/**
 * Sign a cookie value for the cookie `name` → `value.signature`. The signature covers the name, so a
 * value signed for one cookie does not verify as another that shares the secret. Verify with
 * {@link unsignCookie}; {@link signValue} signatures are not interchangeable with these.
 *
 * @example
 * c.set.cookie("sid", await signCookie("sid", userId, secret))
 */
export function signCookie(name: string, value: string, secret: CookieSecret): Promise<string> {
  return appendSignature(value, cookieBytes(name, value), secret)
}

/**
 * Verify a {@link signCookie} result read from the cookie `name` and return the value, or `null` if
 * the signature is missing, malformed, signed for another name, or doesn't match. Secret rotation
 * and constant-time verification behave as in {@link unsignValue}.
 */
export function unsignCookie(
  name: string,
  signed: string,
  secret: CookieSecret,
): Promise<string | null> {
  return verifySignature(signed, secret, (value) => cookieBytes(name, value))
}
