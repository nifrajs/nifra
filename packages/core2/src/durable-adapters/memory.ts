import type { ReconciliationScanOptions, ReconciliationScanPage } from "../durable-execution.ts"
import { safeEqual } from "../internal/safe-equal.ts"
import type { ReconciliationLease } from "../reconciliation-worker.ts"
import { clone, type DurableRecordBackend, type DurableRecordKind } from "./backend.ts"

interface MemoryRecord {
  readonly version: number
  readonly state?: string
  readonly updatedAt?: number
}

interface MemoryLease {
  owner?: string
  token?: string
  expiresAt?: number
  cursor?: string
}

/** Deterministic reference backend for tests and adapter conformance; not for production. */
export class MemoryDurableRecordBackend implements DurableRecordBackend {
  private readonly records = new Map<string, MemoryRecord>()
  private readonly leases = new Map<string, MemoryLease>()
  private key(kind: DurableRecordKind, id: string): string {
    return `${kind}:${id}`
  }
  async create(
    kind: DurableRecordKind,
    id: string,
    record: {
      readonly version: number
      readonly state?: string
      readonly updatedAt?: number
    },
  ): Promise<boolean> {
    const key = this.key(kind, id)
    if (this.records.has(key)) return false
    this.records.set(key, clone(record))
    return true
  }
  async get<T extends { readonly version: number }>(
    kind: DurableRecordKind,
    id: string,
  ): Promise<T | undefined> {
    const value = this.records.get(this.key(kind, id))
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The lookup key includes the record kind selected by the typed adapter.
    return value === undefined ? undefined : clone(value as T)
  }
  async compareAndSet(
    kind: DurableRecordKind,
    id: string,
    expectedVersion: number,
    record: {
      readonly version: number
      readonly state?: string
      readonly updatedAt?: number
    },
  ): Promise<boolean> {
    const key = this.key(kind, id)
    const current = this.records.get(key)
    if (current?.version !== expectedVersion || record.version !== expectedVersion + 1) return false
    this.records.set(key, clone(record))
    return true
  }
  async scan<T extends { readonly state: string; readonly updatedAt: number }>(
    kind: DurableRecordKind,
    input: ReconciliationScanOptions<string>,
  ): Promise<ReconciliationScanPage<T>> {
    const prefix = `${kind}:`
    const records = [...this.records.entries()]
      .filter(([key, value]) => {
        if (!key.startsWith(prefix) || !input.states.includes(value.state ?? "")) return false
        return input.updatedBefore === undefined || (value.updatedAt ?? 0) <= input.updatedBefore
      })
      // Code-unit order, the order the cursor comparison below uses (and SQLite's BINARY collation).
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .filter(([key]) => input.cursor === undefined || key > prefix + input.cursor)
    const page = records.slice(0, input.limit)
    return Object.freeze({
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The scan filters records by the kind selected by the typed adapter.
      records: Object.freeze(page.map(([, value]) => clone(value as MemoryRecord & T))),
      ...(records.length > input.limit
        ? { cursor: (page.at(-1)?.[0] ?? "").slice(prefix.length) }
        : undefined),
    })
  }
  async acquireLease(
    input: Parameters<DurableRecordBackend["acquireLease"]>[0],
  ): Promise<ReconciliationLease | undefined> {
    const current = this.leases.get(input.name)
    if (current?.owner !== undefined && (current.expiresAt ?? 0) > input.now) return undefined
    const expiresAt = input.now + input.leaseMs
    const token = crypto.randomUUID()
    const next = {
      owner: input.owner,
      token,
      expiresAt,
      ...(current?.cursor === undefined ? undefined : { cursor: current.cursor }),
    }
    this.leases.set(input.name, next)
    return Object.freeze({ name: input.name, ...next })
  }
  async renewLease(input: Parameters<DurableRecordBackend["renewLease"]>[0]): Promise<boolean> {
    const current = this.leases.get(input.name)
    if (
      current?.owner !== input.owner ||
      !safeEqual(current.token, input.token) ||
      (current.expiresAt ?? 0) <= input.now
    )
      return false
    current.expiresAt = input.now + input.leaseMs
    return true
  }
  async checkpointLease(
    input: Parameters<DurableRecordBackend["checkpointLease"]>[0],
  ): Promise<boolean> {
    const current = this.leases.get(input.name)
    if (current?.owner !== input.owner || !safeEqual(current.token, input.token)) return false
    if (input.cursor === undefined) delete current.cursor
    else current.cursor = input.cursor
    return true
  }
  async releaseLease(input: Parameters<DurableRecordBackend["releaseLease"]>[0]): Promise<boolean> {
    const current = this.leases.get(input.name)
    if (current?.owner !== input.owner || !safeEqual(current.token, input.token)) return false
    delete current.owner
    delete current.token
    delete current.expiresAt
    return true
  }
}
