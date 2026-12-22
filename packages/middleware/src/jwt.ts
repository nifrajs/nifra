import { NIFRA_ASSURANCE, withRouteAssurance } from "@nifrajs/core/assurance"
import { defineIdentityPlugin, type IdentityPlugin } from "@nifrajs/core/server"
import { requestLocal } from "@nifrajs/kit/server/request-local"
import {
  base64UrlDecode,
  bearerToken,
  guardName,
  type HeaderGet,
  installAuthGuard,
  jsonError,
  type MaybePromise,
  parseCookies,
  quotedHeaderValue,
  secretBytes,
  utf8Bytes,
} from "./_utils.ts"

export type JwtAlgorithm = "HS256" | "HS384" | "HS512" | "RS256" | "RS384" | "RS512"

export interface JwtHeader {
  readonly alg: string
  readonly kid?: string
  readonly typ?: string
  readonly [key: string]: unknown
}

export interface JwtClaims {
  readonly iss?: string
  readonly sub?: string
  readonly aud?: string | readonly string[]
  readonly exp?: number
  readonly nbf?: number
  readonly iat?: number
  readonly jti?: string
  readonly [claim: string]: unknown
}

export interface VerifiedJwt<C extends JwtClaims = JwtClaims> {
  readonly header: JwtHeader
  readonly claims: C
  readonly token: string
}

export type VerifyJwtResult<C extends JwtClaims = JwtClaims> =
  | { readonly ok: true; readonly data: VerifiedJwt<C> }
  | { readonly ok: false; readonly error: Error }

export interface JwkKey {
  readonly kty?: string
  readonly kid?: string
  readonly alg?: string
  readonly use?: string
  readonly key_ops?: readonly string[]
  readonly [key: string]: unknown
}

export type JwtVerificationKey = string | Uint8Array | CryptoKey | JwkKey
export type JwtKeyResolver = (
  header: JwtHeader,
  claims: JwtClaims,
) => MaybePromise<JwtVerificationKey | null | undefined>

export interface VerifyJwtOptions {
  readonly key: JwtVerificationKey | JwtKeyResolver
  readonly algorithms: readonly JwtAlgorithm[]
  readonly issuer?: string | readonly string[]
  readonly audience?: string | readonly string[]
  readonly clockToleranceSec?: number
  readonly requiredClaims?: readonly string[]
  readonly requireExpiration?: boolean
  readonly maxAgeSec?: number
  readonly now?: () => number
}

export interface JwtOptions extends VerifyJwtOptions {
  readonly realm?: string
  readonly optional?: boolean
  /** Header carrying the token. Default `"authorization"` (`Bearer <token>`). */
  readonly header?: string
  /** Optional cookie fallback carrying the raw token. */
  readonly cookie?: string
}

export type JwtPlugin<C extends JwtClaims = JwtClaims> = IdentityPlugin & {
  claims(request: Request): C | null
  requireClaims(request: Request): C
}

export interface JwksOptions {
  readonly url: string | URL
  readonly fetch?: typeof fetch
  readonly cacheMs?: number
  /**
   * Extra time to keep using the last successful key set past `cacheMs`. Inside it a request is
   * answered from that set at once while one refresh runs behind it, so a slow or failing identity
   * provider holds no request. Defaults to one cache window; set `0` to wait for every refresh and
   * fail closed on refresh errors.
   */
  readonly staleMs?: number
  readonly timeoutMs?: number
  readonly maxBytes?: number
  /**
   * Least time (ms) between the refreshes a token with a `kid` the cached set lacks may start, so a
   * newly rotated key is picked up without made-up `kid`s turning every request into a fetch.
   * Default 30 s.
   */
  readonly cooldownMs?: number
  /**
   * Least time (ms) between fetches after one that failed or returned no keys. Inside it a request
   * that needs the set gets that outcome again at once (the same error, or no key) instead of
   * waiting up to `timeoutMs` on a fetch of its own, so an identity provider outage does not hold
   * every request. Default 5 s; `0` fetches again for every such request.
   */
  readonly failureCooldownMs?: number
}

