import { describe, expect, test } from "bun:test"
import { executeCapability } from "../src/capabilities.ts"
import {
  ApprovalBindingError,
  ApprovalDeniedError,
  ApprovalPendingError,
  type ApprovalRecord,
  ApprovalRequiredError,
  ApprovalTokenExpiredError,
  ApprovalTokenInvalidError,
  ApprovalTokenReplayError,
  createApprovalCoordinator,
  createDurableEffectJournal,
  createSagaEngine,
  type DurableEffectRecord,
  type DurableEffectStore,
  DurableEffectTransitionError,
  defineSaga,
  MemoryApprovalStore,
  MemoryDurableEffectStore,
  MemorySagaStore,
  reconcileEffects,
  reconcileEffectsPage,
  reconcileSagas,
  reconcileSagasPage,
  SagaAmbiguousStepError,
  SagaConcurrencyError,
  type SagaRecord,
  SagaResolutionError,
  SagaStepNotCommittedError,
  type SagaStepRecord,
  type SagaStore,
} from "../src/durable-execution.ts"
import { durableApprovalProtocol } from "../src/internal/durable-approval-protocol.ts"
import { durableEffectProtocol } from "../src/internal/durable-effect-protocol.ts"
import { durableSagaProtocol } from "../src/internal/durable-saga-protocol.ts"
import { server } from "../src/server.ts"

const secret = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32))
const approvalInput = (resumeToken?: string) => ({
  effectId: crypto.randomUUID(),
  capability: "payments.charge",
  target: "provider:stripe",
  digest: "a".repeat(64),
  identity: { tenantId: "tenant_1", principalId: "user_1" },
  ...(resumeToken === undefined ? {} : { resumeToken }),
  signal: new AbortController().signal,
})

describe("durable protocol state transitions", () => {
  test("effect transitions require the expected version and state", () => {
    const current: DurableEffectRecord = {
      effectId: "effect_1",
      capability: "payments.charge",
      state: "admission",
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }
    const next = durableEffectProtocol.transition(current, {
      effectId: "effect_1",
      version: 1,
      from: "admission",
      to: "executing",
      updatedAt: 2,
    })
    expect(next).toMatchObject({ state: "executing", updatedAt: 2, version: 2 })
    expect(
      durableEffectProtocol.transition(current, {
        effectId: "effect_1",
        version: 1,
        from: "executing",
        to: "committed",
        updatedAt: 3,
      }),
    ).toBeUndefined()
  })

  test("approval transitions bind identity and consume exactly once", () => {
    const current: ApprovalRecord = {
      approvalId: "approval_1",
      effectId: "effect_1",
      capability: "payments.charge",
      tenantId: "tenant_1",
      principalId: "principal_1",
      tokenHash: "token_hash",
      state: "pending",
      createdAt: 1,
      expiresAt: 100,
      updatedAt: 1,
      version: 1,
    }
    const approved = durableApprovalProtocol.decide(current, {
      approvalId: "approval_1",
      tenantId: "tenant_1",
      decision: "approved",
      decidedBy: "operator_1",
      now: 2,
    })
    expect(approved).toMatchObject({ state: "approved", version: 2 })
    const consumed = durableApprovalProtocol.consume(approved, {
      approvalId: "approval_1",
      tenantId: "tenant_1",
      principalId: "principal_1",
      capability: "payments.charge",
      tokenHash: "token_hash",
      now: 3,
    })
    expect(consumed.result).toEqual({ state: "consumed" })
    expect(consumed.next).toMatchObject({ state: "consumed", version: 3 })
    expect(
      durableApprovalProtocol.consume(approved, {
        approvalId: "approval_1",
        tenantId: "tenant_2",
        principalId: "principal_1",
        capability: "payments.charge",
        tokenHash: "token_hash",
        now: 3,
      }).result,
    ).toEqual({ state: "binding" })
  })

  test("saga transitions provide a versioned record and immutable step update", () => {
    const step: SagaStepRecord = {
      name: "charge",
      effectId: "effect_1",
      compensationEffectId: "compensate_1",
      state: "executing",
      compensationArgs: { paymentId: "payment_1" },
      attempts: 0,
    }
    const current: SagaRecord = {
      sagaId: "saga_1",
      definition: "checkout",
      state: "running",
      input: {},
      steps: [step],
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }
    const next = durableSagaProtocol.transition(current, {
      sagaId: "saga_1",
      version: 1,
      record: { ...current, state: "completed", version: 2, updatedAt: 2 },
    })
    expect(next).toMatchObject({ state: "completed", version: 2 })
    expect(
      durableSagaProtocol.transition(current, {
        sagaId: "saga_1",
        version: 2,
        record: { ...current, version: 3 },
      }),
    ).toBeUndefined()
    const committed = durableSagaProtocol.withStep(
      current,
      0,
      { ...step, state: "committed", result: { ok: true } },
      "running",
      2,
    )
    expect(committed.steps[0]).toMatchObject({ state: "committed", result: { ok: true } })
    expect(committed.updatedAt).toBe(2)
  })
})

describe("durable approvals", () => {
  test("signed resume tokens are tenant-bound, operation-bound, and single-use", async () => {
    const store = new MemoryApprovalStore()
    const approval = createApprovalCoordinator({ store, secret: secret(), allowMemoryStore: true })
    let required: ApprovalRequiredError | undefined
    try {
      await approval.authorize(approvalInput())
    } catch (error) {
      expect(error).toBeInstanceOf(ApprovalRequiredError)
      required = error as ApprovalRequiredError
    }
    expect(required).toBeDefined()
    expect(Object.keys(required as ApprovalRequiredError)).not.toContain("resumeToken")
    expect(JSON.stringify(required)).not.toContain(required?.resumeToken as string)
    await expect(approval.authorize(approvalInput(required?.resumeToken))).rejects.toBeInstanceOf(
      ApprovalPendingError,
    )
    expect((await approval.get(required?.approvalId as string))?.state).toBe("pending")
    await approval.decide({
      approvalId: required?.approvalId as string,
      tenantId: "tenant_1",
      decision: "approved",
      decidedBy: "reviewer_1",
    })

    await expect(
      approval.authorize({
        ...approvalInput(required?.resumeToken),
        identity: { tenantId: "tenant_2", principalId: "user_1" },
      }),
    ).rejects.toBeInstanceOf(ApprovalBindingError)
    await expect(
      approval.authorize({ ...approvalInput(required?.resumeToken), target: "provider:other" }),
    ).rejects.toBeInstanceOf(ApprovalBindingError)
    const concurrent = await Promise.allSettled([
      approval.authorize(approvalInput(required?.resumeToken)),
      approval.authorize(approvalInput(required?.resumeToken)),
    ])
    expect(concurrent.filter((result) => result.status === "fulfilled")).toHaveLength(1)
    expect(
      concurrent.some(
        (result) =>
          result.status === "rejected" && result.reason instanceof ApprovalTokenReplayError,
      ),
    ).toBe(true)
    await expect(approval.authorize(approvalInput(required?.resumeToken))).rejects.toBeInstanceOf(
      ApprovalTokenReplayError,
    )

    let denied: ApprovalRequiredError | undefined
    try {
      await approval.authorize(approvalInput())
    } catch (error) {
      denied = error as ApprovalRequiredError
    }
    await approval.decide({
      approvalId: denied?.approvalId as string,
      tenantId: "tenant_1",
      decision: "denied",
      decidedBy: "reviewer_1",
    })
    await expect(approval.authorize(approvalInput(denied?.resumeToken))).rejects.toBeInstanceOf(
      ApprovalDeniedError,
    )
  })

  test("forged and expired tokens fail closed", async () => {
    let now = 1_000
    const approval = createApprovalCoordinator({
      store: new MemoryApprovalStore(),
      secret: secret(),
      ttlMs: 10,
      now: () => now,
      allowMemoryStore: true,
    })
    let required: ApprovalRequiredError | undefined
    try {
      await approval.authorize(approvalInput())
    } catch (error) {
      required = error as ApprovalRequiredError
    }
    const token = required?.resumeToken as string
    const forged = `${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}`
    await expect(approval.authorize(approvalInput(forged))).rejects.toBeInstanceOf(
      ApprovalTokenInvalidError,
    )
    now = 1_011
    const expired = approval.authorize(approvalInput(token))
    await expect(expired).rejects.toBeInstanceOf(ApprovalTokenExpiredError)
    await expect(expired).rejects.toMatchObject({ name: "ApprovalTokenExpiredError" })
  })

  test("validates lookup tokens and rejects overflowing approval clocks", async () => {
    const approval = createApprovalCoordinator({
      store: new MemoryApprovalStore(),
      secret: secret(),
      now: () => Number.MAX_SAFE_INTEGER,
      allowMemoryStore: true,
    })
    await expect(approval.get("\n")).rejects.toThrow("bounded printable token")
    await expect(approval.authorize(approvalInput())).rejects.toThrow("approval expiry")
  })

  test("executeCapability suspends before the effect and resumes only after approval", async () => {
    const approval = createApprovalCoordinator({
      store: new MemoryApprovalStore(),
      secret: secret(),
      allowMemoryStore: true,
    })
    const journalStore = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store: journalStore, allowMemoryStore: true })
    let resumeToken: string | undefined
    let approvalId: string | undefined
    let executions = 0
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .onError((error) => {
        if (error instanceof ApprovalRequiredError) {
          resumeToken = error.resumeToken
          approvalId = error.approvalId
          return new Response(null, { status: 202 })
        }
        return undefined
      })
      .post("/charge", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(
          c,
          "payments.charge",
          {
            target: "provider:stripe",
            approval: {
              gate: approval,
              tenantId: "tenant_1",
              principalId: "user_1",
              ...(resumeToken === undefined ? {} : { resumeToken }),
            },
            journal,
          },
          async () => {
            executions++
          },
        )
        return { ok: true }
      })

    expect(
      (await app.fetch(new Request("http://nifra.test/charge", { method: "POST" }))).status,
    ).toBe(202)
    expect(executions).toBe(0)
    await approval.decide({
      approvalId: approvalId as string,
      tenantId: "tenant_1",
      decision: "approved",
      decidedBy: "reviewer_1",
    })
    expect(
      (await app.fetch(new Request("http://nifra.test/charge", { method: "POST" }))).status,
    ).toBe(200)
    expect(executions).toBe(1)
    expect((await journalStore.list()).map((record) => record.state)).toEqual([
      "failed",
      "committed",
    ])
  })
})

