import { validateStandard } from "@nifrajs/kit/standard"
import {
  DEFAULT_IDEMPOTENCY_PENDING_TTL_MS,
  validIdempotencyKey,
  validIdempotencyNamespace,
} from "../idempotency.ts"
import { createRequestLedger } from "../ledger.ts"
import { checkApproval, hasCapability, isAbortError, reservationInput } from "./admission.ts"
import type {
  ToolCallOptions,
  ToolCallResult,
  ToolContract,
  ToolError,
  ToolEvidence,
  ToolEvidenceOutcome,
  ToolEvidenceStage,
} from "./types.ts"

const MAX_EVIDENCE = 64
const DEFAULT_NAMESPACE = "tool"
/** Check admission and validate both sides of a tool execution. */
export async function executeTool<Input, Output>(
  tool: ToolContract<Input, Output>,
  input: unknown,
  options: ToolCallOptions = {},
): Promise<ToolCallResult<Output>> {
  const signal = options.signal ?? new AbortController().signal
  const dryRun = options.dryRun === true
  const ledger =
    options.ledger ??
    createRequestLedger({
      method: "TOOL",
      path: `/${tool.name}`,
      declared: [tool.capability],
      chain: true,
      ...(options.clock === undefined ? undefined : { clock: options.clock }),
    })
  const evidence: ToolEvidence[] = []
  const effectId = options.effectId ?? crypto.randomUUID()
  let reservation:
    | { readonly namespace: string; readonly key: string; readonly value: string }
    | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined
  const record = (stage: ToolEvidenceStage, outcome: ToolEvidenceOutcome, code?: string): void => {
    if (evidence.length >= MAX_EVIDENCE) return
    evidence.push({
      seq: evidence.length,
      stage,
      outcome,
      ...(code === undefined ? undefined : { code }),
    })
  }
  const appendIntent = (): void => {
    ledger.append({
      capability: tool.capability,
      effectId,
      phase: "intent",
      target: `tool:${tool.name}`,
      ...(tool.cost === undefined ? undefined : { cost: tool.cost }),
    })
  }
  // A failed abandon leaves the key reserved until its lease lapses, as a failed renewal does; the
  // call's own outcome still stands.
  const abandon = async (): Promise<void> => {
    if (reservation === undefined) return
    try {
      await options.idempotency?.abandon(reservationInput(reservation))
    } catch {}
  }
  // Once the executor has started, the reservation is never released, even when it throws: a retry
  // would repeat a side effect that may have committed. A store that throws on completion counts as
  // one that refused it.
  let executed = false
  const complete = async (): Promise<boolean> => {
    if (reservation === undefined) return true
    try {
      return (await options.idempotency?.complete(reservationInput(reservation))) === true
    } catch {
      return false
    }
  }
  type ToolCallOutcome =
    | { readonly ok: true; readonly dryRun: boolean; readonly output?: Output }
    | { readonly ok: false; readonly dryRun: boolean; readonly error: ToolError }
  const finish = async (result: ToolCallOutcome): Promise<ToolCallResult<Output>> => {
    try {
      if (result.ok) {
        ledger.append({
          capability: tool.capability,
          effectId,
          phase: "committed",
          target: `tool:${tool.name}`,
          ...(tool.cost === undefined ? undefined : { cost: tool.cost }),
        })
      } else {
        ledger.append({
          capability: tool.capability,
          effectId,
          phase: "failed",
          target: `tool:${tool.name}`,
          ...(tool.cost === undefined ? undefined : { cost: tool.cost }),
          error: { code: result.error.code },
        })
      }
      const sealed = await ledger.seal()
      return { ...result, evidence: Object.freeze([...evidence]), ledger: sealed }
    } catch {
      const fallback: ToolCallResult<Output> = {
        ok: false,
        dryRun,
        error: { code: "ledger_failed", stage: "execution" },
        evidence: Object.freeze([
          ...evidence,
          { seq: evidence.length, stage: "execution", outcome: "failed", code: "ledger_failed" },
        ]),
        ledger: await createRequestLedger({
          method: "TOOL",
          path: `/${tool.name}`,
          declared: [tool.capability],
          ...(options.clock === undefined ? undefined : { clock: options.clock }),
        }).seal(),
      }
      return fallback
    }
  }

  try {
    appendIntent()
    const validatedInput = await validateStandard(tool.input, input)
    if (!validatedInput.ok) {
      record("input", "denied", "input_invalid")
      return finish({
        ok: false,
        dryRun,
        error: { code: "input_invalid", stage: "input", issues: validatedInput.issues },
      })
    }
    record("input", "passed")

    if (signal.aborted) {
      record("capability", "denied", "cancelled")
      return finish({ ok: false, dryRun, error: { code: "cancelled", stage: "capability" } })
    }
    if (!hasCapability(options.capabilities, tool.capability)) {
      record("capability", "denied", "capability_denied")
      return finish({
        ok: false,
        dryRun,
        error: { code: "capability_denied", stage: "capability" },
      })
    }
    record("capability", "passed")

    if (tool.policy !== undefined) {
      if (
        !tool.policy.capabilityCeiling.includes(tool.capability) ||
        options.executionPolicy === undefined ||
        !(await options.executionPolicy.canSatisfy(tool.policy))
      ) {
        record("policy", "denied", "execution_policy_unsatisfied")
        return finish({
          ok: false,
          dryRun,
          error: { code: "execution_policy_unsatisfied", stage: "policy" },
        })
      }
      record("policy", "passed")
    }

    const approvalError = checkApproval(tool.approval, options.approval)
    if (approvalError !== undefined) {
      record("approval", "denied", approvalError)
      return finish({ ok: false, dryRun, error: { code: approvalError, stage: "approval" } })
    }
    record("approval", tool.approval.kind === "none" ? "skipped" : "passed")

    if (tool.idempotency !== undefined) {
      const namespace = options.namespace ?? DEFAULT_NAMESPACE
      if (!validIdempotencyNamespace(namespace)) {
        record("idempotency", "denied", "idempotency_store_missing")
        return finish({
          ok: false,
          dryRun,
          error: { code: "idempotency_store_missing", stage: "idempotency" },
        })
      }
      if (options.idempotency === undefined) {
        record("idempotency", "denied", "idempotency_store_missing")
        return finish({
          ok: false,
          dryRun,
          error: { code: "idempotency_store_missing", stage: "idempotency" },
        })
      }
      if (tool.idempotency.scope === "durable" && options.idempotency.durability !== "durable") {
        record("idempotency", "denied", "idempotency_durability")
        return finish({
          ok: false,
          dryRun,
          error: { code: "idempotency_durability", stage: "idempotency" },
        })
      }
      const key = await tool.idempotency.key(validatedInput.value)
      if (!validIdempotencyKey(key)) {
        record("idempotency", "denied", "idempotency_store_missing")
        return finish({
          ok: false,
          dryRun,
          error: { code: "idempotency_store_missing", stage: "idempotency" },
        })
      }
      const store = options.idempotency
      const pendingTtlMs =
        store.renew === undefined
          ? undefined
          : (tool.idempotency.pendingTtlMs ?? DEFAULT_IDEMPOTENCY_PENDING_TTL_MS)
      const began = await store.begin({ namespace, key, pendingTtlMs })
      if (began.state !== "new") {
        const code =
          began.state === "duplicate"
            ? "idempotency_duplicate"
            : began.state === "in-flight"
              ? "idempotency_in_flight"
              : "idempotency_capacity"
        record("idempotency", "denied", code)
        return finish({ ok: false, dryRun, error: { code, stage: "idempotency" } })
      }
      reservation = { namespace, key, value: began.reservation }
      if (pendingTtlMs !== undefined) {
        const renewal = { ...reservationInput(reservation), ttlMs: pendingTtlMs }
        // Renew the lease while the call runs: only a process that died stops renewing, so its key
        // frees after the lease rather than the store's TTL.
        heartbeat = setInterval(() => {
          // A failed renewal only lets the lease lapse, which completion then reports.
          Promise.resolve()
            .then(() => store.renew?.(renewal))
            .catch(() => undefined)
        }, pendingTtlMs / 3)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a Node or Bun timer has unref(); on other runtimes the optional call does nothing.
        ;(heartbeat as { unref?: () => void }).unref?.()
      }
    }
    record("idempotency", tool.idempotency === undefined ? "skipped" : "passed")

    if (options.budget !== undefined && !options.budget.consume(tool.cost)) {
      await abandon()
      record("budget", "denied", "budget_exceeded")
      return finish({ ok: false, dryRun, error: { code: "budget_exceeded", stage: "budget" } })
    }
    record("budget", tool.cost === undefined ? "skipped" : "passed")

    if (signal.aborted) {
      await abandon()
      record("execution", "denied", "cancelled")
      return finish({ ok: false, dryRun, error: { code: "cancelled", stage: "execution" } })
    }
    if (dryRun) {
      await abandon()
      record("execution", "dry-run")
      return finish({ ok: true, dryRun })
    }
    executed = true
    const output = await tool.execute(validatedInput.value, {
      effectId,
      signal,
      ...(options.deadline === undefined ? undefined : { deadline: options.deadline }),
      dryRun,
      ...(tool.policy === undefined ? undefined : { policy: tool.policy }),
    })
    record("execution", "committed")
    const validatedOutput = await validateStandard(tool.output, output)
    if (!validatedOutput.ok) {
      // The executor has already run. Keep the reservation completed even when its return shape is
      // invalid, so a caller cannot retry and duplicate a side effect that may have committed.
      if (!(await complete())) {
        record("idempotency", "failed", "idempotency_capacity")
        return finish({
          ok: false,
          dryRun,
          error: { code: "idempotency_capacity", stage: "idempotency" },
        })
      }
      record("output", "failed", "output_invalid")
      return finish({
        ok: false,
        dryRun,
        error: { code: "output_invalid", stage: "output", issues: validatedOutput.issues },
      })
    }
    record("output", "passed")
    if (!(await complete())) {
      record("idempotency", "failed", "idempotency_capacity")
      return finish({
        ok: false,
        dryRun,
        error: { code: "idempotency_capacity", stage: "idempotency" },
      })
    }
    return finish({ ok: true, dryRun, output: validatedOutput.value })
  } catch (error) {
    // A completion the store refuses still leaves the key pending until its lease lapses.
    if (executed) await complete()
    else await abandon()
    const code = signal.aborted || isAbortError(error) ? "cancelled" : "execution_failed"
    record("execution", "failed", code)
    return finish({ ok: false, dryRun, error: { code, stage: "execution" } })
  } finally {
    clearInterval(heartbeat)
  }
}
