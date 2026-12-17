import {
  CAPABILITY_GUARD,
  type CapabilityGuard,
  validCapabilityId,
} from "../internal/capability-runtime.ts"
import { effectLedgerOf } from "../ledger.ts"
import type { CapabilityOutcomeOptions, UseCapabilityOptions } from "./execution.ts"

/** Require the requested capability on the current route. */
export function guardFor(context: object, capability: string): CapabilityGuard {
  if (!validCapabilityId(capability)) {
    throw new Error(
      `capability assurance: invalid runtime capability ${JSON.stringify(capability)}`,
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The route installer owns this optional symbol and stores a CapabilityGuard.
  const guard = (context as { readonly [CAPABILITY_GUARD]?: CapabilityGuard })[CAPABILITY_GUARD]
  if (guard === undefined) {
    throw new Error(
      `capability assurance: ${capability} used on a route with no capability declaration`,
    )
  }
  if (!guard.allowed.includes(capability)) {
    throw new Error(
      `capability assurance: ${capability} is not declared for ${guard.method} ${guard.path}`,
    )
  }
  return guard
}

/** Runtime effect beacon for owned adapters. */
export function useCapability(
  context: object,
  capability: string,
  options?: UseCapabilityOptions,
): void {
  const guard = guardFor(context, capability)
  const ledger = effectLedgerOf(context)
  // Validate/append the intent before private admission hooks debit budgets. Overflow or malformed
  // evidence therefore cannot consume quota and then fail the request.
  ledger?.append({ capability, ...options, phase: "intent" })
  guard.trackEffect?.(context, false)
  guard.onUse?.({ capability, method: guard.method, path: guard.path })
}

/** Record the terminal outcome of an already-admitted capability without debiting admission twice. */
export function recordCapabilityOutcome(
  context: object,
  capability: string,
  options: CapabilityOutcomeOptions,
): void {
  const guard = guardFor(context, capability)
  const ledger = effectLedgerOf(context)
  ledger?.append({ capability, ...options })
  if (options.phase === "committed" || options.phase === "compensated") {
    guard.trackEffect?.(context, true)
  } else {
    guard.trackEffect?.(context, false)
  }
}
