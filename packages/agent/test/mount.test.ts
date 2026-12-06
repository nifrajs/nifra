import { describe, expect, test } from "bun:test"
import { t } from "@nifrajs/schema"
import { type AgentEvidenceLog, createMemoryAgentEvidenceLog } from "../src/events.ts"
import {
  type AgentModelPort,
  type AgentPorts,
  createAgentState,
  MemoryAgentStateStore,
  scopeAgentStateStore,
} from "../src/index.ts"
import { type AgentMountableApp, type AgentRouteContext, mountAgent } from "../src/mount.ts"

const input = t.object({ prompt: t.string() })
const output = t.object({ answer: t.string() })

const definition = {
  name: "reference-agent",
  instruction: "Return a concise answer.",
  input,
  output,
  tools: [],
}

function captureApp(): {
  readonly app: AgentMountableApp
  call(req: Request): Promise<Response>
} {
  let handler: ((c: AgentRouteContext) => Response | Promise<Response>) | undefined
  return {
    app: {
      post: (_path, h) => {
        handler = h
      },
    },
    call: (req) => {
      if (handler === undefined) throw new Error("no handler mounted")
      return Promise.resolve(handler({ req }))
    },
  }
}

function outputModel(value: unknown): AgentModelPort {
  return { complete: () => ({ kind: "output", value }) }
}

/** A log whose live replay views count how often their consumer returned them. */
function countingLog(): { log: AgentEvidenceLog; returned: () => number } {
  const base = createMemoryAgentEvidenceLog()
  let returned = 0
  const log: AgentEvidenceLog = {
    ...base,
    replay: async (turnId, afterSeq) => {
      const replay = await base.replay(turnId, afterSeq)
      const live = replay?.live
      if (live?.return !== undefined) {
        const stop = live.return.bind(live)
        live.return = () => {
          returned++
          return stop()
        }
      }
      return replay
    },
  }
  return { log, returned: () => returned }
}

function post(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request("http://local/agent", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

function ports(model: AgentModelPort): (c: AgentRouteContext) => AgentPorts {
  return () => ({ model, capabilities: [] })
}

describe("mountAgent", () => {
  test("runs a completed turn and returns the projected result as JSON", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "hi" })) })

    const res = await call(post({ input: { prompt: "hey" } }))
    expect(res.status).toBe(200)
    const json = (await res.json()) as Record<string, unknown>
    expect(json.status).toBe("completed")
    expect(json.ok).toBe(true)
    expect(json.output).toEqual({ answer: "hi" })
    expect(typeof json.turnId).toBe("string")
  })

  test("echoes a caller-supplied turnId", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "ok" })) })

    const res = await call(post({ input: { prompt: "hey" }, turnId: "run-42" }))
    const json = (await res.json()) as Record<string, unknown>
    expect(json.turnId).toBe("run-42")
  })

  test("negotiates an SSE evidence stream on Accept", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "streamed" })) })

    const res = await call(post({ input: { prompt: "hey" } }, { accept: "text/event-stream" }))
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    const text = await res.text()
    expect(text).toContain("event: step")
    expect(text).toContain("event: result")
    expect(text).toContain("streamed")
  })

  test("streaming composes with a caller-injected telemetry port instead of replacing it", async () => {
    const { app, call } = captureApp()
    const seen: string[] = []
    mountAgent(app, {
      agent: definition,
      ports: () => ({
        model: outputModel({ answer: "hi" }),
        capabilities: [],
        telemetry: {
          step: (evidence) => {
            seen.push(`${evidence.kind}:${evidence.outcome}`)
          },
        },
      }),
    })

    const res = await call(post({ input: { prompt: "hey" } }, { accept: "text/event-stream" }))
    const text = await res.text()
    expect(text).toContain("event: step")
    expect(seen).toContain("model:started")
    expect(seen).toContain("model:passed")
  })

  test("rejects a non-object body", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "hi" })) })

    const res = await call(post([1, 2, 3]))
    expect(res.status).toBe(400)
    expect((await res.json()) as Record<string, unknown>).toEqual({ error: "body_must_be_object" })
  })

  test("rejects an unreadable body", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "hi" })) })

    const res = await call(post("not json at all"))
    expect(res.status).toBe(400)
  })

  test("projects an invalid turnId to 400", async () => {
    const { app, call } = captureApp()
    mountAgent(app, { agent: definition, ports: ports(outputModel({ answer: "hi" })) })

    const res = await call(post({ input: { prompt: "hey" }, turnId: "has spaces and is way too" }))
    expect(res.status).toBe(400)
    expect((await res.json()) as Record<string, unknown>).toEqual({ error: "invalid_turn_id" })
  })
})

