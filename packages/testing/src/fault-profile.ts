import {
  type FailureDirective,
  type FailureEvidence,
  type FailureReplay,
  type FailureScenario,
  runFailureScenario,
} from "./failure-lab.ts"

/** A named adapter profile composed from the deterministic failure laboratory. */
export interface FaultProfile {
  readonly name: string
  readonly scenarios: readonly FaultProfileScenario[]
  /** Optional trajectory faults consumed by the agent trajectory harness. */
  readonly faults?: readonly FaultProfileFault[]
  /** Existing deterministic failure-lab schedule shared by trajectory runs. */
  readonly schedule?: readonly FailureDirective[]
}

export type FaultProfileFaultKind =
  | "tool-error"
  | "malformed-model-output"
  | "budget-pressure"
  | "approval-denial"
  | "cancellation"

export interface FaultProfileFault {
  readonly point: "model" | "tool" | "effect"
  readonly kind: FaultProfileFaultKind
  readonly occurrence?: number
}

export interface FaultProfileScenario extends FailureScenario<unknown> {
  readonly id: string
  readonly description: string
}

export interface FaultProfileScenarioReport {
  readonly id: string
  readonly description: string
  readonly ok: boolean
  readonly replay: FailureReplay
  readonly evidence: readonly FailureEvidence[]
  readonly error?: { readonly name: string; readonly kind?: string }
}

export interface FaultProfileReport {
  readonly name: string
  readonly ok: boolean
  readonly scenarios: readonly FaultProfileScenarioReport[]
}

export interface RunFaultProfileOptions {
  readonly seed?: number
  readonly schedule?: readonly FailureDirective[]
}

const PROFILE_NAME = /^[a-z][a-z0-9._-]{0,127}$/

function validateProfile(profile: FaultProfile): FaultProfile {
  if (!PROFILE_NAME.test(profile.name)) {
    throw new TypeError(`fault profile: invalid name ${JSON.stringify(profile.name)}`)
  }
  if (!Array.isArray(profile.scenarios) || profile.scenarios.length === 0) {
    throw new TypeError("fault profile: at least one scenario is required")
  }
  if (profile.faults !== undefined) {
    const seenFaults = new Set<string>()
    for (const fault of profile.faults) {
      if (fault.point !== "model" && fault.point !== "tool" && fault.point !== "effect") {
        throw new TypeError("fault profile: invalid trajectory fault point")
      }
      if (
        ![
          "tool-error",
          "malformed-model-output",
          "budget-pressure",
          "approval-denial",
          "cancellation",
        ].includes(fault.kind)
      ) {
        throw new TypeError("fault profile: invalid trajectory fault kind")
      }
      if (
        fault.occurrence !== undefined &&
        (!Number.isSafeInteger(fault.occurrence) || fault.occurrence < 1)
      ) {
        throw new RangeError("fault profile: trajectory fault occurrence must be positive")
      }
      const identity = `${fault.point}:${fault.kind}:${fault.occurrence ?? 1}`
      if (seenFaults.has(identity))
        throw new Error(`fault profile: duplicate trajectory fault ${identity}`)
      seenFaults.add(identity)
    }
  }
  const ids = new Set<string>()
  const scenarios = profile.scenarios.map((scenario) => {
    if (!PROFILE_NAME.test(scenario.id)) {
      throw new TypeError(`fault profile: invalid scenario id ${JSON.stringify(scenario.id)}`)
    }
    if (ids.has(scenario.id)) {
      throw new Error(`fault profile: duplicate scenario id ${JSON.stringify(scenario.id)}`)
    }
    if (scenario.description.trim() === "") {
      throw new Error(`fault profile: scenario ${JSON.stringify(scenario.id)} needs a description`)
    }
    if (typeof scenario.execute !== "function" || typeof scenario.verify !== "function") {
      throw new TypeError(
        `fault profile: scenario ${JSON.stringify(scenario.id)} is not executable`,
      )
    }
    ids.add(scenario.id)
    return Object.freeze({
      ...scenario,
      description: scenario.description.trim(),
    })
  })
  const checkedProfile: {
    name: string
    scenarios: readonly FaultProfileScenario[]
    faults?: readonly FaultProfileFault[]
    schedule?: readonly FailureDirective[]
  } = {
    name: profile.name,
    scenarios: Object.freeze(scenarios),
  }
  if (profile.faults !== undefined) {
    checkedProfile.faults = Object.freeze(
      profile.faults.map((fault) => Object.freeze({ ...fault })),
    )
  }
  if (profile.schedule !== undefined) checkedProfile.schedule = Object.freeze([...profile.schedule])
  return Object.freeze(checkedProfile)
}

/** Validate and freeze a reusable fault profile. */
export function defineFaultProfile(profile: FaultProfile): FaultProfile {
  return validateProfile(profile)
}

/** Run every profile scenario with the same deterministic seed and failure schedule. */
export async function runFaultProfile(
  profile: FaultProfile,
  options: RunFaultProfileOptions = {},
): Promise<FaultProfileReport> {
  const checked = validateProfile(profile)
  const scenarios: FaultProfileScenarioReport[] = []
  for (const scenario of checked.scenarios) {
    const labOptions: { seed?: number; schedule: readonly FailureDirective[] } = {
      schedule: options.schedule ?? [],
    }
    if (options.seed !== undefined) labOptions.seed = options.seed
    const result = await runFailureScenario(scenario, labOptions)
    const entry: {
      id: string
      description: string
      ok: boolean
      replay: FailureReplay
      evidence: readonly FailureEvidence[]
      error?: { readonly name: string; readonly kind?: string }
    } = {
      id: scenario.id,
      description: scenario.description,
      ok: result.ok,
      replay: result.replay,
      evidence: result.evidence,
    }
    if (result.error !== undefined) entry.error = result.error
    scenarios.push(entry)
  }
  return Object.freeze({
    name: checked.name,
    ok: scenarios.every((scenario) => scenario.ok),
    scenarios: Object.freeze(scenarios),
  })
}

/** A small smoke profile for consumers that only need to verify the harness wiring. */
export const referenceFaultProfile = defineFaultProfile({
  name: "reference",
  scenarios: [
    {
      id: "checkpoint",
      name: "reference-checkpoint",
      description: "the reference adapter reaches a deterministic checkpoint",
      execute(lab) {
        lab.checkpoint("reference.checkpoint")
      },
      verify: () => true,
    },
  ],
})
