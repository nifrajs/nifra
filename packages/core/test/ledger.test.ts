import { describe, expect, test } from "bun:test"
import { executeCapability, recordCapabilityOutcome, useCapability } from "../src/capabilities.ts"
import { createDurableEffectJournal, MemoryDurableEffectStore } from "../src/durable-execution.ts"
import { effectLedger } from "../src/effect-ledger.ts"
import { server } from "../src/index.ts"
import {
  computeEffectDigest,
  createMemoryLedgerSink,
  createRequestLedger,
  DEFAULT_MAX_ENTRIES,
  EffectLedgerOverflowError,
  EffectLedgerSealedError,
  effectLedgerOf,
  MAX_COST_AXES,
  MIN_DIGEST_KEY_BYTES,
  normalizeEffectMetadata,
  randomEffectDigestKey,
  type SealedEffectLedger,
} from "../src/ledger.ts"

const ledgerOptions = { method: "POST", path: "/pay" }

describe("createRequestLedger - mechanics", () => {
  test("append assigns monotonic seq + clock time and freezes entries", () => {
    let now = 10
    const ledger = createRequestLedger({ ...ledgerOptions, clock: () => now })
    const first = ledger.append({ capability: "db.write" })
    now = 20
    const second = ledger.append({ capability: "payments.charge", phase: "intent" })
    expect(first.seq).toBe(0)
    expect(second.seq).toBe(1)
    expect(first.at).toBe(10)
    expect(second.at).toBe(20)
    expect(second.phase).toBe("intent")
    expect(Object.isFrozen(first)).toBe(true)
    expect(ledger.size).toBe(2)
  })

  test("default phase is intent; entries() is a frozen snapshot", () => {
    const ledger = createRequestLedger(ledgerOptions)
    ledger.append({ capability: "db.write" })
    const snapshot = ledger.entries()
    expect(snapshot[0]?.phase).toBe("intent")
    expect(Object.isFrozen(snapshot)).toBe(true)
    ledger.append({ capability: "db.write" })
    expect(snapshot.length).toBe(1) // snapshot does not grow
  })

  test("rejects an invalid capability, phase, effect id, target, digest, and error code", () => {
    const ledger = createRequestLedger(ledgerOptions)
    expect(() => ledger.append({ capability: "Not Valid" })).toThrow(/invalid capability/)
    expect(() => ledger.append({ capability: "db.write", phase: "boom" as never })).toThrow(
      /invalid phase/,
    )
    expect(() => ledger.append({ capability: "db.write", effectId: "bad\nid" })).toThrow(/effectId/)
    expect(() => ledger.append({ capability: "db.write", target: "bad\ntarget" })).toThrow(/target/)
    expect(() => ledger.append({ capability: "db.write", target: "x".repeat(129) })).toThrow(
      /target/,
    )
    expect(() => ledger.append({ capability: "db.write", digest: "zz" })).toThrow(/digest/)
    expect(() => ledger.append({ capability: "db.write", error: { code: "Kaboom!" } })).toThrow(
      /error code/,
    )
    expect(() =>
      createRequestLedger({ ...ledgerOptions, clock: () => Number.NaN }).append({
        capability: "db.write",
      }),
    ).toThrow(/clock/)
  })

  test("a token field holding a row, a number, or an array is rejected, not stored", () => {
    const ledger = createRequestLedger(ledgerOptions)
    // Input as an `any`-typed source (a driver row, parsed JSON) hands it over: no compile-time check.
    const untyped = (value: unknown): Parameters<typeof ledger.append>[0] =>
      JSON.parse(JSON.stringify(value))
    const row = { id: 7, email: "user@example.com" }
    expect(() => ledger.append(untyped({ capability: "db.write", target: row }))).toThrow(/target/)
    expect(() => ledger.append(untyped({ capability: "db.write", effectId: 42 }))).toThrow(
      /effectId/,
    )
    expect(() =>
      ledger.append(untyped({ capability: "db.write", digest: ["a".repeat(64)] })),
    ).toThrow(/digest/)
    expect(() => ledger.append(untyped({ capability: ["db.write"] }))).toThrow(/capability/)
    expect(() => ledger.append(untyped({ capability: "db.write", error: {} }))).toThrow(
      /error code/,
    )
    expect(() =>
      ledger.append(untyped({ capability: "db.write", error: "card declined" })),
    ).toThrow(/error code/)
    expect(ledger.size).toBe(0)
  })

  test("validates cost axes: bounded count, token keys, finite non-negative values", () => {
    const ledger = createRequestLedger(ledgerOptions)
    const entry = ledger.append({ capability: "db.write", cost: { ms: 12.5, calls: 1 } })
    expect(entry.cost).toEqual({ ms: 12.5, calls: 1 })
    expect(Object.isFrozen(entry.cost)).toBe(true)
    expect(() => ledger.append({ capability: "db.write", cost: { "Bad Key": 1 } })).toThrow(
      /cost axis/,
    )
    expect(() => ledger.append({ capability: "db.write", cost: { ms: -1 } })).toThrow(/cost axis/)
    expect(() => ledger.append({ capability: "db.write", cost: { ms: Number.NaN } })).toThrow(
      /cost axis/,
    )
    const wide = Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`axis${index}`, 1]))
    expect(() => ledger.append({ capability: "db.write", cost: wide })).toThrow(/axes/)
  })

  test("no payload by construction: unknown fields never survive append", () => {
    const ledger = createRequestLedger(ledgerOptions)
    const entry = ledger.append({
      capability: "db.write",
      payload: { ssn: "1-2-3" },
      body: "secret",
    } as never)
    expect("payload" in entry).toBe(false)
    expect("body" in entry).toBe(false)
    expect(Object.keys(entry).sort()).toEqual(["at", "capability", "phase", "seq"])
  })

  test("overflow fails closed with EffectLedgerOverflowError", () => {
    const ledger = createRequestLedger({ ...ledgerOptions, maxEntries: 2 })
    ledger.append({ capability: "db.write" })
    ledger.append({ capability: "db.write" })
    expect(() => ledger.append({ capability: "db.write" })).toThrow(EffectLedgerOverflowError)
  })

  test("seal is idempotent and records the route pattern; append after seal throws", async () => {
    const ledger = createRequestLedger({ ...ledgerOptions, clock: () => 1 })
    ledger.append({ capability: "db.write" })
    const first = await ledger.seal()
    const second = await ledger.seal()
    expect(first).toBe(second)
    expect(first.method).toBe("POST")
    expect(first.path).toBe("/pay")
    expect(ledger.sealed).toBe(true)
    expect(() => ledger.append({ capability: "db.write" })).toThrow(EffectLedgerSealedError)
  })

  test("validates construction: route pattern shape, maxEntries bound", () => {
    expect(() => createRequestLedger({ method: "POST", path: "no-slash" })).toThrow(/route pattern/)
    expect(() => createRequestLedger({ ...ledgerOptions, maxEntries: 0 })).toThrow(/maxEntries/)
    expect(DEFAULT_MAX_ENTRIES).toBeGreaterThan(0)
  })
})

