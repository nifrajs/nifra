import { describe, expect, test } from "bun:test"
import { t } from "@nifrajs/schema"
import {
  type AgentCapability,
  createPredictionStore,
  defineAgentCapability,
  executePredicted,
  registerWebMcpTools,
  runAgentSurfaceConformance,
  toWebMcpTool,
  type WebMcpTarget,
  type WebMcpToolDefinition,
} from "../src/index.ts"

interface CartState {
  readonly items: readonly { readonly sku: string; readonly quantity: number }[]
}

function capability(
  execute: (input: { sku: string; quantity: number }) => Promise<{ version: string }>,
): AgentCapability<{ sku: string; quantity: number }, { version: string }, CartState> {
  return defineAgentCapability({
    name: "cart.add",
    description: "Add an item to the cart.",
    input: t.object({ sku: t.string(), quantity: t.number() }),
    output: t.object({ version: t.string() }),
    annotations: { readOnlyHint: false, idempotentHint: true },
    writes: ["cart"],
    execute,
    predict: ({ input, version }) => ({
      baseVersion: version,
      patch: [{ op: "add", path: "/items/-", value: input }],
    }),
    reconcile: ({ previous, output }) => ({
      state: {
        items: [...previous.state.items, { sku: "server", quantity: 1 }],
      },
      version: output.version,
    }),
  })
}

function host(options: { failName?: string; unregister?: boolean } = {}): {
  target: WebMcpTarget
  registered: Map<string, WebMcpToolDefinition>
  removed: string[]
} {
  const registered = new Map<string, WebMcpToolDefinition>()
  const removed: string[] = []
  const modelContext = {
    registerTool(tool: WebMcpToolDefinition) {
      if (options.failName === tool.name) throw new Error("host refused tool")
      registered.set(tool.name, tool)
    },
    ...(options.unregister === false
      ? {}
      : {
          unregisterTool(name: string) {
            registered.delete(name)
            removed.push(name)
          },
        }),
  }
  return { target: { modelContext }, registered, removed }
}

