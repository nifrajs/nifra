import type {
  ApprovalStore,
  DurableEffectStore,
  ReconciliationScanOptions,
  ReconciliationScanPage,
  SagaStore,
} from "../durable-execution.ts"
import { safeEqual } from "../internal/safe-equal.ts"
import type { ReconciliationLease, ReconciliationLeaseStore } from "../reconciliation-worker.ts"
import {
  clone,
  createDurableExecutionAdapter,
  type DurableExecutionAdapter,
  type DurableRecordBackend,
  type DurableRecordKind,
} from "./backend.ts"

// -------------------------------------------------------------------------------------------------
// Cloudflare Durable Object storage

/** Expose the operations used inside a storage transaction. */
export interface DurableObjectStorageTransaction {
  get<T = unknown>(key: string): Promise<T | undefined>
  put<T = unknown>(key: string, value: T): Promise<void>
  list<T = unknown>(options?: {
    readonly prefix?: string
    readonly startAfter?: string
    readonly limit?: number
  }): Promise<Map<string, T>>
}

/** Supply transactional storage for durable objects. */
export interface DurableObjectStorage extends DurableObjectStorageTransaction {
  transaction<T>(closure: (transaction: DurableObjectStorageTransaction) => Promise<T>): Promise<T>
}

interface DurableObjectLeaseValue {
  owner?: string
  token?: string
  expiresAt: number
  cursor?: string
}

/** Store versioned records in a durable object. */
export class DurableObjectRecordBackend implements DurableRecordBackend {
  constructor(private readonly storage: DurableObjectStorage) {}
  private recordKey(kind: DurableRecordKind, id: string): string {
    return `record:${kind}:${encodeURIComponent(id)}`
  }
  private leaseKey(name: string): string {
    return `lease:${encodeURIComponent(name)}`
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
    return await this.storage.transaction(async (txn) => {
      const key = this.recordKey(kind, id)
      if ((await txn.get(key)) !== undefined) return false
      await txn.put(key, clone(record))
      return true
    })
  }
  async get<T extends { readonly version: number }>(
    kind: DurableRecordKind,
    id: string,
  ): Promise<T | undefined> {
    const value = await this.storage.get<T>(this.recordKey(kind, id))
    return value === undefined ? undefined : clone(value)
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
    if (record.version !== expectedVersion + 1) return false
    return await this.storage.transaction(async (txn) => {
      const key = this.recordKey(kind, id)
      const current = await txn.get<{ readonly version: number }>(key)
      if (current?.version !== expectedVersion) return false
      await txn.put(key, clone(record))
      return true
    })
  }
  async scan<T extends { readonly state: string; readonly updatedAt: number }>(
    kind: DurableRecordKind,
    input: ReconciliationScanOptions<string>,
  ): Promise<ReconciliationScanPage<T>> {
    const prefix = `record:${kind}:`
    const listed = await this.storage.list<T>({
      prefix,
      ...(input.cursor === undefined
        ? undefined
        : { startAfter: prefix + encodeURIComponent(input.cursor) }),
      limit: input.limit + 1,
    })
    const selected: Array<{ id: string; record: T }> = []
    let lastVisited: string | undefined
    for (const [key, record] of listed) {
      lastVisited = decodeURIComponent(key.slice(prefix.length))
      if (
        input.states.includes(record.state) &&
        (input.updatedBefore === undefined || record.updatedAt <= input.updatedBefore)
      ) {
        selected.push({ id: lastVisited, record })
      }
      if (selected.length > input.limit) break
    }
    const page = selected.slice(0, input.limit)
    // A full page resumes after its own last record: the matching record that overflowed it was
    // visited but not returned, so the cursor must not pass it. Otherwise every listed key was
    // returned or filtered out, and the next page starts after the last one visited.
    const cursor =
      selected.length > input.limit
        ? page.at(-1)?.id
        : listed.size > input.limit
          ? lastVisited
          : undefined
    return Object.freeze({
      records: Object.freeze(page.map(({ record }) => clone(record))),
      ...(cursor === undefined ? undefined : { cursor }),
    })
  }
  async acquireLease(
    input: Parameters<DurableRecordBackend["acquireLease"]>[0],
  ): Promise<ReconciliationLease | undefined> {
    return await this.storage.transaction(async (txn) => {
      const key = this.leaseKey(input.name)
      const current = await txn.get<DurableObjectLeaseValue>(key)
      if (current?.owner !== undefined && current.expiresAt > input.now) return undefined
      const token = crypto.randomUUID()
      const next: DurableObjectLeaseValue = {
        owner: input.owner,
        token,
        expiresAt: input.now + input.leaseMs,
        ...(current?.cursor === undefined ? undefined : { cursor: current.cursor }),
      }
      await txn.put(key, next)
      return Object.freeze({
        name: input.name,
        owner: input.owner,
        token,
        expiresAt: next.expiresAt,
        ...(next.cursor === undefined ? undefined : { cursor: next.cursor }),
      })
    })
  }
  async renewLease(input: Parameters<DurableRecordBackend["renewLease"]>[0]): Promise<boolean> {
    return await this.updateHeldLease(input, (current) =>
      current.expiresAt <= input.now
        ? undefined
        : { ...current, expiresAt: input.now + input.leaseMs },
    )
  }
  async checkpointLease(
    input: Parameters<DurableRecordBackend["checkpointLease"]>[0],
  ): Promise<boolean> {
    return await this.updateHeldLease(input, (current) => {
      const next = { ...current }
      if (input.cursor === undefined) delete next.cursor
      else next.cursor = input.cursor
      return next
    })
  }
  async releaseLease(input: Parameters<DurableRecordBackend["releaseLease"]>[0]): Promise<boolean> {
    return await this.updateHeldLease(input, (current) => {
      const next = { ...current, expiresAt: 0 }
      delete next.owner
      delete next.token
      return next
    })
  }
  /** Write `next(current)` over the lease while `input`'s owner and token still hold it. */
  private updateHeldLease(
    input: { readonly name: string; readonly owner: string; readonly token: string },
    next: (current: DurableObjectLeaseValue) => DurableObjectLeaseValue | undefined,
  ): Promise<boolean> {
    return this.storage.transaction(async (txn) => {
      const key = this.leaseKey(input.name)
      const current = await txn.get<DurableObjectLeaseValue>(key)
      if (current?.owner !== input.owner || !safeEqual(current.token, input.token)) return false
      const value = next(current)
      if (value === undefined) return false
      await txn.put(key, value)
      return true
    })
  }
}

/** Expose durable execution stores over object storage. */
export class DurableObjectExecutionAdapter implements DurableExecutionAdapter {
  readonly effects: DurableEffectStore
  readonly approvals: ApprovalStore
  readonly sagas: SagaStore
  readonly leases: ReconciliationLeaseStore
  readonly backend: DurableObjectRecordBackend
  constructor(storage: DurableObjectStorage) {
    this.backend = new DurableObjectRecordBackend(storage)
    const views = createDurableExecutionAdapter(this.backend)
    this.effects = views.effects
    this.approvals = views.approvals
    this.sagas = views.sagas
    this.leases = views.leases
  }
}