describe("hash chain", () => {
  test("identical ledgers under an injected clock chain to the same head", async () => {
    const build = async (): Promise<SealedEffectLedger> => {
      const ledger = createRequestLedger({ ...ledgerOptions, chain: true, clock: () => 5 })
      ledger.append({ capability: "db.write", target: "repo:orders", cost: { ms: 3 } })
      ledger.append({ capability: "payments.charge", digest: "a".repeat(64) })
      return ledger.seal()
    }
    const [a, b] = await Promise.all([build(), build()])
    expect(a.chain?.head).toBe(b.chain?.head as string)
    expect(a.chain?.hashes).toEqual(b.chain?.hashes as readonly string[])
    expect(a.chain?.hashes).toHaveLength(2)
    expect(a.chain?.head).toMatch(/^[0-9a-f]{64}$/)
  })

  test("a differing entry produces a different head (tamper evidence)", async () => {
    const build = async (target: string): Promise<SealedEffectLedger> => {
      const ledger = createRequestLedger({ ...ledgerOptions, chain: true, clock: () => 5 })
      ledger.append({ capability: "db.write", target })
      return ledger.seal()
    }
    const [a, b] = await Promise.all([build("repo:orders"), build("repo:refunds")])
    expect(a.chain?.head).not.toBe(b.chain?.head as string)
  })

  test("chain disabled by default; empty chain binds route identity and declarations", async () => {
    const plain = await createRequestLedger(ledgerOptions).seal()
    expect(plain.chain).toBeUndefined()
    const [chained, otherRoute, otherDeclaration] = await Promise.all([
      createRequestLedger({ ...ledgerOptions, chain: true }).seal(),
      createRequestLedger({ ...ledgerOptions, path: "/refund", chain: true }).seal(),
      createRequestLedger({ ...ledgerOptions, declared: ["db.write"], chain: true }).seal(),
    ])
    expect(chained.chain?.hashes).toHaveLength(0)
    expect(chained.chain?.head).toMatch(/^[0-9a-f]{64}$/)
    expect(chained.chain?.head).not.toBe(otherRoute.chain?.head)
    expect(chained.chain?.head).not.toBe(otherDeclaration.chain?.head)
  })
})