describe("mountAgent resumable streams", () => {
  test("stamps step frames with ids and replays a finished turn from Last-Event-ID", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: ports(outputModel({ answer: "kept" })),
      evidenceLog: createMemoryAgentEvidenceLog(),
    })

    const first = await call(
      post({ input: { prompt: "hey" }, turnId: "run-replay" }, { accept: "text/event-stream" }),
    )
    const firstText = await first.text()
    expect(firstText).toContain("id: ")
    expect(firstText).toContain("event: result")

    const replay = await call(
      post(
        { input: { prompt: "hey" }, turnId: "run-replay" },
        { accept: "text/event-stream", "last-event-id": "0" },
      ),
    )
    expect(replay.headers.get("content-type")).toContain("text/event-stream")
    const replayText = await replay.text()
    expect(replayText).toContain("event: result")
    expect(replayText).toContain("kept")
  })

  test("an SSE response past maxOutputBytes ends with an output_limit error frame", async () => {
    const { app, call } = captureApp()
    const answer = "x".repeat(4096)
    mountAgent(app, {
      agent: definition,
      ports: ports(outputModel({ answer })),
      maxOutputBytes: 1024,
    })

    const res = await call(post({ input: { prompt: "hey" } }, { accept: "text/event-stream" }))
    const bytes = new Uint8Array(await res.arrayBuffer())
    const text = new TextDecoder().decode(bytes)
    expect(bytes.byteLength).toBeLessThanOrEqual(1024)
    expect(text).toContain("event: error")
    expect(text).toContain('"output_limit"')
    expect(text).not.toContain(answer)
  })

  test("a replay is held to maxOutputBytes too", async () => {
    const { app, call } = captureApp()
    const answer = "x".repeat(4096)
    mountAgent(app, {
      agent: definition,
      ports: ports(outputModel({ answer })),
      evidenceLog: createMemoryAgentEvidenceLog(),
      maxOutputBytes: 1024,
    })
    const turn = (headers: Record<string, string>) =>
      call(post({ input: { prompt: "hey" }, turnId: "run-capped" }, headers))

    expect(await (await turn({ accept: "text/event-stream" })).text()).toContain('"output_limit"')
    const replay = new Uint8Array(
      await (await turn({ accept: "text/event-stream", "last-event-id": "0" })).arrayBuffer(),
    )
    expect(replay.byteLength).toBeLessThanOrEqual(1024)
    expect(new TextDecoder().decode(replay)).toContain('"output_limit"')
  })

  test("a reconnect honors a refusal from the request's ports factory", async () => {
    const { app, call } = captureApp()
    const allowedPorts = ports(outputModel({ answer: "allowed" }))
    mountAgent(app, {
      agent: definition,
      ports: (c) => {
        if (c.req.headers.has("last-event-id")) throw new Response(null, { status: 401 })
        return allowedPorts(c)
      },
      evidenceLog: createMemoryAgentEvidenceLog(),
    })
    const turn = (headers: Record<string, string>) =>
      call(
        post(
          { input: { prompt: "hey" }, turnId: "guarded" },
          { accept: "text/event-stream", ...headers },
        ),
      )
    expect(await (await turn({})).text()).toContain("allowed")
    expect((await turn({ "last-event-id": "0" })).status).toBe(401)
  })

  test("refuses an output cap it cannot enforce", () => {
    for (const maxOutputBytes of [0, 1023, Number.NaN, 64 * 1024 * 1024 + 1])
      expect(() =>
        mountAgent(captureApp().app, {
          agent: definition,
          ports: ports(outputModel({ answer: "x" })),
          maxOutputBytes,
        }),
      ).toThrow(RangeError)
  })

  test("a reconnect rejoins a still-running turn without starting a second run", async () => {
    const { app, call } = captureApp()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let completions = 0
    const model: AgentModelPort = {
      complete: async () => {
        await gate
        completions += 1
        return { kind: "output", value: { answer: "late" } }
      },
    }
    mountAgent(app, {
      agent: definition,
      ports: ports(model),
      evidenceLog: createMemoryAgentEvidenceLog(),
    })

    const first = await call(
      post({ input: { prompt: "hey" }, turnId: "run-live" }, { accept: "text/event-stream" }),
    )
    const rejoin = await call(
      post(
        { input: { prompt: "hey" }, turnId: "run-live" },
        { accept: "text/event-stream", "last-event-id": "0" },
      ),
    )
    release()
    const [firstText, rejoinText] = await Promise.all([first.text(), rejoin.text()])
    expect(firstText).toContain("late")
    expect(rejoinText).toContain("event: result")
    expect(rejoinText).toContain("late")
    expect(completions).toBe(1)
  })

  test("a client that disconnects mid-run can still replay the run's real result", async () => {
    const { app, call } = captureApp()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const model: AgentModelPort = {
      complete: async () => {
        await gate
        return { kind: "output", value: { answer: "late" } }
      },
    }
    mountAgent(app, {
      agent: definition,
      ports: ports(model),
      evidenceLog: createMemoryAgentEvidenceLog(),
    })

    const first = await call(
      post({ input: { prompt: "hey" }, turnId: "run-gone" }, { accept: "text/event-stream" }),
    )
    const reader = first.body!.getReader()
    await reader.read()
    await reader.cancel()
    release()
    const replay = await call(
      post(
        { input: { prompt: "hey" }, turnId: "run-gone" },
        { accept: "text/event-stream", "last-event-id": "0" },
      ),
    )
    const text = await replay.text()
    expect(text).toContain("event: result")
    expect(text).toContain("late")
  })

  test("a replay connection that closes detaches its live view, and the run keeps recording", async () => {
    const { app, call } = captureApp()
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const model: AgentModelPort = {
      complete: async () => {
        await gate
        return { kind: "output", value: { answer: "late" } }
      },
    }
    const { log, returned } = countingLog()
    mountAgent(app, { agent: definition, ports: ports(model), evidenceLog: log })
    const replayRequest = () =>
      post(
        { input: { prompt: "hey" }, turnId: "run-watched" },
        { accept: "text/event-stream", "last-event-id": "0" },
      )

    const first = (
      await call(
        post({ input: { prompt: "hey" }, turnId: "run-watched" }, { accept: "text/event-stream" }),
      )
    ).body!.getReader()
    await first.read()
    // The history before the cursor is empty, so cancel without waiting for a frame.
    const watcher = (await call(replayRequest())).body!.getReader()
    await watcher.cancel()
    expect(returned()).toBe(1)
    release()
    await first.cancel()
    const text = await (await call(replayRequest())).text()
    expect(text).toContain("late")
  })

  test("without an evidence log a client disconnect cancels the run", async () => {
    const { app, call } = captureApp()
    let reached!: (signal: AbortSignal) => void
    const signalSeen = new Promise<AbortSignal>((resolve) => {
      reached = resolve
    })
    const model: AgentModelPort = {
      complete: ({ signal }) => {
        reached(signal)
        return new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true })
        })
      },
    }
    mountAgent(app, { agent: definition, ports: ports(model) })

    const res = await call(post({ input: { prompt: "hey" } }, { accept: "text/event-stream" }))
    const reader = res.body!.getReader()
    await reader.read()
    const signal = await signalSeen
    await reader.cancel()
    expect(signal.aborted).toBe(true)
  })

  test("rejects an unknown replay and a malformed Last-Event-ID", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: ports(outputModel({ answer: "hi" })),
      evidenceLog: createMemoryAgentEvidenceLog(),
    })

    const unknown = await call(
      post(
        { input: { prompt: "hey" }, turnId: "never-ran" },
        { accept: "text/event-stream", "last-event-id": "3" },
      ),
    )
    expect(unknown.status).toBe(409)
    expect((await unknown.json()) as Record<string, unknown>).toEqual({
      error: "replay_unavailable",
    })

    const malformed = await call(
      post(
        { input: { prompt: "hey" }, turnId: "never-ran" },
        { accept: "text/event-stream", "last-event-id": "not-a-seq" },
      ),
    )
    expect(malformed.status).toBe(400)
  })
})

