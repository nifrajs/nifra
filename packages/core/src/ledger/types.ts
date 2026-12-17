/** Lifecycle phase of one effect. `intent` precedes execution; the rest describe its outcome. */
export type EffectPhase = "intent" | "committed" | "failed" | "compensated"

/** Phase names accepted by an append operation. */
export const EFFECT_PHASES: ReadonlySet<string> = new Set([
  "intent",
  "committed",
  "failed",
  "compensated",
])

/**
 * Dimensionless resource counters (`{ ms: 12, calls: 1, bytes: 512 }`). Counters carry *how much
 * resource* an effect consumed; mapping counters to money/pricing is deliberately out of scope here.
 */
export type EffectCost = Readonly<Record<string, number>>

/** Token-only caller metadata shared by an effect intent and outcome. */
export interface EffectMetadata {
  /** Adapter/resource token (`repo:orders`, `provider:payments`). A token - never a value or a row. */
  readonly target?: string
  /** Dimensionless counters; see {@link EffectCost}. At most {@link MAX_COST_AXES} axes. */
  readonly cost?: EffectCost
  /** Optional keyed-HMAC digest of the effect payload (see {@link computeEffectDigest}); hex, 64 chars. */
  readonly digest?: string
}

/** Caller-supplied fields for one entry. Everything else (`seq`, `at`) is assigned by the ledger. */
export interface EffectEntryInput extends EffectMetadata {
  /** Opaque execution correlation token shared by one intent and its terminal outcome. */
  readonly effectId?: string
  /** Capability token (`db.write`, `payments.charge`). Must be a valid capability id. */
  readonly capability: string
  /** Default `"intent"`. Record `committed`/`failed`/`compensated` only after the outcome is known. */
  readonly phase?: EffectPhase
  /** Outcome error as a bounded token code - never a message, never a stack. */
  readonly error?: { readonly code: string }
}

/** One recorded effect. Frozen; token-only by construction (no payload field exists). */
export interface EffectEntry {
  /** Monotonic position within the request (0-based). The replay/simulation order. */
  readonly seq: number
  /** Milliseconds from the ledger's (injectable) clock at append time. */
  readonly at: number
  readonly effectId?: string
  readonly capability: string
  readonly phase: EffectPhase
  readonly target?: string
  readonly cost?: EffectCost
  readonly digest?: string
  readonly error?: { readonly code: string }
}

/** Tamper-evidence over the route identity, declarations, and sealed entries. */
export interface EffectChain {
  /** `hashes[i]` = SHA-256(hex) over (`hashes[i-1]` + canonical entry `i`). */
  readonly hashes: readonly string[]
  /** Last entry hash, or the route-header hash for an empty ledger. Anchor/sign this externally. */
  readonly head: string
}

/** The immutable result of sealing a request's ledger. Token-only; safe to hand to any sink. */
export interface SealedEffectLedger {
  readonly method: string
  /** The registered route pattern (`/users/:id`) - never the concrete request URL. */
  readonly path: string
  readonly entries: readonly EffectEntry[]
  /** The route's declared capability tokens - the runtime-enforcement view: recorded ⊆ declared is
   * guaranteed by the beacon, and `declared` minus the recorded ids is the unused declaration set. */
  readonly declared: readonly string[]
  /** Present when the ledger was created with `chain: true`. */
  readonly chain?: EffectChain
}

/**
 * Receives each sealed ledger once per request (only when it has entries). Implementations must not
 * assume a payload: the ledger is token-only. A durable/tenant-scoped sink lives behind this seam.
 */
export type LedgerSink = (ledger: SealedEffectLedger) => void | Promise<void>

/** Thrown by `append` when the per-request entry bound is exceeded. Fails the request closed. */
export class EffectLedgerOverflowError extends Error {
  constructor(public readonly maxEntries: number) {
    super(`effect ledger overflow: more than ${maxEntries} entries in one request`)
    this.name = "EffectLedgerOverflowError"
  }
}

/** Thrown by `append` after `seal()` - e.g. an effect attempted while streaming a response body. */
export class EffectLedgerSealedError extends Error {
  constructor() {
    super("effect ledger is sealed: effects cannot be recorded after the response settles")
    this.name = "EffectLedgerSealedError"
  }
}

/** Per-request ledger. `append` is synchronous (hot-path safe); `seal` is idempotent and async. */
export interface RequestLedger {
  /** Validate, freeze, and record one entry. Throws on invalid input, overflow, or after seal. */
  append(input: EffectEntryInput): EffectEntry
  /** Entries recorded so far (frozen snapshot view). */
  entries(): readonly EffectEntry[]
  readonly size: number
  readonly sealed: boolean
  /** Finalize the ledger (computing the chain when enabled). Idempotent - always the same result. */
  seal(): Promise<SealedEffectLedger>
}

/** Configure the route identity, capacity and optional digest chain. */
export interface CreateRequestLedgerOptions {
  /** HTTP method of the matched route. */
  readonly method: string
  /** The registered route pattern - callers must never pass the concrete request URL. */
  readonly path: string
  /** The route's declared capability tokens, surfaced verbatim on the sealed ledger. Default `[]`. */
  readonly declared?: readonly string[]
  /** Entry bound; exceeding it throws {@link EffectLedgerOverflowError}. Default {@link DEFAULT_MAX_ENTRIES}. */
  readonly maxEntries?: number
  /** Compute the tamper-evident hash chain at seal. Default false. */
  readonly chain?: boolean
  /** Injectable monotonic clock (ms) for deterministic tests. Default `performance.now`. */
  readonly clock?: () => number
}