describe("memory sink + digest", () => {
  test("memory sink retains sealed ledgers and evicts beyond its bound", async () => {
    const memory = createMemoryLedgerSink({ maxLedgers: 2 })
    for (let index = 0; index < 3; index++) {
      const ledger = createRequestLedger({ method: "GET", path: `/route${index}` })
      ledger.append({ capability: "db.read" })
      memory.sink(await ledger.seal())
    }
    expect(memory.ledgers).toHaveLength(2)
    expect(memory.ledgers[0]?.path).toBe("/route1") // oldest evicted
    memory.clear()
    expect(memory.ledgers).toHaveLength(0)
    expect(() => createMemoryLedgerSink({ maxLedgers: 0 })).toThrow(/maxLedgers/)
  })

  test("computeEffectDigest is a keyed HMAC: deterministic per key, differing across keys", async () => {
    const keyA = randomEffectDigestKey()
    const keyB = randomEffectDigestKey()
    const payload = new TextEncoder().encode('{"order":1}')
    const first = await computeEffectDigest(keyA, payload)
    const second = await computeEffectDigest(keyA, payload)
    const other = await computeEffectDigest(keyB, payload)
    expect(first).toBe(second)
    expect(first).not.toBe(other)
    expect(first).toMatch(/^[0-9a-f]{64}$/)
    expect(keyA).toHaveLength(32)
  })

  test("rejects a brute-forceable short key; accepts a prepared CryptoKey", async () => {
    await expect(computeEffectDigest(new Uint8Array(8), new Uint8Array(1))).rejects.toThrow(
      /at least 16 bytes/,
    )
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      randomEffectDigestKey() as unknown as ArrayBuffer,
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    )
    const digest = await computeEffectDigest(cryptoKey, new TextEncoder().encode("x"))
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
    const aesKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, false, [
      "encrypt",
    ])
    await expect(computeEffectDigest(aesKey, new Uint8Array(1))).rejects.toThrow(/HMAC-SHA-256/)
  })
})

