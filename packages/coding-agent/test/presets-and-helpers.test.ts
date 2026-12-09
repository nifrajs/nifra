import { describe, expect, test } from "bun:test"
import { DeploymentError } from "@nifrajs/agent"
import type { CapabilityDescriptor } from "@nifrajs/agent/registry"
import {
  createCiDeploymentAdapter,
  createLocalProcessDeploymentAdapter,
  createReplayDeploymentAdapter,
  DEPLOYMENT_REFERENCE_PROFILES,
} from "../src/deployment-adapters.ts"
import { memoryArtifactPort, noopArtifactPort } from "../src/orchestration/artifact-port.ts"
import { createStepCatalog, mergeStepCatalogs, stepVersion } from "../src/orchestration/catalog.ts"
import {
  admitCapability,
  assertAdmitted,
  ChildVectorTracker,
  type HostPolicy,
  PolicyError,
} from "../src/orchestration/policy.ts"
import { AGENT_PRESETS, createPresetSpec, getAgentPreset } from "../src/presets.ts"

describe("agent presets", () => {
  test("getAgentPreset returns each built-in preset and createPresetSpec builds valid specs", () => {
    for (const name of Object.keys(AGENT_PRESETS) as Array<keyof typeof AGENT_PRESETS>) {
      const preset = getAgentPreset(name)
      expect(preset.name).toBe(name)
      const spec = createPresetSpec(name, `Run ${name}`)
      expect(spec.role).toBe(preset.role)
      expect(spec.prompt).toBe(`Run ${name}`)
      expect(spec.capabilities).toEqual(preset.capabilities)
      expect(spec.maxDepth).toBe(preset.maxDepth)
      expect(spec.timeoutMs).toBe(preset.timeoutMs)
    }

    const custom = createPresetSpec("planner", "Plan it", "custom.id_1:a-b")
    expect(custom.id).toBe("custom.id_1:a-b")
  })

  test("createPresetSpec rejects empty, oversized prompts, and invalid ids", () => {
    expect(() => createPresetSpec("planner", "")).toThrow(TypeError)
    expect(() => createPresetSpec("planner", "x".repeat(16_385))).toThrow(TypeError)
    expect(() => createPresetSpec("planner", "ok", "BadUpper")).toThrow(TypeError)
    expect(() => createPresetSpec("planner", "ok", "1starts-with-digit")).toThrow(TypeError)
  })
})

describe("orchestration policy helpers", () => {
  const policy: HostPolicy = {
    allowedKinds: ["tool"],
    allowedCapabilities: ["read"],
    minIsolation: "process",
    requireApproval: true,
  }
  const goodDescriptor: CapabilityDescriptor = {
    descriptorVersion: 1,
    name: "tool.read",
    kind: "tool",
    version: "1.0.0",
    schemaDigest: "a".repeat(64),
    requiredCapabilities: ["read"],
    isolation: "sandbox",
    approval: { kind: "required" },
    retry: "none",
    idempotency: "none",
  }

  test("assertAdmitted passes for valid descriptors and throws PolicyError otherwise", () => {
    expect(admitCapability(policy, goodDescriptor)).toEqual({ ok: true })
    expect(() => assertAdmitted(policy, goodDescriptor)).not.toThrow()

    const badKind: CapabilityDescriptor = { ...goodDescriptor, kind: "deployment-adapter" }
    expect(() => assertAdmitted(policy, badKind)).toThrow(PolicyError)
    try {
      assertAdmitted(policy, badKind)
    } catch (error) {
      expect(error).toBeInstanceOf(PolicyError)
      expect((error as PolicyError).code).toBe("kind_not_allowed")
    }

    const badCap: CapabilityDescriptor = { ...goodDescriptor, requiredCapabilities: ["write"] }
    expect(admitCapability(policy, badCap)).toEqual({ ok: false, code: "capability_not_allowed" })

    const badIso: CapabilityDescriptor = { ...goodDescriptor, isolation: "inherit" }
    expect(admitCapability(policy, badIso)).toEqual({ ok: false, code: "isolation_too_weak" })

    const badApproval: CapabilityDescriptor = { ...goodDescriptor, approval: { kind: "none" } }
    expect(admitCapability(policy, badApproval)).toEqual({ ok: false, code: "approval_downgrade" })
  })

  test("ChildVectorTracker allocates monotonic vectors, reports last, and releases", () => {
    const tracker = new ChildVectorTracker()
    expect(tracker.last("run-1")).toBe(-1)
    expect(tracker.open("run-1")).toBe(0)
    expect(tracker.last("run-1")).toBe(0)
    expect(tracker.open("run-1")).toBe(1)
    expect(tracker.last("run-1")).toBe(1)
    tracker.release("run-1")
    expect(tracker.last("run-1")).toBe(-1)
  })
})

