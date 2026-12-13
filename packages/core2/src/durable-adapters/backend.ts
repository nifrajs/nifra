import type {
  ApprovalConsumeResult,
  ApprovalRecord,
  ApprovalStore,
  DurableEffectRecord,
  DurableEffectStore,
  ReconciliationScanOptions,
  ReconciliationScanPage,
  SagaRecord,
  SagaStore,
} from "../durable-execution.ts"
import { durableApprovalProtocol } from "../internal/durable-approval-protocol.ts"
import { durableEffectProtocol } from "../internal/durable-effect-protocol.ts"
import { durableSagaProtocol } from "../internal/durable-saga-protocol.ts"
import type { ReconciliationLease, ReconciliationLeaseStore } from "../reconciliation-worker.ts"

/** Partition stored records by execution protocol. */
export type DurableRecordKind = "effect" | "approval" | "saga"

/** Provide versioned persistence for the durable protocols. */
export interface DurableRecordBackend {
  create(
    kind: DurableRecordKind,
    id: string,
    record: {
      readonly version: number
      readonly state?: string
      readonly updatedAt?: number
    },
  ): Promise<boolean>
  get<T extends { readonly version: number }>(
    kind: DurableRecordKind,
    id: string,
  ): Promise<T | undefined>
  compareAndSet(
    kind: DurableRecordKind,
    id: string,
    expectedVersion: number,
    record: {
      readonly version: number
      readonly state?: string
      readonly updatedAt?: number
    },
  ): Promise<boolean>
  scan<T extends { readonly state: string; readonly updatedAt: number }>(
    kind: DurableRecordKind,
    input: ReconciliationScanOptions<string>,
  ): Promise<ReconciliationScanPage<T>>
  acquireLease(input: {
    readonly name: string
    readonly owner: string
    readonly now: number
    readonly leaseMs: number
  }): Promise<ReconciliationLease | undefined>
  renewLease(input: {
    readonly name: string
    readonly owner: string
    readonly token: string
    readonly now: number
    readonly leaseMs: number
  }): Promise<boolean>
  checkpointLease(input: {
    readonly name: string
    readonly owner: string
    readonly token: string
    readonly cursor?: string
  }): Promise<boolean>
  releaseLease(input: {
    readonly name: string
    readonly owner: string
    readonly token: string
  }): Promise<boolean>
}

/** Bundle effect, approval and saga stores for one backend. */
export interface DurableExecutionAdapter {
  readonly effects: DurableEffectStore
  readonly approvals: ApprovalStore
  readonly sagas: SagaStore
  readonly leases: ReconciliationLeaseStore
}

/** Return an isolated copy of a persisted value. */
export function clone<T>(value: T): T {
  return structuredClone(value)
}

/** Adapt a record backend to the durable execution protocols. */
export function createDurableExecutionAdapter(
  backend: DurableRecordBackend,
): DurableExecutionAdapter {
  const effects: DurableEffectStore = {
    durability: "durable",
    create: (record) => backend.create("effect", record.effectId, clone(record)),
    get: (effectId) => backend.get<DurableEffectRecord>("effect", effectId),
    async transition(input) {
      const current = await backend.get<DurableEffectRecord>("effect", input.effectId)
      const next = durableEffectProtocol.transition(current, input)
      if (next === undefined) return false
      return await backend.compareAndSet("effect", input.effectId, input.version, next)
    },
    scan: (input) => backend.scan<DurableEffectRecord>("effect", input),
  }

  const approvals: ApprovalStore = {
    durability: "durable",
    create: (record) => backend.create("approval", record.approvalId, clone(record)),
    get: (approvalId) => backend.get<ApprovalRecord>("approval", approvalId),
    async decide(input) {
      const current = await backend.get<ApprovalRecord>("approval", input.approvalId)
      const next = durableApprovalProtocol.decide(current, input)
      if (current === undefined || next === undefined) return false
      return await backend.compareAndSet("approval", input.approvalId, current.version, next)
    },
    async consume(input): Promise<ApprovalConsumeResult> {
      const current = await backend.get<ApprovalRecord>("approval", input.approvalId)
      const transition = durableApprovalProtocol.consume(current, input)
      if (
        current === undefined ||
        transition.result.state !== "consumed" ||
        transition.next === undefined
      )
        return transition.result
      const consumed = await backend.compareAndSet(
        "approval",
        input.approvalId,
        current.version,
        transition.next,
      )
      return consumed ? transition.result : { state: "replay" }
    },
  }

  const sagas: SagaStore = {
    durability: "durable",
    create: (record) => backend.create("saga", record.sagaId, clone(record)),
    get: (sagaId) => backend.get<SagaRecord>("saga", sagaId),
    compareAndSet: (input) => {
      const next = durableSagaProtocol.transition(undefined, input)
      return next === undefined
        ? false
        : backend.compareAndSet("saga", input.sagaId, input.version, clone(next))
    },
    scan: (input) => backend.scan<SagaRecord>("saga", input),
  }

  const leases: ReconciliationLeaseStore = {
    durability: "durable",
    acquire: (input) => backend.acquireLease(input),
    renew: (input) => backend.renewLease(input),
    checkpoint: (input) => backend.checkpointLease(input),
    release: (input) => backend.releaseLease(input),
  }
  return Object.freeze({ effects, approvals, sagas, leases })
}
