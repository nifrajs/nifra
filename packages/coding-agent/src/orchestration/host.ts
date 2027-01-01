/**
 * The OrchestrationHost: the lifecycle owner for a compiled {@link RunPlan}. It does not schedule
 * work itself - each top-level DAG layer is handed to a kernel {@link WorkflowRunner}, exactly as
 * {@link compileRunPlan} would fold them into one `sequence`. Driving layer by layer gives a safe
 * pause boundary (in-flight nodes finish; no new layer starts) and a cancellation seam (the layer's
 * runner and any bounded subagent share the run's abort signal) without a second engine.
 *
 * Every transition is guarded by an explicit state machine: an illegal transition returns a stable
 * code and mutates nothing. A terminal run is frozen - a late completion from an aborted layer
 * cannot change its status, counters, or digest. Terminal results expose status, completed node ids,
 * an order-independent evidence digest, artifact refs, counters, and a failure code only: never a
 * step output, prompt, or payload.
 */

import type { CapabilityDescriptor } from "@nifrajs/agent/registry"
import type {
  ArtifactPort,
  ArtifactRef,
  NodeEffectKey,
  RunNodeKind,
  RunPlan,
} from "@nifrajs/agent-protocol"
import { parseRunPlan, RUN_PLAN_VERSION } from "@nifrajs/agent-protocol"
import type { SubagentAbandonment, SubagentAbandonmentLedger } from "../subagents.ts"
import type { WorkflowStep } from "../workflows.ts"
import { type WorkflowEvent, WorkflowRunner } from "../workflows.ts"
import { noopArtifactPort } from "./artifact-port.ts"
import type { StepCatalog } from "./catalog.ts"
import { compileRunPlanLayers, digestRunPlan, type OrchestrationLimits } from "./compile.ts"
import { type EvidenceCounters, type EvidenceStore, MemoryEvidenceStore } from "./evidence-store.ts"
import { indexPlan, isGateRejection, nodeRecords } from "./plan-index.ts"
import { admitCapability, ChildVectorTracker, type HostPolicy } from "./policy.ts"

export type RunState = "submitted" | "running" | "paused" | "succeeded" | "failed" | "cancelled"

function isTerminal(state: RunState): state is "succeeded" | "failed" | "cancelled" {
  return state === "succeeded" || state === "failed" || state === "cancelled"
}

/** Thrown on an illegal lifecycle transition or an unknown run. `code` is stable. */
export class OrchestrationStateError extends Error {
  constructor(
    reason: string,
    readonly code: string,
  ) {
    super(`orchestration host: ${reason}`)
    this.name = "OrchestrationStateError"
  }
}

/** Content-free progress view of a run. */
export interface RunStatus {
  readonly runId: string
  readonly state: RunState
  readonly planDigest: string
  readonly layerIndex: number
  readonly layerCount: number
  readonly counters: EvidenceCounters
}

/** Deterministic terminal result. Outcome identity only - no step output, prompt, or payload. */
export interface RunResult {
  readonly runId: string
  readonly status: "succeeded" | "failed" | "cancelled"
  readonly planDigest: string
  readonly completedNodeIds: readonly string[]
  readonly evidenceDigest: string
  readonly artifacts: readonly ArtifactRef[]
  readonly counters: EvidenceCounters
  readonly failureCode?: string
}

/** Why one node failed, handed to {@link OrchestrationHostOptions.onStepFailed}. */
export interface StepFailure {
  readonly code: "STEP_FAILED" | "GATE_REJECTED"
  /** What the step threw (bounded), or a rejecting verify gate's string `reason`. Not masked. */
  readonly message?: string
}

export interface SubmitOptions {
  /** Caller-supplied for reproducibility; defaults to a per-host monotonic id (no clock, no random). */
  readonly runId?: string
  /** Caller-owned payload sink. Defaults to hash-and-discard. */
  readonly artifactPort?: ArtifactPort
  /** Evidence store for this run. Defaults to a bounded {@link MemoryEvidenceStore}. */
  readonly store?: EvidenceStore
}

export interface OrchestrationHostOptions {
  readonly catalog: StepCatalog
  readonly limits?: OrchestrationLimits
  /** Kernel step ceiling per layer. Generous by default so a full 256-node layer runs. */
  readonly maxSteps?: number
  readonly maxDepth?: number
  /**
   * Authoritative admission policy. When set, {@link OrchestrationHost.admit} refuses any capability
   * descriptor that asks to run outside the policy's kinds, capability allowlist, isolation floor, or
   * approval requirement, and its capability allowlist bounds every catalog step a submitted plan
   * resolves to, under any narrower `limits.allowedCapabilities`. A descriptor, plan, model, or
   * extension cannot override it.
   */
  readonly policy?: HostPolicy
  /**
   * Called when a subagent node's run returns while its executor, which ignored the abort, keeps
   * running. `limits.maxAbandonedSubagents` bounds how many may run at once across all runs.
   */
  onSubagentAbandoned?(runId: string, nodeId: string, abandonment: SubagentAbandonment): void
  /**
   * Called when a node fails, with what it threw or why a verify gate refused. Evidence and
   * {@link RunResult} stay content-free, so this is the only place the text goes: mask anything
   * sensitive before keeping it. A throw here is ignored.
   */
  onStepFailed?(runId: string, nodeId: string, failure: StepFailure): void
}

