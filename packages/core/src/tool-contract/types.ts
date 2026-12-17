import type { RequestBudget } from "@nifrajs/kit/budget"
import type { StandardIssue, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { ExecutionPolicy, ExecutionPolicyAdapter } from "../execution-policy.ts"
import type { IdempotencyScope } from "../idempotency.ts"
import type { EffectCost, RequestLedger, SealedEffectLedger } from "../ledger.ts"
import type { ToolBudget } from "./budget.ts"
import type { ToolIdempotencyStore } from "./reservations.ts"

/** Classify the data handled by a tool. */
export type ToolSensitivity = "public" | "internal" | "sensitive" | "secret"

/** Specify when execution requires an explicit decision. */
export type ToolApprovalPolicy =
  | { readonly kind: "none" }
  | { readonly kind: "required" }
  | { readonly kind: "threshold"; readonly level: number }

/** Record the caller’s approval decision. */
export type ToolApproval =
  | { readonly granted: true; readonly level?: number }
  | { readonly granted: false; readonly reason?: string }

/** Provide descriptive hints for tool catalogs. */
export interface ToolAnnotations {
  readonly title?: string
  readonly readOnlyHint?: boolean
  readonly destructiveHint?: boolean
  readonly idempotentHint?: boolean
  readonly openWorldHint?: boolean
}

/** Derive a reservation key from validated input. */
export interface ToolIdempotencyPolicy<Input = unknown> {
  readonly scope: Exclude<IdempotencyScope, "none">
  /** Return an opaque bounded key. The key must not contain a request body or secret. */
  readonly key: (input: Input) => string | PromiseLike<string>
  /**
   * With a store that implements `renew()`, how long a running call holds its key without a
   * renewal. The call renews it every third of this until it settles. Default 60s.
   */
  readonly pendingTtlMs?: number
}

/** Describe a tool and its input and output validators. */
export interface ToolContractOptions<
  Input,
  Output,
  InputSchema extends StandardSchemaV1,
  OutputSchema extends StandardSchemaV1,
> {
  readonly name: string
  readonly description: string
  readonly input: InputSchema
  readonly output: OutputSchema
  /**
   * The capability a caller must hold to run the tool. Defaults to `tool.execute.<name>`, valid for
   * any name made of lowercase segments joined by `.`, `-` or `_` (`list_orders`); a name with an
   * empty segment (`a__b`, a trailing `-`) derives none and must pass one.
   */
  readonly capability?: string
  readonly approval?: ToolApprovalPolicy
  readonly idempotency?: ToolIdempotencyPolicy<Input>
  /** Dimensionless counters such as `{ calls: 1, ms: 20 }`; never prices. */
  readonly cost?: EffectCost
  readonly sensitivity?: ToolSensitivity
  readonly annotations?: ToolAnnotations
  readonly policy?: ExecutionPolicy
  readonly execute: (input: Input, context: ToolExecutionContext) => Output | PromiseLike<Output>
}

/** Bind a typed executor to its validated contract. */
export interface ToolContract<Input = unknown, Output = unknown> {
  readonly name: string
  readonly description: string
  readonly input: StandardSchemaV1<unknown, Input>
  readonly output: StandardSchemaV1<unknown, Output>
  readonly capability: string
  readonly approval: ToolApprovalPolicy
  readonly idempotency?: ToolIdempotencyPolicy<Input>
  readonly cost?: EffectCost
  readonly sensitivity: ToolSensitivity
  readonly annotations: ToolAnnotations
  readonly policy?: ExecutionPolicy
  readonly execute: (input: Input, context: ToolExecutionContext) => Output | PromiseLike<Output>
}

/** Expose the admitted execution and its remaining resources. */
export interface ToolExecutionContext {
  readonly effectId: string
  readonly signal: AbortSignal
  /** Wall-clock budget shared with the parent request, when an agent supplies one. */
  readonly deadline?: RequestBudget
  readonly dryRun: boolean
  readonly policy?: ExecutionPolicy
}

/** Identify the check or operation that emitted evidence. */
export type ToolEvidenceStage =
  | "input"
  | "capability"
  | "policy"
  | "approval"
  | "idempotency"
  | "budget"
  | "execution"
  | "output"

/** Describe the result of a single stage. */
export type ToolEvidenceOutcome =
  | "passed"
  | "denied"
  | "failed"
  | "skipped"
  | "committed"
  | "dry-run"

/** Record a stage outcome without its payload. */
export interface ToolEvidence {
  readonly seq: number
  readonly stage: ToolEvidenceStage
  readonly outcome: ToolEvidenceOutcome
  readonly code?: string
}

/** Describe a failed tool call with a stable code and stage. */
export interface ToolError {
  readonly code:
    | "input_invalid"
    | "capability_denied"
    | "execution_policy_unsatisfied"
    | "approval_required"
    | "approval_denied"
    | "idempotency_store_missing"
    | "idempotency_durability"
    | "idempotency_duplicate"
    | "idempotency_in_flight"
    | "idempotency_capacity"
    | "budget_exceeded"
    | "cancelled"
    | "execution_failed"
    | "output_invalid"
    | "ledger_failed"
  readonly stage: ToolEvidenceStage
  readonly issues?: readonly StandardIssue[]
}

/** Return the outcome and evidence of a tool call. */
export type ToolCallResult<Output> =
  | {
      readonly ok: true
      readonly output?: Output
      readonly dryRun: boolean
      readonly evidence: readonly ToolEvidence[]
      readonly ledger: SealedEffectLedger
    }
  | {
      readonly ok: false
      readonly dryRun: boolean
      readonly output?: undefined
      readonly error: ToolError
      readonly evidence: readonly ToolEvidence[]
      readonly ledger: SealedEffectLedger
    }

/** Supply caller authority, resource limits and execution context. */
export interface ToolCallOptions {
  readonly effectId?: string
  readonly clock?: () => number
  readonly signal?: AbortSignal
  /** Wall-clock budget shared with the parent request, distinct from the cost `budget`. */
  readonly deadline?: RequestBudget
  readonly capabilities?: readonly string[]
  readonly approval?: ToolApproval
  readonly budget?: ToolBudget
  readonly idempotency?: ToolIdempotencyStore
  readonly namespace?: string
  readonly dryRun?: boolean
  readonly ledger?: RequestLedger
  readonly executionPolicy?: ExecutionPolicyAdapter
}
