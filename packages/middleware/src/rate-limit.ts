import { NIFRA_ASSURANCE, withRouteAssurance } from "@nifrajs/core/assurance"
import type {
  Middleware,
  NodeRequestContext,
  NodeResponseContext,
  Platform,
} from "@nifrajs/core/server"
import { forwardedClient, ipBucket, ipBucketForAddress } from "./_ip.ts"
import { guardName, setNodeHeader, withHeaders } from "./_utils.ts"

export interface RateLimitResult {
  /** Hits recorded in the current window, including this one. */
  readonly count: number
  /** Epoch-ms when the current window resets. */
  readonly resetAt: number
  /** The key was refused: the store is full and its bounded scan found no expired window this time.
   * An active quota is never discarded to make room. */
  readonly limited?: boolean
}

/**
 * Counter backend. Production deploys MUST use a shared store (Redis, etc.) so the
 * limit holds across instances - that's a user dependency, not ours, hence the
 * interface. {@link MemoryStore} is for dev / single-instance only.
 */
export interface RateLimitStore {
  hit(key: string, windowMs: number): Promise<RateLimitResult>
}

export interface MemoryStoreOptions {
  /** Allow the in-memory store in production. Off by default - a per-instance limiter is unsafe across instances. */
  readonly allowInProduction?: boolean
  /** Hard cap on tracked client keys; expired keys are reclaimed, and new keys fail closed at capacity. Default `100_000`.
   * Bounds memory against an unbounded key space (bot scans, per-IP buckets). */
  readonly maxKeys?: number
  /** Minimum interval (ms) between amortized sweeps of expired windows. Default `30_000`. */
  readonly sweepIntervalMs?: number
}

/** Max entries one capacity check scans for an expired window before refusing a new key; the next
 * check resumes where it stopped. Bounds reclamation to O(1) per insertion instead of a full O(n) sweep
 * under a distinct-key flood - the abuse the key cap defends against. */
const MAX_EVICTION_SCAN = 64
const memoryHits = new WeakMap<RateLimitStore, (key: string, windowMs: number) => RateLimitResult>()

/**
 * In-process fixed-window store. Refuses to run in production unless explicitly allowed.
 *
 * Bounded against unbounded growth: expired windows are swept lazily (amortized, at most once per
 * `sweepIntervalMs`) and the key set is hard-capped at `maxKeys` (expired keys are evicted first,
 * then new keys are refused without resetting live quotas).
 * Without this, expired entries for keys never seen again - and the unbounded key space of a bot scan
 * - would accumulate in the map forever and OOM a single-instance deploy.
 */
export class MemoryStore implements RateLimitStore {
  private readonly windows = new Map<string, { count: number; resetAt: number }>()
  private scan: Iterator<[string, { count: number; resetAt: number }]> | undefined
  private sweepScan: Iterator<[string, { count: number; resetAt: number }]> | undefined
  private readonly maxKeys: number
  private readonly sweepIntervalMs: number
  private lastSweep = 0
  private evictionScans = 0

  /** Cumulative entries inspected by the eviction scan since construction - an eviction-pressure
   * gauge. The bounded scan keeps this ~O(1) per over-cap insert (≤ {@link MAX_EVICTION_SCAN}); a
   * regressed full O(n) sweep would make it ~maxKeys per insert (what the regression test asserts). */
  get evictionScanCount(): number {
    return this.evictionScans
  }

