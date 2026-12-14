import { describe, expect, test } from "bun:test"
import {
  AGENT_PRESETS,
  type AgentPresetName,
  createPresetSpec,
  getAgentPreset,
} from "../src/presets.ts"

describe("agent presets", () => {
  const names: readonly AgentPresetName[] = [
    "planner",
    "implementer",
    "test-fixer",
    "reviewer",
    "security-reviewer",
    "final-verifier",
  ]

  test("returns frozen metadata for every built-in preset", () => {
    for (const name of names) {
      const preset = getAgentPreset(name)
      expect(preset).toBe(AGENT_PRESETS[name])
      expect(preset.name).toBe(name)
      expect(preset.role).toBe(name)
      expect(preset.summary.length).toBeGreaterThan(0)
      expect(preset.maxDepth).toBe(1)
      expect(preset.timeoutMs).toBeGreaterThan(0)
    }
    expect(getAgentPreset("planner").capabilities).toEqual(["read"])
    expect(getAgentPreset("implementer").capabilities).toEqual(["read", "write", "process"])
  })

  test("createPresetSpec builds a validated subagent spec with default and custom ids", () => {
    const withDefaultId = createPresetSpec("reviewer", "Check the diff")
    expect(withDefaultId.id.startsWith("reviewer-")).toBe(true)
    expect(withDefaultId.role).toBe("reviewer")
    expect(withDefaultId.prompt).toBe("Check the diff")
    expect(withDefaultId.capabilities).toEqual(["read", "process"])
    expect(withDefaultId.maxDepth).toBe(1)
    expect(withDefaultId.timeoutMs).toBe(240_000)

    const withCustomId = createPresetSpec("security-reviewer", "Audit auth", "sec.audit:1")
    expect(withCustomId.id).toBe("sec.audit:1")
    expect(withCustomId.role).toBe("security-reviewer")
  })

  test("createPresetSpec rejects empty prompts, oversized prompts, and invalid ids", () => {
    expect(() => createPresetSpec("planner", "")).toThrow("prompt is empty or too long")
    expect(() => createPresetSpec("planner", "x".repeat(16_385))).toThrow(
      "prompt is empty or too long",
    )
    expect(() => createPresetSpec("planner", "Plan it", "Bad_Id")).toThrow("id is invalid")
    expect(() => createPresetSpec("planner", "Plan it", "1starts-with-digit")).toThrow(
      "id is invalid",
    )
    expect(() => createPresetSpec("planner", "Plan it", `a${"b".repeat(64)}`)).toThrow(
      "id is invalid",
    )
  })
})