describe("mountAgent evidenceOwner", () => {
  test("keeps one caller's recorded turns out of another caller's replay and rerun", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: (c) => ports(outputModel({ answer: `for ${c.req.headers.get("x-user")}` }))(c),
      evidenceLog: createMemoryAgentEvidenceLog(),
      evidenceOwner: (c) => {
        const user = c.req.headers.get("x-user")
        if (user === null) throw new Error("unauthenticated")
        return user
      },
    })
    const turn = (user: string | undefined, lastEventId?: string): Promise<Response> => {
      const headers: Record<string, string> = { accept: "text/event-stream" }
      if (user !== undefined) headers["x-user"] = user
      if (lastEventId !== undefined) headers["last-event-id"] = lastEventId
      return call(post({ input: { prompt: "hey" }, turnId: "shared-id" }, headers))
    }

    expect(await (await turn("alice")).text()).toContain("for alice")
    // Another caller's reconnect finds no turn; a refused owner stops the request before any replay.
    expect((await turn("bob", "0")).status).toBe(409)
    expect((await turn(undefined, "0")).status).toBe(403)
    // Another caller reusing the id records a turn of its own; the owner's replay is unchanged.
    expect(await (await turn("bob")).text()).toContain("for bob")
    const replay = await (await turn("alice", "0")).text()
    expect(replay).toContain("for alice")
    expect(replay).not.toContain("for bob")
  })
})

