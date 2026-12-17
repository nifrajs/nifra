import type { EffectLedgerOptions, RequestLedger } from "../ledger.ts"

/** Registration-resolved effect-ledger wiring for one capability-declaring route. */
export interface ResolvedEffectLedger {
  readonly sink: EffectLedgerOptions["sink"]
  readonly maxEntries: number
  readonly chain: boolean
  /** The registered route pattern - what the sealed ledger names (never the concrete URL). */
  readonly method: string
  readonly path: string
  /** The route's declared capability tokens, surfaced on the sealed ledger. */
  readonly declared: readonly string[]
}

/** The injected effect-ledger implementation the kernel calls through when the plugin is installed. */
export interface EffectLedgerRuntime {
  /** Resolve a capability-declaring route into its ledger wiring, or `undefined` when it declares none. */
  resolve(
    capabilities: readonly string[],
    method: string,
    path: string,
  ): ResolvedEffectLedger | undefined
  /** Create the per-request ledger for a ledgered route. */
  create(resolved: ResolvedEffectLedger): RequestLedger
  /** Attach a ledger to the request context so `useCapability` can append to it. */
  attach(context: object, ledger: RequestLedger): void
  /** Seal the ledger and deliver it to the sink (empty ledgers are not delivered). */
  settle<T>(
    ledger: RequestLedger,
    resolved: ResolvedEffectLedger,
    value: T,
    onSinkError: (fields: { method: string; path: string; name: string }) => void,
  ): Promise<T>
}
