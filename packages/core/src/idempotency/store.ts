import type {
  IdempotencyAbandonInput,
  IdempotencyBeginInput,
  IdempotencyBeginResult,
  IdempotencyCompletionInput,
  IdempotencyEntryKey,
  IdempotencyRenewInput,
  IdempotencyStore,
  StoredResponse,
} from "./contract.ts"

interface MemoryEntry {
  readonly namespace: string
  readonly fingerprint: string
  readonly reservation: string
  readonly ttlMs: number
  expiresAt: number
  response: StoredResponse | undefined
}

/** Bounds and clock settings for in-process request reservations. */
export interface MemoryIdempotencyStoreOptions {
  /** Injectable clock (epoch ms) for deterministic TTL tests. Default `Date.now`. */
  readonly now?: () => number
  /** Hard memory bound. At capacity new keys fail closed; completed/pending entries are never evicted early. */
  readonly maxEntries?: number
  /**
   * Bound for one namespace, so a single tenant or principal cannot use up `maxEntries` for the
   * rest: past it, only that namespace's new keys fail closed. Default: no separate bound.
   */
  readonly maxEntriesPerNamespace?: number
}

/** In-process idempotency store. */
export class MemoryIdempotencyStore implements IdempotencyStore {
  readonly durability = "memory" as const
  private readonly entries = new Map<string, MemoryEntry>()
  private readonly perNamespace = new Map<string, number>()
  private readonly now: () => number
  private readonly maxEntries: number
  private readonly maxPerNamespace: number

  constructor(options: MemoryIdempotencyStoreOptions = {}) {
    this.now = options.now ?? Date.now
    this.maxEntries = options.maxEntries ?? 10_000
    if (!Number.isInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new RangeError("idempotency: maxEntries must be a positive integer")
    }
    this.maxPerNamespace = options.maxEntriesPerNamespace ?? this.maxEntries
    if (!Number.isInteger(this.maxPerNamespace) || this.maxPerNamespace < 1) {
      throw new RangeError("idempotency: maxEntriesPerNamespace must be a positive integer")
    }
  }

  begin(input: IdempotencyBeginInput): IdempotencyBeginResult {
    const storageKey = this.storageKey(input)
    const existing = this.entries.get(storageKey)
    if (existing !== undefined && existing.expiresAt > this.now()) {
      if (existing.fingerprint !== input.fingerprint) return { state: "mismatch" }
      if (existing.response !== undefined) return { state: "replay", response: existing.response }
      return { state: "in-flight" }
    }
    if (existing !== undefined) this.drop(storageKey, existing)
    if (this.full(input.namespace)) {
      this.sweep()
      if (this.full(input.namespace)) return { state: "capacity" }
    }
    const reservation = crypto.randomUUID()
    this.perNamespace.set(input.namespace, (this.perNamespace.get(input.namespace) ?? 0) + 1)
    this.entries.set(storageKey, {
      namespace: input.namespace,
      fingerprint: input.fingerprint,
      reservation,
      ttlMs: input.ttlMs,
      expiresAt: this.now() + (input.pendingTtlMs ?? input.ttlMs),
      response: undefined,
    })
    return { state: "new", reservation }
  }

  complete(input: IdempotencyCompletionInput): boolean {
    const key = this.storageKey(input)
    const entry = this.entries.get(key)
    if (entry === undefined || entry.reservation !== input.reservation) return false
    if (entry.expiresAt <= this.now()) {
      this.drop(key, entry)
      return false
    }
    entry.response = input.response
    entry.expiresAt = this.now() + entry.ttlMs
    return true
  }

  abandon(input: IdempotencyAbandonInput): boolean {
    const key = this.storageKey(input)
    const entry = this.entries.get(key)
    if (entry !== undefined && entry.expiresAt <= this.now()) {
      this.drop(key, entry)
      return false
    }
    // Only drop a still-pending reservation; never evict a completed (replayable) response.
    if (
      entry !== undefined &&
      entry.response === undefined &&
      entry.reservation === input.reservation
    ) {
      this.drop(key, entry)
      return true
    }
    return false
  }

  renew(input: IdempotencyRenewInput): boolean {
    const entry = this.entries.get(this.storageKey(input))
    if (
      entry?.reservation !== input.reservation ||
      entry.response !== undefined ||
      entry.expiresAt <= this.now()
    ) {
      return false
    }
    entry.expiresAt = this.now() + input.ttlMs
    return true
  }

  /** Evict expired entries. Callers may run this on an interval; access-time eviction covers the rest. */
  sweep(): void {
    const now = this.now()
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) this.drop(key, entry)
    }
  }

  /** Live entry count (post-sweep semantics are the caller's; this is a raw size for tests/metrics). */
  get size(): number {
    return this.entries.size
  }

  private storageKey(input: IdempotencyEntryKey): string {
    return `${input.namespace.length}:${input.namespace}${input.key}`
  }

  private full(namespace: string): boolean {
    return (
      this.entries.size >= this.maxEntries ||
      (this.perNamespace.get(namespace) ?? 0) >= this.maxPerNamespace
    )
  }

  private drop(key: string, entry: MemoryEntry): void {
    this.entries.delete(key)
    const left = (this.perNamespace.get(entry.namespace) ?? 1) - 1
    if (left > 0) this.perNamespace.set(entry.namespace, left)
    else this.perNamespace.delete(entry.namespace)
  }
}

/** Convenience factory mirroring the other core primitives' `create*` style. */
export function createMemoryIdempotencyStore(
  options?: MemoryIdempotencyStoreOptions,
): MemoryIdempotencyStore {
  return new MemoryIdempotencyStore(options)
}
