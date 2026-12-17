import { durableEffectProtocol } from "../internal/durable-effect-protocol.ts"
import { bucketAdd, bucketMove, cloneValue, indexedScan } from "../internal/durable-shared.ts"
import type {
  DurableEffectRecord,
  DurableEffectState,
  DurableEffectStore,
  ReconciliationScanOptions,
  ReconciliationScanPage,
} from "../internal/durable-types.ts"

/** Keep indexed effect records in memory for tests. */
export class MemoryDurableEffectStore implements DurableEffectStore {
  readonly durability = "memory" as const
  private readonly records = new Map<string, DurableEffectRecord>()
  // Secondary index: effectIds grouped by state, so reconciliation scans only the requested (few,
  // non-terminal) states instead of walking every retained record. See {@link indexedScan}.
  private readonly byState = new Map<DurableEffectState, Set<string>>()

  create(record: DurableEffectRecord): boolean {
    if (this.records.has(record.effectId)) return false
    this.records.set(record.effectId, Object.freeze(cloneValue(record)))
    bucketAdd(this.byState, record.state, record.effectId)
    return true
  }

  get(effectId: string): DurableEffectRecord | undefined {
    const record = this.records.get(effectId)
    return record === undefined ? undefined : Object.freeze(cloneValue(record))
  }

  transition(input: Parameters<DurableEffectStore["transition"]>[0]): boolean {
    const current = this.records.get(input.effectId)
    const next = durableEffectProtocol.transition(current, input)
    if (next === undefined) return false
    if (current === undefined) return false
    this.records.set(input.effectId, Object.freeze(next))
    bucketMove(this.byState, current.state, input.to, input.effectId)
    return true
  }

  list(): readonly DurableEffectRecord[] {
    return Object.freeze(
      [...this.records.values()].map((record) => Object.freeze(cloneValue(record))),
    )
  }

  scan(
    input: ReconciliationScanOptions<DurableEffectState>,
  ): ReconciliationScanPage<DurableEffectRecord> {
    return indexedScan(this.byState, (id) => this.records.get(id), input)
  }
}