  constructor(options: MemoryStoreOptions = {}) {
    if (options.allowInProduction !== true && process.env.NODE_ENV === "production") {
      throw new Error(
        "MemoryStore is per-instance and unsafe in production (each instance limits separately). " +
          "Use a shared store (e.g. Redis), or pass { allowInProduction: true } for a single-instance deploy.",
      )
    }
    this.maxKeys = options.maxKeys ?? 100_000
    if (!Number.isInteger(this.maxKeys) || this.maxKeys < 1) {
      throw new Error("MemoryStore: maxKeys must be a positive integer")
    }
    this.sweepIntervalMs = options.sweepIntervalMs ?? 30_000
    if (!Number.isFinite(this.sweepIntervalMs) || this.sweepIntervalMs < 0) {
      throw new Error("MemoryStore: sweepIntervalMs must be a non-negative number")
    }
    memoryHits.set(this, this.#hitNow.bind(this))
  }

  hit(key: string, windowMs: number): Promise<RateLimitResult> {
    return Promise.resolve(this.#hitNow(key, windowMs))
  }

  #hitNow(key: string, windowMs: number): RateLimitResult {
    const now = Date.now()
    // Incremental amortized GC: once sweepIntervalMs has elapsed, advance a bounded cursor
    // (<= MAX_EVICTION_SCAN entries per hit) until one pass completes, avoiding a full O(n)
    // stop-the-world scan of up to 100k keys inside a single request.
    if (this.sweepScan !== undefined) {
      this.stepSweep(now)
    } else if (now - this.lastSweep >= this.sweepIntervalMs) {
      this.sweepScan = this.windows.entries()
      this.lastSweep = now
      this.stepSweep(now)
    }
    const current = this.windows.get(key)
    if (current === undefined || now >= current.resetAt) {
      if (current === undefined && this.windows.size >= this.maxKeys && !this.reclaimExpired(now)) {
        return { count: 0, resetAt: now + windowMs, limited: true }
      }
      const fresh = { count: 1, resetAt: now + windowMs }
      this.windows.set(key, fresh)
      return { count: fresh.count, resetAt: fresh.resetAt }
    }
    current.count += 1
    return { count: current.count, resetAt: current.resetAt }
  }

  private stepSweep(now: number): void {
    const cursor = this.sweepScan
    if (cursor === undefined) return
    for (let scanned = 0; scanned < MAX_EVICTION_SCAN; scanned++) {
      const next = cursor.next()
      if (next.done === true) {
        this.sweepScan = undefined
        return
      }
      const [k, v] = next.value
      if (now >= v.resetAt) this.windows.delete(k)
    }
  }

  private reclaimExpired(now: number): boolean {
    // Evicting a live quota lets a key flood reset blocked callers. Reclaim only expired entries;
    // a bounded scan keeps overflow requests from turning into full-map CPU work. A refreshed window
    // keeps its map position, so restarting at the front would re-read the same live entries forever.
    for (let scanned = 0; scanned < MAX_EVICTION_SCAN; scanned++) {
      let next = this.scan?.next()
      if (next === undefined || next.done === true) {
        this.scan = this.windows.entries()
        next = this.scan.next()
        if (next.done === true) return false
      }
      this.evictionScans++
      const [key, window] = next.value
      if (now >= window.resetAt) {
        this.windows.delete(key)
        return true
      }
    }
    return false
  }
}

const memoryStoreHit = MemoryStore.prototype.hit

export interface RateLimitOptions {
  /** Where counters live. `MemoryStore` for dev; a shared store in production. */
  readonly store: RateLimitStore
  /** Max requests allowed per window. */
  readonly max: number
  /** Window length, in milliseconds. */
  readonly windowMs: number
  /**
   * How many trusted reverse proxies sit in front of the app and append to `X-Forwarded-For`.
   * Default `0`. Prefer the app-level `server({ clientIp: { trustedHops } })` declaration, which the
   * default key already honors; this option is for a limiter that must read XFF on its own.
   *
   * The default key reads the client IP from `X-Forwarded-For` as the address your **edge** proxy
   * observed - the entry `trustedProxies` from the right (1 proxy → the rightmost hop; 2 → the
   * second-from-right; …). Your proxies append on the right, so a client can only inject fake hops on
   * the *left*, which this skips → not spoofable when `trustedProxies` matches your topology.
   *
   * ⚠️ With the default `0`, `X-Forwarded-For` is treated as fully client-controlled and **ignored**.
   * Reading the
   * *first* XFF hop - the old behavior - let any client mint a fresh bucket per request and defeat the
   * limiter.
   */
  readonly trustedProxies?: number
  /**
   * Trusted header containing exactly one IP, e.g. an infra-overwritten `x-real-ip`. A valid address is
   * canonicalized into the same bucket as the resolved caller IP (IPv4 normalized, IPv6 grouped by
   * `/64`). Missing, malformed, or comma-separated values fall through to `trustedProxies` /
   * `allowGlobalKey`; without a safe fallback the request fails closed with `500`.
   */
  readonly header?: string
  /**
   * One shared bucket for every request that {@link header}/{@link trustedProxies} cannot key. Off by
   * default because it lets one client consume the quota for everyone. Enable only for intentional
   * global throttles; with neither `header` nor `trustedProxies` set, every request shares the bucket.
   */
  readonly allowGlobalKey?: boolean
  /**
   * Bucket key for a request. Overrides the default key entirely - e.g. an authenticated user id.
   * `platform.clientIp` is the caller the app's `clientIp` trust declaration derived (the socket peer
   * when none is declared).
   *
   * It may return a promise, for a key that needs async work such as verifying a signed session
   * cookie with WebCrypto. A key that throws or rejects is charged to the client IP the default key
   * derives, so a forged or expired credential never earns a bucket of its own; when no client IP is
   * known either, the request is refused with a `500`, as an unkeyable request always is.
   */
  readonly key?: (req: Request, platform?: Platform) => string | Promise<string>
  /**
   * Leave a request uncharged: it is not counted and carries no `RateLimit-*` headers. Runs before
   * the key is derived, so a health check or an internal probe never touches the store.
   */
  readonly skip?: (req: Request, platform?: Platform) => boolean
}

/** One bucket of a {@link rateLimitTiers} limiter: the requests at a `prefix` or below it. */
export interface RateLimitTier {
  /**
   * Static path prefix such as `/api/public`: no params, wildcards, dot segments or trailing slash.
   * A list charges every prefix in it to this tier's one bucket, so
   * `["/api/exports", "/api/reports/download"]` with `max: 30` allows 30 across both, not 30 each.
   */
  readonly prefix: string | readonly string[]
  /**
   * The bucket's store scope, `tier:<name>:`. Default: the first prefix. Name a tier whose prefix
   * list may change, so editing the list keeps its live counters. Letters, digits, `/` and
   * `-._~%!$&'()+,;=@`; unique across tiers.
   */
  readonly name?: string
  readonly max: number
  readonly windowMs: number
  /** Bucket key for this tier only. Default: the limiter's `key`, or the derived client IP. Like
   * {@link RateLimitOptions.key} it may be async, and a throw or rejection is charged to the client IP. */
  readonly key?: (req: Request, platform?: Platform) => string | Promise<string>
}

export interface RateLimitTiersOptions extends Omit<RateLimitOptions, "max" | "windowMs"> {
  /**
   * The bucket for every request no tier claims. Omit it when something in front of the app already
   * applies a base limit: a request no tier claims is then not charged and gets no `RateLimit-*`
   * headers, and the rate-limit route evidence covers only the routes under a tier.
   */
  readonly floor?: { readonly max: number; readonly windowMs: number }
  readonly tiers: readonly RateLimitTier[]
}

/** A rate-limit {@link Middleware} that can name the counter a request is charged to. */
export interface RateLimiter extends Middleware {
  /**
   * The exact store key `request` would be charged to, so a test or an ops tool can pre-spend,
   * inspect or reset that bucket through the store. A custom key runs as it would on a request,
   * async included, and a key that throws or rejects resolves to the client-IP bucket. `undefined`
   * when the request would not be charged: `skip` leaves it, no tier claims it and there is no
   * floor, or no key can be derived. Nothing is counted.
   */
  keyOf(request: Request, platform?: Platform): Promise<string | undefined>
}

/**
 * The default bucket key. With nothing configured it is the caller IP the server resolved into
 * `platform.clientIp` - the raw socket peer, or the app's `clientIp` trust declaration applied to the
 * forwarding chain. `null` (no adapter-observed peer, e.g. a synthetic `app.fetch`) fails closed.
 * Every IP-derived key goes through {@link ipBucket}: an IPv6 caller counts by its /64.
 */
function defaultKey(
  req: Request,
  platform: Platform | undefined,
  trustedProxies: number,
  header: string | undefined,
  allowGlobalKey: boolean,
): string | null {
  if (header === undefined && trustedProxies === 0 && !allowGlobalKey) {
    const peer = platform?.clientIp
    return peer ? ipBucket(peer) : null
  }
  if (header !== undefined) {
    const ip = req.headers.get(header)
    const key = ip === null ? null : ipBucketForAddress(ip)
    if (key !== null) return key
  }
  if (trustedProxies > 0) {
    const ip = forwardedClient(req.headers.get("x-forwarded-for"), trustedProxies)
    const key = ip === null ? null : ipBucketForAddress(ip)
    if (key !== null) return key
  }
  // No trusted proxy (or XFF absent/too-short): XFF isn't trustworthy, so don't derive a per-client key
  // from it. A shared bucket is only safe when the app deliberately asked for a global throttle.
  return allowGlobalKey ? "global" : null
}

/** {@link defaultKey} against the allocation-light native request view - same logic, same order. */
function nativeKey(
  req: NodeRequestContext,
  platform: Platform | undefined,
  trustedProxies: number,
  header: string | undefined,
  allowGlobalKey: boolean,
): string | null {
  if (header === undefined && trustedProxies === 0 && !allowGlobalKey) {
    const peer = platform?.clientIp
    return peer ? ipBucket(peer) : null
  }
  if (header !== undefined) {
    const ip = req.header(header)
    const key = ip === null ? null : ipBucketForAddress(ip)
    if (key !== null) return key
  }
  if (trustedProxies > 0) {
    const ip = forwardedClient(req.header("x-forwarded-for"), trustedProxies)
    const key = ip === null ? null : ipBucketForAddress(ip)
    if (key !== null) return key
  }
  return allowGlobalKey ? "global" : null
}

interface QuotaInfo {
  readonly limit: number
  readonly remaining: number
  readonly resetSeconds: number
}

/** A counter a request can be charged to. `scope` prefixes its store keys so buckets never share one. */
interface Bucket {
  readonly max: number
  readonly windowMs: number
  readonly scope: string
  readonly key: (req: Request, platform?: Platform) => string | null | Promise<string>
  readonly nativeKey: ((req: NodeRequestContext, platform?: Platform) => string | null) | undefined
  /** The derived client-IP key, charged when a custom `key` throws or rejects. */
  readonly ipKey: (req: Request, platform?: Platform) => string | null
}

/** A failing key is charged to the client IP: falling open would let a forged credential skip the
 * limit, and a bucket per failure would let it mint fresh ones. */
function keyFor(
  bucket: Bucket,
  req: Request,
  platform: Platform | undefined,
): string | null | Promise<string | null> {
  let key: string | null | Promise<string>
  try {
    key = bucket.key(req, platform)
  } catch {
    return bucket.ipKey(req, platform)
  }
  if (typeof key === "string" || key === null) return key
  return Promise.resolve(key).then(undefined, () => bucket.ipKey(req, platform))
}

function assertWindow(max: number, windowMs: number, label: string): void {
  if (!Number.isInteger(max) || max < 1) throw new Error(`${label}: max must be a positive integer`)
  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new Error(`${label}: windowMs must be a positive number`)
  }
}

