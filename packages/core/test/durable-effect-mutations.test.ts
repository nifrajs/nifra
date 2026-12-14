import { describe, expect, test } from "bun:test"
import {
  createDurableEffectJournal,
  DurableEffectTransitionError,
  MemoryDurableEffectStore,
  reconcileEffectsPage,
} from "../src/durable-effect.ts"
import type { DurableEffectRecord, DurableEffectStore } from "../src/internal/durable-types.ts"

describe("durable-effect mutation boundaries", () => {
  test("current rejects malformed effectIds with TypeError before hitting the store", async () => {
    let getCalls = 0
    const store: DurableEffectStore = {
      durability: "durable",
      create: () => true,
      get: () => {
        getCalls++
        return undefined
      },
      transition: () => true,
    }
    const journal = createDurableEffectJournal({ store, now: () => 100 })
    await expect(journal.executing("bad effect id")).rejects.toThrow(TypeError)
    await expect(journal.committed("x".repeat(65))).rejects.toThrow(TypeError)
    expect(getCalls).toBe(0)
  })

  test("transition and failed reject illegal protocol transitions before calling store.transition", async () => {
    let transitionCalls = 0
    const records = new Map<string, DurableEffectRecord>([
      [
        "eff-admission",
        {
          effectId: "eff-admission",
          capability: "db.write",
          state: "admission",
          createdAt: 100,
          updatedAt: 100,
          version: 1,
        },
      ],
      [
        "eff-committed",
        {
          effectId: "eff-committed",
          capability: "db.write",
          state: "committed",
          createdAt: 100,
          updatedAt: 100,
          version: 2,
        },
      ],
    ])
    const permissiveStore: DurableEffectStore = {
      durability: "durable",
      create: () => true,
      get: (id) => records.get(id),
      transition: () => {
        transitionCalls++
        return true
      },
    }
    const journal = createDurableEffectJournal({ store: permissiveStore, now: () => 200 })
    await expect(journal.committed("eff-admission")).rejects.toThrow(DurableEffectTransitionError)
    expect(transitionCalls).toBe(0)
  })

  test("reconcileEffectsPage succeeds without an observer when stale findings exist", async () => {
    const store = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({
      store,
      allowMemoryStore: true,
      now: () => 100,
    })
    await journal.intent({ effectId: "eff-stale", capability: "db.write" })
    const page = await reconcileEffectsPage(store, { staleBefore: 200 })
    expect(page.findings).toHaveLength(1)
    expect(page.findings[0]?.effectId).toBe("eff-stale")
  })
})