const DEFAULT_MAX_STEPS = 100_000
// Matches the bound the workflow kernel puts on a thrown step's message.
const MAX_FAILURE_MESSAGE = 4096
const DEFAULT_MAX_DEPTH = 64

interface RunRecord {
  readonly runId: string
  readonly planDigest: string
  readonly layers: readonly WorkflowStep[]
  readonly store: EvidenceStore
  readonly controller: AbortController
  readonly kindById: ReadonlyMap<string, RunNodeKind>
  readonly idempotentById: ReadonlyMap<string, boolean>
  readonly nodeIds: ReadonlySet<string>
  readonly effectKeys: Map<string, NodeEffectKey>
  readonly artifacts: Map<string, ArtifactRef[]>
  state: RunState
  layerIndex: number
  seq: number
  cancelRequested: boolean
  failureCode: string | undefined
  gate: { readonly promise: Promise<void>; readonly resolve: () => void } | undefined
  done: Promise<void>
  finish: () => void
}

/** `limits` with its capability ceiling narrowed to what `policy` allows; a wider limit cannot widen it. */
function boundedByPolicy(
  limits: OrchestrationLimits | undefined,
  policy: HostPolicy,
): OrchestrationLimits {
  const granted = limits?.allowedCapabilities
  return {
    ...limits,
    allowedCapabilities:
      granted === undefined
        ? policy.allowedCapabilities
        : granted.filter((capability) => policy.allowedCapabilities.includes(capability)),
  }
}

/** Owns run lifecycle and evidence projection over the kernel WorkflowRunner. */
export class OrchestrationHost {
  private readonly catalog: StepCatalog
  private readonly limits: OrchestrationLimits | undefined
  private readonly maxSteps: number
  private readonly maxDepth: number
  private readonly policy: HostPolicy | undefined
  private readonly vectors = new ChildVectorTracker()
  private readonly runs = new Map<string, RunRecord>()
  private counter = 0
  private readonly subagentAbandonment: SubagentAbandonmentLedger = { abandoned: 0 }
  private readonly onSubagentAbandoned: OrchestrationHostOptions["onSubagentAbandoned"]
  private readonly onStepFailed: OrchestrationHostOptions["onStepFailed"]

  constructor(options: OrchestrationHostOptions) {
    this.catalog = options.catalog
    this.limits =
      options.policy === undefined
        ? options.limits
        : boundedByPolicy(options.limits, options.policy)
    this.maxSteps = options.maxSteps ?? DEFAULT_MAX_STEPS
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH
    this.policy = options.policy
    this.onSubagentAbandoned = options.onSubagentAbandoned
    this.onStepFailed = options.onStepFailed
  }

  /** Subagent executors abandoned by any run of this host that are still running. */
  get abandonedSubagents(): number {
    return this.subagentAbandonment.abandoned
  }

  /**
   * Admit a capability descriptor against the host policy before it can be invoked. Throws
   * {@link OrchestrationStateError} (`E_POLICY_REJECTED`) carrying the admission reason when refused.
   * With no policy configured this is a passthrough - the host admits nothing it is not told to gate.
   */
  admit(descriptor: CapabilityDescriptor): void {
    if (this.policy === undefined) return
    const admission = admitCapability(this.policy, descriptor)
    if (!admission.ok)
      throw new OrchestrationStateError(
        `capability refused by host policy (${admission.code})`,
        "E_POLICY_REJECTED",
      )
  }

  /**
   * Allocate the next monotonic child vector for a live run, addressing a decision boundary the run
   * pauses on. Strictly increasing per run, so a decision carrying any other vector is provably stale.
   */
  openBoundaryVector(runId: string): number {
    const run = this.require(runId)
    if (isTerminal(run.state))
      throw new OrchestrationStateError(
        `run '${runId}' is terminal; no boundary opens`,
        "E_NOT_TERMINAL",
      )
    return this.vectors.open(runId)
  }

