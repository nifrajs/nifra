import { describe, expect, it } from "bun:test"
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { server } from "@nifrajs/core"
import {
  autoExtractProjectProofs,
  buildResponseBoundPostcondition,
  discoverVerifiableModules,
  jsonSchemaToDomain,
  schemaToDomainRecord,
  synthesizeRepresentativeInputs,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifySaga,
  verifyStateMachine,
} from "../src/index.ts"

describe("Phase 1: schema-to-domain & representative input synthesis", () => {
  it("lowers JSON Schema primitives, enums, bounds, and objects into verify-core DomainType", () => {
    const schema = {
      type: "object",
      properties: {
        role: { type: "string", enum: ["admin", "member", "guest"] },
        amount: { type: "integer", minimum: 1, maximum: 500 },
        tenantId: { type: "string", minLength: 1 },
        active: { type: "boolean" },
      },
      required: ["role", "amount", "tenantId", "active"],
    } as const

    const record = schemaToDomainRecord(schema)
    expect(record).toBeDefined()
    expect(record?.role).toEqual({ kind: "enum", values: ["admin", "member", "guest"] })
    expect(record?.amount).toEqual({ kind: "int", min: 1, max: 500 })
    expect(record?.tenantId).toEqual({ kind: "string", nonEmpty: true })
    expect(record?.active).toEqual({ kind: "bool" })
    expect(jsonSchemaToDomain({ type: "array" })).toBeUndefined()
  })

  it("synthesizes bounded representative inputs and enforces integer bounds", () => {
    const inputs = synthesizeRepresentativeInputs(
      {
        type: "object",
        properties: {
          delta: { type: "integer", minimum: 0.5, maximum: 10 },
          sku: { type: "string", minLength: 1 },
        },
        required: ["delta", "sku"],
      },
      2,
    )
    expect(inputs.length).toBe(2)
    expect(inputs[0]).toEqual({ delta: 1, sku: "a" })
    expect(synthesizeRepresentativeInputs({ type: "integer", minimum: 5, maximum: 2 })).toEqual([])
  })

  it("builds SMT-compilable response bound postconditions and rejects unsafe parameter names", () => {
    const post = buildResponseBoundPostcondition(
      {
        type: "object",
        properties: { remaining: { type: "integer", minimum: 0 } },
        required: ["remaining"],
      },
      ["balance", "amount"],
    )
    expect(post).toBeDefined()
    expect(post?.(10, 4, { remaining: 6 })).toBe(true)
    expect(post?.(10, 12, { remaining: -2 })).toBe(false)

    // Rejects destructured/injection-shaped parameter names and collisions
    expect(
      buildResponseBoundPostcondition(
        { type: "object", properties: { remaining: { type: "integer", minimum: 0 } } },
        ["{ balance }", "amount"],
      ),
    ).toBeUndefined()
    expect(
      buildResponseBoundPostcondition(
        { type: "object", properties: { remaining: { type: "integer", minimum: 0 } } },
        ["a); process.exit(1); (b"],
      ),
    ).toBeUndefined()
    expect(
      buildResponseBoundPostcondition(
        { type: "object", properties: { remaining: { type: "integer", minimum: 0 } } },
        ["__result"],
      ),
    ).toBeUndefined()
  })
})

