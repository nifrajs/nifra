import { durableApprovalProtocol } from "../internal/durable-approval-protocol.ts"
import { cloneValue } from "../internal/durable-shared.ts"
import type {
  ApprovalConsumeResult,
  ApprovalRecord,
  ApprovalStore,
} from "../internal/durable-types.ts"

/** Hold approval decisions in memory for tests. */
export class MemoryApprovalStore implements ApprovalStore {
  readonly durability = "memory" as const
  private readonly records = new Map<string, ApprovalRecord>()

  create(record: ApprovalRecord): boolean {
    if (this.records.has(record.approvalId)) return false
    this.records.set(record.approvalId, Object.freeze(cloneValue(record)))
    return true
  }
  get(approvalId: string): ApprovalRecord | undefined {
    const record = this.records.get(approvalId)
    return record === undefined ? undefined : Object.freeze(cloneValue(record))
  }
  decide(input: Parameters<ApprovalStore["decide"]>[0]): boolean {
    const record = this.records.get(input.approvalId)
    const next = durableApprovalProtocol.decide(record, input)
    if (next === undefined) return false
    this.records.set(input.approvalId, Object.freeze(next))
    return true
  }
  consume(input: Parameters<ApprovalStore["consume"]>[0]): ApprovalConsumeResult {
    const record = this.records.get(input.approvalId)
    const transition = durableApprovalProtocol.consume(record, input)
    if (transition.next !== undefined)
      this.records.set(input.approvalId, Object.freeze(transition.next))
    return transition.result
  }
  list(): readonly ApprovalRecord[] {
    return Object.freeze(
      [...this.records.values()].map((record) => Object.freeze(cloneValue(record))),
    )
  }
}
