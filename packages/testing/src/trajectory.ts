import {
  type AgentDefinition,
  type AgentModelPort,
  type AgentPorts,
  type AgentRunResult,
  type AgentTranscript,
  type AgentTurnInput,
  type AgentTurnState,
  runAgent,
} from "@nifrajs/agent"
import type { StandardSchemaV1 } from "@nifrajs/core/schema"
import type { ToolBudget } from "@nifrajs/core/tool-contract"
import { createFailureLab, type FailureEvidence } from "./failure-lab.ts"
import type { FaultProfile, FaultProfileFault, FaultProfileFaultKind } from "./fault-profile.ts"
import { sha256Hex } from "./internal/sha256-hex.ts"

export interface TrajectoryTranscript {
  readonly version: 1
  readonly digest: string
  readonly turn: AgentTranscript
  readonly faultProfile?: string
  readonly seed?: number
}

export interface CreateTrajectoryTranscriptOptions {
  readonly faultProfile?: string
  readonly seed?: number
}

export interface TrajectoryRun<Output> {
  readonly result: AgentRunResult<Output>
  readonly transcript: TrajectoryTranscript
}

export interface ReplayTrajectoryOptions {
  readonly state: AgentTurnState
  readonly maxTurns?: number
  readonly goal?: (output: unknown) => boolean
  readonly faultProfile?: FaultProfile
  readonly seed?: number
}

export type TrajectoryInvariantId =
  | "ledger-evidence"
  | "capability-admission"
  | "budget-monotonic"
  | "bounded-stop"
  | "resumable-suspension"

export interface TrajectoryInvariantResult {
  readonly id: TrajectoryInvariantId
  readonly ok: boolean
  readonly code?: string
}

export interface TrajectoryReplayResult<Output> {
  readonly result: AgentRunResult<Output>
  readonly transcript: TrajectoryTranscript
  readonly faults: readonly FailureEvidence[]
  readonly invariants: readonly TrajectoryInvariantResult[]
  readonly regressionIds: readonly string[]
}

export interface TrajectoryInvariantOptions {
  readonly maxSteps?: number
  /** Remaining budget snapshots, used when the caller owns a budget adapter. */
  readonly budgetSnapshots?: readonly Readonly<Record<string, number>>[]
}

const DEFAULT_SEED = 0x4e_49_46_52
const FAULT_KINDS: readonly FaultProfileFaultKind[] = [
  "tool-error",
  "malformed-model-output",
  "budget-pressure",
  "approval-denial",
  "cancellation",
]

/** Record the transcript emitted by a turn without adding a second execution recording path. */
export async function createTrajectoryTranscript(
  transcript: AgentTranscript,
  options: CreateTrajectoryTranscriptOptions = {},
): Promise<TrajectoryTranscript> {
  validateAgentTranscript(transcript)
  const payload: {
    version: 1
    turn: AgentTranscript
    faultProfile?: string
    seed?: number
  } = {
    version: 1,
    turn: transcript,
  }
  if (options.faultProfile !== undefined) payload.faultProfile = options.faultProfile
  if (options.seed !== undefined) payload.seed = options.seed
  return Object.freeze({ ...payload, digest: await digest(payload) })
}

/** Alias that reads naturally at a call site which has just completed a run. */
export const recordTrajectory = createTrajectoryTranscript

export async function runTrajectory<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(
  definition: AgentDefinition<InputSchema, OutputSchema>,
  input: AgentTurnInput,
  ports: AgentPorts,
  options: {
    readonly state: AgentTurnState
    readonly maxTurns?: number
    readonly goal?: (output: unknown) => boolean
  },
): Promise<TrajectoryRun<NonNullable<OutputSchema["~standard"]["types"]>["output"]>> {
  const result = await runAgent(definition, input, ports, options)
  const transcript = await createTrajectoryTranscript(result.transcript)
  return Object.freeze({ result, transcript })
}

/**
 * Replay a recorded run with local model decisions and dry-run tools. The supplied model port is
 * never called. Fault schedules use the existing deterministic failure-lab controller.
 */