/** The shared keying options, validated once, as the default keys every bucket starts from. */
function defaultKeys(
  options: RateLimitOptions | RateLimitTiersOptions,
  label: string,
): Pick<Bucket, "key" | "nativeKey" | "ipKey"> {
  const trustedProxies = options.trustedProxies ?? 0
  if (!Number.isInteger(trustedProxies) || trustedProxies < 0) {
    throw new Error(`${label}: trustedProxies must be a non-negative integer`)
  }
  const header = options.header?.trim().toLowerCase()
  if (header !== undefined && header.trim() === "") throw new Error(`${label}: header is empty`)
  const allowGlobalKey = options.allowGlobalKey === true
  const ipKey = (req: Request, platform?: Platform): string | null =>
    defaultKey(req, platform, trustedProxies, header, allowGlobalKey)
  if (options.key !== undefined) return { key: options.key, nativeKey: undefined, ipKey }
  return {
    key: ipKey,
    nativeKey: (req, platform) => nativeKey(req, platform, trustedProxies, header, allowGlobalKey),
    ipKey,
  }
}

/**
 * The limiter both public factories build: `bucketFor` picks the one bucket a request is charged to,
 * from its pathname when `pathAware`, or none to leave it uncharged. The Node twins exist only when
 * every bucket can key the allocation-light native request and nothing needs a real `Request`
 * (`skip`, a custom `key`).
 */