const HASH: Record<JwtAlgorithm, "SHA-256" | "SHA-384" | "SHA-512"> = {
  HS256: "SHA-256",
  HS384: "SHA-384",
  HS512: "SHA-512",
  RS256: "SHA-256",
  RS384: "SHA-384",
  RS512: "SHA-512",
}

const ALL_ALGS: readonly JwtAlgorithm[] = ["HS256", "HS384", "HS512", "RS256", "RS384", "RS512"]
const HMAC_ALGS = new Set<JwtAlgorithm>(["HS256", "HS384", "HS512"])
const RSA_ALGS = new Set<JwtAlgorithm>(["RS256", "RS384", "RS512"])
const JSON_DECODER = new TextDecoder("utf-8", { fatal: true })

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v)
}

function jwtError(message: string): Error {
  return new Error(`jwt: ${message}`)
}

function decodeJsonSegment(segment: string): unknown {
  const bytes = base64UrlDecode(segment)
  if (bytes === null) throw jwtError("invalid base64url segment")
  try {
    return JSON.parse(JSON_DECODER.decode(bytes))
  } catch {
    throw jwtError("invalid JSON segment")
  }
}

function validateAlgorithms(algorithms: readonly JwtAlgorithm[]): Set<JwtAlgorithm> {
  if (algorithms.length === 0) throw new Error("jwt: algorithms must not be empty")
  return new Set(algorithms)
}

function nonNegativeSeconds(value: number | undefined, name: string): number {
  if (value === undefined) return 0
  if (!Number.isFinite(value) || value < 0) throw jwtError(`${name} must be non-negative`)
  return value
}

function validateJwkForAlg(key: JwkKey, alg: JwtAlgorithm, kid: string | undefined): boolean {
  if (key.alg !== undefined && key.alg !== alg) return false
  if (key.use !== undefined && key.use !== "sig") return false
  if (key.key_ops !== undefined && !key.key_ops.includes("verify")) return false
  if (kid !== undefined && key.kid !== undefined && key.kid !== kid) return false
  if (HMAC_ALGS.has(alg)) return key.kty === "oct"
  if (RSA_ALGS.has(alg)) return key.kty === "RSA"
  return false
}

async function importKey(
  key: JwtVerificationKey,
  alg: JwtAlgorithm,
  kid: string | undefined,
): Promise<CryptoKey> {
  const hash = HASH[alg]
  if (key instanceof CryptoKey) {
    const algorithm = key.algorithm
    const expectedName = HMAC_ALGS.has(alg) ? "HMAC" : "RSASSA-PKCS1-v1_5"
    const expectedType = HMAC_ALGS.has(alg) ? "secret" : "public"
    const actualHash =
      "hash" in algorithm &&
      typeof algorithm.hash === "object" &&
      algorithm.hash !== null &&
      "name" in algorithm.hash &&
      typeof algorithm.hash.name === "string"
        ? algorithm.hash.name
        : undefined
    if (
      key.type !== expectedType ||
      algorithm.name !== expectedName ||
      actualHash !== hash ||
      !key.usages.includes("verify")
    ) {
      throw jwtError("CryptoKey does not match the requested JWT algorithm")
    }
    return key
  }
  if (typeof key === "string" || key instanceof Uint8Array) {
    if (!HMAC_ALGS.has(alg)) throw jwtError("symmetric key cannot verify an RSA token")
    return crypto.subtle.importKey("raw", secretBytes(key, "jwt"), { name: "HMAC", hash }, false, [
      "verify",
    ])
  }
  if (!validateJwkForAlg(key, alg, kid)) throw jwtError("JWK is not usable for this token")
  const { key_ops, ...rest } = key
  const jwkData: typeof rest & { key_ops?: string[] } = rest
  if (key_ops !== undefined) jwkData.key_ops = [...key_ops]
  return crypto.subtle.importKey(
    "jwk",
    jwkData,
    RSA_ALGS.has(alg) ? { name: "RSASSA-PKCS1-v1_5", hash } : { name: "HMAC", hash },
    false,
    ["verify"],
  )
}

