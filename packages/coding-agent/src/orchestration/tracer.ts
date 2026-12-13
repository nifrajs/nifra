/**
 * The end-to-end tracer: compile a {@link RunPlan}, run it through the {@link WorkflowRunner}, and
 * project each transition into content-free {@link RunEvidence}. Every emitted record is re-parsed
 * through {@link parseRunEvidence}, so the tracer itself proves the stream carries no payload and
 * stays under the size cap. The terminal digest is a deterministic hash of the evidence stream:
 * identical plan + catalog + inputs yield an identical digest, which is the deterministic-eval anchor.
 */

import type { ArtifactPort, RunEvidence, RunPlan } from "@nifrajs/agent-protocol"
import { parseRunEvidence, parseRunPlan, RUN_PLAN_VERSION } from "@nifrajs/agent-protocol"
import { type WorkflowEvent, WorkflowRunner } from "../workflows.ts"
import { noopArtifactPort } from "./artifact-port.ts"
import type { StepCatalog } from "./catalog.ts"
import { compileRunPlan, digestRunPlan } from "./compile.ts"
import { canonicalJson, sha256HexOf } from "./hash.ts"
import { indexPlan, isGateRejection, nodeRecords } from "./plan-index.ts"

export interface RunTraceOptions {
  /** Caller-supplied, so a trace is fully reproducible. No clock or randomness is read here. */
  readonly runId: string
  readonly catalog: StepCatalog
  /** Defaults to {@link noopArtifactPort} (hash-and-discard). */
  readonly artifactPort?: ArtifactPort
  readonly signal?: AbortSignal
  readonly maxSteps?: number
  readonly maxDepth?: number
}

export interface RunTraceResult {
  readonly ok: boolean
  readonly runId: string
  readonly planDigest: string
  readonly evidence: readonly RunEvidence[]
  /** SHA-256 hex of the canonical evidence stream. Deterministic across identical runs. */
  readonly terminalDigest: string
  readonly error?: string
}

/** Run a plan and return its content-free evidence stream plus a deterministic terminal digest. */
export async function runTrace(
  source: RunPlan | unknown,
  options: RunTraceOptions,
): Promise<RunTraceResult> {
  const plan = parseRunPlan(source)
  const planDigest = await digestRunPlan(plan)
  const artifactPort = options.artifactPort ?? noopArtifactPort()

  const { effectKeys, artifacts, hooks } = nodeRecords()
  const { kindById, idempotentById: idempotent, nodeIds } = indexPlan(plan, options.catalog)

  const step = compileRunPlan(plan, {
    catalog: options.catalog,
    planDigest,
    artifactPort,
    ...hooks,
  })

  const evidence: RunEvidence[] = []
  let seq = 0
  const push = (record: RunEvidence): void => {
    // Re-parse each record: proves it is content-free and within the size cap before it is kept.
    evidence.push(parseRunEvidence(record))
  }

  const onEvent = (event: WorkflowEvent): void => {
    if (!("id" in event) || !nodeIds.has(event.id)) return
    const base = {
      version: RUN_PLAN_VERSION,
      runId: options.runId,
      planDigest,
      nodeId: event.id,
      seq: seq++,
      idempotent: idempotent.get(event.id) ?? false,
    } as const
    if (event.type === "step.started") {
      push({ ...base, status: "started" })
      return
    }
    if (event.type === "step.completed") {
      const key = effectKeys.get(event.id)
      const refs = artifacts.get(event.id)
      // A verify/approve gate reports pass/fail through its output, then the kernel aborts the run on
      // a non-pass. Project that as a failed record so the evidence reflects the gate's verdict.
      if (isGateRejection(kindById.get(event.id), event.output)) {
        const rejected: {
          version: typeof RUN_PLAN_VERSION
          runId: string
          planDigest: string
          nodeId: string
          seq: number
          idempotent: boolean
          status: "failed"
          errorCode: string
          effectKey?: string
        } = {
          ...base,
          status: "failed",
          errorCode: "GATE_REJECTED",
        }
        if (key !== undefined) rejected.effectKey = key.digest
        push(rejected)
        return
      }
      const completed: {
        version: typeof RUN_PLAN_VERSION
        runId: string
        planDigest: string
        nodeId: string
        seq: number
        idempotent: boolean
        status: "completed"
        effectKey?: string
        artifacts?: readonly import("@nifrajs/agent-protocol").ArtifactRef[]
      } = {
        ...base,
        status: "completed",
      }
      if (key !== undefined) completed.effectKey = key.digest
      if (refs !== undefined && refs.length > 0) completed.artifacts = refs
      push(completed)
      return
    }
    if (event.type === "step.failed") {
      const key = effectKeys.get(event.id)
      const failed: {
        version: typeof RUN_PLAN_VERSION
        runId: string
        planDigest: string
        nodeId: string
        seq: number
        idempotent: boolean
        status: "failed"
        errorCode: string
        effectKey?: string
      } = {
        ...base,
        status: "failed",
        errorCode: "STEP_FAILED",
      }
      if (key !== undefined) failed.effectKey = key.digest
      push(failed)
    }
  }

  const runnerOptions: {
    onEvent: (event: WorkflowEvent) => void
    signal?: AbortSignal
    maxSteps?: number
    maxDepth?: number
  } = { onEvent }
  if (options.signal !== undefined) runnerOptions.signal = options.signal
  if (options.maxSteps !== undefined) runnerOptions.maxSteps = options.maxSteps
  if (options.maxDepth !== undefined) runnerOptions.maxDepth = options.maxDepth
  const result = await new WorkflowRunner(runnerOptions).run(step)

  const terminalDigest = await sha256HexOf(canonicalJson(evidence))
  const traceResult: {
    ok: boolean
    runId: string
    planDigest: string
    evidence: readonly RunEvidence[]
    terminalDigest: string
    error?: string
  } = {
    ok: result.ok,
    runId: options.runId,
    planDigest,
    evidence,
    terminalDigest,
  }
  if (result.error !== undefined) traceResult.error = result.error
  return traceResult
}
