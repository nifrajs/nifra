import { describe, expect, test } from "bun:test"
import { defineTool } from "@nifrajs/core/tool-contract"
import { t } from "@nifrajs/schema"
import {
  type AgentDefinition,
  type AgentPorts,
  AgentResumeMismatchError,
  type AgentStateStore,
  createAgentState,
  MemoryAgentStateStore,
  resumeAgent,
  runAgent,
  scopeAgentStateStore,
} from "../src/index.ts"

const input = t.object({ prompt: t.string() })
const output = t.object({ answer: t.string() })

async function suspendedRun(turnId: string, store: AgentStateStore) {
  const ran = { tools: 0 }
  const tool = defineTool({
    name: "reference.pay",
    description: "Run an approved reference action.",
    input: t.object({ value: t.string() }),
    output: t.object({ ok: t.boolean() }),
    capability: "reference.pay",
    approval: { kind: "required" },
    execute: () => {
      ran.tools += 1
      return { ok: true }
    },
  })
  const agent: AgentDefinition<typeof input, typeof output> = {
    name: "reference-agent",
    instruction: "Return a concise answer.",
    input,
    output,
    tools: [tool],
  }
  let calls = 0
  const ports: AgentPorts = {
    state: store,
    capabilities: ["reference.pay"],
    model: {
      complete: () =>
        calls++ === 0
          ? { kind: "tool", name: "reference.pay", input: { value: "x" } }
          : { kind: "output", value: { answer: "done" } },
    },
  }
  const first = await runAgent(agent, { value: { prompt: "go" } }, ports, {
    state: createAgentState(turnId),
  })
  if (first.status !== "suspended") throw new Error("expected a suspension")
  const resume = {
    value: { prompt: "go" },
    resume: { continuation: first.pending, approval: { granted: true } },
  }
  return { agent, ports, resume, ran, suspended: first.state }
}

const outcomes = (settled: readonly PromiseSettledResult<unknown>[]) =>
  settled.map((s) =>
    s.status === "fulfilled"
      ? "ran"
      : s.reason instanceof AgentResumeMismatchError
        ? "refused"
        : "other",
  )

describe("concurrent resumes of one suspended step", () => {
  test("run the approved tool once", async () => {
    const { agent, ports, resume, ran } = await suspendedRun(
      "concurrent",
      new MemoryAgentStateStore(),
    )
    const settled = await Promise.allSettled([
      resumeAgent(agent, "concurrent", resume, ports),
      resumeAgent(agent, "concurrent", resume, ports),
    ])
    expect(outcomes(settled).sort()).toEqual(["ran", "refused"])
    expect(ran.tools).toBe(1)
  })

  test("a resume holding state from before another finished is refused", async () => {
    const memory = new MemoryAgentStateStore()
    const { agent, ports, resume, ran, suspended } = await suspendedRun("stale", memory)
    await resumeAgent(agent, "stale", resume, ports)
    // The second resume loaded the turn before the first saved; only a re-read can tell it.
    let loads = 0
    const lagging: AgentStateStore = {
      load: (id) => (loads++ === 0 ? suspended : memory.load(id)),
      save: (state) => memory.save(state),
    }
    await expect(
      resumeAgent(agent, "stale", resume, { ...ports, state: lagging }),
    ).rejects.toBeInstanceOf(AgentResumeMismatchError)
    expect(ran.tools).toBe(1)
  })

  test("a shared store's claim is honoured, released, and scoped to the owner", async () => {
    const memory = new MemoryAgentStateStore()
    const held = new Set<string>()
    const claimed: string[] = []
    let elsewhere = true
    const shared: AgentStateStore = {
      load: (id) => memory.load(id),
      save: (state) => memory.save(state),
      claim: (turnId, effectId) => {
        claimed.push(turnId)
        const key = `${turnId} ${effectId}`
        if (elsewhere || held.has(key)) return undefined
        held.add(key)
        return () => {
          held.delete(key)
        }
      },
    }
    const { agent, ports, resume, ran } = await suspendedRun(
      "claimed",
      scopeAgentStateStore(shared, "tenant"),
    )
    await expect(resumeAgent(agent, "claimed", resume, ports)).rejects.toBeInstanceOf(
      AgentResumeMismatchError,
    )
    expect(ran.tools).toBe(0)
    elsewhere = false
    await resumeAgent(agent, "claimed", resume, ports)
    expect(ran.tools).toBe(1)
    expect(held.size).toBe(0)
    expect(claimed).toEqual(["tenant/claimed", "tenant/claimed"])
  })

  test("a claim that cannot be given back does not lose the tool's result", async () => {
    const memory = new MemoryAgentStateStore()
    const { agent, ports, resume, ran } = await suspendedRun("unreleased", {
      load: (id) => memory.load(id),
      save: (state) => memory.save(state),
      claim: () => () => Promise.reject(new Error("store down")),
    })
    const result = await resumeAgent(agent, "unreleased", resume, ports)
    expect(result.status).toBe("completed")
    expect(ran.tools).toBe(1)
  })
})
