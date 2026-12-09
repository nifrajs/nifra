import { describe, expect, test } from "bun:test"
import { defineFaultProfile, referenceFaultProfile, runFaultProfile } from "../src/fault-profile.ts"

describe("fault profiles", () => {
  test("runs the reference profile through the deterministic lab", async () => {
    const result = await runFaultProfile(referenceFaultProfile, { seed: 17 })
    expect(result.ok).toBe(true)
    expect(result.scenarios).toHaveLength(1)
    expect(result.scenarios[0]?.replay.seed).toBe(17)
  })

  test("rejects duplicate scenario ids", () => {
    expect(() =>
      defineFaultProfile({
        name: "duplicate",
        scenarios: [
          {
            id: "same",
            name: "same-one",
            description: "one",
            execute: () => {},
            verify: () => true,
          },
          {
            id: "same",
            name: "same-two",
            description: "two",
            execute: () => {},
            verify: () => true,
          },
        ],
      }),
    ).toThrow("duplicate scenario id")
  })

  test("validates profile name, scenarios, faults, and scenario fields", () => {
    const validScenario = {
      id: "s-1",
      name: "one",
      description: "valid",
      execute: () => {},
      verify: () => true,
    }
    expect(() => defineFaultProfile({ name: "Bad Name", scenarios: [validScenario] })).toThrow(
      /invalid name/,
    )
    expect(() => defineFaultProfile({ name: "empty", scenarios: [] })).toThrow(
      /at least one scenario/,
    )
    expect(() =>
      defineFaultProfile({
        name: "bad-point",
        scenarios: [validScenario],
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        faults: [{ point: "network" as never, kind: "tool-error" }],
      }),
    ).toThrow(/invalid trajectory fault point/)
    expect(() =>
      defineFaultProfile({
        name: "bad-kind",
        scenarios: [validScenario],
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        faults: [{ point: "tool", kind: "cosmic-ray" as never }],
      }),
    ).toThrow(/invalid trajectory fault kind/)
    expect(() =>
      defineFaultProfile({
        name: "bad-occ",
        scenarios: [validScenario],
        faults: [{ point: "tool", kind: "tool-error", occurrence: 0 }],
      }),
    ).toThrow(/occurrence must be positive/)
    expect(() =>
      defineFaultProfile({
        name: "dup-fault",
        scenarios: [validScenario],
        faults: [
          { point: "tool", kind: "tool-error" },
          { point: "tool", kind: "tool-error", occurrence: 1 },
        ],
      }),
    ).toThrow(/duplicate trajectory fault/)
    expect(() =>
      defineFaultProfile({
        name: "bad-sid",
        scenarios: [{ ...validScenario, id: "BAD" }],
      }),
    ).toThrow(/invalid scenario id/)
    expect(() =>
      defineFaultProfile({
        name: "empty-desc",
        scenarios: [{ ...validScenario, description: "   " }],
      }),
    ).toThrow(/needs a description/)
    expect(() =>
      defineFaultProfile({
        name: "not-fn",
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        scenarios: [{ ...validScenario, verify: null as never }],
      }),
    ).toThrow(/is not executable/)
  })
})