export async function replayTrajectory<
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
>(
  definition: AgentDefinition<InputSchema, OutputSchema>,
  input: AgentTurnInput,
  ports: Omit<AgentPorts, "model">,
  transcript: TrajectoryTranscript,
  options: ReplayTrajectoryOptions,
): Promise<TrajectoryReplayResult<NonNullable<OutputSchema["~standard"]["types"]>["output"]>> {
  validateAgentTranscript(transcript.turn)
  const profile = options.faultProfile
  const seed = options.seed ?? DEFAULT_SEED
  const lab = createFailureLab({ seed, schedule: profile?.schedule ?? [] })
  const faults = profile?.faults ?? []
  const counts = new Map<string, number>()
  const controller = new AbortController()
  if (ports.signal?.aborted === true) controller.abort()
  ports.signal?.addEventListener("abort", () => controller.abort(), { once: true })
  let responseIndex = 0
  let idSequence = 0
  const takeFault = (
    point: FaultProfileFault["point"],
    kind?: FaultProfileFaultKind,
  ): FaultProfileFault | undefined => {
    for (const candidateKind of kind === undefined ? FAULT_KINDS : [kind]) {
      const key = `${point}:${candidateKind}`
      const occurrence = (counts.get(key) ?? 0) + 1
      counts.set(key, occurrence)
      const fault = faults.find(
        (candidate) =>
          candidate.point === point &&
          candidate.kind === candidateKind &&
          (candidate.occurrence ?? 1) === occurrence,
      )
      if (fault !== undefined) return fault
    }
    return undefined
  }
  const model: AgentModelPort = {
    complete: async (): Promise<unknown> => {
      lab.checkpoint("trajectory.model")
      const fault = takeFault("model")
      if (fault?.kind === "malformed-model-output") return { kind: "invalid" }
      if (fault?.kind === "cancellation") {
        controller.abort()
        throw new Error("trajectory cancellation")
      }
      if (fault?.kind === "budget-pressure") throw new Error("trajectory budget pressure")
      const response = transcript.turn.responses[responseIndex++]
      if (response === undefined) throw new Error("trajectory transcript ended")
      return lab.provider("trajectory.model", () => response)
    },
  }
  // Tools run dry, so a tool's own execute never runs: its faults fire at the budget check every
  // tool call still makes. Each replayed tool carries its own cost object, which is how that check
  // tells a tool's charge from the model's.
  const toolCosts = new Map<object, string>()
  const tools = definition.tools.map((tool) => {
    const cost = { ...tool.cost }
    toolCosts.set(cost, tool.name)
    return Object.freeze({ ...tool, cost })
  })
  const callerBudget = ports.budget
  const budget: ToolBudget = {
    consume: (cost) => {
      const tool = cost === undefined ? undefined : toolCosts.get(cost)
      if (tool !== undefined) {
        lab.checkpoint(`trajectory.tool.${tool}`)
        const fault = takeFault("tool")
        if (fault?.kind === "budget-pressure") return false
        if (fault?.kind === "tool-error") throw new Error("trajectory tool fault")
        // The call then stops as cancelled, and so does the run, as a cancelled model call does.
        if (fault?.kind === "cancellation") controller.abort()
        else lab.checkpoint(`trajectory.effect.${tool}`)
      }
      return callerBudget?.consume(cost) ?? true
    },
    snapshot: () => callerBudget?.snapshot() ?? {},
  }
  const replayDefinition: AgentDefinition<InputSchema, OutputSchema> = { ...definition, tools }
  let effectiveApproval = ports.approval
  if (effectiveApproval !== undefined) {
    const approval = effectiveApproval
    effectiveApproval = {
      request: async (request) => {
        const fault = takeFault("effect", "approval-denial")
        if (fault !== undefined) return { status: "denied", reason: "trajectory fault" }
        return approval.request(request)
      },
    }
  }
  const basePorts: AgentPorts = {
    ...ports,
    model,
    dryRun: true,
    signal: controller.signal,
    budget,
    idFactory: () => `trajectory-${seed}-${++idSequence}`,
  }
  const effectivePorts: AgentPorts =
    effectiveApproval === undefined ? basePorts : { ...basePorts, approval: effectiveApproval }
  const runOptions: {
    state: AgentTurnState
    maxTurns?: number
    goal?: (output: unknown) => boolean
  } = { state: options.state }
  if (options.maxTurns !== undefined) runOptions.maxTurns = options.maxTurns
  if (options.goal !== undefined) runOptions.goal = options.goal
  const result = await runAgent(replayDefinition, input, effectivePorts, runOptions)
  const invariantResults = checkTrajectoryInvariants(result)
  const regressionIds = await Promise.all(
    invariantResults.map((invariant) =>
      trajectoryRegressionId(transcript, profile?.name ?? "none", invariant.id),
    ),
  )
  return Object.freeze({
    result,
    transcript,
    faults: lab.evidence(),
    invariants: Object.freeze(invariantResults),
    regressionIds: Object.freeze(regressionIds),
  })
}

