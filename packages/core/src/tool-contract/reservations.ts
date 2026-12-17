import { validIdempotencyKey, validIdempotencyNamespace } from "../idempotency.ts"

/** Identify a reservation and its optional pending lease. */
export interface ToolIdempotencyBeginInput {
  readonly namespace: string
  readonly key: string
  /** Lease on a `new` reservation, passed only to a store with `renew()`: it lapses unless renewed. */
  readonly pendingTtlMs?: number | undefined
}

/** Report whether the caller acquired a reservation. */
export type ToolIdempotencyBeginResult =
  | { readonly state: "new"; readonly reservation: string }
  | { readonly state: "duplicate" }
  | { readonly state: "in-flight" }
  | { readonly state: "capacity" }

/** Reserve tool calls without storing arguments or results. */
export interface ToolIdempotencyStore {
  readonly durability?: "memory" | "durable"
  begin(
    input: ToolIdempotencyBeginInput,
  ): ToolIdempotencyBeginResult | PromiseLike<ToolIdempotencyBeginResult>
  complete(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
  }): boolean | PromiseLike<boolean>
  abandon(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
  }): boolean | PromiseLike<boolean>
  /**
   * Extend the pending reservation owned by `reservation` to `ttlMs` from now. Returns false when it
   * is gone, lapsed, or completed. With it, a key whose process died frees after the lease.
   */
  renew?(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
    readonly ttlMs: number
  }): boolean | PromiseLike<boolean>
}

interface ToolIdempotencyEntry {
  readonly reservation: string
  expiresAt: number
  completed: boolean
}

/** Bound retention and capacity for in-memory reservations. */
export interface MemoryToolIdempotencyStoreOptions {
  readonly maxEntries?: number
  readonly ttlMs?: number
  readonly now?: () => number
}

/** Track pending and completed reservations within one process. */
export class MemoryToolIdempotencyStore implements ToolIdempotencyStore {
  readonly durability = "memory" as const
  private readonly entries = new Map<string, ToolIdempotencyEntry>()
  private readonly maxEntries: number
  private readonly ttlMs: number
  private readonly now: () => number

  constructor(options: MemoryToolIdempotencyStoreOptions = {}) {
    this.maxEntries = options.maxEntries ?? 10_000
    this.ttlMs = options.ttlMs ?? 86_400_000
    this.now = options.now ?? Date.now
    if (!Number.isSafeInteger(this.maxEntries) || this.maxEntries < 1) {
      throw new RangeError("tool idempotency: maxEntries must be a positive safe integer")
    }
    if (!Number.isSafeInteger(this.ttlMs) || this.ttlMs < 1) {
      throw new RangeError("tool idempotency: ttlMs must be a positive safe integer")
    }
  }

  begin(input: ToolIdempotencyBeginInput): ToolIdempotencyBeginResult {
    validateIdempotencyInput(input)
    const key = `${input.namespace.length}:${input.namespace}${input.key}`
    const existing = this.entries.get(key)
    const now = this.now()
    if (existing !== undefined && existing.expiresAt > now) {
      return { state: existing.completed ? "duplicate" : "in-flight" }
    }
    if (existing !== undefined) this.entries.delete(key)
    this.sweep()
    if (this.entries.size >= this.maxEntries) return { state: "capacity" }
    this.entries.set(key, {
      reservation: crypto.randomUUID(),
      expiresAt: now + (input.pendingTtlMs ?? this.ttlMs),
      completed: false,
    })
    return { state: "new", reservation: this.entries.get(key)!.reservation }
  }

  complete(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
  }): boolean {
    validateIdempotencyInput(input)
    const entry = this.entries.get(`${input.namespace.length}:${input.namespace}${input.key}`)
    if (
      entry === undefined ||
      entry.reservation !== input.reservation ||
      entry.expiresAt <= this.now()
    )
      return false
    entry.completed = true
    entry.expiresAt = this.now() + this.ttlMs
    return true
  }

  renew(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
    readonly ttlMs: number
  }): boolean {
    validateIdempotencyInput(input)
    const entry = this.entries.get(`${input.namespace.length}:${input.namespace}${input.key}`)
    if (
      entry?.reservation !== input.reservation ||
      entry.completed ||
      entry.expiresAt <= this.now()
    )
      return false
    entry.expiresAt = this.now() + input.ttlMs
    return true
  }

  abandon(input: {
    readonly namespace: string
    readonly key: string
    readonly reservation: string
  }): boolean {
    validateIdempotencyInput(input)
    const key = `${input.namespace.length}:${input.namespace}${input.key}`
    const entry = this.entries.get(key)
    if (entry === undefined || entry.reservation !== input.reservation || entry.completed)
      return false
    this.entries.delete(key)
    return true
  }

  sweep(): void {
    const now = this.now()
    for (const [key, entry] of this.entries) if (entry.expiresAt <= now) this.entries.delete(key)
  }
}

function validateIdempotencyInput(input: {
  readonly namespace: string
  readonly key: string
}): void {
  if (!validIdempotencyNamespace(input.namespace) || !validIdempotencyKey(input.key))
    throw new TypeError("tool idempotency: namespace/key is invalid")
}
