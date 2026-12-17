import { type EffectLifecycleObserver, emitEffectLifecycle } from "../effect-lifecycle.ts"
import { validCapabilityId } from "../internal/capability-runtime.ts"
import {
  MAX_RECONCILIATION_LIMIT,
  memoryScan,
  reconciliationLimit,
} from "../internal/durable-shared.ts"
import type {
  DurableEffectRecord,
  DurableEffectState,
  DurableEffectStore,
  ReconciliationPage,
  ReconciliationScanOptions,
  ReconciliationScanPage,
} from "../internal/durable-types.ts"

/** Identify an effect requiring recovery. */
export interface EffectReconciliationFinding {
  readonly effectId: string
  readonly capability: string
  readonly state: "incomplete" | "ambiguous"
  readonly updatedAt: number
}

async function scanEffectRecords(
  store: DurableEffectStore,
  input: ReconciliationScanOptions<DurableEffectState>,
): Promise<ReconciliationScanPage<DurableEffectRecord>> {
  if (store.scan !== undefined) return await store.scan(input)
  if (store.list === undefined) throw new TypeError("effect store does not support reconciliation")
  return memoryScan(await store.list(), (record) => record.effectId, input)
}

/** Inspect a bounded page of unfinished effects. */
export async function reconcileEffectsPage(
  store: DurableEffectStore,
  options: {
    readonly staleBefore: number
    readonly observer?: EffectLifecycleObserver
    readonly cursor?: string
    readonly limit?: number
  },
): Promise<ReconciliationPage<EffectReconciliationFinding>> {
  const findings: EffectReconciliationFinding[] = []
  const page = await scanEffectRecords(store, {
    states: ["admission", "executing", "unknown"],
    updatedBefore: options.staleBefore,
    ...(options.cursor === undefined ? undefined : { cursor: options.cursor }),
    limit: reconciliationLimit(options.limit),
  })
  for (const record of page.records) {
    if (!validCapabilityId(record.capability) || !/^[!-~]{1,64}$/u.test(record.effectId)) continue
    if (record.updatedAt > options.staleBefore) continue
    const state =
      record.state === "admission"
        ? "incomplete"
        : record.state === "executing" || record.state === "unknown"
          ? "ambiguous"
          : undefined
    if (state === undefined) continue
    findings.push(
      Object.freeze({
        effectId: record.effectId,
        capability: record.capability,
        state,
        updatedAt: record.updatedAt,
      }),
    )
    if (options.observer !== undefined) {
      emitEffectLifecycle([options.observer], {
        effectId: record.effectId,
        capability: record.capability,
        stage: "reconciliation",
        phase: state === "ambiguous" ? "ambiguous" : "failed",
        errorCode: state === "ambiguous" ? "effect_ambiguous" : "effect_incomplete",
      })
    }
  }
  return Object.freeze({
    findings: Object.freeze(findings),
    ...(page.cursor === undefined ? undefined : { cursor: page.cursor }),
  })
}

/** Return findings when all effects fit in one scan. */
export async function reconcileEffects(
  store: DurableEffectStore,
  options: { readonly staleBefore: number; readonly observer?: EffectLifecycleObserver },
): Promise<readonly EffectReconciliationFinding[]> {
  const page = await reconcileEffectsPage(store, {
    ...options,
    limit: MAX_RECONCILIATION_LIMIT,
  })
  if (page.cursor !== undefined) {
    throw new RangeError(
      `effect reconciliation exceeds ${MAX_RECONCILIATION_LIMIT} records; use reconcileEffectsPage()`,
    )
  }
  return page.findings
}