describe("mountAgent refusals and failures", () => {
  const challenge = (): Response =>
    new Response("sign in", { status: 401, headers: { "www-authenticate": "Bearer" } })

  test("a Response thrown from ports answers the request as built", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: () => {
        throw challenge()
      },
    })
    for (const headers of [{}, { accept: "text/event-stream" }]) {
      const res = await call(post({ input: { prompt: "hey" } }, headers))
      expect(res.status).toBe(401)
      expect(res.headers.get("www-authenticate")).toBe("Bearer")
    }
  })

  test("any other throw from ports is a fault for the app, not a bad request", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: () => {
        throw new Error("store unreachable")
      },
    })
    await expect(call(post({ input: { prompt: "hey" } }))).rejects.toThrow("store unreachable")
  })

  test("evidenceOwner refuses with 403, or answers with a Response it throws", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: ports(outputModel({ answer: "hi" })),
      evidenceLog: createMemoryAgentEvidenceLog(),
      evidenceOwner: (c) => {
        if (c.req.headers.get("x-session") === "expired") throw challenge()
        throw new Error("unauthenticated")
      },
    })
    const refused = await call(post({ input: { prompt: "hey" } }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({ error: "forbidden" })
    const expired = await call(post({ input: { prompt: "hey" } }, { "x-session": "expired" }))
    expect(expired.status).toBe(401)
    expect(expired.headers.get("www-authenticate")).toBe("Bearer")
  })

  test("a fresh JSON run that throws is run_failed; only a resume is resume_unavailable", async () => {
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: () => ({
        model: outputModel({ answer: "hi" }),
        capabilities: [],
        state: {
          load: () => undefined,
          save: () => {
            throw new Error("store down")
          },
        },
      }),
    })
    const fresh = await call(post({ input: { prompt: "hey" } }))
    expect(fresh.status).toBe(500)
    expect(await fresh.json()).toEqual({ error: "run_failed" })
    const resumed = await call(
      post({
        input: { prompt: "hey" },
        turnId: "t-1",
        resume: { continuation: { kind: "model", effectId: "e-1" } },
      }),
    )
    expect(resumed.status).toBe(409)
    expect(await resumed.json()).toEqual({ error: "resume_unavailable" })
  })
})