function verifyAlgorithm(alg: string, allowed: Set<JwtAlgorithm>): JwtAlgorithm {
  if (alg === "none") throw jwtError("alg none is not allowed")
  for (const candidate of allowed) {
    if (candidate === alg) return candidate
  }
  throw jwtError("algorithm is not allowed")
}

function includesString(expected: string | readonly string[] | undefined, actual: string): boolean {
  return expected === undefined
    ? true
    : typeof expected === "string"
      ? expected === actual
      : expected.includes(actual)
}

function validateClaims(claims: JwtClaims, options: VerifyJwtOptions): void {
  const now = options.now?.() ?? Math.floor(Date.now() / 1000)
  if (!Number.isFinite(now)) throw jwtError("now must be finite")
  const tolerance = nonNegativeSeconds(options.clockToleranceSec, "clockToleranceSec")
  const requireExpiration = options.requireExpiration !== false

  if (requireExpiration && typeof claims.exp !== "number") throw jwtError("exp is required")
  if (claims.exp !== undefined && (!Number.isFinite(claims.exp) || claims.exp <= now - tolerance)) {
    throw jwtError("token expired")
  }
  if (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > now + tolerance)) {
    throw jwtError("token is not active yet")
  }
  if (claims.iat !== undefined && (!Number.isFinite(claims.iat) || claims.iat > now + tolerance)) {
    throw jwtError("iat is in the future")
  }
  if (options.maxAgeSec !== undefined) {
    nonNegativeSeconds(options.maxAgeSec, "maxAgeSec")
    if (typeof claims.iat !== "number" || !Number.isFinite(claims.iat))
      throw jwtError("iat is required")
    if (now - claims.iat > options.maxAgeSec + tolerance) throw jwtError("token is too old")
  }
  if (options.issuer !== undefined) {
    if (typeof claims.iss !== "string" || !includesString(options.issuer, claims.iss)) {
      throw jwtError("issuer mismatch")
    }
  }
  if (options.audience !== undefined) {
    const got = claims.aud
    const gotList = typeof got === "string" ? [got] : Array.isArray(got) ? got : []
    const expected = typeof options.audience === "string" ? [options.audience] : options.audience
    if (!gotList.some((aud) => expected.includes(aud))) throw jwtError("audience mismatch")
  }
  for (const claim of options.requiredClaims ?? []) {
    if (!Object.hasOwn(claims, claim)) throw jwtError(`claim ${claim} is required`)
  }
}

export async function verifyJwt<C extends JwtClaims = JwtClaims>(
  token: string,
  options: VerifyJwtOptions,
): Promise<VerifiedJwt<C>> {
  const allowed = validateAlgorithms(options.algorithms)
  const parts = token.split(".")
  if (parts.length !== 3 || parts.some((p) => p === "")) throw jwtError("expected three segments")

  const headerRaw = decodeJsonSegment(parts[0]!)
  const claimsRaw = decodeJsonSegment(parts[1]!)
  if (!isObject(headerRaw) || typeof headerRaw.alg !== "string") throw jwtError("invalid header")
  if (headerRaw.crit !== undefined) throw jwtError("crit headers are not supported")
  if (!isObject(claimsRaw)) throw jwtError("invalid claims")

  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: isObject(headerRaw) && typeof headerRaw.alg === "string" verified directly above.
  const header = headerRaw as JwtHeader
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: isObject(claimsRaw) verified directly above; caller narrows custom claim shape C.
  const claims = claimsRaw as C
  const alg = verifyAlgorithm(header.alg, allowed)

  const resolved =
    typeof options.key === "function" ? await options.key(header, claims) : options.key
  if (resolved === null || resolved === undefined) throw jwtError("key not found")

  const signature = base64UrlDecode(parts[2]!)
  if (signature === null) throw jwtError("invalid signature encoding")
  const key = await importKey(resolved, alg, header.kid)
  const ok = await crypto.subtle.verify(
    HMAC_ALGS.has(alg) ? { name: "HMAC" } : { name: "RSASSA-PKCS1-v1_5" },
    key,
    signature,
    utf8Bytes(`${parts[0]}.${parts[1]}`),
  )
  if (!ok) throw jwtError("signature mismatch")
  validateClaims(claims, options)
  return { header, claims, token }
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : jwtError("verification failed")
}

