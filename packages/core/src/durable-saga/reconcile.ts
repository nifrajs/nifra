import {
  MAX_RECONCILIATION_LIMIT,
  memoryScan,
  reconciliationLimit,
} from "../internal/durable-shared.ts"
import type {
  ReconciliationPage,
  ReconciliationScanOptions,
  ReconciliationScanPage,
  SagaRecord,
  SagaState,
  SagaStore,
} from "../internal/durable-types.ts"

/** Identify a saga requiring recovery or manual review. */
export interface SagaReconciliationFinding {
  readonly sagaId: string
  readonly state: SagaState
  readonly step?: string
  readonly effectId?: string
  readonly reason:
    | "stale-running"
    | "ambiguous-execution"
    | "ambiguous-compensation"
    | "manual-review"
}

async function scanSagaRecords(
  store: SagaStore,
  input: ReconciliationScanOptions<SagaState>,
): Promise<ReconciliationScanPage<SagaRecord>> {
  if (store.scan !== undefined) return await store.scan(input)
  if (store.list === undefined) throw new TypeError("saga store does not support reconciliation")
  return memoryScan(await store.list(), (record) => record.sagaId, input)
}

/** Inspect one bounded page for stalled or ambiguous sagas. */
export async function reconcileSagasPage(
  store: SagaStore,
  options: { readonly staleBefore: number; readonly cursor?: string; readonly limit?: number },
): Promise<ReconciliationPage<SagaReconciliationFinding>> {
  const findings: SagaReconciliationFinding[] = []
  const page = await scanSagaRecords(store, {
    states: ["running", "compensating", "manual-review"],
    ...(options.cursor === undefined ? undefined : { cursor: options.cursor }),
    limit: reconciliationLimit(options.limit),
  })
  for (const record of page.records) {
    const ambiguous = record.steps.find(
      (step) =>
        step.state === "executing" || step.state === "ambiguous" || step.state === "compensating",
    )
    if (ambiguous !== undefined) {
      findings.push(
        Object.freeze({
          sagaId: record.sagaId,
          state: record.state,
          step: ambiguous.name,
          effectId:
            ambiguous.state === "compensating"
              ? ambiguous.compensationEffectId
              : ambiguous.effectId,
          reason:
            ambiguous.state === "compensating" ? "ambiguous-compensation" : "ambiguous-execution",
        }),
      )
    } else if (record.state === "manual-review") {
      findings.push(
        Object.freeze({ sagaId: record.sagaId, state: record.state, reason: "manual-review" }),
      )
    } else if (
      (record.state === "running" || record.state === "compensating") &&
      record.updatedAt <= options.staleBefore
    ) {
      findings.push(
        Object.freeze({ sagaId: record.sagaId, state: record.state, reason: "stale-running" }),
      )
    }
  }
  return Object.freeze({
    findings: Object.freeze(findings),
    ...(page.cursor === undefined ? undefined : { cursor: page.cursor }),
  })
}

/** Return all findings when they fit in one scan. */
export async function reconcileSagas(
  store: SagaStore,
  options: { readonly staleBefore: number },
): Promise<readonly SagaReconciliationFinding[]> {
  const page = await reconcileSagasPage(store, {
    ...options,
    limit: MAX_RECONCILIATION_LIMIT,
  })
  if (page.cursor !== undefined) {
    throw new RangeError(
      `saga reconciliation exceeds ${MAX_RECONCILIATION_LIMIT} records; use reconcileSagasPage()`,
    )
  }
  return page.findings
}
