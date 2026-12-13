import {
  type DurableEffectStore,
  type EffectReconciliationFinding,
  reconcileEffectsPage,
  reconcileSagasPage,
  type SagaReconciliationFinding,
  type SagaStore,
} from "../durable-execution.ts"
import {
  type ReconciliationLeaseStore,
  type ReconciliationWorkerEvent,
  type ReconciliationWorkerResult,
  runReconciliationWorker,
} from "./worker.ts"

interface SpecializedWorkerOptions<Finding> {
  readonly name: string
  readonly owner: string
  readonly leases: ReconciliationLeaseStore
  readonly staleBefore: number
  readonly leaseMs?: number
  readonly batchSize?: number
  readonly maxPages?: number
  readonly concurrency?: number
  readonly signal?: AbortSignal
  readonly now?: () => number
  readonly filter?: (finding: Finding) => boolean
  readonly handle: (finding: Finding, signal: AbortSignal) => void | PromiseLike<void>
  readonly observe?: (event: ReconciliationWorkerEvent) => void
}

/** Run a leased scan of durable effects. */
export function runEffectReconciliationWorker(
  store: DurableEffectStore,
  options: SpecializedWorkerOptions<EffectReconciliationFinding>,
): Promise<ReconciliationWorkerResult> {
  return runReconciliationWorker({
    ...options,
    scan: ({ cursor, limit }) =>
      reconcileEffectsPage(store, {
        staleBefore: options.staleBefore,
        ...(cursor === undefined ? undefined : { cursor }),
        limit,
      }),
  })
}

/** Run a leased scan of durable sagas. */
export function runSagaReconciliationWorker(
  store: SagaStore,
  options: SpecializedWorkerOptions<SagaReconciliationFinding>,
): Promise<ReconciliationWorkerResult> {
  return runReconciliationWorker({
    ...options,
    scan: ({ cursor, limit }) =>
      reconcileSagasPage(store, {
        staleBefore: options.staleBefore,
        ...(cursor === undefined ? undefined : { cursor }),
        limit,
      }),
  })
}
