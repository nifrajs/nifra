import { describe, expect, test } from "bun:test"
import type { CapabilityDescriptor } from "@nifrajs/agent/registry"
import {
  admitCapability,
  assertAdmitted,
  ChildVectorTracker,
  type HostPolicy,
  PolicyError,
} from "../src/orchestration/policy.ts"

const basePolicy: HostPolicy = {
  allowedKinds: ["tool"],
  allowedCapabilities: ["read", "write"],
  minIsolation: "process",
  requireApproval: true,
}

const baseDescriptor: CapabilityDescriptor = {
  descriptorVersion: 1,
  kind: "tool",
  name: "tool.read",
  version: "1.0.0",
  schemaDigest: "0".repeat(64),
  requiredCapabilities: ["read"],
  approval: { kind: "required" },
  retry: "none",
  idempotency: "none",
  isolation: "process",
}

describe("host orchestration policy", () => {
  test("admits descriptors meeting or exceeding the policy floor", () => {
    expect(admitCapability(basePolicy, baseDescriptor)).toEqual({ ok: true })
    expect(
      admitCapability(basePolicy, {
        ...baseDescriptor,
        isolation: "sandbox",
      }),
    ).toEqual({ ok: true })
    expect(
      admitCapability(
        { ...basePolicy, requireApproval: false },
        { ...baseDescriptor, approval: { kind: "none" } },
      ),
    ).toEqual({ ok: true })
  })

  test("rejects disallowed kinds, capabilities, weaker isolation, and approval downgrades", () => {
    expect(admitCapability(basePolicy, { ...baseDescriptor, kind: "extension" })).toEqual({
      ok: false,
      code: "kind_not_allowed",
    })

    expect(
      admitCapability(basePolicy, {
        ...baseDescriptor,
        requiredCapabilities: ["read", "network"],
      }),
    ).toEqual({ ok: false, code: "capability_not_allowed" })

    expect(admitCapability(basePolicy, { ...baseDescriptor, isolation: "inherit" })).toEqual({
      ok: false,
      code: "isolation_too_weak",
    })

    expect(admitCapability(basePolicy, { ...baseDescriptor, approval: { kind: "none" } })).toEqual({
      ok: false,
      code: "approval_downgrade",
    })
  })

  test("assertAdmitted passes on admission and throws PolicyError on refusal", () => {
    expect(() => assertAdmitted(basePolicy, baseDescriptor)).not.toThrow()
    let caught: unknown
    try {
      assertAdmitted(basePolicy, { ...baseDescriptor, isolation: "inherit" })
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(PolicyError)
    if (caught instanceof PolicyError) {
      expect(caught.name).toBe("PolicyError")
      expect(caught.code).toBe("isolation_too_weak")
      expect(caught.message).toBe("host policy: isolation_too_weak")
    }
  })

  test("ChildVectorTracker allocates strictly increasing vectors per run and releases cleanly", () => {
    const tracker = new ChildVectorTracker()
    expect(tracker.last("run-a")).toBe(-1)
    expect(tracker.open("run-a")).toBe(0)
    expect(tracker.open("run-a")).toBe(1)
    expect(tracker.last("run-a")).toBe(1)

    expect(tracker.last("run-b")).toBe(-1)
    expect(tracker.open("run-b")).toBe(0)
    expect(tracker.last("run-a")).toBe(1)

    tracker.release("run-a")
    tracker.release("run-a")
    expect(tracker.last("run-a")).toBe(-1)
    expect(tracker.open("run-a")).toBe(0)
    expect(tracker.last("run-b")).toBe(0)
  })
})