export function checkTrajectoryInvariants(
  result: AgentRunResult<unknown>,
  options: TrajectoryInvariantOptions = {},
): readonly TrajectoryInvariantResult[] {
  const evidence = result.evidence
  const committedTools = evidence.filter(
    (item) => item.kind === "tool" && item.outcome === "committed",
  )
  const ledger = committedTools.every(
    (item) => typeof item.ledgerHead === "string" && item.ledgerHead.length > 0,
  )
  const deniedEffects = new Set(
    evidence
      .filter((item) => item.code === "capability_denied" && item.effectId !== undefined)
      .map((item) => item.effectId),
  )
  const capability = committedTools.every(
    (item) => item.effectId === undefined || !deniedEffects.has(item.effectId),
  )
  const bounded =
    evidence.length <= (options.maxSteps ?? 256) &&
    (result.status === "completed" || result.status === "suspended")
  const resumable =
    result.status !== "suspended" ||
    (result.state.status === "suspended" && result.pending.effectId.length > 0)
  const snapshots = options.budgetSnapshots ?? []
  const budget = snapshots.every((snapshot, index) => {
    const values = Object.values(snapshot)
    if (values.some((value) => !Number.isFinite(value) || value < 0)) return false
    if (index === 0) return true
    const previous = snapshots[index - 1] ?? {}
    return Object.entries(snapshot).every(([axis, value]) => value <= (previous[axis] ?? value))
  })
  const check = (
    id: TrajectoryInvariantId,
    ok: boolean,
    failCode: string,
  ): TrajectoryInvariantResult => {
    const entry: { id: TrajectoryInvariantId; ok: boolean; code?: string } = { id, ok }
    if (!ok) entry.code = failCode
    return entry
  }
  return Object.freeze([
    check("ledger-evidence", ledger, "effect_without_ledger"),
    check("capability-admission", capability, "capability_admission_failed"),
    check("budget-monotonic", budget, "budget_negative"),
    check("bounded-stop", bounded, "stop_bound_exceeded"),
    check("resumable-suspension", resumable, "suspension_not_resumable"),
  ])
}

export function assertTrajectoryInvariants(
  result: AgentRunResult<unknown>,
  options: TrajectoryInvariantOptions = {},
): void {
  const failures = checkTrajectoryInvariants(result, options).filter((invariant) => !invariant.ok)
  if (failures.length > 0)
    throw new Error(
      `trajectory invariants failed: ${failures.map((invariant) => invariant.code ?? invariant.id).join(",")}`,
    )
}

export async function trajectoryRegressionId(
  transcript: TrajectoryTranscript,
  faultProfile: string,
  invariant: TrajectoryInvariantId,
): Promise<string> {
  if (faultProfile.trim() === "") throw new TypeError("trajectory: fault profile name is required")
  return digest({ transcript: transcript.digest, faultProfile, invariant })
}

function validateAgentTranscript(value: AgentTranscript): void {
  if (
    value === null ||
    typeof value !== "object" ||
    value.version !== 1 ||
    typeof value.turnId !== "string" ||
    !Array.isArray(value.responses) ||
    !Array.isArray(value.evidence)
  ) {
    throw new TypeError("trajectory: invalid agent transcript")
  }
}

async function digest(value: unknown): Promise<string> {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new TypeError("trajectory: value is not serializable")
  return sha256Hex(serialized)
}