describe("Phase 1–3: directive-free discovery & zero-code backend/UI extraction", () => {
  it("discovers and auto-proves pure backend guards, pure sagas, UI state machines, and predictive UI without directives", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-auto-verify-"))
    try {
      await mkdir(join(dir, "backend"), { recursive: true })
      await mkdir(join(dir, "frontend"), { recursive: true })

      // Note: ZERO `"use nifra-verified"` directives and ZERO manual `define*Proof` code!
      await writeFile(
        join(dir, "backend", "policy.ts"),
        `
export interface Actor {
  readonly tenantId: string
  readonly role: "admin" | "member" | "guest"
}
export interface Resource {
  readonly tenantId: string
}
export function canAccessItem(actor: Actor, resource: Resource): boolean {
  return actor.role !== "guest" && actor.tenantId === resource.tenantId
}

export interface OrderSagaState {
  readonly reserved: boolean
  readonly charged: boolean
}
export function executeReserve(state: OrderSagaState): OrderSagaState {
  return { ...state, reserved: true }
}
export function compensateReserve(state: OrderSagaState): OrderSagaState {
  return { ...state, reserved: false }
}
export function executeCharge(state: OrderSagaState): OrderSagaState {
  return { ...state, charged: true }
}
export function compensateCharge(state: OrderSagaState): OrderSagaState {
  return { ...state, charged: false }
}
`,
        "utf8",
      )

      await writeFile(
        join(dir, "frontend", "flow.ts"),
        `
export interface FlowState {
  readonly authenticated: boolean
  readonly submitting: boolean
  readonly cacheTenant: string
}
export type FlowEvent = "SIGN_IN" | "SIGN_OUT" | "SUBMIT" | "DONE"

export function flowTransition(state: FlowState, event: FlowEvent): FlowState {
  if (event === "SIGN_IN") return { authenticated: true, submitting: false, cacheTenant: "t1" }
  if (event === "SIGN_OUT") return { authenticated: false, submitting: false, cacheTenant: "" }
  if (event === "SUBMIT") {
    return state.authenticated ? { ...state, submitting: true } : state
  }
  if (event === "DONE") return { ...state, submitting: false }
  return state
}

export interface CounterState {
  readonly count: number
}
export interface CounterAction {
  readonly delta: number
}
export function predictCounter(state: CounterState, action: CounterAction): CounterState {
  return { count: state.count + action.delta }
}
export function applyCounterServer(
  state: CounterState,
  action: CounterAction,
): { readonly state: CounterState; readonly output: { readonly delta: number } } {
  return { state: { count: state.count + action.delta }, output: { delta: action.delta } }
}
export function reconcileCounter(args: {
  readonly previous: CounterState
  readonly output: { readonly delta: number }
}): CounterState {
  return { count: args.previous.count + args.output.delta }
}
`,
        "utf8",
      )

      const app = server().post("/items", { capabilities: ["items.write"] }, () => ({ ok: true }))

      const discovered = await discoverVerifiableModules(dir)
      expect(discovered.pureModules.length).toBe(2)

      const extracted = await autoExtractProjectProofs(dir, { source: app })
      expect(extracted.coverage.stateMachinesAutoProved).toBe(1)
      expect(extracted.coverage.predictiveCapabilitiesAutoProved).toBe(1)

      const policy = extracted.proofs.find((p) => p.kind === "policy-proof")
      const machine = extracted.proofs.find((p) => p.kind === "state-machine")
      const predictive = extracted.proofs.find((p) => p.kind === "predictive-ui")
      const saga = extracted.proofs.find((p) => p.kind === "saga-proof")

      expect(policy).toBeDefined()
      expect(machine).toBeDefined()
      expect(predictive).toBeDefined()
      expect(saga).toBeDefined()

      if (machine?.kind === "state-machine") {
        const res = verifyStateMachine(machine)
        expect(res.ok).toBe(true)
      }
      if (predictive?.kind === "predictive-ui") {
        const res = verifyPredictiveCapability(predictive)
        expect(res.ok).toBe(true)
      }
      if (saga?.kind === "saga-proof") {
        const res = verifySaga(saga)
        expect(res.ok).toBe(true)
      }
      if (policy?.kind === "policy-proof") {
        const res = await verifyPolicyProof(policy)
        expect(res.ok).toBe(true)
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it("ignores symlinks and path-traversal roots during module discovery", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nifra-auto-sec-"))
    const outside = await mkdtemp(join(tmpdir(), "nifra-auto-outside-"))
    try {
      await writeFile(
        join(outside, "secret.ts"),
        `export function canLeak(): boolean { return true }\n`,
        "utf8",
      )
      await symlink(join(outside, "secret.ts"), join(dir, "linked.ts"))

      const discovered = await discoverVerifiableModules(dir, {
        roots: [".", "../nifra-auto-outside"],
      })
      expect(discovered.modules.length).toBe(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
      await rm(outside, { recursive: true, force: true })
    }
  })

  it("auto-extracts backend policy, UI state machine, and predictive UI from examples/verified-app", async () => {
    const exampleDir = resolve(import.meta.dir, "../../../examples/verified-app")
    const extracted = await autoExtractProjectProofs(exampleDir)
    expect(extracted.proofs.some((p) => p.kind === "policy-proof")).toBe(true)
    expect(extracted.proofs.some((p) => p.kind === "state-machine")).toBe(true)
    expect(extracted.proofs.some((p) => p.kind === "predictive-ui")).toBe(true)
  })
})
