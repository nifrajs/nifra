import { describe, expect, test } from "bun:test"
import { defineStateMachine, verifyStateMachine } from "../../verify-core/src/index.ts"
import {
  createStepCatalog,
  OrchestrationHost,
  OrchestrationStateError,
  type RunPlan,
} from "../src/orchestration/index.ts"

// The transition table is observed on the real host: each trace is replayed on a fresh instance.
const EVENTS = ["start", "pause", "resume", "cancel", "pass", "fail", "reject"] as const
type Event = (typeof EVENTS)[number]

interface Observed {
  readonly state: string
  readonly layer: number
  readonly inFlight: string
  readonly failureCode: string
  readonly completed: number
  readonly settled: boolean
  readonly pausedPending: boolean
  readonly rejected: boolean
  readonly ranPastRejection: boolean
  readonly thawed: boolean
}

const TERMINAL = new Set(["succeeded", "failed", "cancelled"])
const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0))
}

const plan: RunPlan = {
  version: 1,
  id: "p",
  nodes: [
    { id: "gate", kind: "verify", step: "gate" },
    { id: "work", kind: "task", step: "work", dependsOn: ["gate"] },
  ],
}

async function replay(trace: readonly Event[]): Promise<Observed> {
  let pending:
    | { id: string; resolve: (value: unknown) => void; reject: (error: Error) => void }
    | undefined
  const step = (id: string) => () =>
    new Promise<unknown>((resolve, reject) => {
      pending = { id, resolve, reject }
    })
  const host = new OrchestrationHost({
    catalog: createStepCatalog({
      gate: { kind: "verify", run: step("gate") },
      work: { kind: "task", run: step("work") },
    }),
  })
  const runId = await host.submit(plan)
  let settled = false
  void host.settled(runId).then(() => {
    settled = true
  })
  let pausedPending = false
  let rejected = false
  let ranPastRejection = false
  let thawed = false

  for (const event of trace) {
    const before = host.inspect(runId)
    try {
      if (event === "start") host.start(runId)
      else if (event === "cancel") host.cancel(runId)
      else if (event === "pause") {
        host.pause(runId)
        pausedPending = true
      } else if (event === "resume") {
        host.resume(runId)
        pausedPending = false
      } else if (pending !== undefined && (event !== "reject" || pending.id === "gate")) {
        const current = pending
        pending = undefined
        if (event === "reject") rejected = !TERMINAL.has(before.state)
        if (event === "fail") current.reject(new Error("step failed"))
        else current.resolve(event === "pass")
      }
    } catch (error) {
      if (!(error instanceof OrchestrationStateError) || error.code !== "E_ILLEGAL_TRANSITION")
        throw error
    }
    await flush()
    const after = host.inspect(runId)
    if (
      TERMINAL.has(before.state) &&
      (after.state !== before.state || after.counters.completed !== before.counters.completed)
    )
      thawed = true
    if (rejected && pending?.id === "work") ranPastRejection = true
  }

  const status = host.inspect(runId)
  const result = TERMINAL.has(status.state) ? await host.result(runId) : undefined
  return {
    state: status.state,
    layer: status.layerIndex,
    inFlight: pending?.id ?? "",
    failureCode: result?.failureCode ?? "",
    completed: status.counters.completed,
    settled,
    pausedPending,
    rejected,
    ranPastRejection,
    thawed,
  }
}

async function explore() {
  const table = new Map<string, Partial<Record<Event, Observed>>>()
  const first = new Map<string, readonly Event[]>()
  const initial = await replay([])
  const queue: (readonly Event[])[] = [[]]
  first.set(JSON.stringify(initial), [])
  // The queue grows while it is walked, which gives the breadth-first order.
  for (const trace of queue) {
    const key = JSON.stringify(await replay(trace))
    const row: Partial<Record<Event, Observed>> = {}
    table.set(key, row)
    for (const event of EVENTS) {
      const observed = await replay([...trace, event])
      const next = JSON.stringify(observed)
      row[event] = observed
      if (!first.has(next)) {
        first.set(next, [...trace, event])
        queue.push([...trace, event])
      }
    }
  }
  return { initial, table }
}

describe("orchestration run lifecycle proofs", () => {
  test("run transitions", async () => {
    const { initial, table } = await explore()
    const machine = defineStateMachine<Observed, Event>({
      id: "orchestration-run",
      initial,
      events: EVENTS,
      transition: (state, event) => {
        const next = table.get(JSON.stringify(state))?.[event]
        if (next === undefined) throw new Error(`unobserved transition on ${event}`)
        return next
      },
      invariants: {
        terminalFrozen: (s) => !s.thawed,
        settledIffTerminal: (s) => s.settled === TERMINAL.has(s.state),
        pausedRunDoesNotSucceed: (s) => s.state !== "succeeded" || !s.pausedPending,
        rejectedGateDoesNotSucceed: (s) => s.state !== "succeeded" || !s.rejected,
        nothingRunsPastRejectedGate: (s) => !s.ranPastRejection,
      },
      liveness: [{ name: "settles", from: () => true, canReach: (s) => TERMINAL.has(s.state) }],
    })
    const report = verifyStateMachine(machine)
    expect(table.size).toBeGreaterThan(10)
    expect(
      report.obligations
        .filter((o) => o.status !== "proved")
        .map((o) => `${o.id} ${JSON.stringify(o.counterexample)}`),
    ).toEqual([])
  }, 60_000)
})