  /**
   * Parse, compile, and register a run in `submitted`. All structural ceilings and capability
   * authority are enforced here (a `CompileError` with a stable code), so an over-limit or
   * unauthorized plan never reaches `running`.
   */
  async submit(source: RunPlan | unknown, options: SubmitOptions = {}): Promise<string> {
    const plan = parseRunPlan(source)
    const planDigest = await digestRunPlan(plan)
    const runId = options.runId ?? `run-${++this.counter}`
    if (this.runs.has(runId))
      throw new OrchestrationStateError(`run '${runId}' already exists`, "E_DUPLICATE_RUN")

    const artifactPort = options.artifactPort ?? noopArtifactPort()
    const { effectKeys, artifacts, hooks } = nodeRecords()
    const compileOptions: Parameters<typeof compileRunPlanLayers>[1] & {
      limits?: OrchestrationLimits
    } = {
      catalog: this.catalog,
      planDigest,
      artifactPort,
      subagentAbandonment: this.subagentAbandonment,
      onSubagentAbandoned: (nodeId, abandonment) =>
        this.onSubagentAbandoned?.(runId, nodeId, abandonment),
      ...hooks,
    }
    if (this.limits !== undefined) compileOptions.limits = this.limits
    const layers = compileRunPlanLayers(plan, compileOptions)

    const { kindById, idempotentById, nodeIds } = indexPlan(plan, this.catalog)
    let finish!: () => void
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    this.runs.set(runId, {
      runId,
      planDigest,
      layers,
      store: options.store ?? new MemoryEvidenceStore(),
      controller: new AbortController(),
      kindById,
      idempotentById,
      nodeIds,
      effectKeys,
      artifacts,
      state: "submitted",
      layerIndex: 0,
      seq: 0,
      cancelRequested: false,
      failureCode: undefined,
      gate: undefined,
      done,
      finish,
    })
    return runId
  }

  /** Content-free progress view. Throws `E_NOT_FOUND` for an unknown run. */
  inspect(runId: string): RunStatus {
    const run = this.require(runId)
    return {
      runId,
      state: run.state,
      planDigest: run.planDigest,
      layerIndex: run.layerIndex,
      layerCount: run.layers.length,
      counters: run.store.counters(),
    }
  }

  /** `submitted` -> `running`. Begins the driver. */
  start(runId: string): void {
    const run = this.require(runId)
    this.transition(run, "start", ["submitted"], "running")
    void this.drive(run)
  }

  /**
   * `running` -> `paused`. In-flight nodes finish; the run then holds before the next layer, or
   * before succeeding when that layer was the last.
   */
  pause(runId: string): void {
    const run = this.require(runId)
    this.transition(run, "pause", ["running"], "paused")
    let resolve!: () => void
    const promise = new Promise<void>((r) => {
      resolve = r
    })
    run.gate = { promise, resolve }
  }

  /** `paused` -> `running`. Releases the layer boundary. */
  resume(runId: string): void {
    const run = this.require(runId)
    this.transition(run, "resume", ["paused"], "running")
    run.gate?.resolve()
    run.gate = undefined
  }

  /**
   * Cancel from any non-terminal state. Aborts the in-flight layer and any bounded subagent, frees a
   * paused gate, and freezes the run in `cancelled`. A late completion cannot revive it.
   */
  cancel(runId: string): void {
    const run = this.require(runId)
    if (isTerminal(run.state))
      throw new OrchestrationStateError(
        `run '${runId}' cannot cancel from terminal '${run.state}'`,
        "E_ILLEGAL_TRANSITION",
      )
    run.cancelRequested = true
    run.state = "cancelled"
    run.failureCode = "E_CANCELLED"
    run.controller.abort()
    run.gate?.resolve()
    run.gate = undefined
    this.vectors.release(run.runId)
    run.finish()
  }

  /** Terminal result. Throws `E_NOT_TERMINAL` while the run is still live. */
  async result(runId: string): Promise<RunResult> {
    const run = this.require(runId)
    if (!isTerminal(run.state))
      throw new OrchestrationStateError(
        `run '${runId}' is '${run.state}', not terminal`,
        "E_NOT_TERMINAL",
      )
    return this.buildResult(run)
  }

  /** Await the run reaching a terminal state, then return its result. */
  async settled(runId: string): Promise<RunResult> {
    const run = this.require(runId)
    await run.done
    return this.buildResult(run)
  }

  private require(runId: string): RunRecord {
    const run = this.runs.get(runId)
    if (run === undefined)
      throw new OrchestrationStateError(`unknown run '${runId}'`, "E_NOT_FOUND")
    return run
  }

  private transition(run: RunRecord, op: string, from: readonly RunState[], to: RunState): void {
    if (!from.includes(run.state))
      throw new OrchestrationStateError(
        `cannot ${op} run '${run.runId}' from '${run.state}'`,
        "E_ILLEGAL_TRANSITION",
      )
    run.state = to
  }

