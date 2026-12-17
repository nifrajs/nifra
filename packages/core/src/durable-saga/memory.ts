import { durableSagaProtocol } from "../internal/durable-saga-protocol.ts"
import { bucketAdd, bucketMove, cloneValue, indexedScan } from "../internal/durable-shared.ts"
import type {
  ReconciliationScanOptions,
  ReconciliationScanPage,
  SagaRecord,
  SagaState,
  SagaStore,
} from "../internal/durable-types.ts"

/** Keep indexed saga records in memory for tests. */
export class MemorySagaStore implements SagaStore {
  readonly durability = "memory" as const
  private readonly records = new Map<string, SagaRecord>()
  // Secondary index: sagaIds grouped by state, so reconciliation scans only the requested (few,
  // non-terminal) states instead of walking every retained record. See {@link indexedScan}.
  private readonly byState = new Map<SagaState, Set<string>>()
  create(record: SagaRecord): boolean {
    if (this.records.has(record.sagaId)) return false
    this.records.set(record.sagaId, Object.freeze(cloneValue(record)))
    bucketAdd(this.byState, record.state, record.sagaId)
    return true
  }
  get(sagaId: string): SagaRecord | undefined {
    const record = this.records.get(sagaId)
    return record === undefined ? undefined : Object.freeze(cloneValue(record))
  }
  compareAndSet(input: Parameters<SagaStore["compareAndSet"]>[0]): boolean {
    const current = this.records.get(input.sagaId)
    const next = durableSagaProtocol.transition(current, input)
    if (next === undefined) return false
    if (current === undefined) return false
    this.records.set(input.sagaId, Object.freeze(next))
    bucketMove(this.byState, current.state, input.record.state, input.sagaId)
    return true
  }
  list(): readonly SagaRecord[] {
    return Object.freeze(
      [...this.records.values()].map((record) => Object.freeze(cloneValue(record))),
    )
  }

  scan(input: ReconciliationScanOptions<SagaState>): ReconciliationScanPage<SagaRecord> {
    return indexedScan(this.byState, (id) => this.records.get(id), input)
  }
}
