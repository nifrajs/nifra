import { PRE_HYDRATION_GUARD } from "./internal/runtime-contract.ts"
import { createNonceResolver, type NonceResolver } from "./nonce.ts"
import type { RenderAdapter } from "./render-seam.ts"

/** What {@link CreateCspPolicyOptions.header} receives for one document. */
export interface CspHeaderContext {
  /**
   * The `script-src` sources this document needs, space-separated: a `'sha256-…'` hash for each
   * constant inline script nifra writes, plus `'nonce-…'` when the document carries a script that is
   * specific to this request. External scripts (the client entry, route chunks, islands) are not
   * listed: allow their origin, usually `'self'`.
   */
  readonly sources: string
  /** The nonce, when this document carries one. Such a document is `private, no-store`. */
  readonly nonce?: string
}

export interface CreateCspPolicyOptions {
  /**
   * Build the complete Content-Security-Policy value for one document, or `undefined` to send none:
   *
   * ```ts
   * header: ({ sources }) => `default-src 'self'; script-src 'self' ${sources}; object-src 'none'`
   * ```
   */
  readonly header: (context: CspHeaderContext) => string | undefined
  /** Generate the nonce for a document that needs one. Default: 122 random bits, CSP base64-safe. */
  readonly generate?: () => string
}

const CSP_POLICY: unique symbol = Symbol.for("nifra.web.cspPolicy")

/** How a `createWebApp` app's documents meet a CSP: `"nonce"` (every document carries one, so none is
 * cacheable) or `"hash"` (a {@link CspPolicy}). Read by wrappers that cache documents. */
export const DOCUMENT_POLICY: unique symbol = Symbol.for("nifra.web.documentPolicy")

/** The hash sources for one adapter, and the hydration head they were computed from. */
interface AdapterSources {
  readonly head: string
  readonly sources: string
}

interface CspPolicyState {
  readonly header: (context: CspHeaderContext) => string | undefined
  readonly generate: () => string
  readonly adapters: WeakMap<RenderAdapter, AdapterSources | Promise<AdapterSources>>
  /** The hash source of each app-declared constant script body seen so far, keyed by body. */
  readonly scripts: Map<string, string>
  /** Every document carries the nonce its request resolved (`createWebApp({ nonce, cspHeader })`). */
  readonly perRequest: boolean
}

/**
 * A hash-based Content-Security-Policy for nifra documents - see {@link createCspPolicy}. Opaque: pass
 * it to `createWebApp({ csp })` or `renderPage({ csp })`.
 */
export interface CspPolicy {
  readonly [CSP_POLICY]: CspPolicyState
}

/**
 * Create a hash-based Content-Security-Policy for nifra documents, so a page can carry a strict CSP
 * and still be cached.
 *
 * A per-request nonce makes every document unique: nifra marks a nonce-bearing document
 * `private, no-store`, so no shared cache (ISR, a CDN) may store it. Under this policy a document
 * gets a nonce only when it carries a script specific to this request: a page that `defer()`s streams
 * one per settled value, and `unsafeInlineScript` names the nonce. Every other document is nonce-free.
 * Its inline scripts are the constant ones nifra writes, listed by hash, so the CSP header is the
 * same on every request and the page stays cacheable. Page data rides in an inert JSON script, which
 * a CSP does not govern.
 *
 * ```ts
 * const csp = createCspPolicy({
 *   header: ({ sources }) => `default-src 'self'; script-src 'self' ${sources}; object-src 'none'`,
 * })
 * const app = createWebApp({ adapter, manifest, clientEntry, csp })
 * ```
 */
export function createCspPolicy(options: CreateCspPolicyOptions): CspPolicy {
  if (typeof options?.header !== "function") {
    throw new TypeError("[nifra/web] createCspPolicy requires a header function")
  }
  return {
    [CSP_POLICY]: {
      header: options.header,
      // A UUID's hyphens are outside the CSP base64-value grammar; the remaining 122 random bits are
      // plenty for a per-response nonce, on every fetch runtime.
      generate: options.generate ?? (() => crypto.randomUUID().replaceAll("-", "")),
      adapters: new WeakMap(),
      scripts: new Map(),
      perRequest: false,
    },
  }
}

/** The policy behind `createWebApp({ nonce, cspHeader })`: a document carries its request's nonce, and
 * the header lists it beside the hash sources, so a nonce-free document is still covered. */
