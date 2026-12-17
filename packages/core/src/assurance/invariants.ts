import type { InvariantSetupResult, InvariantsConfig } from "./contracts.ts"

const INVARIANT_FUNCTIONS = [
  "executor",
  "setup",
  "prepareRequest",
  "isRejected",
  "include",
] as const

/** Validate configured invariant callbacks and witnesses. */
export function assertInvariantsConfig(invariants: InvariantsConfig): void {
  if (invariants === null || typeof invariants !== "object") {
    throw new TypeError("route assurance: invariants must be an object")
  }
  for (const name of INVARIANT_FUNCTIONS) {
    const value: unknown = invariants[name]
    if (value !== undefined && typeof value !== "function") {
      throw new TypeError(
        name === "executor"
          ? "route assurance: invariant executor must be a function"
          : `route assurance: invariants.${name} must be a function`,
      )
    }
  }
  if (invariants.executor === undefined && invariants.setup === undefined) {
    throw new TypeError("route assurance: invariants needs an executor or a setup")
  }
  assertWitnesses(invariants.witnesses, "invariants.witnesses")
  const max = invariants.maxMutationsPerInput
  if (max !== undefined && (!Number.isSafeInteger(max) || max < 1)) {
    throw new RangeError(
      "route assurance: invariants.maxMutationsPerInput must be a positive integer",
    )
  }
}

function assertWitnesses(witnesses: unknown, label: string): void {
  if (witnesses === undefined) return
  if (witnesses === null || typeof witnesses !== "object" || Array.isArray(witnesses)) {
    throw new TypeError(`route assurance: ${label} must map "METHOD /path" to a witness`)
  }
  for (const [key, witness] of Object.entries(witnesses)) {
    if (witness === null || typeof witness !== "object" || Array.isArray(witness)) {
      throw new TypeError(`route assurance: ${label}[${JSON.stringify(key)}] must be an object`)
    }
  }
}

/** One L4 run's options once `invariants.setup` has provisioned its target. */
export interface AppliedInvariantSetup {
  /** The config with the setup's executor, witnesses and prepareRequest merged over it. */
  readonly invariants: InvariantsConfig
  /** The `"METHOD /path"` witness keys the setup returned, in its order. */
  readonly setupWitnesses: readonly string[]
}

/** Merge what `invariants.setup` returned over the static `invariants`, validating it the way `defineAssuranceConfig` validates the static fields: its executor and prepareRequest replace the static ones, and its witnesses are merged over theirs, a key in both taking the setup's. */
export function applyInvariantSetup(
  invariants: InvariantsConfig,
  result: InvariantSetupResult | undefined,
): AppliedInvariantSetup {
  if (result === undefined) return Object.freeze({ invariants, setupWitnesses: [] })
  if (result === null || typeof result !== "object" || Array.isArray(result)) {
    throw new TypeError("route assurance: invariants.setup() must resolve to an object or nothing")
  }
  for (const name of ["executor", "prepareRequest", "teardown"] as const) {
    const value: unknown = result[name]
    if (value !== undefined && typeof value !== "function") {
      throw new TypeError(`route assurance: invariants.setup().${name} must be a function`)
    }
  }
  assertWitnesses(result.witnesses, "invariants.setup().witnesses")
  const setupWitnesses = Object.freeze(Object.keys(result.witnesses ?? {}))
  const merged: InvariantsConfig = {
    ...invariants,
    ...(result.executor === undefined ? undefined : { executor: result.executor }),
    ...(result.prepareRequest === undefined
      ? undefined
      : { prepareRequest: result.prepareRequest }),
    ...(result.witnesses === undefined
      ? undefined
      : { witnesses: Object.freeze({ ...invariants.witnesses, ...result.witnesses }) }),
  }
  return Object.freeze({ invariants: Object.freeze(merged), setupWitnesses })
}

/** Freeze the verified invariant configuration. */
export function frozenInvariantsConfig(invariants: InvariantsConfig): InvariantsConfig {
  const witnesses = invariants.witnesses
  return Object.freeze(
    witnesses === undefined
      ? { ...invariants }
      : { ...invariants, witnesses: Object.freeze({ ...witnesses }) },
  )
}
