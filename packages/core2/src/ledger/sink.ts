import type { LedgerSink, SealedEffectLedger } from "./types.ts"

/** Bound the number of sealed ledgers retained in memory. */
export interface MemoryLedgerSinkOptions {
  /** Retain at most this many sealed ledgers (oldest evicted first). Default 1000. */
  readonly maxLedgers?: number
}

/** A local sink with a readable history of sealed requests. */
export interface MemoryLedgerSink {
  readonly sink: LedgerSink
  /** Sealed ledgers received so far, oldest first. */
  readonly ledgers: readonly SealedEffectLedger[]
  clear(): void
}

/** Bounded in-memory sink for tests and local development. Token-only, like every sink. */
export function createMemoryLedgerSink(options: MemoryLedgerSinkOptions = {}): MemoryLedgerSink {
  const maxLedgers = options.maxLedgers ?? 1_000
  if (!Number.isSafeInteger(maxLedgers) || maxLedgers < 1) {
    throw new TypeError("effect ledger: maxLedgers must be a positive safe integer")
  }
  const ledgers: SealedEffectLedger[] = []
  return {
    sink: (ledger) => {
      ledgers.push(ledger)
      if (ledgers.length > maxLedgers) ledgers.shift()
    },
    get ledgers(): readonly SealedEffectLedger[] {
      return Object.freeze([...ledgers])
    },
    clear: () => {
      ledgers.length = 0
    },
  }
}
