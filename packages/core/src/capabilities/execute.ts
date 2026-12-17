import { effectTraceParentOf } from "../effect-lifecycle.ts"
import { createEffectScope } from "../effect-scope.ts"
import { effectScopeForContext } from "../internal/effect-execution.ts"
import { effectLedgerOf, normalizeEffectMetadata } from "../ledger.ts"
import {
  type CapabilityExecutionOptions,
  type CapabilityExecutor,
  CapabilityJournalTransitionError,
} from "./execution.ts"
import { guardFor } from "./guard.ts"
import { admissionErrorCode, runCapabilityInterceptors, signalFor } from "./interceptors.ts"
import { capabilityJournalOf } from "./journal.ts"

/** Execute one owned effect behind a fail-closed capability boundary. */
export async function executeCapability<T>(
  context: object,
  capability: string,
  options: CapabilityExecutionOptions,
  executor: CapabilityExecutor<T>,
): Promise<T> {
  if (typeof executor !== "function") {
    throw new TypeError("capability assurance: executeCapability executor must be a function")
  }
  const guard = guardFor(context, capability)
  const ledger = effectLedgerOf(context)
  // An explicitly passed journal wins, so every existing call site behaves exactly as it did. The
  // context journal is what the `durableCommand()` adapter installs, so that declaring the adapter
  // once journals every effect on the request rather than each call site remembering to thread it -
  // and so the `nifra.durable-command` evidence it declares is backed by something.
  const journal = options.journal ?? capabilityJournalOf(context)
  const effectId = crypto.randomUUID()
  const metadata = normalizeEffectMetadata(options)
  const trace = effectTraceParentOf(context)
  const identity = options.approval
  const requestEvidence = effectScopeForContext(context)
  const scope = createEffectScope({}, requestEvidence)
  const result = await scope.run(
    {
      effectId,
      capability,
      ...metadata,
      signal: signalFor(context),
      observers: guard.observers,
      ...(trace === undefined ? undefined : { trace }),
      errorCode: (error, began) => (began ? "execution_failed" : admissionErrorCode(error)),
      async admit(execution) {
        if (identity !== undefined) {
          await identity.gate.authorize({
            effectId: execution.effectId,
            capability,
            ...(metadata.target === undefined ? undefined : { target: metadata.target }),
            ...(metadata.digest === undefined ? undefined : { digest: metadata.digest }),
            identity: { tenantId: identity.tenantId, principalId: identity.principalId },
            ...(identity.resumeToken === undefined
              ? undefined
              : { resumeToken: identity.resumeToken }),
            signal: execution.signal,
          })
        }
        guard.onUse?.({ capability, method: guard.method, path: guard.path })
        if (guard.interceptors.length > 0) {
          await runCapabilityInterceptors(
            guard.interceptors,
            Object.freeze({
              capability,
              method: guard.method,
              path: guard.path,
              effectId: execution.effectId,
              ...metadata,
            }),
            execution.signal,
          )
        }
      },
      transitions: {
        async intent(execution) {
          ledger?.append({ capability, effectId: execution.effectId, ...metadata, phase: "intent" })
          await journal?.intent({
            effectId: execution.effectId,
            capability,
            ...(metadata.target === undefined ? undefined : { target: metadata.target }),
            ...(metadata.digest === undefined ? undefined : { digest: metadata.digest }),
            ...(identity === undefined
              ? undefined
              : { identity: { tenantId: identity.tenantId, principalId: identity.principalId } }),
          })
        },
        async executing(execution) {
          await journal?.executing(execution.effectId)
        },
        async committed(execution) {
          try {
            await journal?.committed(execution.effectId)
          } catch {
            throw new CapabilityJournalTransitionError(capability, execution.effectId, "committed")
          }
        },
        async failed(execution, failure) {
          try {
            await journal?.failed(execution.effectId, {
              began: failure.began,
              errorCode: failure.errorCode,
            })
          } finally {
            try {
              ledger?.append({
                capability,
                effectId: execution.effectId,
                ...metadata,
                phase: "failed",
                error: { code: failure.errorCode },
              })
            } catch {
              // Preserve the original effect failure when terminal evidence overflows.
            }
          }
        },
      },
    },
    (execution) =>
      executor(Object.freeze({ effectId: execution.effectId, signal: execution.signal })),
  )
  // Durable commit and success telemetry are already final. A ledger overflow here must not rewrite
  // the effect to failed/unknown or erase the request scope's proven committed evidence.
  ledger?.append({ capability, effectId, ...metadata, phase: "committed" })
  return result
}
