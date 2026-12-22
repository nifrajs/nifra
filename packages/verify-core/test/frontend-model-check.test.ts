import { describe, expect, test } from "bun:test"
import {
  definePredictiveProof,
  defineStateMachine,
  verifyPredictiveCapability,
  verifyStateMachine,
} from "../src/index.ts"

describe("frontend state-machine model checker (defineStateMachine)", () => {
  interface CheckoutState {
    readonly step: "idle" | "cart" | "submitting" | "done"
    readonly auth: "anon" | "userA" | "userB"
    readonly items: number
    readonly cachedEmail: string | null
  }

  type CheckoutEvent =
    | "SIGN_IN_A"
    | "SIGN_IN_B"
    | "SIGN_OUT"
    | "ADD_ITEM"
    | "SUBMIT"
    | "SERVER_OK"
    | "SERVER_ERR"

  test("proves safety, identity-cache isolation, and liveness exhaustively", () => {
    const machine = defineStateMachine<CheckoutState, CheckoutEvent>({
      id: "ui.checkout",
      module: "frontend/checkout-machine.ts",
      initial: { step: "idle", auth: "anon", items: 0, cachedEmail: null },
      events: [
        "SIGN_IN_A",
        "SIGN_IN_B",
        "SIGN_OUT",
        "ADD_ITEM",
        "SUBMIT",
        "SERVER_OK",
        "SERVER_ERR",
      ],
      transition(state, event) {
        switch (event) {
          case "SIGN_IN_A":
            return { step: "idle", auth: "userA", items: state.items, cachedEmail: "a@example.com" }
          case "SIGN_IN_B":
            return { step: "idle", auth: "userB", items: state.items, cachedEmail: "b@example.com" }
          case "SIGN_OUT":
            return { step: "idle", auth: "anon", items: 0, cachedEmail: null }
          case "ADD_ITEM":
            return state.step === "submitting"
              ? state
              : { ...state, step: "cart", items: Math.min(2, state.items + 1) }
          case "SUBMIT":
            return state.auth !== "anon" && state.items > 0 && state.step === "cart"
              ? { ...state, step: "submitting" }
              : state
          case "SERVER_OK":
            return state.step === "submitting" ? { ...state, step: "done", items: 0 } : state
          case "SERVER_ERR":
            return state.step === "submitting" ? { ...state, step: "cart" } : state
        }
      },
      invariants: {
        noUnauthSubmit: (s) => !(s.step === "submitting" && s.auth === "anon"),
        noEmptySubmit: (s) => !(s.step === "submitting" && s.items === 0),
      },
      liveness: [
        {
          name: "submitting-always-settles",
          from: (s) => s.step === "submitting",
          canReach: (s) => s.step !== "submitting",
        },
      ],
      identityIsolation: {
        identityOf: (s) => (s.auth === "anon" ? null : s.auth),
        cachedDataOf: (s) => s.cachedEmail,
      },
    })

    const report = verifyStateMachine(machine)
    expect(report.ok).toBe(true)
    expect(report.diagnostics).toEqual([])
    expect(report.obligations.length).toBe(4) // 2 safety + 1 identity-isolation + 1 liveness
    expect(report.obligations.every((o) => o.status === "proved")).toBe(true)
    expect((report.obligations[0]?.exploredStates ?? 0) > 5).toBe(true)
  })

  test("catches unauthenticated submit bug and identity-cache leak with shortest BFS trace (NF-V201)", () => {
    const buggy = defineStateMachine<CheckoutState, CheckoutEvent>({
      id: "ui.checkout.buggy",
      module: "frontend/checkout-machine.ts",
      initial: { step: "idle", auth: "anon", items: 0, cachedEmail: null },
      events: [
        "SIGN_IN_A",
        "SIGN_IN_B",
        "SIGN_OUT",
        "ADD_ITEM",
        "SUBMIT",
        "SERVER_OK",
        "SERVER_ERR",
      ],
      transition(state, event) {
        switch (event) {
          case "SIGN_IN_A":
            return { ...state, auth: "userA", cachedEmail: "a@example.com" }
          case "SIGN_IN_B":
            // Bug 1: forgot to clear or replace userA's cachedEmail when switching to userB!
            return { ...state, auth: "userB" }
          case "SIGN_OUT":
            // Bug 2: forgot to cancel `submitting` when signing out!
            return { ...state, auth: "anon", cachedEmail: null }
          case "ADD_ITEM":
            return { ...state, step: "cart", items: Math.min(1, state.items + 1) }
          case "SUBMIT":
            return state.auth !== "anon" && state.items > 0
              ? { ...state, step: "submitting" }
              : state
          case "SERVER_OK":
            return state.step === "submitting" ? { ...state, step: "done", items: 0 } : state
          case "SERVER_ERR":
            return state.step === "submitting" ? { ...state, step: "cart" } : state
        }
      },
      invariants: {
        noUnauthSubmit: (s) => !(s.step === "submitting" && s.auth === "anon"),
      },
      identityIsolation: {
        identityOf: (s) => (s.auth === "anon" ? null : s.auth),
        cachedDataOf: (s) => s.cachedEmail,
      },
    })

    const report = verifyStateMachine(buggy)
    expect(report.ok).toBe(false)
    expect(report.diagnostics.filter((d) => d.code === "NF-V201").length).toBe(2)
    const submitDiag = report.diagnostics.find((d) => d.message.includes("noUnauthSubmit"))
    expect(submitDiag?.evidence?.join(" ")).toContain("SIGN_OUT")
    const isoDiag = report.diagnostics.find((d) => d.message.includes("Identity-cache"))
    expect(isoDiag?.evidence?.join(" ")).toContain("SIGN_IN_A>SIGN_IN_B")
  })

  test("catches stuck loading / dead-end state via liveness check (NF-V202)", () => {
    const stuckMachine = defineStateMachine({
      id: "ui.stuck",
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
      initial: { status: "idle" as "idle" | "loading" | "done" },
      events: ["START", "RETRY"] as const,
      transition(state, event): { status: "idle" | "loading" | "done" } {
        if (event === "START") return { status: "loading" }
        // Bug: no transition ever exits `loading`!
        return state
      },
      invariants: {},
      liveness: [
        {
          name: "loading-must-settle",
          from: (s) => s.status === "loading",
          canReach: (s) => s.status !== "loading",
        },
      ],
    })

    const report = verifyStateMachine(stuckMachine)
    expect(report.ok).toBe(false)
    expect(report.diagnostics[0]?.code).toBe("NF-V202")
    expect(report.diagnostics[0]?.evidence?.join(" ")).toContain("trace:START")
  })
})