describe("orchestration artifact port & catalog helpers", () => {
  test("noopArtifactPort hashes without retaining and memoryArtifactPort enforces bounds", async () => {
    const ctx = { planDigest: "p".repeat(64), nodeId: "n1", kind: "output" as const }
    const noop = noopArtifactPort()
    const ref1 = await noop.put(new TextEncoder().encode("abc"), ctx)
    expect(ref1.bytes).toBe(3)
    expect(ref1.id).toContain("n1:output:")

    expect(() => memoryArtifactPort({ maxBytes: 0 })).toThrow(RangeError)
    expect(() => memoryArtifactPort({ maxBytes: 1.5 })).toThrow(RangeError)

    const mem = memoryArtifactPort({ maxBytes: 4 })
    expect(mem.count).toBe(0)
    const ref2 = await mem.put(new Uint8Array([1, 2, 3]), ctx)
    expect(mem.count).toBe(1)
    expect(mem.get(ref2.id)).toEqual(new Uint8Array([1, 2, 3]))
    expect(mem.get("missing")).toBeUndefined()
    await expect(mem.put(new Uint8Array([4, 5]), ctx)).rejects.toThrow("byte budget exceeded")
  })

  test("StepCatalog has/get/keys/merge and stepVersion default", () => {
    const c1 = createStepCatalog({ a: { kind: "task", run: () => 1 } })
    const c2 = createStepCatalog({ b: { kind: "verify", version: 2, run: () => 2 } })
    expect(c1.has("a")).toBe(true)
    expect(c1.has("b")).toBe(false)
    expect(stepVersion(c1.get("a")!)).toBe(1)
    expect(stepVersion(c2.get("b")!)).toBe(2)
    const merged = mergeStepCatalogs(c1, c2)
    expect(merged.has("a")).toBe(true)
    expect(merged.has("b")).toBe(true)
    expect(merged.keys).toEqual(["a", "b"])
  })
})

describe("deployment reference adapters", () => {
  test("factory helpers return profiles and enforce lifecycle transitions and abort signals", () => {
    const local = createLocalProcessDeploymentAdapter()
    const ci = createCiDeploymentAdapter()
    const replay = createReplayDeploymentAdapter()

    expect(local.capabilityReport()).toEqual(DEPLOYMENT_REFERENCE_PROFILES.localProcess)
    expect(ci.capabilityReport()).toEqual(DEPLOYMENT_REFERENCE_PROFILES.ci)
    expect(replay.capabilityReport()).toEqual(DEPLOYMENT_REFERENCE_PROFILES.replay)

    const ac = new AbortController()
    const plan = { deploymentId: "dep-1", adapterId: "local-process" } as Parameters<
      typeof local.prepare
    >[0]["plan"]
    const authority = {
      workspaceMaxBytes: 1024,
      cancellation: "cooperative" as const,
      hostileCodeIsolation: "none" as const,
    }

    // Inspect unknown throws invalid_transition
    expect(() => local.inspect({ deploymentId: "dep-1", signal: ac.signal })).toThrow(
      DeploymentError,
    )
    // Start before prepare throws invalid_transition
    expect(() =>
      local.start({
        deploymentId: "dep-1",
        preparedRef: "dep-1:prepared",
        authority,
        signal: ac.signal,
      }),
    ).toThrow(DeploymentError)
    // Cancel before prepare throws invalid_transition
    expect(() => local.cancel({ deploymentId: "dep-1", signal: ac.signal })).toThrow(
      DeploymentError,
    )

    const prepared = local.prepare({ plan, authority, signal: ac.signal })
    expect(prepared.state).toBe("prepared")
    // Double prepare throws invalid_transition
    expect(() => local.prepare({ plan, authority, signal: ac.signal })).toThrow(DeploymentError)
    // Inspect while prepared has no handleRef
    expect(local.inspect({ deploymentId: "dep-1", signal: ac.signal }).handleRef).toBeUndefined()
    // Start with wrong preparedRef throws invalid_transition
    expect(() =>
      local.start({ deploymentId: "dep-1", preparedRef: "wrong", authority, signal: ac.signal }),
    ).toThrow(DeploymentError)

    const started = local.start({
      deploymentId: "dep-1",
      preparedRef: prepared.preparedRef,
      authority,
      signal: ac.signal,
    })
    expect(started.state).toBe("running")
    expect(local.inspect({ deploymentId: "dep-1", signal: ac.signal }).handleRef).toBe(
      "dep-1:handle",
    )

    const cancelled = local.cancel({ deploymentId: "dep-1", signal: ac.signal })
    expect(cancelled.state).toBe("cancelled")
    // Double cancel throws invalid_transition
    expect(() => local.cancel({ deploymentId: "dep-1", signal: ac.signal })).toThrow(
      DeploymentError,
    )

    const disposed = local.dispose({ deploymentId: "dep-1", signal: ac.signal })
    expect(disposed.state).toBe("disposed")

    // Aborted signal throws DeploymentError("cancelled")
    ac.abort()
    expect(() => ci.prepare({ plan, authority, signal: ac.signal })).toThrow(DeploymentError)
  })
})
