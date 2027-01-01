import { describe, expect, test } from "bun:test"
import { defineStateMachine, verifyStateMachine } from "../../verify-core/src/index.ts"
import { createDurableEffectJournal } from "../src/durable-effect/journal.ts"
import { MemoryDurableEffectStore } from "../src/durable-effect/memory.ts"

// The transition table is observed on the real journal and store, seeded once per state.
const STATES = ["absent", "admission", "executing", "committed", "failed", "unknown"] as const
const EVENTS = ["intent", "executing", "committed", "failedUnbegun", "failedBegun"] as const
type State = (typeof STATES)[number]
type Event = (typeof EVENTS)[number]

async function observe(state: State, event: Event): Promise<{ to: State; accepted: boolean }> {
  const store = new MemoryDurableEffectStore()
  if (state !== "absent")
    store.create({
      effectId: "e",
      capability: "payments.charge",
      state,
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    })
  const journal = createDurableEffectJournal({ store, now: () => 2, allowMemoryStore: true })
  let accepted = true
  try {
    if (event === "intent") await journal.intent({ effectId: "e", capability: "payments.charge" })
    else if (event === "executing") await journal.executing("e")
    else if (event === "committed") await journal.committed("e")
    else await journal.failed("e", { began: event === "failedBegun", errorCode: "boom" })
  } catch {
    accepted = false
  }
  return { to: store.get("e")?.state ?? "absent", accepted }
}

describe("durable effect journal proofs", () => {
  test("commit once, final states stay final", async () => {
    const table = new Map<string, { to: State; accepted: boolean }>()
    for (const state of STATES)
      for (const event of EVENTS) table.set(`${state}:${event}`, await observe(state, event))

    const machine = defineStateMachine<
      { s: State; starts: number; wasCommitted: boolean; wasFailed: boolean },
      Event
    >({
      id: "durable-effect",
      initial: { s: "absent", starts: 0, wasCommitted: false, wasFailed: false },
      events: EVENTS,
      transition: (state, event) => {
        const step = table.get(`${state.s}:${event}`)
        if (step === undefined) throw new Error(`unobserved transition ${state.s}:${event}`)
        const started = event === "executing" && step.accepted
        return {
          s: step.to,
          starts: Math.min(2, state.starts + (started ? 1 : 0)),
          wasCommitted: state.wasCommitted || step.to === "committed",
          wasFailed: state.wasFailed || step.to === "failed",
        }
      },
      invariants: {
        executesAtMostOnce: ({ starts }) => starts <= 1,
        committedStaysCommitted: ({ s, wasCommitted }) => !wasCommitted || s === "committed",
        failedStaysFailed: ({ s, wasFailed }) => !wasFailed || s === "failed",
      },
    })
    expect(
      verifyStateMachine(machine)
        .obligations.filter((o) => o.status !== "proved")
        .map((o) => `${o.id} ${JSON.stringify(o.counterexample)}`),
    ).toEqual([])
  })
})
