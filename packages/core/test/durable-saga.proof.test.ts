import { describe, expect, test } from "bun:test"
import { createSagaEngine } from "../src/durable-saga/engine.ts"
import { MemorySagaStore } from "../src/durable-saga/memory.ts"

// Fails every saga write in turn on the real engine, either before it lands or after.
const STEPS = ["a", "b"] as const

interface Run {
  readonly writes: number
  readonly violations: readonly string[]
}

async function run(runThrows: boolean, faultAt: number, landed: boolean): Promise<Run> {
  const store = new MemorySagaStore()
  const apply = store.compareAndSet.bind(store)
  const committed = new Set<string>()
  let writes = 0
  let lostCommit = false
  store.compareAndSet = (input) => {
    writes++
    const record = (ok: boolean): boolean => {
      if (ok)
        for (const step of input.record.steps)
          if (step.state === "committed") committed.add(step.name)
      return ok
    }
    if (writes !== faultAt) return record(apply(input))
    const before = committed.size
    if (landed) record(apply(input))
    lostCommit = committed.size > before
    throw new Error("store connection lost")
  }

  const executed: string[] = []
  const compensated: string[] = []
  const engine = createSagaEngine({ store, allowMemoryStore: true })
  await engine
    .execute(
      {
        name: "order",
        compensators: {
          a: () => {
            compensated.push("a")
          },
          b: () => {
            compensated.push("b")
          },
        },
        async run(context) {
          for (const name of STEPS)
            await context.step(name, null, () => {
              executed.push(name)
            })
          if (runThrows) throw new Error("business failure")
        },
      },
      "s",
      null,
    )
    .catch(() => {})

  const record = store.get("s")
  const violations: string[] = []
  if (lostCommit && record?.state !== "compensated")
    violations.push(`lost commit acknowledgement left the saga ${record?.state}`)
  for (const step of record?.steps ?? []) {
    if (committed.has(step.name) && (step.state === "ambiguous" || step.state === "failed"))
      violations.push(`committed step ${step.name} became ${step.state}`)
    if (step.state === "compensated" && !compensated.includes(step.name))
      violations.push(`step ${step.name} recorded compensated without running`)
  }
  for (const name of STEPS) {
    const times = compensated.filter((done) => done === name).length
    if (times > 1) violations.push(`step ${name} compensated ${times} times`)
    if (times > 0 && !executed.includes(name))
      violations.push(`step ${name} compensated without executing`)
    if (record?.state === "compensated" && executed.includes(name) && times === 0)
      violations.push(`saga compensated but step ${name} was not undone`)
  }
  return { writes, violations }
}

describe("durable saga proofs", () => {
  test("a lost store write never rewrites or double-undoes a step", async () => {
    const found: string[] = []
    let cases = 0
    for (const runThrows of [false, true]) {
      const clean = await run(runThrows, 0, false)
      expect(clean.violations).toEqual([])
      for (let at = 1; at <= clean.writes; at++)
        for (const landed of [false, true]) {
          cases++
          const where = `${runThrows ? "rollback" : "success"} write ${at} ${landed ? "lost ack" : "refused"}`
          for (const violation of (await run(runThrows, at, landed)).violations)
            found.push(`${where}: ${violation}`)
        }
    }
    expect(cases).toBeGreaterThan(10)
    expect(found).toEqual([])
  })
})