export async function tryVerifyJwt<C extends JwtClaims = JwtClaims>(
  token: string,
  options: VerifyJwtOptions,
): Promise<VerifyJwtResult<C>> {
  try {
    return { ok: true, data: await verifyJwt<C>(token, options) }
  } catch (error) {
    return { ok: false, error: toError(error) }
  }
}

function tokenFromHeaders(
  get: HeaderGet,
  header: string,
  cookie: string | undefined,
): string | null {
  const headerValue = get(header)
  if (headerValue !== null) {
    if (header === "authorization") {
      return bearerToken(headerValue)
    }
    return headerValue.trim() || null
  }
  return cookie === undefined ? null : (parseCookies(get("cookie"))[cookie] ?? null)
}

function challenge(realm: string): string {
  return `Bearer realm="${quotedHeaderValue(realm)}"`
}

function reject(realm: string): Response {
  return jsonError(401, "unauthorized", { "www-authenticate": challenge(realm) })
}

export function jwt<C extends JwtClaims = JwtClaims>(options: JwtOptions): JwtPlugin<C> {
  validateAlgorithms(options.algorithms)
  const realm = options.realm ?? "api"
  const optional = options.optional === true
  const header = (options.header ?? "authorization").toLowerCase()
  const store = requestLocal<C>()

  const plugin = defineIdentityPlugin(guardName("jwt"), (app) =>
    installAuthGuard(
      app,
      "jwt",
      optional,
      store,
      async (get) => {
        const token = tokenFromHeaders(get, header, options.cookie)
        if (token === null) return null
        try {
          return (await verifyJwt<C>(token, options)).claims
        } catch {
          // A token that fails verification is no credential: a 401, never a 503.
          return null
        }
      },
      () => reject(realm),
    ),
  )
  const instrumented = optional
    ? plugin
    : withRouteAssurance(plugin, {
        id: NIFRA_ASSURANCE.AUTHENTICATED,
        source: "jwt",
        scope: "subsequent",
      })
  return Object.assign(instrumented, {
    claims: (request: Request): C | null => store.get(request) ?? null,
    requireClaims: (request: Request): C => {
      const claims = store.get(request)
      if (claims === undefined) throw reject(realm)
      return claims
    },
  })
}

export function jwk(key: JwtVerificationKey): JwtKeyResolver {
  return (header) => {
    if (typeof key === "object" && !(key instanceof Uint8Array) && !(key instanceof CryptoKey)) {
      if (header.kid !== undefined && key.kid !== undefined && key.kid !== header.kid) return null
    }
    return key
  }
}

function validateJwksUrl(url: URL): void {
  const local =
    url.hostname === "localhost" ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "::1" ||
    url.hostname === "[::1]"
  if (url.protocol !== "https:" && !local) {
    throw new Error("jwks: url must be https unless it targets localhost")
  }
}

async function readTextBounded(res: Response, maxBytes: number): Promise<string> {
  const declared = res.headers.get("content-length")
  if (declared !== null && /^(?:0|[1-9]\d*)$/.test(declared) && Number(declared) > maxBytes) {
    res.body?.cancel().catch(() => {})
    throw new Error("jwks: response too large")
  }
  const body = res.body
  if (body === null) return ""
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ""
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel()
        throw new Error("jwks: response too large")
      }
      text += decoder.decode(value, { stream: true })
    }
  } catch (err) {
    if (err instanceof Error && err.message === "jwks: response too large") throw err
    throw new Error("jwks: response read failed")
  }
}

