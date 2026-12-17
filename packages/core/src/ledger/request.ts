import { validCapabilityId } from "../internal/capability-runtime.ts"
import type { Draft } from "../internal/draft.ts"
import { sha256Hex } from "../internal/hex.ts"
import {
  DEFAULT_MAX_ENTRIES,
  ERROR_CODE,
  printableToken,
  TARGET_MAX_LENGTH,
  validateCost,
  validDigest,
} from "./metadata.ts"
import {
  type CreateRequestLedgerOptions,
  EFFECT_PHASES,
  type EffectEntry,
  type EffectEntryInput,
  EffectLedgerOverflowError,
  EffectLedgerSealedError,
  type RequestLedger,
  type SealedEffectLedger,
} from "./types.ts"

const defaultClock = (): number => performance.now()

class BoundedRequestLedger implements RequestLedger {
  private readonly items: EffectEntry[] = []
  private readonly method: string
  private readonly path: string
  private readonly declared: readonly string[]
  private readonly maxEntries: number
  private readonly chain: boolean
  private readonly clock: () => number
  private sealResult: Promise<SealedEffectLedger> | undefined

  constructor(options: CreateRequestLedgerOptions) {
    if (!printableToken(options.method, 16) || !options.path.startsWith("/")) {
      throw new TypeError("effect ledger: method/path must be a route pattern")
    }
    const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1) {
      throw new TypeError("effect ledger: maxEntries must be a positive safe integer")
    }
    const declared = options.declared ?? []
    for (const id of declared) {
      if (!validCapabilityId(id)) {
        throw new TypeError(`effect ledger: invalid declared capability ${JSON.stringify(id)}`)
      }
    }
    this.method = options.method.toUpperCase()
    this.path = options.path
    this.declared = Object.freeze([...declared])
    this.maxEntries = maxEntries
    this.chain = options.chain ?? false
    this.clock = options.clock ?? defaultClock
  }

  get size(): number {
    return this.items.length
  }

  get sealed(): boolean {
    return this.sealResult !== undefined
  }

  append(input: EffectEntryInput): EffectEntry {
    if (this.sealResult !== undefined) throw new EffectLedgerSealedError()
    if (this.items.length >= this.maxEntries) throw new EffectLedgerOverflowError(this.maxEntries)
    if (typeof input.capability !== "string" || !validCapabilityId(input.capability)) {
      throw new TypeError(`effect ledger: invalid capability ${JSON.stringify(input.capability)}`)
    }
    const phase = input.phase ?? "intent"
    if (!EFFECT_PHASES.has(phase)) {
      throw new TypeError(`effect ledger: invalid phase ${JSON.stringify(phase)}`)
    }
    if (input.effectId !== undefined && !printableToken(input.effectId, 64)) {
      throw new TypeError("effect ledger: invalid effectId")
    }
    if (input.target !== undefined && !printableToken(input.target, TARGET_MAX_LENGTH)) {
      throw new TypeError("effect ledger: invalid target")
    }
    if (input.digest !== undefined && !validDigest(input.digest)) {
      throw new TypeError("effect ledger: invalid digest")
    }
    if (
      input.error !== undefined &&
      (typeof input.error?.code !== "string" || !ERROR_CODE.test(input.error.code))
    ) {
      throw new TypeError("effect ledger: error code must be a bounded lowercase token")
    }
    // Only the known token fields are copied - a stray `payload`-like property never survives append.
    const at = this.clock()
    if (!Number.isFinite(at) || at < 0) {
      throw new TypeError("effect ledger: clock must return a finite non-negative number")
    }
    const seq = this.items.length
    const entry: Draft<EffectEntry> =
      input.effectId === undefined
        ? { seq, at, capability: input.capability, phase }
        : { seq, at, effectId: input.effectId, capability: input.capability, phase }
    if (input.target !== undefined) entry.target = input.target
    if (input.cost !== undefined) entry.cost = validateCost(input.cost)
    if (input.digest !== undefined) entry.digest = input.digest
    if (input.error !== undefined) entry.error = Object.freeze({ code: input.error.code })
    this.items.push(Object.freeze(entry))
    return entry
  }

  entries(): readonly EffectEntry[] {
    return Object.freeze([...this.items])
  }

  seal(): Promise<SealedEffectLedger> {
    this.sealResult ??= this.sealOnce()
    return this.sealResult
  }

  private async sealOnce(): Promise<SealedEffectLedger> {
    const entries = Object.freeze([...this.items])
    const base = {
      method: this.method,
      path: this.path,
      entries,
      declared: this.declared,
    }
    if (!this.chain) return Object.freeze(base)
    const hashes: string[] = []
    // Seed the chain with the route identity and declared authority. Otherwise an anchored entry
    // chain could be copied onto a different route/declaration without changing its head.
    let previous = await sha256Hex(
      JSON.stringify({ method: this.method, path: this.path, declared: [...this.declared].sort() }),
    )
    for (const entry of entries) {
      previous = await sha256Hex(`${previous}${canonicalEntry(entry)}`)
      hashes.push(previous)
    }
    return Object.freeze({
      ...base,
      chain: Object.freeze({ hashes: Object.freeze(hashes), head: previous }),
    })
  }
}

/** Create a bounded per-request ledger. The server wires one per capability-declaring route. */
export function createRequestLedger(options: CreateRequestLedgerOptions): RequestLedger {
  return new BoundedRequestLedger(options)
}

/** Canonical, key-ordered serialization of one entry - the hash-chain input. */
function canonicalEntry(entry: EffectEntry): string {
  const axes = entry.cost
  const cost =
    axes === undefined
      ? ""
      : `,"cost":{${Object.keys(axes)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${JSON.stringify(axes[key])}`)
          .join(",")}}`
  return (
    `{"seq":${entry.seq},"at":${JSON.stringify(entry.at)}` +
    `${entry.effectId !== undefined ? `,"effectId":${JSON.stringify(entry.effectId)}` : ""}` +
    `,"capability":${JSON.stringify(entry.capability)},"phase":${JSON.stringify(entry.phase)}` +
    `${entry.target !== undefined ? `,"target":${JSON.stringify(entry.target)}` : ""}` +
    cost +
    `${entry.digest !== undefined ? `,"digest":${JSON.stringify(entry.digest)}` : ""}` +
    `${entry.error !== undefined ? `,"error":${JSON.stringify(entry.error.code)}` : ""}}`
  )
}