describe("durable journal and saga reconciliation", () => {
  test("stale pre-effect records are incomplete and executing records are ambiguous", async () => {
    const store = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store, now: () => 10, allowMemoryStore: true })
    await journal.intent({ effectId: "effect_incomplete", capability: "db.write" })
    await journal.intent({ effectId: "effect_ambiguous", capability: "payments.charge" })
    await journal.executing("effect_ambiguous")
    expect(await reconcileEffects(store, { staleBefore: 10 })).toEqual([
      {
        effectId: "effect_ambiguous",
        capability: "payments.charge",
        state: "ambiguous",
        updatedAt: 10,
      },
      { effectId: "effect_incomplete", capability: "db.write", state: "incomplete", updatedAt: 10 },
    ])
  })

  test("effect reconciliation is cursor-paginated and bounded", async () => {
    const store = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store, now: () => 10, allowMemoryStore: true })
    await journal.intent({ effectId: "effect_1", capability: "db.write" })
    await journal.intent({ effectId: "effect_2", capability: "db.write" })

    const first = await reconcileEffectsPage(store, { staleBefore: 10, limit: 1 })
    expect(first.findings.map((finding) => finding.effectId)).toEqual(["effect_1"])
    expect(first.cursor).toBeDefined()
    const second = await reconcileEffectsPage(store, {
      staleBefore: 10,
      limit: 1,
      ...(first.cursor === undefined ? {} : { cursor: first.cursor }),
    })
    expect(second.findings.map((finding) => finding.effectId)).toEqual(["effect_2"])
    expect(second.cursor).toBeUndefined()
  })

  test("a record reconciled between pages moves no other record past the cursor", async () => {
    const indexed = new MemoryDurableEffectStore()
    const listed = new MemoryDurableEffectStore()
    // `list` alone, so reconciliation falls back to scanning the listed records.
    const listOnly: DurableEffectStore = {
      create: (record) => listed.create(record),
      get: (effectId) => listed.get(effectId),
      transition: (input) => listed.transition(input),
      list: () => listed.list(),
    }
    for (const store of [indexed, listOnly]) {
      for (let i = 0; i < 25; i++) {
        await store.create({
          effectId: `e${i}`,
          capability: "pay.send",
          state: "admission",
          createdAt: 1,
          updatedAt: 1,
          version: 1,
        })
      }
      const handled = new Set<string>()
      let cursor: string | undefined
      for (let pages = 0; pages < 10; pages++) {
        const page =
          cursor === undefined
            ? await reconcileEffectsPage(store, { staleBefore: 10, limit: 10 })
            : await reconcileEffectsPage(store, { staleBefore: 10, limit: 10, cursor })
        for (const finding of page.findings) {
          handled.add(finding.effectId)
          await store.transition({
            effectId: finding.effectId,
            version: 1,
            from: "admission",
            to: "failed",
            updatedAt: 5,
            errorCode: "reconciled",
          })
        }
        cursor = page.cursor
        if (cursor === undefined) break
      }
      expect(handled.size).toBe(25)
    }
  })

  test("indexed effect scans remain correct after terminal state transitions", async () => {
    const store = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store, now: () => 10, allowMemoryStore: true })
    await journal.intent({ effectId: "effect_pending", capability: "db.write" })
    await journal.intent({ effectId: "effect_committed", capability: "db.write" })
    await journal.executing("effect_committed")
    await journal.committed("effect_committed")
    await journal.intent({ effectId: "effect_failed", capability: "db.write" })
    await journal.failed("effect_failed", { began: false, errorCode: "denied" })

    expect(await reconcileEffects(store, { staleBefore: 10 })).toEqual([
      {
        effectId: "effect_pending",
        capability: "db.write",
        state: "incomplete",
        updatedAt: 10,
      },
    ])
  })

  test("a non-string error code, digest, or capability is refused, from the caller or the store", async () => {
    const store = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store, now: () => 10, allowMemoryStore: true })
    await journal.intent({ effectId: "effect_1", capability: "db.write" })
    await expect(
      journal.failed("effect_1", { began: false, errorCode: JSON.parse("null") }),
    ).rejects.toThrow("durable effect errorCode is invalid")
    const stored = store.get("effect_1")
    for (const corrupt of [
      { errorCode: JSON.parse("null") },
      { digest: ["a".repeat(64)] },
      { capability: ["db.write"] },
    ]) {
      const tampered = new MemoryDurableEffectStore()
      tampered.get = () => JSON.parse(JSON.stringify({ ...stored, ...corrupt }))
      const reader = createDurableEffectJournal({
        store: tampered,
        now: () => 10,
        allowMemoryStore: true,
      })
      await expect(reader.executing("effect_1")).rejects.toThrow(/store returned an invalid/)
    }
  })

  test("compatibility reconciliation fails loudly instead of silently truncating", async () => {
    class OverflowStore extends MemoryDurableEffectStore {
      override scan(
        input: Parameters<MemoryDurableEffectStore["scan"]>[0],
      ): ReturnType<MemoryDurableEffectStore["scan"]> {
        const page = super.scan(input)
        return { ...page, cursor: "more" }
      }
    }
    const store = new OverflowStore()
    const journal = createDurableEffectJournal({ store, now: () => 10, allowMemoryStore: true })
    await journal.intent({ effectId: "effect_1", capability: "db.write" })

    await expect(reconcileEffects(store, { staleBefore: 10 })).rejects.toThrow(
      "use reconcileEffectsPage()",
    )
  })

  test("a lost post-commit journal transition becomes unknown instead of retryable", async () => {
    class LostCommitStore extends MemoryDurableEffectStore {
      override transition(input: Parameters<MemoryDurableEffectStore["transition"]>[0]): boolean {
        if (input.to === "committed") return false
        return super.transition(input)
      }
    }
    const store = new LostCommitStore()
    const journal = createDurableEffectJournal({ store, allowMemoryStore: true })
    let executions = 0
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } }).post(
      "/charge",
      { capabilities: ["payments.charge"] },
      async (c) =>
        executeCapability(c, "payments.charge", { journal }, async () => {
          executions++
        }),
    )
    expect(
      (await app.fetch(new Request("http://nifra.test/charge", { method: "POST" }))).status,
    ).toBe(500)
    expect(executions).toBe(1)
    expect((await store.list())[0]?.state).toBe("unknown")
    expect(await reconcileEffects(store, { staleBefore: Date.now() })).toEqual([
      expect.objectContaining({ state: "ambiguous" }),
    ])
  })

  test("compensates committed steps in reverse order and retries with a stable effect id", async () => {
    let now = 100
    const order: string[] = []
    const compensationIds: string[] = []
    let secondAttempts = 0
    const definition = defineSaga<
      { fail: boolean },
      { reserve: { reservationId: string }; charge: { paymentId: string } }
    >({
      name: "checkout",
      capability: "orders.checkout",
      async run(saga, input) {
        await saga.step("reserve", { reservationId: "r_1" }, async () => {
          order.push("execute:reserve")
          return "reserved"
        })
        await saga.step("charge", { paymentId: "p_1" }, async () => {
          order.push("execute:charge")
          return "charged"
        })
        if (input.fail) throw new Error("business failure")
      },
      compensators: {
        reserve: async (_args, context) => {
          compensationIds.push(context.effectId)
          order.push("compensate:reserve")
        },
        charge: async (_args, context) => {
          compensationIds.push(context.effectId)
          secondAttempts++
          order.push("compensate:charge")
          if (secondAttempts === 1) throw new Error("temporary")
        },
      },
      retry: { maxAttempts: 2, backoffMs: () => 5 },
    })
    const store = new MemorySagaStore()
    const engine = createSagaEngine({ store, now: () => now, allowMemoryStore: true })
    await expect(engine.execute(definition, "saga_1", { fail: true })).rejects.toThrow(
      "business failure",
    )
    expect((await store.get("saga_1"))?.state).toBe("compensating")
    now = 105
    const settled = await engine.compensate(definition, "saga_1")
    expect(settled.state).toBe("compensated")
    expect(order).toEqual([
      "execute:reserve",
      "execute:charge",
      "compensate:charge",
      "compensate:charge",
      "compensate:reserve",
    ])
    expect(compensationIds[0]).toBe(compensationIds[1])
  })

  test("a saga store refuses a transition whose record names another saga", async () => {
    const store = new MemorySagaStore()
    const record = {
      sagaId: "saga_a",
      definition: "test",
      state: "running" as const,
      input: null,
      steps: [],
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }
    expect(store.create(record)).toBe(true)
    expect(
      store.compareAndSet({
        sagaId: "saga_a",
        version: 1,
        record: { ...record, sagaId: "saga_b", updatedAt: 2, version: 2 },
      }),
    ).toBe(false)
    expect(store.get("saga_a")).toEqual(record)
  })

  test("an unknown step outcome is never repeated automatically and is reconciled", async () => {
    const definition = defineSaga<Record<never, never>, { charge: { paymentId: string } }>({
      name: "ambiguous-charge",
      async run(saga) {
        await saga.step("charge", { paymentId: "p_1" }, async () => {
          throw new Error("connection dropped")
        })
      },
      compensators: { charge: async () => {} },
    })
    const store = new MemorySagaStore()
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    await expect(engine.execute(definition, "saga_ambiguous", {})).rejects.toThrow(
      "connection dropped",
    )
    await expect(engine.resume(definition, "saga_ambiguous")).resolves.toMatchObject({
      state: "manual-review",
    })
    expect(await reconcileSagas(store, { staleBefore: Date.now() })).toEqual([
      expect.objectContaining({
        sagaId: "saga_ambiguous",
        reason: "ambiguous-execution",
        step: "charge",
      }),
    ])
    await expect(engine.compensate(definition, "saga_ambiguous")).rejects.toBeInstanceOf(
      SagaAmbiguousStepError,
    )

    const page = await reconcileSagasPage(store, { staleBefore: Date.now(), limit: 1 })
    expect(page.findings).toHaveLength(1)
    expect(page.cursor).toBeUndefined()
  })

  test("operator-confirmed execution outcomes safely resume an ambiguous saga", async () => {
    let attempts = 0
    let observed: string | undefined
    const definition = defineSaga<Record<never, never>, { charge: { paymentId: string } }>({
      name: "operator-resolved-execution",
      async run(saga) {
        observed = await saga.step("charge", { paymentId: "p_1" }, async () => {
          attempts++
          throw new Error("provider response lost")
        })
      },
      compensators: { charge: async () => {} },
    })
    const store = new MemorySagaStore()
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    await expect(engine.execute(definition, "saga_resolved", {})).rejects.toThrow(
      "provider response lost",
    )
    const ambiguous = (await store.get("saga_resolved"))?.steps[0]
    expect(ambiguous?.state).toBe("ambiguous")

    await expect(
      engine.resolveAmbiguity(definition, "saga_resolved", {
        kind: "execution",
        step: "charge",
        effectId: ambiguous?.effectId as string,
        outcome: "invented",
      } as never),
    ).rejects.toThrow("resolution kind or outcome is invalid")
    await expect(
      engine.resolveAmbiguity(definition, "saga_resolved", {
        kind: "execution",
        step: "charge",
        effectId: "wrong_effect",
        outcome: "committed",
        result: "charged",
      }),
    ).rejects.toBeInstanceOf(SagaResolutionError)
    await engine.resolveAmbiguity(definition, "saga_resolved", {
      kind: "execution",
      step: "charge",
      effectId: ambiguous?.effectId as string,
      outcome: "committed",
      result: "charged",
    })
    const settled = await engine.resume(definition, "saga_resolved")
    expect(settled.state).toBe("completed")
    expect(observed).toBe("charged")
    expect(attempts).toBe(1)
  })

  test("operator-confirmed compensation outcomes unblock crash recovery", async () => {
    const definition = defineSaga<Record<never, never>, { reserve: { id: string } }>({
      name: "operator-resolved-compensation",
      async run() {},
      compensators: { reserve: async () => {} },
    })
    const store = new MemorySagaStore()
    expect(
      store.create({
        sagaId: "saga_compensation_resolution",
        definition: definition.name,
        state: "manual-review",
        input: {},
        steps: [
          {
            name: "reserve",
            effectId: "effect_reserve",
            compensationEffectId: "effect_release",
            state: "compensating",
            compensationArgs: { id: "r_1" },
            attempts: 1,
          },
        ],
        createdAt: 1,
        updatedAt: 2,
        version: 1,
      }),
    ).toBe(true)
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    const resolved = await engine.resolveAmbiguity(definition, "saga_compensation_resolution", {
      kind: "compensation",
      step: "reserve",
      effectId: "effect_release",
      outcome: "compensated",
    })
    expect(resolved.steps[0]?.state).toBe("compensated")
    expect((await engine.compensate(definition, "saga_compensation_resolution")).state).toBe(
      "compensated",
    )
  })

  test("an already-aborted saga never invokes a new external effect", async () => {
    const controller = new AbortController()
    controller.abort(new Error("cancelled"))
    let executions = 0
    const definition = defineSaga<Record<never, never>, { write: Record<never, never> }>({
      name: "abort-before-effect",
      async run(saga) {
        await saga.step("write", {}, async () => {
          executions++
        })
      },
      compensators: { write: async () => {} },
    })
    const store = new MemorySagaStore()
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    await expect(
      engine.execute(definition, "saga_aborted", {}, { signal: controller.signal }),
    ).rejects.toThrow("cancelled")
    expect(executions).toBe(0)
    expect(await store.get("saga_aborted")).toBeUndefined()
  })

  test("an abort observed after step persistence is recorded as not committed", async () => {
    const controller = new AbortController()
    class AbortAfterPersistStore extends MemorySagaStore {
      override compareAndSet(input: Parameters<MemorySagaStore["compareAndSet"]>[0]): boolean {
        const accepted = super.compareAndSet(input)
        if (accepted && input.record.steps.at(-1)?.state === "executing") {
          controller.abort(new Error("cancelled after persistence"))
        }
        return accepted
      }
    }
    let executions = 0
    const definition = defineSaga<Record<never, never>, { write: Record<never, never> }>({
      name: "abort-after-persist",
      async run(saga) {
        await saga.step("write", {}, async () => {
          executions++
        })
      },
      compensators: { write: async () => {} },
    })
    const store = new AbortAfterPersistStore()
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    await expect(
      engine.execute(definition, "saga_abort_after_persist", {}, { signal: controller.signal }),
    ).rejects.toThrow("cancelled after persistence")
    expect(executions).toBe(0)
    expect(await store.get("saga_abort_after_persist")).toMatchObject({
      state: "compensating",
      steps: [{ state: "failed", errorCode: "aborted_before_execution" }],
    })
    expect((await engine.compensate(definition, "saga_abort_after_persist")).state).toBe(
      "compensated",
    )
  })

  test("defineSaga validates callbacks and retry policy eagerly", () => {
    expect(() =>
      defineSaga({
        name: "invalid-run",
        run: undefined as never,
        compensators: {},
      }),
    ).toThrow("saga run must be a function")
    expect(() =>
      defineSaga({
        name: "invalid-retry",
        async run() {},
        compensators: {},
        retry: { maxAttempts: 0 },
      }),
    ).toThrow("saga maxAttempts")
  })

  test("compensation retry exhaustion stops in manual review", async () => {
    const definition = defineSaga<{ fail: boolean }, { reserve: { id: string } }>({
      name: "exhausted-compensation",
      async run(saga, input) {
        await saga.step("reserve", { id: "r_1" }, async () => undefined)
        if (input.fail) throw new Error("abort")
      },
      compensators: {
        reserve: async () => {
          throw new Error("provider down")
        },
      },
      retry: { maxAttempts: 1 },
    })
    const store = new MemorySagaStore()
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    await expect(engine.execute(definition, "saga_exhausted", { fail: true })).rejects.toThrow(
      "abort",
    )
    expect((await store.get("saga_exhausted"))?.state).toBe("manual-review")
  })
})

