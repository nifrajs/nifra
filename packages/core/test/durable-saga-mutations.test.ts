import { describe, expect, test } from "bun:test"
import {
  createSagaEngine,
  defineSaga,
  MemorySagaStore,
  reconcileSagasPage,
  type SagaRecord,
} from "../src/durable-execution.ts"

describe("durable-saga boundary and retry invariants", () => {
  test("defineSaga freezes retry config and stops compensation on negative delay", async () => {
    const saga = defineSaga<Record<string, never>, { reserve: { id: string } }>({
      name: "freeze-test",
      retry: { maxAttempts: 2, backoffMs: () => -1 },
      async run() {},
      compensators: {
        reserve: async () => {
          throw new Error("boom")
        },
      },
    })
    expect(Object.isFrozen(saga.retry)).toBe(true)

    const store = new MemorySagaStore()
    store.create({
      sagaId: "k-neg",
      definition: "freeze-test",
      state: "compensating",
      input: {},
      steps: [
        {
          name: "reserve",
          effectId: "e1",
          compensationEffectId: "c1",
          state: "committed",
          compensationArgs: { id: "1" },
          attempts: 0,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    })
    const engine = createSagaEngine({ store, allowMemoryStore: true, now: () => 10 })
    await expect(engine.compensate(saga, "k-neg")).rejects.toThrow(
      "saga backoff must return a non-negative safe integer",
    )
  })

  test("reconcileSagasPage includes records at exact staleBefore boundary (updatedAt <= staleBefore)", async () => {
    const store = new MemorySagaStore()
    const base: SagaRecord = {
      sagaId: "exact-boundary",
      definition: "orders",
      state: "running",
      input: {},
      steps: [],
      createdAt: 1,
      updatedAt: 1_000,
      version: 1,
    }
    store.create(base)

    const before = await reconcileSagasPage(store, { staleBefore: 999 })
    expect(before.findings).toEqual([])
    const exact = await reconcileSagasPage(store, { staleBefore: 1_000 })
    expect(exact.findings.map((f) => f.sagaId)).toEqual(["exact-boundary"])
  })
})
