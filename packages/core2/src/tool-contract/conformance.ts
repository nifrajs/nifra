import type { ToolApproval, ToolCallOptions, ToolError, ToolEvidence } from "./types.ts"

/** Describe an adapter outcome and its evidence. */
export type ToolAdapterResult<Output = unknown> =
  | {
      readonly ok: true
      readonly output?: Output
      readonly dryRun: boolean
      readonly evidence: readonly ToolEvidence[]
    }
  | {
      readonly ok: false
      readonly dryRun: boolean
      readonly error: ToolError
      readonly evidence: readonly ToolEvidence[]
    }

/** Call a tool through a transport-neutral interface. */
export interface ToolAdapter {
  readonly name: string
  call(input: unknown, options?: ToolCallOptions): Promise<ToolAdapterResult>
}

/** List the adapter checks that completed successfully. */
export interface ToolConformanceResult {
  readonly adapter: string
  readonly checks: readonly string[]
}

/** Shared conformance assertions for adapters. It intentionally checks only public, token-only behavior. */
export async function runToolContractConformance(
  adapter: ToolAdapter,
  options: {
    readonly input: unknown
    readonly capability: string
    readonly approval: ToolApproval
    readonly dryRun: ToolCallOptions
  },
): Promise<ToolConformanceResult> {
  if (typeof adapter.call !== "function")
    throw new TypeError("tool conformance: adapter must be callable")
  const checks: string[] = []
  const denied = await adapter.call(options.input, { capabilities: [] })
  if (denied.ok || denied.error.code !== "capability_denied")
    throw new Error("tool conformance: capability denial failed")
  checks.push("capability denial")
  const pending = await adapter.call(options.input, {
    capabilities: [options.capability],
    approval: options.approval,
  })
  if (!pending.ok && pending.error.code === "approval_required")
    throw new Error("tool conformance: approval was not supplied")
  checks.push("approval admission")
  const dry = await adapter.call(options.input, {
    capabilities: [options.capability],
    approval: options.approval,
    ...options.dryRun,
    dryRun: true,
  })
  if (!dry.ok || !dry.dryRun || dry.evidence.every((item) => item.outcome !== "dry-run"))
    throw new Error("tool conformance: dry-run failed")
  checks.push("dry-run")
  return Object.freeze({ adapter: adapter.name, checks: Object.freeze(checks) })
}
