import { validCapabilityId } from "../internal/capability-runtime.ts"
import type { ToolApproval, ToolApprovalPolicy, ToolError } from "./types.ts"

/** Bind completion and abandonment to the acquired reservation. */
export function reservationInput(input: {
  readonly namespace: string
  readonly key: string
  readonly value: string
}): { readonly namespace: string; readonly key: string; readonly reservation: string } {
  return { namespace: input.namespace, key: input.key, reservation: input.value }
}

/** Return the refusal code for an unsatisfied approval policy. */
export function checkApproval(
  policy: ToolApprovalPolicy,
  approval: ToolApproval | undefined,
): ToolError["code"] | undefined {
  if (policy.kind === "none") return undefined
  if (approval === undefined) return "approval_required"
  if (!approval.granted) return "approval_denied"
  if (policy.kind === "threshold" && (approval.level ?? 0) < policy.level) return "approval_denied"
  return undefined
}

/** Check membership in a validated capability list. */
export function hasCapability(values: readonly string[] | undefined, required: string): boolean {
  if (!Array.isArray(values)) return false
  for (const value of values)
    if (typeof value !== "string" || !validCapabilityId(value)) return false
  return values.includes(required)
}

/** Recognize cancellation raised by a platform API. */
export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError"
}
