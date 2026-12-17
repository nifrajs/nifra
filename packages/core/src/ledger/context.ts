import type { LedgerSink, RequestLedger } from "./types.ts"

const EFFECT_LEDGER = Symbol("nifra.effect.ledger")

/** Framework wiring: attach a per-request ledger to a handler context. Not for application code. */
export function attachEffectLedger(context: object, ledger: RequestLedger): void {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The private symbol is owned solely by ledger installation.
  ;(context as typeof context & { [EFFECT_LEDGER]?: unknown })[EFFECT_LEDGER] = ledger
}

/** The request's effect ledger, when the server enabled one for this route. Read-only access. */
export function effectLedgerOf(context: object): RequestLedger | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only attachEffectLedger writes this optional symbol.
  return (context as { readonly [EFFECT_LEDGER]?: RequestLedger })[EFFECT_LEDGER]
}

/** Server-level effect ledger configuration (see `server({ effectLedger })`). */
export interface EffectLedgerOptions {
  /** Receives each request's sealed ledger (only when it recorded entries). */
  readonly sink: LedgerSink
  /** Per-request entry bound. Default {@link DEFAULT_MAX_ENTRIES}. */
  readonly maxEntries?: number
  /** Compute the tamper-evident hash chain at seal. Default false. */
  readonly chain?: boolean
}