describe("scopeAgentStateStore and mountAgent stateOwner", () => {
  test("scopeAgentStateStore isolates owners and preserves caller turnId", async () => {
    const backing = new MemoryAgentStateStore()
    const alice = scopeAgentStateStore(backing, "alice")
    const bob = scopeAgentStateStore(backing, "bob")
    expect(() => scopeAgentStateStore(backing, "")).toThrow(TypeError)
    expect(() => scopeAgentStateStore(backing, "\ud800")).toThrow(TypeError)

    await alice.save({ ...createAgentState("t-1"), step: 1 })
    expect(await bob.load("t-1")).toBeUndefined()
    expect(await alice.load("t-1")).toMatchObject({ turnId: "t-1", step: 1 })

    const asyncBacking = {
      load: async (id: string) => backing.load(id),
      save: async (state: Parameters<MemoryAgentStateStore["save"]>[0]) => backing.save(state),
    }
    const aliceAsync = scopeAgentStateStore(asyncBacking, "alice")
    expect(await aliceAsync.load("t-1")).toMatchObject({ turnId: "t-1", step: 1 })
  })

  test("stateOwner prevents another caller from resuming or overwriting a stored turn", async () => {
    const store = new MemoryAgentStateStore()
    const { app, call } = captureApp()
    mountAgent(app, {
      agent: definition,
      ports: () => ({
        model: outputModel({ answer: "hi" }),
        capabilities: [],
        state: store,
      }),
      stateOwner: (c) => {
        const user = c.req.headers.get("x-user")
        if (user === null) throw new Error("unauthenticated")
        // A header cannot carry a lone surrogate, so the owner is built here.
        return user === "lone-surrogate" ? "\ud800" : user
      },
    })

    expect((await call(post({ input: { prompt: "hey" }, turnId: "shared-turn" }))).status).toBe(403)
    // An owner `encodeURIComponent` cannot encode is refused the same way, before any state is read.
    expect(
      (
        await call(
          post({ input: { prompt: "hey" }, turnId: "shared-turn" }, { "x-user": "lone-surrogate" }),
        )
      ).status,
    ).toBe(403)
    // An empty owner is refused like a missing one, not surfaced as a 500.
    expect(
      (await call(post({ input: { prompt: "hey" }, turnId: "shared-turn" }, { "x-user": "" })))
        .status,
    ).toBe(403)
    const created = await call(
      post({ input: { prompt: "hey" }, turnId: "shared-turn" }, { "x-user": "alice" }),
    )
    expect(created.status).toBe(200)
    // Bob cannot resume Alice's turn id against the shared state store.
    const bobResume = await call(
      post(
        {
          input: { prompt: "hey" },
          turnId: "shared-turn",
          resume: { continuation: { kind: "model", effectId: "e-1" } },
        },
        { "x-user": "bob" },
      ),
    )
    expect(bobResume.status).toBe(409)
    expect(await store.load("alice/shared-turn")).toMatchObject({ turnId: "alice/shared-turn" })
  })
})