// A saga is owned by one resume/compensate call at a time. Two overlapping calls used to run the
// same steps, and the one that lost a write compensated the other's committed work.
describe("saga ownership", () => {
  const twoSteps = (log: string[], gate?: Promise<void>) =>
    defineSaga<Record<string, never>, { a: unknown; b: unknown }>({
      name: "order",
      async run(saga) {
        await saga.step("a", {}, async () => {
          log.push("exec a")
          await gate
          return 1
        })
        await saga.step("b", {}, async () => {
          log.push("exec b")
          return 2
        })
      },
      compensators: {
        a: async () => {
          log.push("compensate a")
        },
        b: async () => {
          log.push("compensate b")
        },
      },
    })
  const running = (sagaId: string, extra: Partial<SagaRecord> = {}): SagaRecord => ({
    sagaId,
    definition: "order",
    state: "running",
    input: {},
    steps: [],
    createdAt: 1,
    updatedAt: 1,
    version: 1,
    ...extra,
  })

  test("a second resume while the first runs changes nothing and compensates nothing", async () => {
    const log: string[] = []
    let open = () => {}
    const gate = new Promise<void>((resolve) => {
      open = resolve
    })
    const store = new MemorySagaStore()
    store.create(running("s1"))
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    const first = engine.resume(twoSteps(log, gate), "s1")
    await Promise.resolve()
    await expect(engine.resume(twoSteps(log), "s1")).rejects.toBeInstanceOf(SagaConcurrencyError)
    open()
    expect((await first).state).toBe("completed")
    expect(log).toEqual(["exec a", "exec b"])
    expect(store.get("s1")?.owner).toBeUndefined()
  })

  test("overlapping resumes on a store with latency each run every step once", async () => {
    let overlapped = 0
    for (let seed = 1; seed <= 40; seed++) {
      const log: string[] = []
      const memory = new MemorySagaStore()
      let x = seed
      const pause = async () => {
        x = (x * 1103515245 + 12345) & 0x7fffffff
        for (let turns = x % 4; turns > 0; turns--) await Promise.resolve()
      }
      const store: SagaStore = {
        durability: "durable",
        create: (record) => pause().then(() => memory.create(record)),
        get: (sagaId) => pause().then(() => memory.get(sagaId)),
        compareAndSet: (input) => pause().then(() => memory.compareAndSet(input)),
      }
      memory.create(running("s1"))
      const engine = createSagaEngine({ store })
      const settled = await Promise.allSettled([
        engine.resume(twoSteps(log), "s1"),
        pause().then(() => engine.resume(twoSteps(log), "s1")),
      ])
      if (settled.some((result) => result.status === "rejected")) overlapped++
      expect(settled.some((result) => result.status === "fulfilled")).toBe(true)
      expect(
        settled.every(
          (result) =>
            result.status === "fulfilled" || result.reason instanceof SagaConcurrencyError,
        ),
      ).toBe(true)
      expect(log).toEqual(["exec a", "exec b"])
      expect(memory.get("s1")?.state).toBe("completed")
    }
    expect(overlapped).toBeGreaterThan(0)
  })

  test("a lapsed lease is taken over; a step it left executing goes to review", async () => {
    let clock = 10_000
    const store = new MemorySagaStore()
    const executing: SagaStepRecord = {
      name: "a",
      effectId: crypto.randomUUID(),
      compensationEffectId: crypto.randomUUID(),
      state: "executing",
      compensationArgs: {},
      attempts: 0,
    }
    store.create(running("s1", { steps: [executing], owner: "dead-run", leaseUntil: 20_000 }))
    const engine = createSagaEngine({ store, allowMemoryStore: true, now: () => clock })
    await expect(engine.resume(twoSteps([]), "s1")).rejects.toBeInstanceOf(SagaConcurrencyError)
    expect(store.get("s1")?.version).toBe(1)
    clock = 20_001
    await expect(engine.resume(twoSteps([]), "s1")).rejects.toBeInstanceOf(SagaAmbiguousStepError)
    expect(store.get("s1")).toMatchObject({ state: "manual-review" })
    expect(store.get("s1")?.owner).toBeUndefined()
  })

  test("a run aborted between steps releases the saga for an immediate retry", async () => {
    const log: string[] = []
    const store = new MemorySagaStore()
    store.create(running("s1"))
    const engine = createSagaEngine({ store, allowMemoryStore: true })
    const controller = new AbortController()
    const aborting = defineSaga<Record<string, never>, { a: unknown; b: unknown }>({
      name: "order",
      async run(saga) {
        await saga.step("a", {}, async () => {
          log.push("exec a")
          controller.abort(new Error("stop"))
          return 1
        })
        await saga.step("b", {}, async () => 2)
      },
      compensators: { a: async () => {}, b: async () => {} },
    })
    await expect(engine.resume(aborting, "s1", { signal: controller.signal })).rejects.toThrow(
      "stop",
    )
    expect(store.get("s1")?.owner).toBeUndefined()
  })

  test("durable approval coordinator validation, token verification, store guards, and MemoryApprovalStore edges", async () => {
    const rawSecret = secret()
    expect(() =>
      createApprovalCoordinator({ store: new MemoryApprovalStore(), secret: rawSecret }),
    ).toThrow(/durable/)
    expect(() =>
      createApprovalCoordinator({
        store: new MemoryApprovalStore(),
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard
        secret: "not-bytes" as never,
        allowMemoryStore: true,
      }),
    ).toThrow(/32 random bytes/)
    expect(() =>
      createApprovalCoordinator({
        store: new MemoryApprovalStore(),
        secret: new Uint8Array(31),
        allowMemoryStore: true,
      }),
    ).toThrow(/32 random bytes/)

    const clock = 1_000
    const store = new MemoryApprovalStore()
    const baseStore: Parameters<typeof createApprovalCoordinator>[0]["store"] = {
      durability: "durable",
      create: (r) => store.create(r),
      get: (id) => store.get(id),
      decide: (i) => store.decide(i),
      consume: (i) => store.consume(i),
    }
    const approval = createApprovalCoordinator({
      store: baseStore,
      secret: rawSecret,
      ttlMs: 100,
      now: () => clock,
    })

    // Aborted signal fails before any store write
    const ac = new AbortController()
    ac.abort(new Error("aborted-early"))
    await expect(approval.authorize({ ...approvalInput(), signal: ac.signal })).rejects.toThrow(
      "aborted-early",
    )
    expect(store.list()).toHaveLength(0)

    // Omitting optional target/digest keeps them absent from stored record
    let idNoMeta = ""
    let tokNoMeta = ""
    try {
      await approval.authorize({
        effectId: "eff-nometa",
        capability: "payments.charge",
        identity: { tenantId: "t1", principalId: "p1" },
        signal: new AbortController().signal,
      })
    } catch (e) {
      if (!(e instanceof ApprovalRequiredError)) throw e
      idNoMeta = e.approvalId
      tokNoMeta = e.resumeToken
    }
    const rec = await approval.get(idNoMeta)
    expect(rec).toBeDefined()
    expect("target" in rec!).toBe(false)
    expect("digest" in rec!).toBe(false)
    expect(await approval.get("missing-id")).toBeUndefined()

    // decide rejects unknown id
    await expect(
      approval.decide({
        approvalId: "missing-id",
        tenantId: "t1",
        decision: "approved",
        decidedBy: "rev",
      }),
    ).rejects.toThrow(/approval decision rejected/)

    // Approve and consume without target/digest
    await approval.decide({
      approvalId: idNoMeta,
      tenantId: "t1",
      decision: "approved",
      decidedBy: "rev",
    })
    await expect(
      approval.authorize({
        effectId: "eff-nometa",
        capability: "payments.charge",
        identity: { tenantId: "t1", principalId: "p1" },
        resumeToken: tokNoMeta,
        signal: new AbortController().signal,
      }),
    ).resolves.toBeUndefined()

    // Verify token format, base64url unpadded length, length > 2048, and exp === now()
    // @ts-expect-error testing non-string runtime guard
    await expect(approval.authorize(approvalInput(123))).rejects.toBeInstanceOf(
      ApprovalTokenInvalidError,
    )
    for (const bad of [`v1.${"a".repeat(2046)}`, "v1.abc", "v2.abc.def", "v1.abc.!!!"]) {
      await expect(approval.authorize(approvalInput(bad))).rejects.toBeInstanceOf(
        ApprovalTokenInvalidError,
      )
    }

    const key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array([...rawSecret]),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const b64u = (bytes: Uint8Array) =>
      btoa(String.fromCharCode(...bytes))
        .replaceAll("+", "-")
        .replaceAll("/", "_")
        .replaceAll("=", "")
    const signClaims = async (claims: unknown) => {
      const payload = b64u(new TextEncoder().encode(JSON.stringify(claims)))
      const sig = new Uint8Array(
        await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
      )
      return `v1.${payload}.${b64u(sig)}`
    }
    for (const badClaims of [
      null,
      123,
      { v: 2, id: "a", nonce: "b", exp: 2000 },
      { v: 1, id: 1, nonce: "b", exp: 2000 },
      { v: 1, id: "a", nonce: 1, exp: 2000 },
      { v: 1, id: "a", nonce: "b", exp: 1.5 },
    ]) {
      await expect(
        approval.authorize(approvalInput(await signClaims(badClaims))),
      ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)
    }
    // Exact expiry boundary exp === now()
    const boundaryTok = await signClaims({ v: 1, id: "a", nonce: "b", exp: 1_000 })
    await expect(approval.authorize(approvalInput(boundaryTok))).rejects.toBeInstanceOf(
      ApprovalTokenExpiredError,
    )

    // Store rejection on create(), store expired state, and unknown/missing record state
    const rejectCreate = createApprovalCoordinator({
      store: { ...baseStore, create: () => false },
      secret: rawSecret,
    })
    await expect(rejectCreate.authorize(approvalInput())).rejects.toThrow(
      /rejected a unique approval id/,
    )

    const validTok = await signClaims({ v: 1, id: "x", nonce: "n", exp: 2_000 })
    const storeExpired = createApprovalCoordinator({
      store: { ...baseStore, consume: () => ({ state: "expired" }) },
      secret: rawSecret,
      now: () => clock,
    })
    await expect(storeExpired.authorize(approvalInput(validTok))).rejects.toBeInstanceOf(
      ApprovalTokenExpiredError,
    )
    const storeMissing = createApprovalCoordinator({
      store: { ...baseStore, consume: () => ({ state: "missing" }) },
      secret: rawSecret,
      now: () => clock,
    })
    await expect(storeMissing.authorize(approvalInput(validTok))).rejects.toBeInstanceOf(
      ApprovalTokenInvalidError,
    )

    // MemoryApprovalStore duplicate create returns false
    const existing = store.list()[0]!
    expect(store.create(existing)).toBe(false)
  })

  test("durable effect journal validation, reconciliation observers, and store edges", async () => {
    const {
      createDurableEffectJournal,
      DurableEffectTransitionError,
      MemoryDurableEffectStore,
      reconcileEffects,
      reconcileEffectsPage,
    } = await import("../src/durable-effect.ts")
    const { MAX_RECONCILIATION_LIMIT } = await import("../src/internal/durable-shared.ts")

    expect(() => createDurableEffectJournal({ store: new MemoryDurableEffectStore() })).toThrow(
      /durability === "durable"/,
    )

    let clock = 1_000
    const mem = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({
      store: mem,
      now: () => clock,
      allowMemoryStore: true,
    })

    // Invalid inputs to intent & failed
    await expect(journal.intent({ effectId: "bad-cap", capability: "BAD CAP" })).rejects.toThrow(
      /capability is invalid/,
    )
    await expect(
      journal.intent({ effectId: "bad-dig", capability: "p.a", digest: "not-hex" }),
    ).rejects.toThrow(/digest is invalid/)

    // Valid intent without optional target/digest/identity, then executing, then duplicate create & transitions
    await journal.intent({ effectId: "e-min", capability: "p.a" })
    await expect(journal.intent({ effectId: "e-min", capability: "p.a" })).rejects.toBeInstanceOf(
      DurableEffectTransitionError,
    )
    expect(mem.create(mem.get("e-min")!)).toBe(false)
    expect(mem.get("missing-id")).toBeUndefined()
    expect(
      mem.transition({
        effectId: "missing-id",
        version: 1,
        from: "admission",
        to: "executing",
        updatedAt: 1000,
      }),
    ).toBe(false)
    expect(
      mem.transition({
        effectId: "e-min",
        version: 1,
        from: "executing",
        to: "committed",
        updatedAt: 1000,
      }),
    ).toBe(false)

    await expect(journal.executing("no-such")).rejects.toBeInstanceOf(DurableEffectTransitionError)
    await expect(journal.failed("e-min", { began: false, errorCode: "BAD CODE!" })).rejects.toThrow(
      /errorCode is invalid/,
    )
    await journal.failed("e-min", { began: false, errorCode: "clean_fail" })
    expect(mem.get("e-min")?.state).toBe("failed")
    expect(mem.get("e-min")?.errorCode).toBe("clean_fail")

    await journal.intent({
      effectId: "e-unk",
      capability: "p.b",
      target: "tgt",
      digest: "0".repeat(64),
      identity: { tenantId: "t1", principalId: "u1" },
    })
    await journal.executing("e-unk")
    await journal.failed("e-unk", { began: true, errorCode: "exec_err" })
    expect(mem.get("e-unk")?.state).toBe("unknown")

    // Corrupted stored records are rejected in current()
    const validRec = mem.get("e-unk")!
    const badRecords = [
      { ...validRec, effectId: "other" },
      { ...validRec, version: 0 },
      { ...validRec, createdAt: 2_000, updatedAt: 1_000 },
      { ...validRec, digest: "short" },
      { ...validRec, tenantId: "t1", principalId: undefined },
      { ...validRec, errorCode: "BAD!" },
    ]
    for (const bad of badRecords) {
      const badJournal = createDurableEffectJournal({
        store: {
          durability: "durable",
          create: () => true,
          get: () => JSON.parse(JSON.stringify(bad)),
          transition: () => true,
        },
      })
      await expect(badJournal.committed(validRec.effectId)).rejects.toThrow(TypeError)
    }

    // Store transition returns false
    const rejectTxJournal = createDurableEffectJournal({
      store: {
        durability: "durable",
        create: () => true,
        get: () => ({ ...validRec, state: "executing" }),
        transition: () => false,
      },
    })
    await expect(rejectTxJournal.committed(validRec.effectId)).rejects.toBeInstanceOf(
      DurableEffectTransitionError,
    )
    await expect(
      rejectTxJournal.failed(validRec.effectId, { began: true, errorCode: "err_1" }),
    ).rejects.toBeInstanceOf(DurableEffectTransitionError)

    // reconcileEffectsPage observer + list()-only store + staleBefore boundary + range overflow
    await journal.intent({ effectId: "e-adm", capability: "p.a" })
    clock = 2_000
    await journal.intent({ effectId: "e-fresh", capability: "p.a" })
    const events: Array<{ stage: string; phase: string; errorCode?: string }> = []
    const listOnlyStore = {
      durability: "durable" as const,
      create: () => false,
      get: () => undefined,
      transition: () => false,
      list: () => [
        ...mem.list(),
        { ...validRec, effectId: "bad id", state: "unknown" as const },
        { ...validRec, effectId: "bad-cap-id", capability: "BAD!", state: "unknown" as const },
      ],
    }
    const page = await reconcileEffectsPage(listOnlyStore, {
      staleBefore: 1_000,
      observer: (e) => events.push(e),
    })
    expect(page.findings.map((f) => [f.effectId, f.state])).toEqual([
      ["e-adm", "incomplete"],
      ["e-unk", "ambiguous"],
    ])
    expect(events.map((e) => [e.phase, e.errorCode])).toEqual([
      ["failed", "effect_incomplete"],
      ["ambiguous", "effect_ambiguous"],
    ])
    await expect(
      reconcileEffectsPage(
        {
          durability: "durable",
          create: () => false,
          get: () => undefined,
          transition: () => false,
        },
        { staleBefore: 1_000 },
      ),
    ).rejects.toThrow(/does not support reconciliation/)

    // Exceeding MAX_RECONCILIATION_LIMIT triggers RangeError
    const many = Array.from({ length: MAX_RECONCILIATION_LIMIT + 1 }, (_, i) => ({
      ...validRec,
      effectId: `e-${i}`,
      state: "unknown" as const,
    }))
    await expect(
      reconcileEffects(
        {
          durability: "durable",
          create: () => false,
          get: () => undefined,
          transition: () => false,
          list: () => many,
        },
        { staleBefore: 5_000 },
      ),
    ).rejects.toBeInstanceOf(RangeError)
  })

  test("durable saga validation, backoff errors, lease contention, ambiguity resolution, and reconciliation", async () => {
    const {
      createSagaEngine,
      defineSaga,
      MemorySagaStore,
      reconcileSagas,
      reconcileSagasPage,
      SagaAmbiguousStepError,
      SagaConcurrencyError,
      SagaResolutionError,
      SagaStepNotCommittedError,
    } = await import("../src/durable-saga.ts")
    const { MAX_RECONCILIATION_LIMIT } = await import("../src/internal/durable-shared.ts")

    // @ts-expect-error testing null definition rejection
    expect(() => defineSaga(null)).toThrow(TypeError)
    expect(() =>
      defineSaga({
        name: "s",
        capability: "BAD!",
        run: async () => {},
        compensators: {},
      }),
    ).toThrow(/capability is invalid/)
    expect(() =>
      defineSaga({
        name: "s",
        // @ts-expect-error testing non-function run validation
        run: "bad",
        compensators: {},
      }),
    ).toThrow(/run must be a function/)
    expect(() =>
      defineSaga({
        name: "s",
        run: async () => {},
        // @ts-expect-error testing invalid compensators
        compensators: [],
      }),
    ).toThrow(/compensators must be an object/)
    expect(() =>
      defineSaga({
        name: "s",
        run: async () => {},
        // @ts-expect-error testing non-function compensator
        compensators: { a: 123 },
      }),
    ).toThrow(/must be a function/)
    expect(() =>
      defineSaga({
        name: "s",
        run: async () => {},
        compensators: {},
        // @ts-expect-error testing null retry policy rejection
        retry: null,
      }),
    ).toThrow(/retry must be an object/)
    expect(() =>
      defineSaga({
        name: "s",
        run: async () => {},
        compensators: {},
        // @ts-expect-error testing invalid backoffMs
        retry: { backoffMs: "nope" },
      }),
    ).toThrow(/backoffMs must be a function/)

    expect(new SagaStepNotCommittedError().code).toBe("not_committed")
    expect(() => new SagaStepNotCommittedError("INVALID!")).toThrow(/error code is invalid/)
    expect(() => createSagaEngine({ store: new MemorySagaStore() })).toThrow(
      /durability === "durable"/,
    )

    let clock = 1_000
    const store = new MemorySagaStore()
    const engine = createSagaEngine({
      store,
      now: () => clock,
      allowMemoryStore: true,
      leaseMs: 5_000,
    })

    const saga = defineSaga({
      name: "order",
      retry: { maxAttempts: 2, backoffMs: () => 500 },
      compensators: {
        step1: async () => {
          throw new Error("comp fail")
        },
      },
      async run(ctx) {
        await ctx.step("step1", {}, async () => "ok")
        throw new Error("boom")
      },
    })

    // Run triggers step1 commit, run throws, compensation attempt 1 fails with nextAttemptAt = 1500
    await expect(engine.execute(saga, "saga-1", {})).rejects.toThrow("boom")
    const rec1 = store.get("saga-1")!
    expect(rec1.state).toBe("compensating")
    expect(rec1.steps[0]?.nextAttemptAt).toBe(1_500)

    // Compensate before nextAttemptAt (1499 < 1500) returns without retrying; at === 1500 proceeds and exhausts -> manual-review
    clock = 1_499
    const paused = await engine.compensate(saga, "saga-1")
    expect(paused.steps[0]?.attempts).toBe(1)
    clock = 1_500
    const exhausted = await engine.compensate(saga, "saga-1")
    expect(exhausted.state).toBe("manual-review")
    expect(exhausted.steps[0]?.attempts).toBe(2)

    // Invalid backoff return value triggers invalid_retry_policy & RangeError
    const badBackoffSaga = defineSaga({
      name: "bad-backoff",
      retry: { maxAttempts: 3, backoffMs: () => -5 },
      compensators: {
        s1: async () => {
          throw new Error("comp fail")
        },
      },
      async run(ctx) {
        await ctx.step("s1", {}, async () => 1)
        throw new Error("fail")
      },
    })
    await expect(engine.execute(badBackoffSaga, "saga-bb", {})).rejects.toBeInstanceOf(RangeError)
    expect(store.get("saga-bb")?.state).toBe("manual-review")
    expect(store.get("saga-bb")?.steps[0]?.errorCode).toBe("invalid_retry_policy")

    // Completed saga duplicate execute throws, resume & compensate return immediately
    const okSaga = defineSaga({
      name: "ok-saga",
      compensators: { s1: async () => {} },
      async run(ctx) {
        await ctx.step("s1", {}, async () => 42)
      },
    })
    const okRec = await engine.execute(okSaga, "saga-ok", {})
    expect(okRec.state).toBe("completed")
    await expect(engine.execute(okSaga, "saga-ok", {})).rejects.toThrow(/already exists/)
    expect((await engine.resume(okSaga, "saga-ok")).state).toBe("completed")
    expect((await engine.compensate(okSaga, "saga-ok")).state).toBe("completed")
    await expect(engine.resume(saga, "saga-ok")).rejects.toThrow(/definition mismatch/)
    await expect(engine.resume(okSaga, "missing-saga")).rejects.toThrow(/not found/)

    // Live lease contention throws SagaConcurrencyError; MemorySagaStore edge checks
    expect(store.create(okRec)).toBe(false)
    expect(store.get("missing-saga")).toBeUndefined()
    expect(
      store.compareAndSet({
        sagaId: "missing-saga",
        version: 1,
        record: okRec,
      }),
    ).toBe(false)

    // resolveAmbiguity compensation branch & error checks
    const compAmbSaga = defineSaga({
      name: "comp-amb",
      retry: { maxAttempts: 2 },
      compensators: { s1: async () => {} },
      async run(ctx) {
        await ctx.step("s1", {}, async () => 1)
      },
    })
    await store.create({
      sagaId: "saga-amb",
      definition: "comp-amb",
      state: "compensating",
      input: {},
      steps: [
        {
          name: "s1",
          effectId: "eff-1",
          compensationEffectId: "ceff-1",
          state: "compensating",
          compensationArgs: {},
          attempts: 2,
        },
      ],
      createdAt: 1000,
      updatedAt: 1000,
      version: 1,
    })
    await expect(engine.compensate(compAmbSaga, "saga-amb")).rejects.toBeInstanceOf(
      SagaAmbiguousStepError,
    )
    const missingStep = await engine.resolveAmbiguity(compAmbSaga, "saga-amb", {
      kind: "compensation",
      step: "s1",
      effectId: "ceff-1",
      outcome: "not-compensated",
    })
    expect(missingStep.state).toBe("manual-review")

    await expect(
      engine.resolveAmbiguity(compAmbSaga, "saga-amb", {
        kind: "compensation",
        step: "s1",
        effectId: "wrong",
        outcome: "compensated",
      }),
    ).rejects.toBeInstanceOf(SagaResolutionError)
    await expect(
      engine.resolveAmbiguity(compAmbSaga, "saga-amb", {
        kind: "compensation",
        step: "s1",
        effectId: "ceff-1",
        outcome: "compensated",
      }),
    ).rejects.toThrow(/not awaiting a compensation resolution/)

    // Live lease rejection
    await store.create({
      sagaId: "saga-leased",
      definition: "ok-saga",
      state: "running",
      input: {},
      steps: [],
      owner: "other-owner",
      leaseUntil: clock + 10_000,
      createdAt: 1000,
      updatedAt: 1000,
      version: 1,
    })
    await expect(engine.resume(okSaga, "saga-leased")).rejects.toBeInstanceOf(SagaConcurrencyError)

    // reconcileSagasPage list() fallback & staleBefore exact equality & MAX_RECONCILIATION_LIMIT
    const recon = await reconcileSagasPage(
      {
        durability: "durable",
        create: () => false,
        get: () => undefined,
        compareAndSet: () => false,
        list: () => store.list(),
      },
      { staleBefore: 1000 },
    )
    expect(
      recon.findings.some((f) => f.sagaId === "saga-leased" && f.reason === "stale-running"),
    ).toBe(true)
    expect(recon.findings.some((f) => f.reason === "manual-review")).toBe(true)
    await expect(
      reconcileSagasPage(
        {
          durability: "durable",
          create: () => false,
          get: () => undefined,
          compareAndSet: () => false,
        },
        { staleBefore: 1000 },
      ),
    ).rejects.toThrow(/does not support reconciliation/)

    const manySagas = Array.from({ length: MAX_RECONCILIATION_LIMIT + 1 }, (_, i) => ({
      ...okRec,
      sagaId: `s-${i}`,
      state: "manual-review" as const,
    }))
    await expect(
      reconcileSagas(
        {
          durability: "durable",
          create: () => false,
          get: () => undefined,
          compareAndSet: () => false,
          list: () => manySagas,
        },
        { staleBefore: 5000 },
      ),
    ).rejects.toBeInstanceOf(RangeError)
  })

  test("approval, effect, and saga validation and property assertions", async () => {
    const k = secret()
    const approvalStore = new MemoryApprovalStore()
    expect(() =>
      createApprovalCoordinator({
        store: approvalStore,
        secret: k,
        ttlMs: 0,
        allowMemoryStore: true,
      }),
    ).toThrow(RangeError)
    expect(await approvalStore.get("missing-approval")).toBeUndefined()
    expect(
      await approvalStore.decide({
        approvalId: "missing-approval",
        tenantId: "tenant_1",
        decision: "approved",
        decidedBy: "admin",
        now: 1,
      }),
    ).toBe(false)

    // Error .name and non-configurable/non-writable resumeToken descriptor
    const reqErr = new ApprovalRequiredError("ap_1", "eff_1", "tok_1", 12345)
    expect(reqErr.name).toBe("ApprovalRequiredError")
    expect(reqErr.effectId).toBe("eff_1")
    expect(reqErr.expiresAt).toBe(12345)
    expect(Object.getOwnPropertyDescriptor(reqErr, "resumeToken")).toMatchObject({
      configurable: false,
      writable: false,
    })
    expect(new ApprovalTokenInvalidError().name).toBe("ApprovalTokenInvalidError")
    expect(new ApprovalTokenExpiredError().name).toBe("ApprovalTokenExpiredError")
    expect(new ApprovalTokenReplayError().name).toBe("ApprovalTokenReplayError")
    expect(new ApprovalBindingError().name).toBe("ApprovalBindingError")
    expect(new ApprovalPendingError().name).toBe("ApprovalPendingError")
    expect(new ApprovalDeniedError().name).toBe("ApprovalDeniedError")
    expect(new DurableEffectTransitionError("eff_1", "a->b").name).toBe(
      "DurableEffectTransitionError",
    )
    expect(new SagaConcurrencyError("s_1").name).toBe("SagaConcurrencyError")
    expect(new SagaAmbiguousStepError("s_1", "st_1", "eff_1").name).toBe("SagaAmbiguousStepError")
    expect(new SagaResolutionError("s_1", "st_1", "bad").name).toBe("SagaResolutionError")
    expect(new SagaStepNotCommittedError().name).toBe("SagaStepNotCommittedError")

    const coordinator = createApprovalCoordinator({
      store: approvalStore,
      secret: k,
      ttlMs: 60_000,
      now: () => 1000,
      allowMemoryStore: true,
    })
    // Invalid identity tokens in authorize
    await expect(
      coordinator.authorize({
        ...approvalInput(),
        identity: { tenantId: "", principalId: "user_1" },
      }),
    ).rejects.toThrow(TypeError)
    await expect(
      coordinator.authorize({
        ...approvalInput(),
        identity: { tenantId: "tenant_1", principalId: "bad principal" },
      }),
    ).rejects.toThrow(TypeError)
    // Invalid characters in decide
    await expect(
      coordinator.decide({ approvalId: "", tenantId: "t", decision: "approved", decidedBy: "a" }),
    ).rejects.toThrow(TypeError)
    await expect(
      coordinator.decide({ approvalId: "a", tenantId: "", decision: "approved", decidedBy: "a" }),
    ).rejects.toThrow(TypeError)
    await expect(
      coordinator.decide({ approvalId: "a", tenantId: "t", decision: "approved", decidedBy: "" }),
    ).rejects.toThrow(TypeError)

    // Authorize without target or digest omits own properties
    let reqThrown: ApprovalRequiredError | undefined
    try {
      await coordinator.authorize({
        effectId: "eff-no-opt",
        capability: "payments.charge",
        identity: { tenantId: "tenant_1", principalId: "user_1" },
        signal: new AbortController().signal,
      })
    } catch (error) {
      if (!(error instanceof ApprovalRequiredError)) throw error
      reqThrown = error
    }
    expect(reqThrown).toBeInstanceOf(ApprovalRequiredError)
    const createdRec = await approvalStore.get(reqThrown!.approvalId)
    expect(createdRec).toBeDefined()
    expect("target" in createdRec!).toBe(false)
    expect("digest" in createdRec!).toBe(false)

    // Invalid base64url characters surface as an approval error.
    await expect(
      coordinator.authorize({
        ...approvalInput("abc.def$"),
      }),
    ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)
    await expect(
      coordinator.authorize({
        ...approvalInput(`${"a".repeat(2044)}.abcd`),
      }),
    ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)

    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      new Uint8Array([...k]),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const signPayload = async (obj: Record<string, unknown>) => {
      const pBytes = new TextEncoder().encode(JSON.stringify(obj))
      const pB64 = Buffer.from(pBytes).toString("base64url")
      const sig = new Uint8Array(
        await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(pB64)),
      )
      const sB64 = Buffer.from(sig).toString("base64url")
      return `v1.${pB64}.${sB64}`
    }
    const baseClaim = {
      v: 1,
      id: "ap_x",
      nonce: "n1",
      exp: 60_000,
    }
    // Forged signature over valid existing claim ID MUST still fail signature check (`if (!valid)`), even if store would accept it by id
    const customCoordinator = createApprovalCoordinator({
      store: {
        durability: "durable",
        create: (r) => approvalStore.create(r),
        get: (id) => approvalStore.get(id),
        decide: (i) => approvalStore.decide(i),
        consume: () => ({ state: "consumed" }),
      },
      secret: k,
      ttlMs: 60_000,
      now: () => 1000,
    })
    const forgedValidClaim = await signPayload(baseClaim)
    const tamperedSig = `${forgedValidClaim.slice(0, forgedValidClaim.lastIndexOf(".") + 1)}${"A".repeat(43)}`
    await expect(
      customCoordinator.authorize({ ...approvalInput(tamperedSig), effectId: "eff_x" }),
    ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)

    // Oversized > 2048 fails ApprovalTokenInvalidError; real signed valid token resolves with stub consume
    const validClaimTok = await signPayload(baseClaim)
    await expect(
      customCoordinator.authorize({ ...approvalInput(validClaimTok), effectId: "eff_x" }),
    ).resolves.toBeUndefined()
    const paddedClaim = { ...baseClaim, padding: "" }
    const claimBytes = new TextEncoder().encode(JSON.stringify(paddedClaim)).length
    const belowLimit = await signPayload({ ...paddedClaim, padding: "x".repeat(1500 - claimBytes) })
    const aboveLimit = await signPayload({ ...paddedClaim, padding: "x".repeat(1501 - claimBytes) })
    expect(belowLimit).toHaveLength(2047)
    expect(aboveLimit).toHaveLength(2049)
    await expect(
      customCoordinator.authorize({ ...approvalInput(belowLimit), effectId: "eff_x" }),
    ).resolves.toBeUndefined()
    await expect(
      customCoordinator.authorize({ ...approvalInput(aboveLimit), effectId: "eff_x" }),
    ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)
    // Standard base64 / whitespace chars inside an otherwise valid signature MUST be rejected by base64UrlToBytes regex (atob alone accepts whitespace)
    const sigDot = validClaimTok.lastIndexOf(".")
    const spacedSigTok = `${validClaimTok.slice(0, sigDot + 1)}${validClaimTok.slice(sigDot + 1, sigDot + 5)} ${validClaimTok.slice(sigDot + 5)}`
    await expect(
      customCoordinator.authorize({ ...approvalInput(spacedSigTok), effectId: "eff_x" }),
    ).rejects.toBeInstanceOf(ApprovalTokenInvalidError)

    // Target and digest optional spread in authorize() (`target: undefined` / `digest: undefined` omitted on store.consume)
    const consumeInputs: Array<Record<string, unknown>> = []
    const spyCoordinator = createApprovalCoordinator({
      store: {
        durability: "durable",
        create: () => true,
        get: () => undefined,
        decide: () => false,
        consume: (i) => {
          consumeInputs.push(i)
          return { state: "consumed" }
        },
      },
      secret: k,
      ttlMs: 60_000,
      now: () => 1000,
    })
    await spyCoordinator.authorize({
      effectId: "eff_x",
      capability: "payments.charge",
      identity: { tenantId: "t1", principalId: "u1" },
      resumeToken: validClaimTok,
      signal: new AbortController().signal,
    })
    expect("target" in consumeInputs[0]!).toBe(false)
    expect("digest" in consumeInputs[0]!).toBe(false)

    // Tampered signed token with invalid id / nonce fails assertToken with TypeError
    const badIdTok = await signPayload({ ...baseClaim, id: "" })
    await expect(
      coordinator.authorize({ ...approvalInput(badIdTok), effectId: "eff_x" }),
    ).rejects.toThrow(TypeError)
    const badNonceTok = await signPayload({ ...baseClaim, nonce: "bad nonce" })
    await expect(
      coordinator.authorize({ ...approvalInput(badNonceTok), effectId: "eff_x" }),
    ).rejects.toThrow(TypeError)

    // DurableEffectStore & Journal edge assertions
    const effectStore = new MemoryDurableEffectStore()
    expect(await effectStore.get("missing")).toBeUndefined()
    expect(
      await effectStore.transition({
        effectId: "missing",
        version: 1,
        from: "admission",
        to: "executing",
        updatedAt: 1,
      }),
    ).toBe(false)
    const journal = createDurableEffectJournal({
      store: effectStore,
      now: () => 500,
      allowMemoryStore: true,
    })
    await expect(
      journal.intent({
        effectId: "",
        capability: "payments.charge",
      }),
    ).rejects.toThrow()
    await expect(
      journal.intent({
        effectId: "e1",
        capability: "payments.charge",
        target: "",
      }),
    ).rejects.toThrow()
    await expect(
      journal.intent({
        effectId: "e1",
        capability: "payments.charge",
        identity: { tenantId: "", principalId: "u" },
      }),
    ).rejects.toThrow()
    await expect(
      journal.intent({
        effectId: "e1",
        capability: "payments.charge",
        identity: { tenantId: "t", principalId: "" },
      }),
    ).rejects.toThrow()

    await journal.intent({ effectId: "e-no-opt", capability: "payments.charge" })
    const noOptRec = await effectStore.get("e-no-opt")
    expect(noOptRec).toBeDefined()
    expect("target" in noOptRec!).toBe(false)
    expect("digest" in noOptRec!).toBe(false)
    expect("tenantId" in noOptRec!).toBe(false)
    expect("principalId" in noOptRec!).toBe(false)
    await journal.executing("e-no-opt")
    await journal.committed("e-no-opt")
    const committedNoErr = await effectStore.get("e-no-opt")
    expect(committedNoErr?.state).toBe("committed")
    expect("errorCode" in committedNoErr!).toBe(false)
    expect(
      effectStore
        .scan({ states: ["admission"], limit: 20 })
        .records.some((r) => r.effectId === "e-no-opt"),
    ).toBe(false)
    expect(
      effectStore
        .scan({ states: ["committed"], limit: 20 })
        .records.some((r) => r.effectId === "e-no-opt"),
    ).toBe(true)

    await journal.intent({
      effectId: "e-with-opt",
      capability: "payments.charge",
      target: "stripe",
      digest: "d".repeat(64),
      identity: { tenantId: "t1", principalId: "u1" },
    })
    const withOptRec = await effectStore.get("e-with-opt")
    expect(withOptRec?.target).toBe("stripe")
    expect(withOptRec?.digest).toBe("d".repeat(64))
    expect(withOptRec?.tenantId).toBe("t1")
    expect(withOptRec?.principalId).toBe("u1")
    await journal.failed("e-with-opt", { began: false, errorCode: "err_code" })
    const failedRec = await effectStore.get("e-with-opt")
    expect(failedRec?.errorCode).toBe("err_code")

    // Corrupted stored record checks one-field-bad-at-a-time on effect store (transition: true ensures only validation throws)
    const makeRawEffectStore = (rec: Record<string, unknown>): DurableEffectStore => ({
      durability: "durable",
      create: () => false,
      get: () => JSON.parse(JSON.stringify(rec)),
      transition: () => true,
    })
    const validEff: DurableEffectRecord = {
      effectId: "e_bad",
      capability: "payments.charge",
      state: "admission",
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }
    for (const [badField, errCtor] of [
      [{ state: "invalid-state" }, TypeError],
      [{ capability: "invalid cap" }, TypeError],
      [{ createdAt: -1 }, RangeError],
      [{ updatedAt: -1 }, RangeError],
      [{ target: "" }, TypeError],
      [{ tenantId: "t1" }, TypeError],
      [{ tenantId: "", principalId: "u1" }, TypeError],
      [{ tenantId: "t1", principalId: "" }, TypeError],
    ] as const) {
      const badJ = createDurableEffectJournal({
        store: makeRawEffectStore({ ...validEff, ...badField }),
      })
      await expect(badJ.executing("e_bad")).rejects.toBeInstanceOf(errCtor)
    }

    // reconcileEffectsPage cursor + staleBefore + unknown + observer
    const scanCalls: Array<{ cursor?: string }> = []
    const reconPage1 = await reconcileEffectsPage(
      {
        durability: "durable",
        create: () => false,
        get: () => undefined,
        transition: () => false,
        scan: (input) => {
          scanCalls.push(input)
          return {
            records: [
              {
                effectId: "e-fresh",
                capability: "c.a",
                state: "executing",
                createdAt: 1,
                updatedAt: 1001,
                version: 1,
              },
              {
                effectId: "e-done",
                capability: "c.a",
                state: "committed",
                createdAt: 1,
                updatedAt: 500,
                version: 1,
              },
              {
                effectId: "e-adm",
                capability: "c.a",
                state: "admission",
                createdAt: 1,
                updatedAt: 500,
                version: 1,
              },
              {
                effectId: "e-unk",
                capability: "c.a",
                state: "unknown",
                createdAt: 1,
                updatedAt: 500,
                version: 1,
              },
            ],
            cursor: "next-cur",
          }
        },
      },
      { staleBefore: 1000 },
    )
    expect("cursor" in scanCalls[0]!).toBe(false)
    expect(reconPage1.cursor).toBe("next-cur")
    expect(reconPage1.findings.map((f) => [f.effectId, f.state])).toEqual([
      ["e-adm", "incomplete"],
      ["e-unk", "ambiguous"],
    ])
    const reconPage2 = await reconcileEffectsPage(
      {
        durability: "durable",
        create: () => false,
        get: () => undefined,
        transition: () => false,
        scan: (input) => {
          scanCalls.push(input)
          return { records: [] }
        },
      },
      { staleBefore: 1000, cursor: "next-cur" },
    )
    expect(scanCalls[1]?.cursor).toBe("next-cur")
    expect("cursor" in reconPage2).toBe(false)

    // Saga edge assertions
    expect(() => defineSaga({ name: "", compensators: {}, run: async () => {} })).toThrow()
    // @ts-expect-error testing invalid compensators
    expect(() => defineSaga({ name: "s", compensators: null, run: async () => {} })).toThrow()
    expect(() =>
      defineSaga({ name: "s", compensators: { "bad name": async () => {} }, run: async () => {} }),
    ).toThrow()
    const noRetryDef = defineSaga({ name: "no-retry", compensators: {}, run: async () => {} })
    expect("retry" in noRetryDef).toBe(false)

    const sagaStore = new MemorySagaStore()
    expect(await sagaStore.get("missing-saga")).toBeUndefined()
    expect(
      await sagaStore.compareAndSet({
        sagaId: "missing-saga",
        version: 1,
        record: {
          sagaId: "missing-saga",
          definition: "no-retry",
          state: "running",
          input: {},
          steps: [],
          createdAt: 1,
          updatedAt: 1,
          version: 2,
        },
      }),
    ).toBe(false)

    let sagaNow = 2000
    expect(() =>
      createSagaEngine({ store: sagaStore, leaseMs: 0, allowMemoryStore: true }),
    ).toThrow(RangeError)
    const sagas = createSagaEngine({
      store: sagaStore,
      now: () => sagaNow,
      leaseMs: 5000,
      allowMemoryStore: true,
    })

    // Corrupted saga store validation one field at a time
    const validSagaRec: SagaRecord = {
      sagaId: "saga-corrupt",
      definition: "no-retry",
      state: "running",
      input: {},
      steps: [
        {
          name: "st1",
          effectId: "e1",
          compensationEffectId: "c1",
          compensationArgs: {},
          state: "committed",
          attempts: 0,
        },
      ],
      createdAt: 1,
      updatedAt: 1,
      version: 1,
    }
    const corruptSagaCases: Array<[Record<string, unknown>, ErrorConstructor]> = [
      [{ version: 1.5 }, TypeError],
      [{ steps: "not-array" }, TypeError],
      [{ definition: "" }, TypeError],
      [{ owner: "", leaseUntil: 1000 }, TypeError],
      [{ owner: "worker-1", leaseUntil: -1 }, RangeError],
      [{ createdAt: -1 }, RangeError],
      [{ updatedAt: -1 }, RangeError],
      [{ steps: [{ ...validSagaRec.steps[0], name: "" }] }, TypeError],
      [{ steps: [{ ...validSagaRec.steps[0], effectId: "" }] }, TypeError],
      [{ steps: [{ ...validSagaRec.steps[0], compensationEffectId: "" }] }, TypeError],
      [
        {
          steps: [
            validSagaRec.steps[0],
            { ...validSagaRec.steps[0], name: "st2", effectId: "e1", compensationEffectId: "c2" },
          ],
        },
        TypeError,
      ],
      [
        {
          steps: [
            validSagaRec.steps[0],
            { ...validSagaRec.steps[0], name: "st1", effectId: "e2", compensationEffectId: "c2" },
          ],
        },
        TypeError,
      ],
      [{ steps: [{ ...validSagaRec.steps[0], attempts: -1 }] }, TypeError],
      [{ steps: [{ ...validSagaRec.steps[0], attempts: 1.5 }] }, TypeError],
      [{ steps: [{ ...validSagaRec.steps[0], nextAttemptAt: -5 }] }, RangeError],
    ]
    for (const [patch, errCtor] of corruptSagaCases) {
      const badEngine = createSagaEngine({
        store: {
          durability: "durable",
          create: () => false,
          get: () => JSON.parse(JSON.stringify({ ...validSagaRec, ...patch })),
          compareAndSet: () => true,
        },
        allowMemoryStore: true,
      })
      await expect(badEngine.resume(noRetryDef, "saga-corrupt")).rejects.toBeInstanceOf(errCtor)
    }

    // Exact leaseUntil === now() is expired and claimable (not >)
    await sagaStore.create({
      sagaId: "saga-lease-edge",
      definition: "no-retry",
      state: "running",
      input: {},
      steps: [],
      owner: "prev-owner",
      leaseUntil: 2000,
      createdAt: 1000,
      updatedAt: 1000,
      version: 1,
    })
    const resumedLease = await sagas.resume(noRetryDef, "saga-lease-edge")
    expect(resumedLease.state).toBe("completed")
    expect(
      sagaStore
        .scan({ states: ["running"], limit: 20 })
        .records.some((r) => r.sagaId === "saga-lease-edge"),
    ).toBe(false)
    expect(
      sagaStore
        .scan({ states: ["completed"], limit: 20 })
        .records.some((r) => r.sagaId === "saga-lease-edge"),
    ).toBe(true)

    // Aborted signal with non-Error reason
    const nonErrCtrl = new AbortController()
    nonErrCtrl.abort("plain-abort-reason")
    await expect(
      sagas.execute(noRetryDef, "saga-abort-str", {}, { signal: nonErrCtrl.signal }),
    ).rejects.toThrow("saga execution aborted")

    // Zero backoff (delay === 0 is valid, kills < -> <=), and exhausted compensation does NOT call backoff
    const zeroBackoffDef = defineSaga({
      name: "zero-backoff",
      compensators: {
        s: async () => {
          throw new SagaStepNotCommittedError("retry_me")
        },
      },
      retry: {
        maxAttempts: 2,
        backoffMs: () => 0,
      },
      async run(ctx) {
        await ctx.step("s", {}, async () => "done")
        throw new Error("trigger_comp_0")
      },
    })
    await expect(sagas.execute(zeroBackoffDef, "saga-zero-backoff", {})).rejects.toThrow(
      "trigger_comp_0",
    )
    const beforeZeroRetry = await sagaStore.get("saga-zero-backoff")
    expect(beforeZeroRetry?.steps[0]?.nextAttemptAt).toBe(2000)
    const afterZero = await sagas.compensate(zeroBackoffDef, "saga-zero-backoff")
    expect(afterZero.state).toBe("manual-review")

    let backoffCalls = 0
    const oneAttemptDef = defineSaga({
      name: "one-attempt",
      compensators: {
        s: async () => {
          throw new SagaStepNotCommittedError("fail_code")
        },
      },
      retry: {
        maxAttempts: 1,
        backoffMs: () => {
          backoffCalls++
          return 10
        },
      },
      async run(ctx) {
        await ctx.step("s", {}, async () => "done")
        throw new Error("trigger_comp_1")
      },
    })
    await expect(sagas.execute(oneAttemptDef, "saga-one-attempt", {})).rejects.toThrow(
      "trigger_comp_1",
    )
    const afterOne = await sagas.compensate(oneAttemptDef, "saga-one-attempt")
    expect(afterOne.state).toBe("manual-review")
    expect(backoffCalls).toBe(0)

    // reconcileSagasPage compensating step (ambiguous-compensation + compensationEffectId) & stale-running on compensating saga + cursor handling
    const compScanCalls: Array<{ cursor?: string }> = []
    await sagaStore.create({
      sagaId: "saga-comp-amb",
      definition: "no-retry",
      state: "compensating",
      input: {},
      steps: [
        {
          name: "s1",
          effectId: "eff-1",
          compensationEffectId: "ceff-comp-1",
          compensationArgs: {},
          state: "compensating",
          attempts: 1,
        },
      ],
      owner: "dead",
      leaseUntil: 1000,
      createdAt: 500,
      updatedAt: 500,
      version: 1,
    })
    await sagaStore.create({
      sagaId: "saga-comp-stale",
      definition: "no-retry",
      state: "compensating",
      input: {},
      steps: [
        {
          name: "s1",
          effectId: "eff-2",
          compensationEffectId: "ceff-comp-2",
          compensationArgs: {},
          state: "committed",
          attempts: 0,
        },
      ],
      owner: "dead",
      leaseUntil: 1000,
      createdAt: 500,
      updatedAt: 500,
      version: 1,
    })
    const sagaRecon = await reconcileSagasPage(
      {
        durability: "durable",
        create: () => false,
        get: () => undefined,
        compareAndSet: () => false,
        scan: async (input) => {
          compScanCalls.push(input)
          return { records: await sagaStore.list() }
        },
      },
      { staleBefore: 2000 },
    )
    expect("cursor" in compScanCalls[0]!).toBe(false)
    expect("cursor" in sagaRecon).toBe(false)
    const ambFinding = sagaRecon.findings.find((f) => f.sagaId === "saga-comp-amb")
    expect(ambFinding?.reason).toBe("ambiguous-compensation")
    expect(ambFinding?.effectId).toBe("ceff-comp-1")
    const staleCompFinding = sagaRecon.findings.find((f) => f.sagaId === "saga-comp-stale")
    expect(staleCompFinding?.reason).toBe("stale-running")

    // Saga observer, default capability, default attempt=2 exponential backoff (* vs /),
    // compensateOwned ambiguous effectId, and resolveAmbiguity not-compensated below maxAttempts
    const obsEvents: Array<{ capability: string; phase: string; errorCode?: string }> = []
    let obsClock = 10_000
    const obsStore = new MemorySagaStore()
    const obsEngine = createSagaEngine({
      store: obsStore,
      now: () => obsClock,
      leaseMs: 5000,
      allowMemoryStore: true,
      observer: (ev) => obsEvents.push(ev),
    })
    const obsDef = defineSaga({
      name: "obs-saga",
      retry: { maxAttempts: 3 },
      compensators: {
        s1: async () => {
          throw new SagaStepNotCommittedError("comp_retry")
        },
        "s2-fail": async () => {},
      },
      async run(ctx) {
        await ctx.step("s1", {}, async () => "ok")
        await expect(
          ctx.step("s2-fail", {}, async () => {
            throw new SagaStepNotCommittedError("step_nc")
          }),
        ).rejects.toBeInstanceOf(SagaStepNotCommittedError)
        throw new Error("abort_for_comp")
      },
    })
    await expect(obsEngine.execute(obsDef, "saga-obs-1", {})).rejects.toThrow("abort_for_comp")
    expect(
      obsEvents.some((e) => e.capability === "saga.execute" && e.errorCode === "step_nc"),
    ).toBe(true)
    expect(obsEvents.some((e) => e.capability === "saga.compensate" && e.phase === "failed")).toBe(
      true,
    )
    const afterComp1 = await obsStore.get("saga-obs-1")
    expect(afterComp1?.steps[0]?.nextAttemptAt).toBe(10_100)
    // Attempt 2 default backoff = 100 * 2^(2-1) = 200 (not 100 / 2 = 50)
    obsClock = 10_100
    const afterComp2 = await obsEngine.compensate(obsDef, "saga-obs-1")
    expect(afterComp2.steps[0]?.attempts).toBe(2)
    expect(afterComp2.steps[0]?.nextAttemptAt).toBe(10_300)

    // Ambiguous compensating step reports compensationEffectId on SagaAmbiguousStepError,
    // and resolveAmbiguity("not-compensated") when attempts < maxAttempts returns to "compensating"
    await obsStore.create({
      sagaId: "saga-amb-comp-id",
      definition: "obs-saga",
      state: "compensating",
      input: {},
      steps: [
        {
          name: "s1",
          effectId: "exec-eff-id",
          compensationEffectId: "comp-eff-id",
          compensationArgs: {},
          state: "compensating",
          attempts: 0,
        },
      ],
      createdAt: 100,
      updatedAt: 100,
      version: 1,
    })
    let ambErr: unknown
    try {
      await obsEngine.compensate(obsDef, "saga-amb-comp-id")
    } catch (e) {
      ambErr = e
    }
    expect(ambErr).toBeInstanceOf(SagaAmbiguousStepError)
    if (ambErr instanceof SagaAmbiguousStepError) {
      expect(ambErr.effectId).toBe("comp-eff-id")
    }
    const resolvedNotComp = await obsEngine.resolveAmbiguity(obsDef, "saga-amb-comp-id", {
      kind: "compensation",
      step: "s1",
      effectId: "comp-eff-id",
      outcome: "not-compensated",
    })
    expect(resolvedNotComp.state).toBe("compensating")
    await expect(
      obsEngine.resolveAmbiguity(noRetryDef, "saga-amb-comp-id", {
        kind: "compensation",
        step: "s1",
        effectId: "comp-eff-id",
        outcome: "compensated",
      }),
    ).rejects.toThrow(TypeError)
    await expect(
      obsEngine.resolveAmbiguity(obsDef, "saga-amb-comp-id", {
        kind: "compensation",
        step: "missing-step",
        effectId: "comp-eff-id",
        outcome: "compensated",
      }),
    ).rejects.toBeInstanceOf(SagaResolutionError)
    sagaNow += 1
  })
})