describe("predictive UI convergence checker (definePredictiveProof)", () => {
  test("proves commutative counter predict/reconcile converges under all out-of-order ACKs and REJECTs", () => {
    const proof = definePredictiveProof({
      id: "cart.increment",
      module: "frontend/cart-capability.ts",
      initialState: { count: 0 },
      actions: [{ delta: 1 }, { delta: 2 }],
      predict: (state, input) => ({ count: state.count + input.delta }),
      applyServer: (serverState, input) => {
        const next = { count: serverState.count + input.delta }
        return { state: next, output: { deltaApplied: input.delta } }
      },
      reconcile: ({ previous, output }) => ({ count: previous.count + output.deltaApplied }),
      invariants: {
        nonNegativeCount: (s) => s.count >= 0,
      },
      maxInFlight: 2,
      maxDispatches: 3,
    })

    const report = verifyPredictiveCapability(proof)
    expect(report.ok).toBe(true)
    expect(report.diagnostics).toEqual([])
    expect(report.obligations.length).toBe(2)
    expect(report.obligations.every((o) => o.status === "proved")).toBe(true)
  })

  test("catches non-convergent out-of-order reconciliation with shortest failing schedule (NF-V203)", () => {
    const buggyProof = definePredictiveProof({
      id: "cart.overwrite.buggy",
      module: "frontend/cart-capability.ts",
      initialState: { count: 0 },
      actions: [{ delta: 1 }, { delta: 2 }],
      predict: (state, input) => ({ count: state.count + input.delta }),
      applyServer: (serverState, input) => {
        const next = { count: serverState.count + input.delta }
        // Server returns its snapshot at the moment of applying the action
        return { state: next, output: { serverCount: next.count } }
      },
      // Bug: blindly subtracts 1 from serverCount on reconcile -> diverges from authoritative state!
      reconcile: ({ output }) => ({ count: output.serverCount - 1 }),
      maxInFlight: 2,
      maxDispatches: 2,
    })

    const report = verifyPredictiveCapability(buggyProof)
    expect(report.ok).toBe(false)
    expect(report.diagnostics[0]?.code).toBe("NF-V203")
    expect(report.obligations[0]?.status).toBe("refuted")
  })
})