function limiter(
  name: string,
  store: RateLimitStore,
  buckets: readonly Bucket[],
  bucketFor: (pathname: string) => Bucket | undefined,
  pathAware: boolean,
  skip: RateLimitOptions["skip"],
): RateLimiter {
  const quota = new WeakMap<Request, QuotaInfo>()
  // State for the Node twins, keyed by the NodeRequestContext identity (the same object is passed
  // to the request and response twins - the core identity contract that replaces `Request` keying).
  const nativeQuota = new WeakMap<object, QuotaInfo>()
  const hitMemory = memoryHits.get(store)

  const finalizeCharge = (
    bucket: Bucket,
    result: RateLimitResult,
  ): { info: QuotaInfo; reject: Response | undefined } => {
    const resetSeconds = Math.max(0, Math.ceil((result.resetAt - Date.now()) / 1000))
    const info: QuotaInfo = {
      limit: bucket.max,
      remaining: result.limited ? 0 : Math.max(0, bucket.max - result.count),
      resetSeconds,
    }
    if (result.limited || result.count > bucket.max) {
      return {
        info,
        reject: new Response(JSON.stringify({ ok: false, error: "rate_limited" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": String(resetSeconds) },
        }),
      }
    }
    return { info, reject: undefined }
  }

  const charge = (
    bucket: Bucket,
    key: string | null,
  ):
    | { info: QuotaInfo; reject: Response | undefined }
    | Response
    | Promise<{ info: QuotaInfo; reject: Response | undefined } | Response> => {
    if (typeof key !== "string" || key.trim() === "") {
      return Response.json({ ok: false, error: "rate_limit_key_unavailable" }, { status: 500 })
    }
    const counterKey = bucket.scope + key
    // Keep custom stores and overrides on the public Promise contract, including foreign Promises.
    if (hitMemory !== undefined && store.hit === memoryStoreHit) {
      return finalizeCharge(bucket, hitMemory(counterKey, bucket.windowMs))
    }
    return chargeAsync(bucket, counterKey)
  }

  const chargeAsync = async (bucket: Bucket, counterKey: string) =>
    finalizeCharge(bucket, await store.hit(counterKey, bucket.windowMs))

  const applyWebOutcome = (
    req: Request,
    outcome: { info: QuotaInfo; reject: Response | undefined } | Response,
  ): Response | undefined => {
    if (outcome instanceof Response) return outcome
    quota.set(req, outcome.info)
    return outcome.reject
  }

  const applyNodeOutcome = (
    req: NodeRequestContext,
    outcome: { info: QuotaInfo; reject: Response | undefined } | Response,
  ): Response | undefined => {
    if (outcome instanceof Response) return outcome
    nativeQuota.set(req, outcome.info)
    return outcome.reject
  }

  const native = skip === undefined && buckets.every((bucket) => bucket.nativeKey !== undefined)
  const middleware: RateLimiter = {
    name,
    onRequest(req, platform) {
      if (skip?.(req, platform) === true) return undefined
      const bucket = bucketFor(pathAware ? pathnameOf(req.url) : "")
      if (bucket === undefined) return undefined
      const key = keyFor(bucket, req, platform)
      if (key instanceof Promise) {
        return key
          .then((resolved) => charge(bucket, resolved))
          .then((outcome) => applyWebOutcome(req, outcome))
      }
      const outcome = charge(bucket, key)
      return outcome instanceof Promise
        ? outcome.then((resolved) => applyWebOutcome(req, resolved))
        : applyWebOutcome(req, outcome)
    },
    async keyOf(req, platform) {
      if (skip?.(req, platform) === true) return undefined
      const bucket = bucketFor(pathAware ? pathnameOf(req.url) : "")
      if (bucket === undefined) return undefined
      const key = await keyFor(bucket, req, platform)
      return typeof key === "string" && key.trim() !== "" ? bucket.scope + key : undefined
    },
    onResponse(res, req) {
      const info = quota.get(req)
      if (info === undefined) return res
      quota.delete(req)
      return withHeaders(
        res,
        (headers) => {
          headers.set("RateLimit-Limit", String(info.limit))
          headers.set("RateLimit-Remaining", String(info.remaining))
          headers.set("RateLimit-Reset", String(info.resetSeconds))
        },
        req,
      )
    },
    ...(native
      ? {
          onNodeRequest: (req: NodeRequestContext, platform?: Platform) => {
            const bucket = bucketFor(pathAware ? pathnameOf(req.url) : "")
            if (bucket === undefined) return undefined
            const outcome = charge(bucket, bucket.nativeKey?.(req, platform) ?? null)
            return outcome instanceof Promise
              ? outcome.then((resolved) => applyNodeOutcome(req, resolved))
              : applyNodeOutcome(req, outcome)
          },
          onNodeResponse: (res: NodeResponseContext, req: NodeRequestContext) => {
            const info = nativeQuota.get(req)
            if (info === undefined) return
            nativeQuota.delete(req)
            // Lowercase on purpose: the Web path's `Headers` lowercases names on the wire, so this
            // is byte-identical output.
            setNodeHeader(res, "ratelimit-limit", String(info.limit))
            setNodeHeader(res, "ratelimit-remaining", String(info.remaining))
            setNodeHeader(res, "ratelimit-reset", String(info.resetSeconds))
          },
        }
      : {}),
  }
  return middleware
}

/**
 * The pathname the router matches: an absolute URL's path or a raw request target, without query
 * or fragment. A dot segment is resolved the way the server resolves it before routing.
 */
function pathnameOf(url: string): string {
  let start = 0
  if (!url.startsWith("/")) {
    const authority = url.indexOf("//")
    const slash = url.indexOf("/", authority === -1 ? 0 : authority + 2)
    if (slash === -1) return "/"
    start = slash
  }
  let end = url.length
  const query = url.indexOf("?", start)
  if (query !== -1) end = query
  const hash = url.indexOf("#", start)
  if (hash !== -1 && hash < end) end = hash
  const path = url.slice(start, end)
  // Concatenated, not resolved against a base: a target starting `//` would read as an authority.
  return DOT_SEGMENT.test(path) ? new URL(`http://n${path}`).pathname : path
}

const DOT_SEGMENT = /\/(?:\.|%2e)/i

/**
 * Rate limiting as a {@link Middleware}. Runs in `onRequest` (before routing, so it
 * also covers 404s); over the limit → `429` + `Retry-After`. Every response carries
 * `RateLimit-Limit/Remaining/Reset` (added in `onResponse`, keyed off the request).
 */
export function rateLimit(options: RateLimitOptions): RateLimiter {
  assertWindow(options.max, options.windowMs, "rateLimit")
  if (options.skip !== undefined && typeof options.skip !== "function") {
    throw new TypeError("rateLimit: skip must be a function")
  }
  const bucket: Bucket = {
    max: options.max,
    windowMs: options.windowMs,
    scope: "",
    ...defaultKeys(options, "rateLimit"),
  }
  const middleware = limiter(
    guardName("rate-limit"),
    options.store,
    [bucket],
    () => bucket,
    false,
    options.skip,
  )
  return withRouteAssurance(middleware, {
    id: NIFRA_ASSURANCE.RATE_LIMITED,
    source: "rate-limit",
    scope: "global",
  })
}

const STATIC_PREFIX = /^(?:\/[A-Za-z0-9\-._~%!$&'()+,;=@]+)+$/
// The prefix alphabet plus `/`, so a default name (the first prefix) always passes. No `:`, which
// separates the name from the key in `tier:<name>:<key>`.
const TIER_NAME = /^[A-Za-z0-9\-._~%!$&'()+,;=@/]+$/

function assertTierPrefix(prefix: unknown): asserts prefix is string {
  const bad = (why: string): never => {
    throw new Error(`rateLimitTiers: tier prefix ${JSON.stringify(prefix)} ${why}`)
  }
  if (typeof prefix !== "string" || !STATIC_PREFIX.test(prefix)) {
    return bad('must be a static path such as "/api/public", with no trailing slash')
  }
  for (const segment of prefix.split("/").slice(1)) {
    if (segment === "." || segment === "..") bad("must not contain a dot segment")
    if (segment.startsWith(":") || segment.startsWith("*"))
      bad("must be static: no params or wildcards")
  }
}

/**
 * Rate limiting in tiers under one app-wide floor, as a single {@link Middleware}. Every request is
 * charged to at most one bucket: the tier owning the longest prefix that is the request's path or an
 * ancestor of it, across every tier's prefixes, else the `floor`, else none when there is no floor.
 * Tiers never stack, so a tier may sit above the floor (`600/min` for `/api/public` under a
 * `120/min` floor). It runs in `onRequest`, before routing, so a 404, a 405 or a body that fails
 * validation is charged too. Prefixes and names are validated here; each tier counts in its own
 * keys, so tiers can share one store.
 */
export function rateLimitTiers(options: RateLimitTiersOptions): RateLimiter {
  const label = "rateLimitTiers"
  if (
    options.floor !== undefined &&
    (options.floor === null || typeof options.floor !== "object")
  ) {
    throw new TypeError(`${label}: floor must be { max, windowMs }`)
  }
  if (!Array.isArray(options.tiers)) throw new TypeError(`${label}: tiers must be an array`)
  if (options.skip !== undefined && typeof options.skip !== "function") {
    throw new TypeError(`${label}: skip must be a function`)
  }
  if (options.floor !== undefined) {
    assertWindow(options.floor.max, options.floor.windowMs, `${label} floor`)
  }
  const keys = defaultKeys(options, label)
  const floor: Bucket | undefined =
    options.floor === undefined
      ? undefined
      : { max: options.floor.max, windowMs: options.floor.windowMs, scope: "floor:", ...keys }
  const seen = new Set<string>()
  const names = new Set<string>()
  const tiers: Bucket[] = []
  const claims: { readonly prefix: string; readonly tier: Bucket }[] = []
  for (const tier of options.tiers) {
    const listed: readonly unknown[] = typeof tier.prefix === "string" ? [tier.prefix] : tier.prefix
    if (!Array.isArray(listed) || listed.length === 0) {
      throw new TypeError(`${label}: tier prefix must be a static path or a non-empty list of them`)
    }
    const prefixes: string[] = []
    for (const prefix of listed) {
      assertTierPrefix(prefix)
      if (seen.has(prefix)) {
        throw new Error(`${label}: duplicate tier prefix ${JSON.stringify(prefix)}`)
      }
      seen.add(prefix)
      prefixes.push(prefix)
    }
    const name = tier.name ?? prefixes[0]
    if (typeof name !== "string" || !TIER_NAME.test(name)) {
      throw new Error(
        `${label}: tier name ${JSON.stringify(name)} must be letters, digits, "/" or -._~%!$&'()+,;=@`,
      )
    }
    if (names.has(name)) throw new Error(`${label}: duplicate tier name ${JSON.stringify(name)}`)
    names.add(name)
    assertWindow(tier.max, tier.windowMs, `${label} tier ${name}`)
    if (tier.key !== undefined && typeof tier.key !== "function") {
      throw new TypeError(`${label}: tier ${name} key must be a function`)
    }
    const bucket: Bucket = {
      max: tier.max,
      windowMs: tier.windowMs,
      scope: `tier:${name}:`,
      key: tier.key ?? keys.key,
      nativeKey: tier.key === undefined ? keys.nativeKey : undefined,
      ipKey: keys.ipKey,
    }
    tiers.push(bucket)
    for (const prefix of prefixes) claims.push({ prefix, tier: bucket })
  }
  if (floor === undefined && tiers.length === 0) {
    throw new Error(`${label}: needs a floor or at least one tier`)
  }
  // Longest first, so the first prefix that holds the path is the most specific one.
  claims.sort((a, b) => b.prefix.length - a.prefix.length)
  const bucketFor = (pathname: string): Bucket | undefined => {
    for (const { prefix, tier } of claims) {
      if (
        pathname.startsWith(prefix) &&
        (pathname.length === prefix.length || pathname.charCodeAt(prefix.length) === 47)
      ) {
        return tier
      }
    }
    return floor
  }
  const middleware = limiter(
    guardName("rate-limit-tiers"),
    options.store,
    floor === undefined ? tiers : [floor, ...tiers],
    bucketFor,
    true,
    options.skip,
  )
  const evidence: { id: string; source: string; scope: "global"; paths?: string[] } = {
    id: NIFRA_ASSURANCE.RATE_LIMITED,
    source: "rate-limit-tiers",
    scope: "global",
  }
  // With no floor a path no tier claims is never charged, so the evidence must not cover it.
  if (floor === undefined) evidence.paths = claims.map((claim) => `${claim.prefix}/**`)
  return withRouteAssurance(middleware, evidence)
}
