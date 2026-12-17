import type { ApprovalRecord, DurableEffectRecord, SagaRecord } from "../durable-execution.ts"
import type { DurableExecutionAdapter } from "./backend.ts"

/** Report the results of the storage adapter contract checks. */
export interface DurableExecutionConformanceResult {
  readonly effects: true
  readonly approvals: true
  readonly sagas: true
  readonly leases: true
}

function requireConformance(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`durable adapter conformance: ${message}`)
}

/** Runtime-independent conformance suite reusable by adapter authors and CI. */
export async function runDurableExecutionAdapterConformance(
  adapter: DurableExecutionAdapter,
): Promise<DurableExecutionConformanceResult> {
  const prefix = crypto.randomUUID()
  const effectId = `${prefix}-effect`
  const effect: DurableEffectRecord = {
    effectId,
    capability: "test.write",
    state: "admission",
    createdAt: 1,
    updatedAt: 1,
    version: 1,
  }
  requireConformance(await adapter.effects.create(effect), "effect create rejected")
  requireConformance(!(await adapter.effects.create(effect)), "duplicate effect create accepted")
  requireConformance(
    await adapter.effects.transition({
      effectId,
      version: 1,
      from: "admission",
      to: "executing",
      updatedAt: 2,
    }),
    "effect CAS rejected",
  )
  requireConformance(
    !(await adapter.effects.transition({
      effectId,
      version: 1,
      from: "admission",
      to: "failed",
      updatedAt: 3,
    })),
    "stale effect CAS accepted",
  )

  const approvalId = `${prefix}-approval`
  const approval: ApprovalRecord = {
    approvalId,
    effectId,
    capability: "test.write",
    tenantId: "tenant",
    principalId: "principal",
    tokenHash: "hash",
    state: "pending",
    createdAt: 1,
    expiresAt: 100,
    updatedAt: 1,
    version: 1,
  }
  requireConformance(await adapter.approvals.create(approval), "approval create rejected")
  requireConformance(
    await adapter.approvals.decide({
      approvalId,
      tenantId: "tenant",
      decision: "approved",
      decidedBy: "operator",
      now: 2,
    }),
    "approval decision rejected",
  )
  const consumed = await adapter.approvals.consume({
    approvalId,
    tenantId: "tenant",
    principalId: "principal",
    capability: "test.write",
    tokenHash: "hash",
    now: 3,
  })
  requireConformance(consumed.state === "consumed", "approval consume rejected")
  const replay = await adapter.approvals.consume({
    approvalId,
    tenantId: "tenant",
    principalId: "principal",
    capability: "test.write",
    tokenHash: "hash",
    now: 4,
  })
  requireConformance(replay.state === "replay", "approval replay not detected")

  const sagaId = `${prefix}-saga`
  const saga: SagaRecord = {
    sagaId,
    definition: "test",
    state: "running",
    input: null,
    steps: [],
    createdAt: 1,
    updatedAt: 1,
    version: 1,
  }
  requireConformance(await adapter.sagas.create(saga), "saga create rejected")
  requireConformance(
    !(await adapter.sagas.compareAndSet({
      sagaId,
      version: 1,
      record: { ...saga, sagaId: `${sagaId}-other`, state: "completed", updatedAt: 2, version: 2 },
    })),
    "saga CAS accepted a record for another saga",
  )
  requireConformance(
    await adapter.sagas.compareAndSet({
      sagaId,
      version: 1,
      record: { ...saga, state: "completed", updatedAt: 2, version: 2 },
    }),
    "saga CAS rejected",
  )

  const lease = await adapter.leases.acquire({
    name: `${prefix}-worker`,
    owner: "a",
    now: 1,
    leaseMs: 100,
  })
  requireConformance(lease !== undefined, "lease acquire rejected")
  requireConformance(
    (await adapter.leases.acquire({
      name: `${prefix}-worker`,
      owner: "b",
      now: 2,
      leaseMs: 100,
    })) === undefined,
    "live lease stolen",
  )
  requireConformance(
    await adapter.leases.checkpoint({
      name: lease.name,
      owner: lease.owner,
      token: lease.token,
      cursor: "next",
    }),
    "lease checkpoint rejected",
  )
  requireConformance(
    await adapter.leases.release({ name: lease.name, owner: lease.owner, token: lease.token }),
    "lease release rejected",
  )
  return { effects: true, approvals: true, sagas: true, leases: true }
}