describe("server({ effectLedger }) - request path", () => {
  const post = (path: string): Request => new Request(`http://test${path}`, { method: "POST" })

  test("a row passed as a target fails the effect and never reaches the sink or an interceptor", async () => {
    const memory = createMemoryLedgerSink()
    let intercepted = false
    const row = JSON.parse('{"id":7,"email":"user@example.com"}')
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async (_event, next) => {
        intercepted = true
        await next()
      })
      .use(effectLedger({ sink: memory.sink }))
      .post("/write", { capabilities: ["db.write"] }, (c) => {
        useCapability(c, "db.write", { target: row })
        return { ok: true }
      })
      .post("/pay", { capabilities: ["db.write"] }, (c) =>
        executeCapability(c, "db.write", { target: row }, async () => ({ ok: true })),
      )

    expect((await app.fetch(post("/write"))).status).toBe(500)
    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(intercepted).toBe(false)
    expect(JSON.stringify(memory.ledgers)).not.toContain("user@example.com")
  })

  test("executeCapability correlates one intent with its automatic terminal outcome", async () => {
    const memory = createMemoryLedgerSink()
    const observed: string[] = []
    const app = server({ onCapabilityUse: (event) => observed.push(event.capability) })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        const result = await executeCapability(
          c,
          "payments.charge",
          { target: "provider:payments", cost: { calls: 1 } },
          async ({ signal }) => {
            expect(signal).toBe(c.signal)
            return { receipt: "ok" }
          },
        )
        return result
      })

    const response = await app.fetch(post("/pay"))
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ receipt: "ok" })
    expect(observed).toEqual(["payments.charge"])
    const entries = memory.ledgers[0]?.entries ?? []
    expect(entries.map((entry) => entry.phase)).toEqual(["intent", "committed"])
    expect(entries[0]?.effectId).toMatch(/^[0-9a-f-]{36}$/)
    expect(entries[1]?.effectId).toBe(entries[0]?.effectId)
    expect(entries.every((entry) => entry.target === "provider:payments")).toBe(true)
    expect(entries.every((entry) => !("payload" in entry))).toBe(true)
  })

  test("a terminal ledger overflow never rewrites a durably committed effect as unknown", async () => {
    const journalStore = new MemoryDurableEffectStore()
    const journal = createDurableEffectJournal({ store: journalStore, allowMemoryStore: true })
    let executions = 0
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .use(effectLedger({ sink() {}, maxEntries: 1 }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", { journal }, async () => {
          executions++
        })
        return { ok: true }
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(executions).toBe(1)
    expect((await journalStore.list()).map((record) => record.state)).toEqual(["committed"])
  })

  test("executeCapability records a bounded failure outcome without leaking the thrown error", async () => {
    const memory = createMemoryLedgerSink()
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          throw new Error("provider failed with private payload")
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    const entries = memory.ledgers[0]?.entries ?? []
    expect(entries.map((entry) => entry.phase)).toEqual(["intent", "failed"])
    expect(entries[1]?.effectId).toBe(entries[0]?.effectId)
    expect(entries[1]?.error).toEqual({ code: "execution_failed" })
    expect(JSON.stringify(entries)).not.toContain("private payload")
  })

  test("an interceptor that does not call next denies the effect and records the denial", async () => {
    const memory = createMemoryLedgerSink()
    let executed = false
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async () => undefined)
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executed = true
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(executed).toBe(false)
    expect(memory.ledgers[0]?.entries.map((entry) => entry.phase)).toEqual(["intent", "failed"])
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_denied" })
  })

  test("capability admission times out fail-closed and aborts the interceptor signal", async () => {
    const memory = createMemoryLedgerSink()
    let interceptorAborted = false
    let executed = false
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(
        async ({ signal }) => {
          await new Promise<void>((resolve) => {
            signal.addEventListener(
              "abort",
              () => {
                interceptorAborted = signal.aborted
                resolve()
              },
              { once: true },
            )
          })
        },
        { timeoutMs: 5 },
      )
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executed = true
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(interceptorAborted).toBe(true)
    expect(executed).toBe(false)
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_timeout" })
  })

  test("an interceptor error is classified as admission failure before execution", async () => {
    const memory = createMemoryLedgerSink()
    let executed = false
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async () => {
        throw new Error("approval backend unavailable")
      })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executed = true
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(executed).toBe(false)
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_failed" })
  })

  test("a synchronous capability hook denial also receives an automatic failure outcome", async () => {
    const memory = createMemoryLedgerSink()
    let executed = false
    const app = server({
      onCapabilityUse: () => {
        throw new Error("quota denied")
      },
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executed = true
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(executed).toBe(false)
    expect(memory.ledgers[0]?.entries.map((entry) => entry.phase)).toEqual(["intent", "failed"])
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_failed" })
  })

  test("an interceptor cannot call next twice or cause a double execution", async () => {
    const memory = createMemoryLedgerSink()
    let executions = 0
    const app = server({ logger: { debug() {}, info() {}, warn() {}, error() {} } })
      .aroundCapability(async (_event, next) => {
        await next()
        await next()
      })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executions += 1
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(500)
    expect(executions).toBe(0)
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_protocol" })
  })

  test("request timeout records an aborted admission before sealing the ledger", async () => {
    const memory = createMemoryLedgerSink()
    let executed = false
    const app = server({
      requestTimeoutMs: 5,
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .aroundCapability(
        async ({ signal }) => {
          await new Promise<void>((resolve) =>
            signal.addEventListener("abort", () => resolve(), { once: true }),
          )
        },
        { timeoutMs: 1_000 },
      )
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["payments.charge"] }, async (c) => {
        await executeCapability(c, "payments.charge", {}, async () => {
          executed = true
        })
      })

    expect((await app.fetch(post("/pay"))).status).toBe(503)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(executed).toBe(false)
    expect(memory.ledgers[0]?.entries.map((entry) => entry.phase)).toEqual(["intent", "failed"])
    expect(memory.ledgers[0]?.entries[1]?.error).toEqual({ code: "admission_aborted" })
  })

  test("beacon appends entries; the sink receives the sealed ledger with the route pattern", async () => {
    const memory = createMemoryLedgerSink()
    const app = server()
      .use(effectLedger({ sink: memory.sink }))
      .post("/orders/:id", { capabilities: ["db.write", "payments.charge"] }, (c) => {
        useCapability(c, "db.write", { target: "repo:orders", cost: { ms: 2 } })
        recordCapabilityOutcome(c, "db.write", {
          phase: "committed",
          target: "repo:orders",
        })
        useCapability(c, "payments.charge")
        recordCapabilityOutcome(c, "payments.charge", {
          phase: "committed",
          cost: { calls: 1 },
        })
        return { ok: true }
      })
    const res = await app.fetch(post("/orders/12345"))
    expect(res.status).toBe(200)
    expect(memory.ledgers).toHaveLength(1)
    const sealed = memory.ledgers[0] as SealedEffectLedger
    expect(sealed.method).toBe("POST")
    expect(sealed.path).toBe("/orders/:id") // the pattern - never the concrete URL
    expect(sealed.entries.map((entry) => entry.capability)).toEqual([
      "db.write",
      "db.write",
      "payments.charge",
      "payments.charge",
    ])
    expect(sealed.entries.map((entry) => entry.seq)).toEqual([0, 1, 2, 3])
    expect(sealed.entries[0]?.target).toBe("repo:orders")
    expect(sealed.entries.map((entry) => entry.phase)).toEqual([
      "intent",
      "committed",
      "intent",
      "committed",
    ])
  })

  test("declared-but-unused capabilities produce no sink delivery", async () => {
    const memory = createMemoryLedgerSink()
    const app = server()
      .use(effectLedger({ sink: memory.sink }))
      .post("/noop", { capabilities: ["db.write"] }, () => ({ ok: true }))
    expect((await app.fetch(post("/noop"))).status).toBe(200)
    expect(memory.ledgers).toHaveLength(0)
  })

  test("a failing post-effect sink does not turn success into a duplicate-inducing 500", async () => {
    const logged: Record<string, unknown>[] = []
    const app = server({
      logger: {
        debug() {},
        info() {},
        warn() {},
        error(_message, fields) {
          logged.push(fields ?? {})
        },
      },
    })
      .use(
        effectLedger({
          sink: () => {
            throw new Error("sink unavailable: secret-token")
          },
        }),
      )
      .post("/pay", { capabilities: ["payments.charge"] }, (c) => {
        useCapability(c, "payments.charge")
        return { ok: true }
      })
    const res = await app.fetch(post("/pay"))
    expect(res.status).toBe(200)
    expect(JSON.stringify(logged)).not.toContain("secret-token")
  })

  test("awaits thenable sinks without relying on instanceof Promise", async () => {
    let settled = false
    const app = server({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .use(
        effectLedger({
          sink: () =>
            ({
              // biome-ignore lint/suspicious/noThenProperty: this regression deliberately uses a non-Promise thenable
              then(resolve: () => void) {
                settled = true
                resolve()
              },
            }) as unknown as Promise<void>,
        }),
      )
      .post("/pay", { capabilities: ["payments.charge"] }, (c) => {
        useCapability(c, "payments.charge")
        return { ok: true }
      })
    const res = await app.fetch(post("/pay"))
    expect(res.status).toBe(200)
    expect(settled).toBe(true)
  })

  test("a handler error still delivers the partial intent ledger", async () => {
    const memory = createMemoryLedgerSink()
    const app = server({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .use(effectLedger({ sink: memory.sink }))
      .post("/boom", { capabilities: ["db.write"] }, (c) => {
        useCapability(c, "db.write", { target: "repo:orders" })
        throw new Error("kaboom after the write")
      })
    const res = await app.fetch(post("/boom"))
    expect(res.status).toBe(500)
    expect(memory.ledgers).toHaveLength(1)
    expect(memory.ledgers[0]?.entries).toHaveLength(1)
    expect(memory.ledgers[0]?.entries[0]?.phase).toBe("intent")
  })

  test("ledger overflow inside the handler fails the request; entries up to the bound are audited", async () => {
    const memory = createMemoryLedgerSink()
    const app = server({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .use(effectLedger({ sink: memory.sink, maxEntries: 3 }))
      .post("/loop", { capabilities: ["db.write"] }, (c) => {
        for (let index = 0; index < 10; index++) useCapability(c, "db.write")
        return { ok: true }
      })
    const res = await app.fetch(post("/loop"))
    expect(res.status).toBe(500)
    expect(memory.ledgers[0]?.entries).toHaveLength(3)
  })

  test("chain: true produces tamper-evident hashes on the sealed ledger", async () => {
    const memory = createMemoryLedgerSink()
    const app = server()
      .use(effectLedger({ sink: memory.sink, chain: true }))
      .post("/pay", { capabilities: ["payments.charge"] }, (c) => {
        useCapability(c, "payments.charge")
        return { ok: true }
      })
    expect((await app.fetch(post("/pay"))).status).toBe(200)
    expect(memory.ledgers[0]?.chain?.hashes).toHaveLength(1)
    expect(memory.ledgers[0]?.chain?.head).toMatch(/^[0-9a-f]{64}$/)
  })

  test("routes without capabilities are untouched: no ledger, no sink, fast path intact", async () => {
    const memory = createMemoryLedgerSink()
    const app = server()
      .use(effectLedger({ sink: memory.sink }))
      .get("/plain", () => ({ ok: true }))
      .post("/ledgered", { capabilities: ["db.write"] }, (c) => {
        expect(effectLedgerOf(c)).toBeDefined()
        return { ok: true }
      })
    const plain = await app.fetch(new Request("http://test/plain"))
    expect(plain.status).toBe(200)
    expect((await app.fetch(post("/ledgered"))).status).toBe(200)
    expect(memory.ledgers).toHaveLength(0) // neither recorded an effect
  })

  test("without effectLedger the beacon keeps its old behavior (guard + observation hook only)", async () => {
    const observed: string[] = []
    const app = server({ onCapabilityUse: (event) => observed.push(event.capability) }).post(
      "/pay",
      { capabilities: ["payments.charge"] },
      (c) => {
        expect(effectLedgerOf(c)).toBeUndefined()
        useCapability(c, "payments.charge", { cost: { calls: 1 } })
        return { ok: true }
      },
    )
    expect((await app.fetch(post("/pay"))).status).toBe(200)
    expect(observed).toEqual(["payments.charge"])
  })

  test("beacon ordering: an undeclared capability throws before anything reaches the ledger", async () => {
    const memory = createMemoryLedgerSink()
    const app = server({
      logger: { debug() {}, info() {}, warn() {}, error() {} },
    })
      .use(effectLedger({ sink: memory.sink }))
      .post("/pay", { capabilities: ["db.write"] }, (c) => {
        useCapability(c, "payments.charge") // not declared -> throws
        return { ok: true }
      })
    const res = await app.fetch(post("/pay"))
    expect(res.status).toBe(500)
    expect(memory.ledgers).toHaveLength(0) // nothing sanctioned, nothing recorded
  })

  test("server option validation fails closed at construction", () => {
    expect(() => effectLedger({ sink: 42 as never })).toThrow(/sink/)
    expect(() => effectLedger({ sink: () => {}, maxEntries: 0 })).toThrow(/maxEntries/)
  })
})

describe("ledger boundary and canonical chain checks", () => {
  const untyped = (value: unknown) => JSON.parse(JSON.stringify(value))
  test("normalizeEffectMetadata validates object shape, target, digest, and cost boundaries", () => {
    expect(() => normalizeEffectMetadata(untyped(null))).toThrow(/object/)
    expect(() => normalizeEffectMetadata(untyped([]))).toThrow(/object/)
    expect(() => normalizeEffectMetadata(untyped("bad"))).toThrow(/object/)
    expect(() => normalizeEffectMetadata({ target: "bad space" })).toThrow(/target/)
    expect(() => normalizeEffectMetadata({ target: "a\x7fb" })).toThrow(/target/)
    expect(() => normalizeEffectMetadata({ digest: "f".repeat(63) })).toThrow(/digest/)

    const edge = normalizeEffectMetadata({
      target: "!~".padEnd(128, "x"),
      digest: "0".repeat(64),
      cost: { a: 0, b: 1, c: 2, d: 3, e: 4, f: 5, g: 6, h: 7 },
    })
    expect(edge.target).toHaveLength(128)
    expect(edge.digest).toBe("0".repeat(64))
    expect(Object.keys(edge.cost ?? {})).toHaveLength(MAX_COST_AXES)
    expect(Object.isFrozen(edge)).toBe(true)

    expect(normalizeEffectMetadata({})).toEqual({})
    expect("target" in normalizeEffectMetadata({})).toBe(false)
    expect("digest" in normalizeEffectMetadata({})).toBe(false)
    expect(() => normalizeEffectMetadata({ cost: untyped(null) })).toThrow(/invalid cost/)
    expect(() => normalizeEffectMetadata({ cost: untyped([]) })).toThrow(/invalid cost/)
    expect(() => normalizeEffectMetadata({ cost: untyped("x") })).toThrow(/invalid cost/)
  })

  test("clock=0, maxLedgers=1, and declared capability validation work at exact boundaries", async () => {
    expect(() => createRequestLedger({ method: "POST", path: "/x", declared: ["bad id"] })).toThrow(
      /invalid declared capability/,
    )
    const ledger = createRequestLedger({ method: "post", path: "/x", clock: () => 0, chain: true })
    const entry = ledger.append({
      capability: "db.write",
      effectId: "!~",
      target: "!~",
      digest: "a".repeat(64),
      cost: { z: 2, a: 1 },
      error: { code: "failed" },
    })
    expect(entry.at).toBe(0)
    expect(() =>
      createRequestLedger({ method: "POST", path: "/x", clock: () => -1 }).append({
        capability: "db.write",
      }),
    ).toThrow(/clock/)

    const sealed = await ledger.seal()
    const seed = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify({ method: "POST", path: "/x", declared: [] })),
    )
    const seedHex = Array.from(new Uint8Array(seed), (b) => b.toString(16).padStart(2, "0")).join(
      "",
    )
    const expectedCanonical =
      '{"seq":0,"at":0,"effectId":"!~","capability":"db.write","phase":"intent","target":"!~","cost":{"a":1,"z":2},"digest":"' +
      "a".repeat(64) +
      '","error":"failed"}'
    const headBuf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${seedHex}${expectedCanonical}`),
    )
    const expectedHead = Array.from(new Uint8Array(headBuf), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
    expect(sealed.chain?.head).toBe(expectedHead)

    // Omitting optional fields changes the canonical chain head.
    const minimal = await createRequestLedger({
      method: "post",
      path: "/x",
      clock: () => 0,
      chain: true,
    })
    minimal.append({ capability: "db.write" })
    const minimalSealed = await minimal.seal()
    const minimalCanonical = '{"seq":0,"at":0,"capability":"db.write","phase":"intent"}'
    const minimalHeadBuf = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(`${seedHex}${minimalCanonical}`),
    )
    const minimalExpectedHead = Array.from(new Uint8Array(minimalHeadBuf), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join("")
    expect(minimalSealed.chain?.head).toBe(minimalExpectedHead)
    expect(minimalSealed.chain?.head).not.toBe(expectedHead)

    expect(new EffectLedgerOverflowError(1).name).toBe("EffectLedgerOverflowError")
    expect(new EffectLedgerSealedError().name).toBe("EffectLedgerSealedError")

    const sinkOne = createMemoryLedgerSink({ maxLedgers: 1 })
    sinkOne.sink(sealed)
    expect(sinkOne.ledgers).toHaveLength(1)
  })

  test("computeEffectDigest enforces exact 16-byte / 128-bit HMAC-SHA-256 key checks", async () => {
    const exact16 = new Uint8Array(MIN_DIGEST_KEY_BYTES).fill(7)
    expect(await computeEffectDigest(exact16, new Uint8Array(1))).toMatch(/^[0-9a-f]{64}$/)
    await expect(
      computeEffectDigest(new Uint8Array(MIN_DIGEST_KEY_BYTES - 1), new Uint8Array(1)),
    ).rejects.toThrow(/16 bytes/)

    const hmac128 = await crypto.subtle.importKey(
      "raw",
      exact16,
      { name: "HMAC", hash: "SHA-256", length: 128 },
      false,
      ["sign"],
    )
    expect(await computeEffectDigest(hmac128, new Uint8Array(1))).toMatch(/^[0-9a-f]{64}$/)

    const hmac64 = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(8).fill(1),
      { name: "HMAC", hash: "SHA-256", length: 64 },
      false,
      ["sign"],
    )
    await expect(computeEffectDigest(hmac64, new Uint8Array(1))).rejects.toThrow(/HMAC-SHA-256/)

    const sha1Key = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(32).fill(2),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    )
    await expect(computeEffectDigest(sha1Key, new Uint8Array(1))).rejects.toThrow(/HMAC-SHA-256/)

    const verifyOnlyKey = await crypto.subtle.importKey(
      "raw",
      new Uint8Array(32).fill(3),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    )
    await expect(computeEffectDigest(verifyOnlyKey, new Uint8Array(1))).rejects.toThrow(
      /HMAC-SHA-256/,
    )
  })
})
