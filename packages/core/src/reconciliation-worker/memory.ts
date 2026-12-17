import { safeEqual } from "../internal/safe-equal.ts"
import { assertToken, type ReconciliationLease, type ReconciliationLeaseStore } from "./worker.ts"

interface MemoryLeaseRecord {
  owner?: string
  token?: string
  expiresAt?: number
  cursor?: string
}

/** Coordinate leases in one process for tests. */
export class MemoryReconciliationLeaseStore implements ReconciliationLeaseStore {
  readonly durability = "memory" as const
  private readonly records = new Map<string, MemoryLeaseRecord>()

  acquire(
    input: Parameters<ReconciliationLeaseStore["acquire"]>[0],
  ): ReconciliationLease | undefined {
    assertToken(input.name, "reconciliation lease name")
    assertToken(input.owner, "reconciliation lease owner")
    const current = this.records.get(input.name)
    if (
      current?.owner !== undefined &&
      current.expiresAt !== undefined &&
      current.expiresAt > input.now
    ) {
      return undefined
    }
    const token = crypto.randomUUID()
    const expiresAt = input.now + input.leaseMs
    if (!Number.isSafeInteger(expiresAt)) throw new RangeError("reconciliation lease overflow")
    this.records.set(input.name, {
      owner: input.owner,
      token,
      expiresAt,
      ...(current?.cursor === undefined ? undefined : { cursor: current.cursor }),
    })
    return Object.freeze({
      name: input.name,
      owner: input.owner,
      token,
      expiresAt,
      ...(current?.cursor === undefined ? undefined : { cursor: current.cursor }),
    })
  }

  renew(input: Parameters<ReconciliationLeaseStore["renew"]>[0]): boolean {
    const record = this.records.get(input.name)
    if (
      record?.owner !== input.owner ||
      !safeEqual(record.token, input.token) ||
      (record.expiresAt ?? 0) <= input.now
    )
      return false
    const expiresAt = input.now + input.leaseMs
    if (!Number.isSafeInteger(expiresAt)) throw new RangeError("reconciliation lease overflow")
    record.expiresAt = expiresAt
    return true
  }

  checkpoint(input: Parameters<ReconciliationLeaseStore["checkpoint"]>[0]): boolean {
    const record = this.records.get(input.name)
    if (record?.owner !== input.owner || !safeEqual(record.token, input.token)) return false
    if (input.cursor === undefined) delete record.cursor
    else record.cursor = input.cursor
    return true
  }

  release(input: Parameters<ReconciliationLeaseStore["release"]>[0]): boolean {
    const record = this.records.get(input.name)
    if (record?.owner !== input.owner || !safeEqual(record.token, input.token)) return false
    delete record.owner
    delete record.token
    delete record.expiresAt
    return true
  }
}