describe("WebMCP projection", () => {
  test("projects the typed core contract and returns a verifiable receipt", async () => {
    const tool = toWebMcpTool(
      defineAgentCapability({
        name: "cart.read",
        description: "Read the cart.",
        input: t.object({}),
        output: t.object({ count: t.number() }),
        annotations: { readOnlyHint: true },
        sensitivity: "public",
        execute: () => ({ count: 2 }),
      }),
    )
    expect(tool.name).toBe("cart.read")
    expect(tool.inputSchema).toMatchObject({ type: "object" })
    expect(tool.annotations.readOnlyHint).toBe(true)
    await expect(tool.execute({ extra: true })).resolves.toMatchObject({
      ok: false,
      outcome: "failed",
      error: { code: "input_invalid" },
    })
    await expect(tool.execute({})).resolves.toMatchObject({
      ok: true,
      outcome: "committed",
      output: { count: 2 },
    })
  })

  test("registration is explicit, isolates failures, and cleans up idempotently", async () => {
    const good = defineAgentCapability({
      name: "cart.read",
      description: "Read the cart.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    const failing = defineAgentCapability({
      name: "cart.write",
      description: "Write the cart.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    const first = host({ failName: "cart.write" })
    const report = await registerWebMcpTools([good, failing, good], first.target)
    expect(report.supported).toBe(true)
    expect(report.registered).toEqual(["cart.read"])
    expect(report.failed).toEqual([
      { name: "cart.write", error: "host refused tool" },
      { name: "cart.read", error: "duplicate tool name is already registered" },
    ])
    await report.cleanup()
    await report.cleanup()
    expect(first.removed).toEqual(["cart.read"])
    expect(first.registered.size).toBe(0)
  })

  test("reserves names across concurrent registrations and releases failed reservations", async () => {
    const item = defineAgentCapability({
      name: "cart.concurrent",
      description: "A concurrently registered tool.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    const registered = new Map<string, WebMcpToolDefinition>()
    let started!: () => void
    const registrationStarted = new Promise<void>((resolve) => {
      started = resolve
    })
    let release!: () => void
    const registrationReleased = new Promise<void>((resolve) => {
      release = resolve
    })
    let shouldFail = false
    const target: WebMcpTarget = {
      modelContext: {
        async registerTool(tool) {
          started()
          await registrationReleased
          if (shouldFail) throw new Error("host refused concurrent tool")
          registered.set(tool.name, tool)
        },
        unregisterTool(name) {
          registered.delete(name)
        },
      },
    }

    const firstPromise = registerWebMcpTools([item], target)
    await registrationStarted
    const duplicate = await registerWebMcpTools([item], target)
    expect(duplicate.registered).toEqual([])
    expect(duplicate.failed).toEqual([
      { name: "cart.concurrent", error: "duplicate tool name is already registered" },
    ])

    release()
    const first = await firstPromise
    expect(first.registered).toEqual(["cart.concurrent"])
    await first.cleanup()
    expect(registered.size).toBe(0)

    // A rejected host call must not leave a phantom reservation that blocks a later retry.
    shouldFail = true
    let failedStarted!: () => void
    const failedRegistrationStarted = new Promise<void>((resolve) => {
      failedStarted = resolve
    })
    // The host has already been released for the first call; use a new target for the failure/retry
    // half so this test does not depend on resetting a one-shot gate.
    let rejectRelease!: () => void
    const rejectGate = new Promise<void>((resolve) => {
      rejectRelease = resolve
    })
    let failNext = true
    const retryTarget: WebMcpTarget = {
      modelContext: {
        async registerTool(tool) {
          failedStarted()
          await rejectGate
          if (failNext) {
            failNext = false
            throw new Error("host refused once")
          }
          registered.set(tool.name, tool)
        },
        unregisterTool(name) {
          registered.delete(name)
        },
      },
    }
    const failedPromise = registerWebMcpTools([item], retryTarget)
    await failedRegistrationStarted
    rejectRelease()
    const failed = await failedPromise
    expect(failed.registered).toEqual([])
    const retry = await registerWebMcpTools([item], retryTarget)
    expect(retry.registered).toEqual(["cart.concurrent"])
    await retry.cleanup()
  })

  test("a failed first registration keeps guarding the names registered after it", async () => {
    const tool = (name: string) =>
      defineAgentCapability({
        name,
        description: `The ${name} tool.`,
        input: t.object({}),
        output: t.object({ ok: t.boolean() }),
        execute: () => ({ ok: true }),
      })
    const calls: string[] = []
    const target: WebMcpTarget = {
      modelContext: {
        registerTool(definition) {
          calls.push(definition.name)
          if (definition.name === "fails") throw new Error("host refused")
        },
        unregisterTool(name) {
          calls.push(`-${name}`)
        },
      },
    }
    const first = await registerWebMcpTools([tool("fails"), tool("good")], target)
    expect(first.registered).toEqual(["good"])
    const again = await registerWebMcpTools([tool("good")], target)
    expect(again.registered).toEqual([])
    expect(again.failed).toEqual([
      { name: "good", error: "duplicate tool name is already registered" },
    ])
    await again.cleanup()
    await first.cleanup()
    const afterCleanup = await registerWebMcpTools([tool("good")], target)
    expect(afterCleanup.registered).toEqual(["good"])
    await afterCleanup.cleanup()
    expect(calls).toEqual(["fails", "good", "-good", "good", "-good"])
  })

  test("unsupported hosts are a safe no-op", async () => {
    const report = await registerWebMcpTools([], {})
    expect(report).toMatchObject({ supported: false, registered: [], failed: [] })
    await report.cleanup()
  })

  test("accepts heterogeneous capability registries", async () => {
    const read = defineAgentCapability({
      name: "cart.read",
      description: "Read the cart.",
      input: t.object({}),
      output: t.object({ count: t.number() }),
      execute: () => ({ count: 0 }),
    })
    const search = defineAgentCapability({
      name: "catalog.search",
      description: "Search the catalog.",
      input: t.object({ query: t.string() }),
      output: t.object({ ids: t.array(t.string()) }),
      execute: ({ query }) => ({ ids: query.length === 0 ? [] : ["sku-1"] }),
    })
    const fake = host()
    const report = await registerWebMcpTools([read, search], fake.target)
    expect(report.registered).toEqual(["cart.read", "catalog.search"])
    await report.cleanup()
  })

  test("bounds receipt output while preserving explicit raw-output mode", async () => {
    const value = "x".repeat(2_000)
    const capability = defineAgentCapability({
      name: "cart.large",
      description: "Return a large response.",
      input: t.object({}),
      output: t.object({ value: t.string() }),
      execute: () => ({ value }),
    })
    const receipt = await toWebMcpTool(capability, { maxReceiptBytes: 256 }).execute({})
    expect(receipt).toMatchObject({ ok: true, outputTruncated: true })
    expect(receipt).not.toHaveProperty("output")
    await expect(
      toWebMcpTool(capability, { maxReceiptBytes: 256, resultMode: "output" }).execute({}),
    ).resolves.toEqual({ value })
  })

  test("the host's cancellation signal reaches the executor", async () => {
    const started = Promise.withResolvers<void>()
    let seen: AbortSignal | undefined
    const capability = defineAgentCapability({
      name: "cart.slow",
      description: "Wait until cancelled.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: (_input, ctx) => {
        seen = ctx.signal
        started.resolve()
        return new Promise<{ ok: boolean }>((_resolve, reject) => {
          ctx.signal.addEventListener("abort", () => reject(ctx.signal.reason))
        })
      },
    })
    const host = new AbortController()
    const pending = toWebMcpTool(capability).execute({}, { signal: host.signal })
    await started.promise
    host.abort()
    expect(seen?.aborted).toBe(true)
    await expect(pending).resolves.toMatchObject({
      ok: false,
      outcome: "failed",
      error: { code: "cancelled" },
    })
  })

  test("a call the host already cancelled never runs", async () => {
    let ran = false
    const capability = defineAgentCapability({
      name: "cart.never",
      description: "Must not run.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => {
        ran = true
        return { ok: true }
      },
    })
    const result = await toWebMcpTool(capability).execute({}, { signal: AbortSignal.abort() })
    expect(ran).toBe(false)
    expect(result).toMatchObject({ ok: false, error: { code: "cancelled" } })
  })

  test("contains page-local authorization failures", async () => {
    const capability = defineAgentCapability({
      name: "cart.guard",
      description: "Guarded cart operation.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    await expect(
      toWebMcpTool(capability, {
        authorize: () => {
          throw new Error("private guard detail")
        },
      }).execute({}),
    ).resolves.toMatchObject({
      ok: false,
      outcome: "denied",
      error: { code: "capability_denied" },
    })
  })
})

describe("prediction store", () => {
  test("applies predictions atomically and commits authoritative state", () => {
    const store = createPredictionStore({ state: { items: [] as string[] }, version: "v1" })
    const events: string[] = []
    store.subscribe((event) => events.push(event.type))
    expect(
      store.predict("p1", {
        baseVersion: "v1",
        patch: [{ op: "add", path: "/items/-", value: "optimistic" }],
      }),
    ).toMatchObject({ outcome: "predicted", snapshot: { state: { items: ["optimistic"] } } })
    expect(store.commit("p1", { state: { items: ["server"] }, version: "v2" })).toMatchObject({
      outcome: "committed",
      snapshot: { state: { items: ["server"] }, version: "v2" },
    })
    expect(events).toEqual(["predicted", "committed"])
  })

  test("rejects stale, expired, and prototype-grafting predictions without mutation", () => {
    const store = createPredictionStore({ state: { ok: true }, version: "v1" })
    expect(
      store.predict("stale", {
        baseVersion: "v0",
        patch: [{ op: "replace", path: "/ok", value: false }],
      }),
    ).toMatchObject({ outcome: "stale" })
    expect(
      store.predict("expired", {
        baseVersion: "v1",
        expiresAt: 0,
        patch: [{ op: "replace", path: "/ok", value: false }],
      }),
    ).toMatchObject({ outcome: "expired" })
    expect(() =>
      store.predict("pollute", {
        baseVersion: "v1",
        patch: [{ op: "add", path: "/__proto__/polluted", value: true }],
      }),
    ).toThrow(TypeError)
    expect(store.snapshot()).toMatchObject({ state: { ok: true }, activePredictionIds: [] })
  })

  test("rolls back failed execution and reconciles successful execution", async () => {
    const success = capability(async () => ({ version: "v2" }))
    const store = createPredictionStore<CartState>({ state: { items: [] }, version: "v1" })
    const committed = await executePredicted(success, { sku: "a", quantity: 1 }, store, {
      predictionId: "p-success",
    })
    expect(committed.outcome).toBe("committed")
    expect(committed.snapshot.version).toBe("v2")

    const failure = capability(async () => {
      throw new Error("down")
    })
    const failed = await executePredicted(failure, { sku: "b", quantity: 1 }, store, {
      predictionId: "p-failure",
    })
    expect(failed.outcome).toBe("rolled-back")
    expect(failed.snapshot.activePredictionIds).toEqual([])
  })

  test("concurrent calls under accept-server-state end on the latest server state", async () => {
    let server = 0
    interface Counter {
      readonly count: number
    }
    const gate = () => {
      let enter!: () => void
      let release!: () => void
      const entered = new Promise<void>((resolve) => {
        enter = resolve
      })
      const released = new Promise<void>((resolve) => {
        release = resolve
      })
      return { entered, enter, released, release }
    }
    let gates: ReturnType<typeof gate>[] = []
    const counter = (
      reconciliation: "accept-server-state" | "manual",
    ): AgentCapability<{ turn: number }, Counter, Counter> =>
      defineAgentCapability({
        name: "counter.increment",
        description: "Increment the counter.",
        input: t.object({ turn: t.number() }),
        output: t.object({ count: t.number() }),
        reconciliation,
        execute: async ({ turn }) => {
          gates[turn]?.enter()
          await gates[turn]?.released
          server += 1
          return { count: server }
        },
        predict: ({ snapshot, version }) => ({
          baseVersion: version,
          patch: [{ op: "replace", path: "/count", value: snapshot.count + 1 }],
        }),
        reconcile: ({ output }) => ({
          state: { count: output.count },
          version: `v${output.count}`,
        }),
      })
    const race = async (reconciliation: "accept-server-state" | "manual") => {
      server = 0
      const early = gate()
      const late = gate()
      gates = [early, late]
      const store = createPredictionStore<Counter>({ state: { count: 0 }, version: "v0" })
      const capability = counter(reconciliation)
      const first = executePredicted(capability, { turn: 0 }, store)
      const second = executePredicted(capability, { turn: 1 }, store)
      // Both predictions are in the store once both executions have started. The gates, not
      // timer order, then let the first call finish before the second.
      await Promise.all([early.entered, late.entered])
      early.release()
      const firstOutcome = (await first).outcome
      late.release()
      const secondOutcome = (await second).outcome
      return { outcomes: [firstOutcome, secondOutcome], snapshot: store.snapshot() }
    }

    const accepted = await race("accept-server-state")
    expect(accepted.outcomes).toEqual(["committed", "committed"])
    expect(accepted.snapshot).toMatchObject({ state: { count: 2 }, version: "v2" })
    // Manual reconciliation keeps reporting the conflict and leaves the base to the application.
    const manual = await race("manual")
    expect(manual.outcomes).toEqual(["committed", "conflicted"])
    expect(manual.snapshot).toMatchObject({ state: { count: 1 }, version: "v1" })
  })

  test("rolls back a prediction when execution is cancelled after it becomes visible", async () => {
    let release!: (value: { version: string }) => void
    let started = false
    const pending = new Promise<{ version: string }>((resolve) => {
      release = resolve
    })
    const cancellable: AgentCapability<
      { sku: string; quantity: number },
      { version: string },
      CartState
    > = defineAgentCapability({
      name: "cart.cancel",
      description: "A cancellable cart operation.",
      input: t.object({ sku: t.string(), quantity: t.number() }),
      output: t.object({ version: t.string() }),
      execute: (_input, context) => {
        started = true
        expect(context.signal).toBeInstanceOf(AbortSignal)
        return pending
      },
      predict: ({ input, version }) => ({
        baseVersion: version,
        patch: [{ op: "add", path: "/items/-", value: input }],
      }),
      reconcile: ({ previous, output }) => ({
        state: previous.state,
        version: output.version,
      }),
    })
    const store = createPredictionStore<CartState>({ state: { items: [] }, version: "v1" })
    const controller = new AbortController()
    const execution = executePredicted(cancellable, { sku: "a", quantity: 1 }, store, {
      signal: controller.signal,
      predictionId: "p-cancel",
    })
    for (
      let attempt = 0;
      attempt < 100 && (!started || store.snapshot().activePredictionIds.length === 0);
      attempt += 1
    )
      await new Promise((resolve) => setTimeout(resolve, 1))
    expect(started).toBe(true)
    expect(store.snapshot().activePredictionIds).toEqual(["p-cancel"])
    controller.abort("user left")
    release({ version: "v2" })
    const result = await execution
    expect(result.outcome).toBe("rolled-back")
    expect(result.snapshot.activePredictionIds).toEqual([])
  })

  test("conflicts when the authoritative version changes before commit", () => {
    const store = createPredictionStore<unknown>({ state: { count: 0 }, version: "v1" })
    const events: string[] = []
    store.subscribe((event) => events.push(event.type))
    store.predict("p1", { baseVersion: "v1", patch: [{ op: "replace", path: "/count", value: 1 }] })
    store.predict("p2", { baseVersion: "v1", patch: [{ op: "replace", path: "/count", value: 2 }] })
    expect(store.commit("p1", { state: { count: 1 }, version: "v2" })).toMatchObject({
      outcome: "committed",
      snapshot: { activePredictionIds: [] },
    })
    expect(store.commit("p2", { state: { count: 2 }, version: "v3" })).toMatchObject({
      outcome: "conflicted",
    })
    expect(store.snapshot().version).toBe("v2")
    expect(events).toEqual(["predicted", "predicted", "committed", "conflicted"])
  })

  test("bounds active predictions", () => {
    const store = createPredictionStore({ state: { ok: true }, version: "v1" })
    for (let index = 0; index < 256; index += 1) {
      expect(
        store.predict(`p-${index}`, {
          baseVersion: "v1",
          patch: [{ op: "replace", path: "/ok", value: index % 2 === 0 }],
        }),
      ).toMatchObject({ outcome: "predicted" })
    }
    expect(
      store.predict("overflow", {
        baseVersion: "v1",
        patch: [{ op: "replace", path: "/ok", value: false }],
      }),
    ).toMatchObject({ outcome: "invalid" })
  })
})

describe("agent surface conformance", () => {
  test("runs host registration and calls without ChatGPT", async () => {
    const item = defineAgentCapability({
      name: "cart.read",
      description: "Read the cart.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    const fake = host()
    const result = await runAgentSurfaceConformance([item], {
      target: fake.target,
      cases: [
        {
          capability: item,
          input: {},
          assert(value) {
            expect(value).toMatchObject({ ok: true, outcome: "committed" })
          },
        },
      ],
    })
    expect(result.supported).toBe(true)
    expect(result.checks).toEqual([
      "unique standard descriptors",
      "host registration",
      "call cart.read",
    ])
    expect(fake.registered.size).toBe(0)
  })

  test("rejects duplicate descriptors and unknown conformance cases", async () => {
    const item = defineAgentCapability({
      name: "cart.dup",
      description: "Dup check.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    const other = defineAgentCapability({
      name: "cart.other",
      description: "Other.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    await expect(runAgentSurfaceConformance([item, item])).rejects.toThrow(/duplicate/)
    await expect(
      runAgentSurfaceConformance([item], {
        target: host().target,
        cases: [{ capability: other, input: {} }],
      }),
    ).rejects.toThrow(/unknown case/)

    const unsupported = await runAgentSurfaceConformance([item], { target: {} })
    expect(unsupported.supported).toBe(false)
    expect(unsupported.checks).toEqual([
      "unique standard descriptors",
      "unsupported host degrades safely",
    ])
  })
})

describe("prediction store & executePredicted edge cases", () => {
  test("covers JSON pointer array add/replace/remove, root replace, escapes, and validation errors", () => {
    const store = createPredictionStore<{ items: string[]; meta?: Record<string, string> }>({
      state: { items: ["a", "b"], meta: { "a/b~c": "1" } },
      version: "v1",
    })

    // Array append with '-', insert at 0, replace at 1, remove at 2, escaped key replace & remove
    const ok = store.predict("p1", {
      baseVersion: "v1",
      patch: [
        { op: "add", path: "/items/-", value: "c" },
        { op: "add", path: "/items/0", value: "z" },
        { op: "replace", path: "/items/1", value: "a2" },
        { op: "remove", path: "/items/2" },
        { op: "replace", path: "/meta/a~1b~0c", value: "2" },
        { op: "remove", path: "/meta/a~1b~0c" },
      ],
    })
    expect(ok.outcome).toBe("predicted")
    expect(ok.snapshot.state.items).toEqual(["z", "a2", "c"])
    expect(ok.snapshot.state.meta).toEqual({})

    // Root replace is allowed, root remove is invalid
    const rootReplaced = store.predict("p-root", {
      baseVersion: "v1",
      patch: [{ op: "replace", path: "", value: { items: ["only"] } }],
    })
    expect(rootReplaced.outcome).toBe("predicted")
    expect(rootReplaced.snapshot.state).toEqual({ items: ["only"] })

    expect(() =>
      store.predict("p-root-rm", { baseVersion: "v1", patch: [{ op: "remove", path: "" }] }),
    ).toThrow(TypeError)

    // Invalid paths, array bounds, missing targets, prototype paths, and unserializable values
    for (const badPatch of [
      [{ op: "add", path: "no-leading-slash", value: 1 }],
      [{ op: "meta-bad", path: "/meta/bad~2", value: 1 }],
      [{ op: "add", path: "/meta/bad~2", value: 1 }],
      [{ op: "add", path: "/items/01", value: "x" }],
      [{ op: "replace", path: "/items/99", value: "x" }],
      [{ op: "replace", path: "/meta/missing", value: "x" }],
      [{ op: "replace", path: "/missing/key", value: "x" }],
      [{ op: "remove", path: "/meta/missing" }],
      [{ op: "add", path: "/__proto__/polluted", value: true }],
      [{ op: "add", path: "/meta/fn", value: undefined }],
    ] as const) {
      expect(() =>
        store.predict(`bad-${Math.random()}`, {
          baseVersion: "v1",
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard for invalid ops
          patch: [...badPatch] as never,
        }),
      ).toThrow(TypeError)
    }

    // Rollback missing + active, expire(), and expired commit()
    expect(store.rollback("missing-id").outcome).toBe("missing")
    expect(store.rollback("p-root").outcome).toBe("rolled-back")
    store.predict(
      "p-exp",
      {
        baseVersion: "v1",
        expiresAt: 100,
        patch: [{ op: "add", path: "/items/-", value: "tmp" }],
      },
      50,
    )
    expect(store.expire(200)).toEqual(["p-exp"])
    store.predict(
      "p-exp2",
      {
        baseVersion: "v1",
        expiresAt: 100,
        patch: [{ op: "add", path: "/items/-", value: "tmp" }],
      },
      50,
    )
    expect(store.commit("p-exp2", { state: { items: [] }, version: "v2" }, 200).outcome).toBe(
      "expired",
    )
    expect(store.commit("p1", { state: { items: [] }, version: "v2" }).outcome).toBe("committed")
  })

  test("covers executePredicted invalid input, non-predicting capability, and reconcile failure", async () => {
    const store = createPredictionStore<unknown>({ state: { count: 0 }, version: "v1" })

    const plain = defineAgentCapability({
      name: "counter.inc",
      description: "Increment.",
      input: t.object({ by: t.number() }),
      output: t.object({ ok: t.boolean() }),
      execute: () => ({ ok: true }),
    })
    expect((await executePredicted(plain, { by: "bad" }, store)).outcome).toBe("executed")
    expect((await executePredicted(plain, { by: 1 }, store)).outcome).toBe("executed")

    const brokenPredict = defineAgentCapability({
      name: "counter.broken",
      description: "Broken.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      predict: () => ({ baseVersion: "v1", patch: [{ op: "replace", path: "/count", value: 1 }] }),
      reconcile: () => {
        throw new Error("reconcile failed")
      },
      execute: () => ({ ok: true }),
    })
    const res = await executePredicted(brokenPredict, {}, store, { predictionId: "p-fail" })
    expect(res.outcome).toBe("rolled-back")
    expect(store.snapshot().activePredictionIds).toEqual([])

    expect(() =>
      defineAgentCapability({
        name: "counter.no-reconcile",
        description: "Missing reconciler.",
        input: t.object({}),
        output: t.object({ ok: t.boolean() }),
        predict: () => ({ baseVersion: "v1", patch: [] }),
        execute: () => ({ ok: true }),
      }),
    ).toThrow(/predict requires reconcile/)
    expect(() =>
      defineAgentCapability({
        name: "counter.bad-rec",
        description: "Invalid reconciliation.",
        input: t.object({}),
        output: t.object({ ok: t.boolean() }),
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        reconciliation: "bogus" as never,
        execute: () => ({ ok: true }),
      }),
    ).toThrow(/reconciliation is invalid/)

    // Expired prediction at commit time inside executePredicted
    let tick = 50
    const expiring = defineAgentCapability({
      name: "counter.expire",
      description: "Expires during execution.",
      input: t.object({}),
      output: t.object({ ok: t.boolean() }),
      predict: ({ now }) => ({ baseVersion: "v1", expiresAt: now + 10, patch: [] }),
      reconcile: ({ previous }) => ({ state: previous.state, version: "v2" }),
      execute: () => {
        tick = 200
        return { ok: true }
      },
    })
    const expiredRes = await executePredicted(expiring, {}, store, {
      predictionId: "p-exec-exp",
      now: () => tick,
    })
    expect(expiredRes.outcome).toBe("expired")

    // Invalid prediction inputs caught by validatePrediction
    expect(() =>
      store.predict("p-bad-arr", {
        baseVersion: "v1",
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        patch: "not-an-array" as never,
      }),
    ).toThrow(TypeError)
    expect(() =>
      store.predict("p-bad-exp", {
        baseVersion: "v1",
        expiresAt: 1.5,
        patch: [],
      }),
    ).toThrow(TypeError)
    expect(() =>
      store.predict("p-bad-op", {
        baseVersion: "v1",
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        patch: [null] as never,
      }),
    ).toThrow(TypeError)
    expect(() =>
      store.predict("p-bad-path", {
        baseVersion: "v1",
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        patch: [{ op: "add", path: 123, value: 1 }] as never,
      }),
    ).toThrow(TypeError)
  })
})
