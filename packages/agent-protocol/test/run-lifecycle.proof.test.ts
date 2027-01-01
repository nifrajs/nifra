import { describe, expect, test } from "bun:test"
import {
  definePolicyProof,
  defineStateMachine,
  v,
  verifyPolicyProof,
  verifyStateMachine,
} from "../../verify-core/src/index.ts"
import {
  type ApprovalLifecycleState,
  BOUNDARY_COMMANDS,
  type BoundaryOp,
  coordinateIsFresh,
  coordinatesMatch,
  type DecisionCoordinate,
  type HandoffLifecycleState,
  nextApprovalState,
  nextHandoffState,
  vectorAdvances,
} from "../src/run-lifecycle.ts"

const OPS: readonly BoundaryOp[] = [
  "approve",
  "deny",
  "assign",
  "accept",
  "decline",
  "resolve",
  "expire",
  "cancel",
]

const refuted = (report: {
  readonly obligations: readonly {
    readonly id: string
    readonly status: string
    readonly counterexample?: unknown
  }[]
}) =>
  report.obligations
    .filter((o) => o.status !== "proved")
    .map((o) => `${o.id} ${o.status} ${JSON.stringify(o.counterexample)}`)

describe("decision boundary lifecycle proofs", () => {
  test("approval", () => {
    const machine = defineStateMachine<
      { s: ApprovalLifecycleState; via: string; left: boolean },
      BoundaryOp
    >({
      id: "approval",
      initial: { s: "pending", via: "", left: false },
      events: OPS,
      transition: (state, op) => {
        const next = nextApprovalState(state.s, op)
        if (next === undefined) return state
        return { s: next, via: op, left: state.left || state.s !== "pending" }
      },
      invariants: {
        approvedOnlyByApprove: ({ s, via }) => s !== "approved" || via === "approve",
        terminalNeverLeft: ({ left }) => !left,
      },
      liveness: [{ name: "settles", from: () => true, canReach: ({ s }) => s !== "pending" }],
    })
    expect(refuted(verifyStateMachine(machine))).toEqual([])
  })

  test("handoff", () => {
    const terminal = new Set<HandoffLifecycleState>([
      "declined",
      "resolved",
      "expired",
      "cancelled",
    ])
    const machine = defineStateMachine<
      { s: HandoffLifecycleState; engaged: boolean; left: boolean },
      BoundaryOp
    >({
      id: "handoff",
      initial: { s: "pending", engaged: false, left: false },
      events: OPS,
      transition: (state, op) => {
        const next = nextHandoffState(state.s, op)
        if (next === undefined) return state
        return {
          s: next,
          engaged: state.engaged || next === "assigned" || next === "accepted",
          left: state.left || terminal.has(state.s),
        }
      },
      invariants: {
        resolvedOnlyAfterEngagement: ({ s, engaged }) => s !== "resolved" || engaged,
        terminalNeverLeft: ({ left }) => !left,
        approveAndDenyNeverApply: ({ s }) =>
          nextHandoffState(s, "approve") === undefined && nextHandoffState(s, "deny") === undefined,
      },
      liveness: [{ name: "settles", from: () => true, canReach: ({ s }) => terminal.has(s) }],
    })
    expect(refuted(verifyStateMachine(machine))).toEqual([])
  })

  test("every boundary op is an advertised command", () => {
    const commands: readonly string[] = BOUNDARY_COMMANDS
    expect(OPS.filter((op) => !commands.includes(op))).toEqual([])
  })

  test.skipIf(Bun.which("z3") === null)("coordinate match, freshness, vector", async () => {
    const coordinate = v.object({
      runId: v.string(),
      nodeId: v.string(),
      capability: v.string(),
      requestId: v.string(),
      vector: v.real(),
      expiresAt: v.real(),
    })
    const match = definePolicyProof({
      id: "coordinatesMatch",
      domain: { a: coordinate, b: coordinate },
      guard: coordinatesMatch,
      invariants: {
        exactBoundary: (a: DecisionCoordinate, b: DecisionCoordinate, allowed: boolean) =>
          !allowed ||
          (a.runId === b.runId &&
            a.nodeId === b.nodeId &&
            a.capability === b.capability &&
            a.requestId === b.requestId &&
            a.vector === b.vector),
      },
    })
    const fresh = definePolicyProof({
      id: "coordinateIsFresh",
      domain: { coordinate: v.object({ expiresAt: v.real() }), now: v.real() },
      guard: coordinateIsFresh,
      invariants: {
        closedAtDeadline: (c: DecisionCoordinate, now: number, allowed: boolean) =>
          !allowed || now < c.expiresAt,
      },
    })
    for (const proof of [match, fresh]) expect(refuted(await verifyPolicyProof(proof))).toEqual([])
    // `Number.isSafeInteger` is outside the SMT subset, so the vector check is enumerated.
    const edges = [-1, 0, 1, 2, Number.MAX_SAFE_INTEGER, 2 ** 53, 1.5, Number.NaN, Infinity]
    for (const last of edges)
      for (const next of edges)
        if (vectorAdvances(last, next)) expect(Number.isSafeInteger(next) && next > last).toBe(true)
  })
})