export function nonceCspPolicy(
  header: (context: CspHeaderContext) => string | undefined,
): CspPolicy {
  return {
    [CSP_POLICY]: {
      header,
      generate: () => crypto.randomUUID().replaceAll("-", ""),
      adapters: new WeakMap(),
      scripts: new Map(),
      perRequest: true,
    },
  }
}

/** True for a value made by {@link createCspPolicy}. */
export const isCspPolicy = (value: unknown): value is CspPolicy =>
  typeof value === "object" && value !== null && CSP_POLICY in value

// A closing tag ends at any space, slash or `>` after its name, as a browser reads it.
const INLINE_SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script(?=[\s/>])[^>]*>/gi

/** The bodies of the executable inline scripts in a fragment of markup (no `src`, no inert type). */
const inlineScriptBodies = (html: string): string[] => {
  const bodies: string[] = []
  for (const match of html.matchAll(INLINE_SCRIPT)) {
    const attrs = match[1] ?? ""
    if (/\bsrc\s*=/i.test(attrs) || /\btype\s*=\s*["']?application\/(ld\+)?json/i.test(attrs))
      continue
    bodies.push(match[2] ?? "")
  }
  return bodies
}

const ENCODER = new TextEncoder()

/** A CSP hash source for one inline script body: `'sha256-<base64 of the UTF-8 bytes>'`. Shared with
 * the PPR runtime; `index.ts` does not re-export it. */
export async function hashSource(body: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", ENCODER.encode(body)))
  let binary = ""
  for (const byte of digest) binary += String.fromCharCode(byte)
  return `'sha256-${btoa(binary)}'`
}

/**
 * The `'sha256-…'` sources for the constant inline scripts nifra writes into a document rendered
 * with `adapter`: the pre-hydration form guard and the adapter's hydration head. For a CSP set outside
 * the app (a proxy, a CDN rule); {@link createCspPolicy} computes the same list itself.
 */
export async function nifraScriptHashes(adapter: RenderAdapter): Promise<readonly string[]> {
  const bodies = [PRE_HYDRATION_GUARD, ...inlineScriptBodies(adapter.hydrationHead())]
  return Promise.all([...new Set(bodies)].map(hashSource))
}

/**
 * Compute (once per adapter) the policy's hash sources. Returns `undefined` once they are ready, so
 * the renderer stays synchronous after the first document.
 */
export function prepareCspPolicy(
  policy: CspPolicy,
  adapter: RenderAdapter,
): Promise<void> | undefined {
  const state = policy[CSP_POLICY]
  const known = state.adapters.get(adapter)
  if (known !== undefined) return known instanceof Promise ? known.then(() => undefined) : undefined
  const head = adapter.hydrationHead()
  const pending = nifraScriptHashes(adapter).then((hashes) => {
    const sources = { head, sources: hashes.join(" ") }
    state.adapters.set(adapter, sources)
    return sources
  })
  state.adapters.set(adapter, pending)
  // A failed digest must not pin a rejected promise: the next document retries.
  pending.catch(() => state.adapters.delete(adapter))
  return pending.then(() => undefined)
}

// A constant script is fixed by definition. A `meta` function that builds the body per request would
// add a hash to every response header and a key to the map for the life of the process, so it is
// refused once the policy holds more distinct bodies than any app writes by hand.
const MAX_CONSTANT_SCRIPTS = 32

/**
 * Hash the constant inline scripts a document's head declares, so the header can list them. Returns
 * `undefined` when every body is already hashed (the steady state), like {@link prepareCspPolicy}.
 */
export function prepareCspScripts(
  policy: CspPolicy,
  bodies: readonly string[],
): Promise<void> | undefined {
  if (bodies.length === 0) return undefined
  const known = policy[CSP_POLICY].scripts
  const fresh = [...new Set(bodies)].filter((body) => !known.has(body))
  if (fresh.length === 0) return undefined
  if (known.size + fresh.length > MAX_CONSTANT_SCRIPTS) {
    throw new TypeError(
      `[nifra/web] more than ${MAX_CONSTANT_SCRIPTS} distinct head.constantScript bodies: a constant script must be the same string on every request`,
    )
  }
  return Promise.all(fresh.map((body) => hashSource(body))).then((hashes) => {
    // Another render may have added bodies while these were hashing, so the cap is checked again
    // where they are committed (synchronously: nothing can interleave from here).
    const adding = fresh.filter((body) => !known.has(body))
    if (known.size + adding.length > MAX_CONSTANT_SCRIPTS) {
      throw new TypeError(
        `[nifra/web] more than ${MAX_CONSTANT_SCRIPTS} distinct head.constantScript bodies: a constant script must be the same string on every request`,
      )
    }
    fresh.forEach((body, i) => {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: hashes and fresh come from the same map call, so every index is in range
      known.set(body, hashes[i] as string)
    })
  })
}

/** The hash sources of already-hashed constant script bodies, one per distinct body. */
const constantScriptSources = (policy: CspPolicy, bodies: readonly string[]): string[] => {
  const known = policy[CSP_POLICY].scripts
  return [...new Set(bodies)].map((body) => {
    const hash = known.get(body)
    if (hash === undefined) {
      throw new Error("[nifra/web] CSP policy used before prepareCspScripts resolved")
    }
    return hash
  })
}

const preparedSources = (policy: CspPolicy, adapter: RenderAdapter): AdapterSources => {
  const known = policy[CSP_POLICY].adapters.get(adapter)
  if (known === undefined || known instanceof Promise) {
    throw new Error("[nifra/web] CSP policy used before prepareCspPolicy resolved")
  }
  return known
}

/**
 * The policy value for a partially prerendered document: the adapter's hash sources plus `extra`
 * (the PPR runtime and invoker hashes), with no nonce. Prepare the policy for `adapter` first.
 */
export function cspHeaderWithSources(
  policy: CspPolicy,
  adapter: RenderAdapter,
  extra: string,
  constantScripts: readonly string[] = [],
): string | undefined {
  const { sources } = preparedSources(policy, adapter)
  const all = [extra, ...constantScriptSources(policy, constantScripts)].filter((s) => s !== "")
  return policy[CSP_POLICY].header({ sources: [sources, ...all].filter((s) => s !== "").join(" ") })
}

/**
 * The nonce one document carries under `policy`: `undefined` unless the document needs one -
 * `needsNonce` (a deferred value or a head tag naming the nonce), or an adapter whose hydration head
 * no longer matches the one the policy hashed. A needed nonce reuses the caller's, else is generated.
 * A per-request policy keeps the caller's nonce whenever there is one.
 */
export function cspDocumentNonce(
  policy: CspPolicy,
  adapter: RenderAdapter,
  hydrate: boolean,
  needsNonce: boolean,
  requested: string | undefined,
): string | undefined {
  if (requested !== undefined && policy[CSP_POLICY].perRequest) return requested
  const varies = hydrate && adapter.hydrationHead() !== preparedSources(policy, adapter).head
  if (!needsNonce && !varies) return undefined
  return requested ?? policy[CSP_POLICY].generate()
}

/** A nonce for a render that may write a script of its own; the document carries it only if used. */
export const cspCandidateNonce = (policy: CspPolicy, requested: string | undefined): string =>
  requested ?? policy[CSP_POLICY].generate()

// CSP's base64-value grammar: any other character would end the source and write more policy.
const NONCE_VALUE = /^[A-Za-z0-9+/_-]+={0,2}$/

/** The Content-Security-Policy value for one document, or `undefined` when the policy sends none. */
export function cspHeaderValue(
  policy: CspPolicy,
  adapter: RenderAdapter,
  nonce: string | undefined,
  constantScripts: readonly string[] = [],
): string | undefined {
  const state = policy[CSP_POLICY]
  const adapterSources = preparedSources(policy, adapter).sources
  // The common document declares none: skip the join so its header costs what it did before.
  const sources =
    constantScripts.length === 0
      ? adapterSources
      : [adapterSources, ...constantScriptSources(policy, constantScripts)]
          .filter((s) => s !== "")
          .join(" ")
  if (nonce === undefined) return state.header({ sources })
  if (!NONCE_VALUE.test(nonce))
    throw new TypeError(
      "[nifra/web] a CSP nonce must be base64 or base64url characters (A-Z a-z 0-9 + / - _, then up to two =)",
    )
  return state.header({ sources: `${sources} 'nonce-${nonce}'`, nonce })
}

/** The per-request nonce source for a page executor under `policy`: generated eagerly so `meta` can
 * name it in `unsafeInlineScript`, and dropped by the renderer from documents that do not need it. */
export const cspNonceResolver = (policy: CspPolicy): NonceResolver =>
  createNonceResolver({ generate: () => policy[CSP_POLICY].generate() })
