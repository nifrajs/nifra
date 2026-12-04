/**
 * Short-TTL **signed download URLs** - serve an uploaded file back via a tamper-evident, expiring URL
 * (HMAC-SHA256 over the path + query + expiry). WebCrypto only (portable across Bun/Node/Deno/workerd,
 * no `node:crypto`). Verification is constant-time (`crypto.subtle.verify`). Sign a *relative*
 * URL/path; the returned string is relative so it works behind any host. `vexp` / `vsig` are reserved
 * signature fields and are excluded from the payload.
 */

import { isSameOriginPath } from "@nifrajs/core/pattern"

const ENC = new TextEncoder()
const DUMMY_BASE = "http://localhost" // lets us parse a relative path/URL with the WHATWG URL parser

// 256-bit secret floor - mirrors @nifrajs/core's HMAC guard. Core does not export the constant, so
// it is inlined rather than imported.
const MIN_SECRET_BYTES = 32

const importKey = (secret: string): Promise<CryptoKey> => {
  if (ENC.encode(secret).length < MIN_SECRET_BYTES) {
    throw new Error(
      `[nifra/uploads] signing secret must be at least ${MIN_SECRET_BYTES} bytes (256-bit). Generate one with: openssl rand -base64 32`,
    )
  }
  return crypto.subtle.importKey(
    "raw",
    ENC.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  )
}

const toBase64Url = (buf: ArrayBuffer): string => {
  const bytes = new Uint8Array(buf)
  let s = ""
  for (const byte of bytes) s += String.fromCharCode(byte)
  return btoa(s)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/={1,2}$/, "")
}

// Canonical unpadded base64url only. `atob` skips whitespace and ignores a final group's unused bits,
// so without the round-trip check one signature has several spellings - several distinct URLs (cache
// keys, log lines, dedupe keys) that all verify.
const fromBase64Url = (value: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return null
  try {
    const b = atob(value.replace(/-/g, "+").replace(/_/g, "/"))
    const out = new Uint8Array(b.length)
    for (let i = 0; i < b.length; i++) out[i] = b.charCodeAt(i)
    return toBase64Url(out.buffer) === value ? out : null
  } catch {
    return null
  }
}

const SIGNATURE_PARAMS = new Set(["vexp", "vsig"])

function signedQueryPairs(u: URL): ReadonlyArray<readonly [string, string]> {
  const pairs: Array<readonly [string, string]> = []
  for (const [key, value] of u.searchParams) {
    if (!SIGNATURE_PARAMS.has(key)) pairs.push([key, value])
  }
  return pairs
}

function getSingleParam(u: URL, name: string): string | null {
  const values = u.searchParams.getAll(name)
  return values.length === 1 ? (values[0] ?? null) : null
}

// Sign the path + non-signature query pairs + expiry. Query pair order is intentional: a consumer may
// give repeated params first-value semantics, so reordering must not preserve the signature.
const canonical = (u: URL, exp: number): string =>
  `${u.pathname}\n${JSON.stringify(signedQueryPairs(u))}\n${exp}`

export interface SignDownloadUrlOptions {
  /** Whole seconds until the URL expires, at least 1. */
  readonly expiresInSeconds: number
  /** Current unix time in whole seconds; defaults to `Date.now()/1000` rounded down. Injectable for tests. */
  readonly now?: number
}

/**
 * Sign a relative URL/path → a relative URL with `?vexp=&vsig=` appended. Throws a `RangeError` for
 * an `expiresInSeconds` or `now` that is not a whole number of seconds, since
 * {@link verifyDownloadUrl} accepts only a whole-second expiry.
 */
export async function signDownloadUrl(
  url: string,
  secret: string,
  options: SignDownloadUrlOptions,
): Promise<string> {
  const u = new URL(url, DUMMY_BASE)
  if (!isSameOriginPath(u.pathname)) {
    throw new TypeError("[nifra/uploads] download URL must resolve to a same-origin path")
  }
  u.searchParams.delete("vexp")
  u.searchParams.delete("vsig")
  const now = options.now ?? Math.floor(Date.now() / 1000)
  if (!Number.isSafeInteger(options.expiresInSeconds) || options.expiresInSeconds < 1)
    throw new RangeError(
      "[nifra/uploads] expiresInSeconds must be a whole number of seconds, at least 1",
    )
  if (!Number.isSafeInteger(now) || now < 0)
    throw new RangeError("[nifra/uploads] now must be a whole, non-negative number of unix seconds")
  const exp = now + options.expiresInSeconds
  if (!Number.isSafeInteger(exp)) throw new RangeError("[nifra/uploads] the expiry is out of range")
  const sig = await crypto.subtle.sign(
    "HMAC",
    await importKey(secret),
    ENC.encode(canonical(u, exp)),
  )
  u.searchParams.set("vexp", String(exp))
  u.searchParams.set("vsig", toBase64Url(sig))
  return u.pathname + u.search
}

/** Verify a URL produced by {@link signDownloadUrl}: signature (constant-time) + not expired. */
export async function verifyDownloadUrl(
  url: string,
  secret: string,
  options?: { readonly now?: number },
): Promise<boolean> {
  const u = new URL(url, DUMMY_BASE)
  const exp = getSingleParam(u, "vexp")
  const sig = getSingleParam(u, "vsig")
  // Only the form signDownloadUrl writes: `0042` or `42.0` would be a second URL for one grant.
  if (exp === null || sig === null || !/^(?:0|[1-9]\d{0,15})$/.test(exp)) return false
  const now = options?.now ?? Math.floor(Date.now() / 1000)
  if (Number(exp) < now) return false
  const sigBytes = fromBase64Url(sig)
  if (sigBytes === null) return false
  return crypto.subtle.verify(
    "HMAC",
    await importKey(secret),
    sigBytes,
    ENC.encode(canonical(u, Number(exp))),
  )
}