async function fetchJwks(
  options: Required<Pick<JwksOptions, "fetch" | "timeoutMs" | "maxBytes">> & { url: URL },
): Promise<readonly JwkKey[]> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), options.timeoutMs)
  try {
    const res = await options.fetch(options.url, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`jwks: fetch failed with ${res.status}`)
    const text = await readTextBounded(res, options.maxBytes)
    const parsed: unknown = JSON.parse(text)
    if (!isObject(parsed) || !Array.isArray(parsed.keys)) throw new Error("jwks: invalid set")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: filtered to plain objects; validateJwkForAlg checks kty/alg/use/key_ops before any key is used.
    return parsed.keys.filter(isObject) as JwkKey[]
  } finally {
    clearTimeout(timer)
  }
}

export function jwks(options: JwksOptions): JwtKeyResolver {
  const url = new URL(String(options.url))
  validateJwksUrl(url)
  const fetcher = options.fetch ?? fetch
  const cacheMs = options.cacheMs ?? 300_000
  const staleMs = options.staleMs ?? cacheMs
  const timeoutMs = options.timeoutMs ?? 5_000
  const maxBytes = options.maxBytes ?? 65_536
  const cooldownMs = options.cooldownMs ?? 30_000
  const failureCooldownMs = options.failureCooldownMs ?? 5_000
  if (!Number.isFinite(cooldownMs) || cooldownMs < 0)
    throw new Error("jwks: cooldownMs must be non-negative")
  if (!Number.isFinite(failureCooldownMs) || failureCooldownMs < 0)
    throw new Error("jwks: failureCooldownMs must be non-negative")
  if (!Number.isFinite(cacheMs) || cacheMs < 0)
    throw new Error("jwks: cacheMs must be non-negative")
  if (!Number.isFinite(staleMs) || staleMs < 0)
    throw new Error("jwks: staleMs must be non-negative")
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0)
    throw new Error("jwks: timeoutMs must be positive")
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new Error("jwks: maxBytes must be positive")
  }
  let cached: readonly JwkKey[] = []
  let cachedAt = 0
  let refreshedAt = Number.NEGATIVE_INFINITY
  let pending: Promise<readonly JwkKey[]> | undefined
  // When the last fetch failed or returned no keys, and its error (none for an empty set).
  let failedAt = Number.NEGATIVE_INFINITY
  let failure: { readonly error: unknown } | undefined

  const refresh = (): Promise<readonly JwkKey[]> => {
    if (pending === undefined) {
      refreshedAt = Date.now()
      pending = fetchJwks({ url, fetch: fetcher, timeoutMs, maxBytes })
        .then(
          (keys) => {
            cached = keys
            cachedAt = Date.now()
            failedAt = keys.length === 0 ? cachedAt : Number.NEGATIVE_INFINITY
            failure = undefined
            return keys
          },
          (error: unknown) => {
            failedAt = Date.now()
            failure = { error }
            throw error
          },
        )
        .finally(() => {
          pending = undefined
        })
    }
    return pending
  }

  const coolingDown = (): boolean =>
    pending === undefined && Date.now() - failedAt < failureCooldownMs

  const load = (): Promise<readonly JwkKey[]> => {
    const age = Date.now() - cachedAt
    if (cached.length > 0 && age < cacheMs) return Promise.resolve(cached)
    if (cached.length > 0 && age < cacheMs + staleMs) {
      if (!coolingDown()) refresh().catch(() => {})
      return Promise.resolve(cached)
    }
    if (coolingDown()) {
      return failure === undefined ? Promise.resolve(cached) : Promise.reject(failure.error)
    }
    return refresh()
  }

  return async (header) => {
    const kid = header.kid
    if (typeof kid !== "string" || kid === "") return null
    const alg = ALL_ALGS.find((candidate) => candidate === header.alg)
    if (alg === undefined) return null
    const find = (keys: readonly JwkKey[]): JwkKey | undefined =>
      keys.find((key) => key.kid === kid && validateJwkForAlg(key, alg, kid))
    const found = find(await load())
    if (found !== undefined) return found
    // A kid the set lacks may be a key the provider just rotated in.
    if (coolingDown() || (pending === undefined && Date.now() - refreshedAt < cooldownMs)) {
      return undefined
    }
    try {
      return find(await refresh())
    } catch {
      return undefined
    }
  }
}