  private async buildResult(run: RunRecord): Promise<RunResult> {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: buildResult is only called after a terminal state transition
    const status = run.state as "succeeded" | "failed" | "cancelled"
    const result: {
      runId: string
      status: "succeeded" | "failed" | "cancelled"
      planDigest: string
      completedNodeIds: readonly string[]
      evidenceDigest: string
      artifacts: readonly ArtifactRef[]
      counters: EvidenceCounters
      failureCode?: string
    } = {
      runId: run.runId,
      status,
      planDigest: run.planDigest,
      completedNodeIds: run.store.completedNodeIds(),
      evidenceDigest: await run.store.digest(),
      artifacts: run.store.artifacts(),
      counters: run.store.counters(),
    }
    if (run.failureCode !== undefined) result.failureCode = run.failureCode
    return result
  }

  private async drive(run: RunRecord): Promise<void> {
    // One map for every layer, so a node reads what an earlier layer set. It lives only as long as
    // this drive: values are never written into the run's evidence.
    const values = new Map<string, unknown>()
    try {
      for (; run.layerIndex < run.layers.length; run.layerIndex++) {
        while (run.state === "paused") await run.gate?.promise
        if (isTerminal(run.state)) return // cancelled while paused
        const layer = run.layers[run.layerIndex]
        if (layer === undefined) break
        const result = await new WorkflowRunner({
          signal: run.controller.signal,
          values,
          maxSteps: this.maxSteps,
          maxDepth: this.maxDepth,
          onEvent: (event) => this.project(run, event),
        }).run(layer)
        if (isTerminal(run.state)) return // cancelled mid-layer: ignore the late result
        if (!result.ok) {
          run.state = "failed"
          run.failureCode = run.failureCode ?? "E_STEP_FAILED"
          return
        }
      }
      // The last layer has no next boundary, so a pause taken during it is honoured here.
      while (run.state === "paused") await run.gate?.promise
      if (!isTerminal(run.state)) run.state = "succeeded"
    } finally {
      if (!isTerminal(run.state)) run.state = "failed"
      this.vectors.release(run.runId)
      run.finish()
    }
  }

  /** Project one kernel event into a content-free evidence record. Frozen once the run is terminal. */
  private async project(run: RunRecord, event: WorkflowEvent): Promise<void> {
    if (isTerminal(run.state)) return // a late completion cannot mutate a terminal run
    if (!("id" in event) || !run.nodeIds.has(event.id)) return
    const base = {
      version: RUN_PLAN_VERSION,
      runId: run.runId,
      planDigest: run.planDigest,
      nodeId: event.id,
      seq: run.seq++,
      idempotent: run.idempotentById.get(event.id) ?? false,
    } as const
    const key = run.effectKeys.get(event.id)
    const effect = key !== undefined ? { effectKey: key.digest } : {}

    if (event.type === "step.started") {
      await run.store.append({ ...base, status: "started" })
      return
    }
    if (event.type === "step.completed") {
      if (isGateRejection(run.kindById.get(event.id), event.output)) {
        run.failureCode = "E_GATE_REJECTED"
        await run.store.append({ ...base, status: "failed", errorCode: "GATE_REJECTED", ...effect })
        this.reportFailure(run.runId, event.id, "GATE_REJECTED", gateReason(event.output))
        return
      }
      const refs = run.artifacts.get(event.id)
      const completed: {
        version: typeof RUN_PLAN_VERSION
        runId: string
        planDigest: string
        nodeId: string
        seq: number
        idempotent: boolean
        status: "completed"
        effectKey?: string
        artifacts?: readonly ArtifactRef[]
      } = {
        ...base,
        status: "completed",
      }
      if (key !== undefined) completed.effectKey = key.digest
      if (refs !== undefined && refs.length > 0) completed.artifacts = refs
      await run.store.append(completed)
      return
    }
    if (event.type === "step.failed") {
      run.failureCode = "E_STEP_FAILED"
      await run.store.append({ ...base, status: "failed", errorCode: "STEP_FAILED", ...effect })
      this.reportFailure(run.runId, event.id, "STEP_FAILED", event.error)
    }
  }

  private reportFailure(
    runId: string,
    nodeId: string,
    code: StepFailure["code"],
    message: string | undefined,
  ): void {
    if (this.onStepFailed === undefined) return
    try {
      this.onStepFailed(runId, nodeId, message === undefined ? { code } : { code, message })
    } catch {
      // The caller's sink must not decide the run's outcome.
    }
  }
}

/** Why a gate node refused, from its output's `reason`, cut to the failure-message cap. */
function gateReason(output: unknown): string | undefined {
  const reason =
    typeof output === "object" && output !== null && "reason" in output ? output.reason : undefined
  if (typeof reason !== "string" || reason.length === 0) return undefined
  return reason.length > MAX_FAILURE_MESSAGE ? `${reason.slice(0, MAX_FAILURE_MESSAGE)}…` : reason
}
