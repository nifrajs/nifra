import { afterEach, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isAuthenticatedRequest, markAuthenticatedRequest } from "@nifrajs/kit/auth"
import { FrameworkError } from "@nifrajs/kit/errors"
import { INSTALL_RESPONSE_OBSERVER } from "@nifrajs/kit/response-observer"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { createMemoryCausalityStore } from "../src/causality/store.ts"
import {
  CausalityCapacityError,
  CausalityConflictError,
  type CausalityRecord,
} from "../src/causality/types.ts"
import type { ChannelEvent, ChannelSubscription } from "../src/channel/contract.ts"
import { channelReadableStream } from "../src/channel/stream.ts"
import {
  clone,
  createDurableExecutionAdapter,
  type DurableRecordBackend,
} from "../src/durable-adapters/backend.ts"
import {
  digestProjectEvidence,
  serializeProjectEvidence,
  snapshotProjectEvidence,
} from "../src/evidence/snapshot.ts"
import { responseObserver } from "../src/response-observer.ts"
import {
  BODY_ERROR,
  BODY_RESPONSE,
  compareMounts,
  mountPriorityOf,
  normalizeMountPrefix,
  requireMcpRuntime,
  requireSseRuntime,
  requireWsRuntime,
  stripMountPrefix,
  underMountPrefix,
} from "../src/server/runtime-config.ts"
import { server } from "../src/server/server.ts"
import { createWebSocketSender, webSocketSender } from "../src/server/websocket/send.ts"
import {
  planSingleCopy,
  reachesAppCopy,
  singleCopyPackageNames,
} from "../src/single-copy/discovery.ts"
import { defaultTransportCodecs, encodeTransportFrame } from "../src/transport-codec.ts"
import { base64ToBytes, bytesToBase64 } from "../src/wire/base64.ts"
import {
  decodeLimit,
  defineEnumerableOwn,
  utf8ByteLength,
  WireDecodeError,
  WireEncodeError,
} from "../src/wire/format.ts"

const tmpDirs: string[] = []
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tmpDirs.push(dir)
  return dir
}

describe("causality/store coverage", () => {
  const sample = (id: string, at: number): CausalityRecord => ({
    executionId: "exec-1",
    node: { kind: "step", id, at },
    parents: [],
  })

  test("validates production guard, maxRecords, record shape, capacity, conflict, and timeline limits/cursors", async () => {
    const prevEnv = process.env.NODE_ENV
    process.env.NODE_ENV = "production"
    try {
      expect(() => createMemoryCausalityStore()).toThrow(/not durable/)
      expect(createMemoryCausalityStore({ allowInProduction: true })).toBeDefined()
    } finally {
      if (prevEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = prevEnv
    }

    expect(() => createMemoryCausalityStore({ maxRecords: 0 })).toThrow(RangeError)
    expect(() => createMemoryCausalityStore({ maxRecords: 1.5 })).toThrow(RangeError)

    const store = createMemoryCausalityStore({ maxRecords: 2 })
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: intentionally testing runtime rejection of malformed record input
    await expect(store.record({} as CausalityRecord)).rejects.toThrow(TypeError)

    expect(await store.record(sample("n1", 10))).toBe("inserted")
    expect(await store.record(sample("n1", 10))).toBe("duplicate")
    await expect(store.record(sample("n1", 11))).rejects.toThrow(CausalityConflictError)
    expect(await store.record(sample("n2", 20))).toBe("inserted")
    await expect(store.record(sample("n3", 30))).rejects.toThrow(CausalityCapacityError)

    await expect(store.timeline("exec-1", { limit: 0 })).rejects.toThrow(RangeError)
    await expect(store.timeline("exec-1", { limit: 100_000 })).rejects.toThrow(RangeError)
    await expect(store.timeline("exec-1", { after: "bogus:0" })).rejects.toThrow(TypeError)

    const page1 = await store.timeline("exec-1", { limit: 1 })
    expect(page1.items).toHaveLength(1)
    expect(page1.nextCursor).toBeDefined()
    const page2 = await store.timeline("exec-1", { after: page1.nextCursor!, limit: 5 })
    expect(page2.items).toHaveLength(1)
    expect(page2.nextCursor).toBeUndefined()
  })
})

describe("channel/stream coverage", () => {
  test("propagates iterator errors and closes subscription on cancel", async () => {
    let closed = false
    const failingSub: ChannelSubscription<string> = {
      channel: "ch",
      closed: false,
      closeReason: undefined,
      resumeToken: undefined,
      close() {
        closed = true
      },
      async next() {
        throw new Error("stream-boom")
      },
      [Symbol.asyncIterator]() {
        return this
      },
    }
    const reader1 = channelReadableStream(failingSub).getReader()
    await expect(reader1.read()).rejects.toThrow("stream-boom")

    const events: ChannelEvent<string>[] = [{ sequence: 1, resumeToken: "r1", data: "hi" }]
    let i = 0
    const okSub: ChannelSubscription<string> = {
      channel: "ch",
      closed: false,
      closeReason: undefined,
      resumeToken: undefined,
      close() {
        closed = true
      },
      async next() {
        const value = events[i++]
        return value === undefined ? { done: true, value: undefined } : { done: false, value }
      },
      [Symbol.asyncIterator]() {
        return this
      },
    }
    const stream2 = channelReadableStream(okSub)
    const reader2 = stream2.getReader()
    expect((await reader2.read()).value).toEqual(events[0])
    await reader2.cancel()
    expect(closed).toBe(true)
  })
})

describe("durable-adapters/backend coverage", () => {
  test("delegates effects, approvals, sagas, and leases including replay/false paths", async () => {
    const records = new Map<string, { version: number; state?: string; updatedAt?: number }>()
    let forceCasFalse = false
    const calls: string[] = []
    const backend: DurableRecordBackend = {
      async create(kind, id, record) {
        calls.push(`create:${kind}:${id}`)
        records.set(`${kind}:${id}`, clone(record))
        return true
      },
      async get(kind, id) {
        calls.push(`get:${kind}:${id}`)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: in-memory test map stores records by kind
        return records.get(`${kind}:${id}`) as never
      },
      async compareAndSet(kind, id, _expectedVersion, record) {
        calls.push(`cas:${kind}:${id}`)
        if (forceCasFalse) return false
        records.set(`${kind}:${id}`, clone(record))
        return true
      },
      async scan(kind, _input) {
        calls.push(`scan:${kind}`)
        return { records: [] }
      },
      async acquireLease(input) {
        calls.push(`acquire:${input.name}`)
        return {
          name: input.name,
          owner: input.owner,
          token: "tok-1",
          expiresAt: input.now + input.leaseMs,
        }
      },
      async renewLease(input) {
        calls.push(`renew:${input.name}`)
        return true
      },
      async checkpointLease(input) {
        calls.push(`checkpoint:${input.name}`)
        return true
      },
      async releaseLease(input) {
        calls.push(`release:${input.name}`)
        return true
      },
    }

    const adapter = createDurableExecutionAdapter(backend)

    await adapter.effects.create({
      effectId: "e1",
      capability: "cap",
      state: "admission",
      version: 0,
      createdAt: 1,
      updatedAt: 1,
    })
    expect(await adapter.effects.get("e1")).toBeDefined()
    expect(
      await adapter.effects.transition({
        effectId: "missing",
        version: 0,
        from: "admission",
        to: "executing",
        updatedAt: 2,
      }),
    ).toBe(false)
    expect(
      await adapter.effects.transition({
        effectId: "e1",
        version: 0,
        from: "admission",
        to: "executing",
        updatedAt: 2,
      }),
    ).toBe(true)
    expect((await adapter.effects.scan?.({ states: ["admission"], limit: 10 }))?.records).toEqual(
      [],
    )

    await adapter.approvals.create({
      approvalId: "a1",
      effectId: "e1",
      capability: "cap",
      tenantId: "t1",
      principalId: "p1",
      tokenHash: "tok",
      digest: "dig",
      state: "pending",
      version: 0,
      createdAt: 1,
      updatedAt: 1,
      expiresAt: 1000,
    })
    expect(await adapter.approvals.get("a1")).toBeDefined()
    expect(
      await adapter.approvals.decide({
        approvalId: "missing",
        tenantId: "t1",
        decision: "approved",
        decidedBy: "u1",
        now: 2,
      }),
    ).toBe(false)
    expect(
      await adapter.approvals.decide({
        approvalId: "a1",
        tenantId: "t1",
        decision: "approved",
        decidedBy: "u1",
        now: 2,
      }),
    ).toBe(true)

    forceCasFalse = true
    expect(
      await adapter.approvals.consume({
        approvalId: "a1",
        tenantId: "t1",
        principalId: "p1",
        capability: "cap",
        tokenHash: "tok",
        digest: "dig",
        now: 3,
      }),
    ).toEqual({ state: "replay" })
    forceCasFalse = false
    expect(
      await adapter.approvals.consume({
        approvalId: "a1",
        tenantId: "t1",
        principalId: "p1",
        capability: "cap",
        tokenHash: "tok",
        digest: "dig",
        now: 4,
      }),
    ).toMatchObject({ state: "consumed" })
    expect(
      await adapter.approvals.consume({
        approvalId: "missing",
        tenantId: "t1",
        principalId: "p1",
        capability: "cap",
        tokenHash: "tok",
        digest: "dig",
        now: 5,
      }),
    ).toEqual({ state: "missing" })

    await adapter.sagas.create({
      sagaId: "sg1",
      definition: "order",
      state: "running",
      input: {},
      version: 0,
      steps: [],
      createdAt: 1,
      updatedAt: 1,
    })
    expect(await adapter.sagas.get("sg1")).toBeDefined()
    expect(
      await adapter.sagas.compareAndSet({
        sagaId: "sg1",
        version: 0,
        record: {
          sagaId: "sg1",
          definition: "order",
          state: "completed",
          input: {},
          version: 99,
          steps: [],
          createdAt: 1,
          updatedAt: 2,
        },
      }),
    ).toBe(false)
    expect(
      await adapter.sagas.compareAndSet({
        sagaId: "sg1",
        version: 0,
        record: {
          sagaId: "sg1",
          definition: "order",
          state: "completed",
          input: {},
          version: 1,
          steps: [],
          createdAt: 1,
          updatedAt: 2,
        },
      }),
    ).toBe(true)
    expect((await adapter.sagas.scan?.({ states: ["running"], limit: 10 }))?.records).toEqual([])

    const lease = await adapter.leases.acquire({
      name: "worker",
      owner: "o1",
      now: 10,
      leaseMs: 500,
    })
    expect(lease?.token).toBe("tok-1")
    expect(
      await adapter.leases.renew({
        name: "worker",
        owner: "o1",
        token: "tok-1",
        now: 20,
        leaseMs: 500,
      }),
    ).toBe(true)
    expect(
      await adapter.leases.checkpoint({
        name: "worker",
        owner: "o1",
        token: "tok-1",
        cursor: "c1",
      }),
    ).toBe(true)
    expect(await adapter.leases.release({ name: "worker", owner: "o1", token: "tok-1" })).toBe(true)
    expect(calls).toContain("scan:effect")
    expect(calls).toContain("scan:saga")
    expect(calls).toContain("release:worker")
  })
})

describe("evidence/snapshot coverage", () => {
  test("sorts mounts, serializes canonical JSON, and computes SHA-256 digest", async () => {
    const app = server().get("/a", () => "ok")
    const snap = snapshotProjectEvidence(app, {
      mounts: [{ path: "/z/*" }, { path: "/a/*" }, { path: "/a/*" }],
    })
    expect(snap.mounts?.map((m) => m.path)).toEqual(["/a/*", "/a/*", "/z/*"])
    const json = serializeProjectEvidence(snap)
    expect(json).toContain('"/z/*"')
    const digest = await digestProjectEvidence(snap)
    expect(digest).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("response-observer coverage", () => {
  test("rejects incompatible targets and installs cleanly on a server", async () => {
    const plugin = responseObserver()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard for non-server objects
    expect(() => plugin({} as never)).toThrow(/requires a compatible Server/)

    const broken = { [INSTALL_RESPONSE_OBSERVER]: () => null }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: testing runtime guard for broken installer return
    expect(() => plugin(broken as never)).toThrow(/failed to install/)

    const app = server()
      .use(responseObserver())
      .onResponseHeaders((headers) => {
        headers.set("x-obs", "yes")
      })
      .get("/ping", () => "pong")
    const res = await app.fetch(new Request("http://localhost/ping"))
    expect(res.headers.get("x-obs")).toBe("yes")
  })
})

describe("wire/base64 and wire/format coverage", () => {
  test("handles chunked base64 encoding, padding variants, and malformed inputs", () => {
    const big = new Uint8Array(0x8010)
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff
    const encoded = bytesToBase64(big)
    let reserved = 0
    const decoded = base64ToBytes(encoded, 0, (n) => {
      reserved += n
    })
    expect(reserved).toBe(big.length)
    expect(decoded).toEqual(big)

    expect(base64ToBytes(bytesToBase64(new Uint8Array([1])), 0, () => {})).toEqual(
      new Uint8Array([1]),
    )
    expect(base64ToBytes(bytesToBase64(new Uint8Array([1, 2])), 0, () => {})).toEqual(
      new Uint8Array([1, 2]),
    )
    expect(() => base64ToBytes(123, 0, () => {})).toThrow(WireDecodeError)
    expect(() => base64ToBytes("abc", 1, () => {})).toThrow(WireDecodeError)
    expect(() => base64ToBytes("@@@@", 2, () => {})).toThrow(WireDecodeError)
  })

  test("validates decodeLimit, utf8ByteLength across UTF-16 code units, errors, and defineEnumerableOwn", () => {
    expect(decodeLimit(undefined, 42, "max")).toBe(42)
    expect(decodeLimit(0, 42, "max")).toBe(0)
    expect(() => decodeLimit(-1, 42, "max")).toThrow(RangeError)
    expect(() => decodeLimit(1.5, 42, "max")).toThrow(RangeError)

    expect(utf8ByteLength("a")).toBe(1)
    expect(utf8ByteLength("é")).toBe(2)
    expect(utf8ByteLength("€")).toBe(3)
    expect(utf8ByteLength("😀")).toBe(4)
    expect(utf8ByteLength("\ud800a")).toBe(4)
    expect(utf8ByteLength("abcdef", 3)).toBe(4)

    expect(new WireEncodeError("bad").name).toBe("WireEncodeError")
    expect(new WireDecodeError("bad").name).toBe("WireDecodeError")

    const obj: Record<string, unknown> = {}
    defineEnumerableOwn(obj, "k", 99)
    expect(obj.k).toBe(99)
  })
})

describe("server/runtime-config coverage", () => {
  test("validates runtime guards, mount helpers, stripMountPrefix, and body helpers", async () => {
    expect(() => requireWsRuntime(undefined)).toThrow(FrameworkError)
    expect(() => requireSseRuntime(undefined)).toThrow(FrameworkError)
    expect(() => requireMcpRuntime(undefined)).toThrow(FrameworkError)

    expect(normalizeMountPrefix("/")).toBe("/")
    expect(normalizeMountPrefix("/*")).toBe("/")
    expect(normalizeMountPrefix("/api/")).toBe("/api")
    expect(normalizeMountPrefix("/api/*")).toBe("/api")
    expect(() => normalizeMountPrefix("api")).toThrow(TypeError)
    expect(() => normalizeMountPrefix("/api?x=1")).toThrow(TypeError)
    expect(() => normalizeMountPrefix("/api#h")).toThrow(TypeError)
    expect(() => normalizeMountPrefix("/api/*/sub")).toThrow(TypeError)
    expect(() => normalizeMountPrefix("/api/:id")).toThrow(TypeError)

    expect(underMountPrefix("/api/x", "/api")).toBe(true)
    expect(underMountPrefix("/api", "/api")).toBe(true)
    expect(underMountPrefix("/other", "/")).toBe(true)
    expect(underMountPrefix("/apix", "/api")).toBe(false)

    expect(mountPriorityOf(undefined)).toBe(0)
    expect(mountPriorityOf(5)).toBe(5)
    expect(() => mountPriorityOf(1.5)).toThrow(TypeError)

    const noopMount = (path: string, priority: number, order: number) => ({
      path,
      priority,
      order,
      handler: () => new Response("ok"),
      stripPrefix: false,
      fallbackOn404: false,
      beforeRoutes: false,
      authStages: [],
      opaque: undefined,
    })
    expect(compareMounts(noopMount("/a", 1, 0), noopMount("/b", 2, 1))).toBeGreaterThan(0)
    expect(compareMounts(noopMount("/a", 1, 0), noopMount("/ab", 1, 1))).toBeGreaterThan(0)
    expect(compareMounts(noopMount("/a", 1, 0), noopMount("/b", 1, 1))).toBeLessThan(0)

    const rootReq = new Request("http://localhost/api")
    expect(stripMountPrefix(rootReq, "/")).toBe(rootReq)
    markAuthenticatedRequest(rootReq)
    const strippedExact = stripMountPrefix(rootReq, "/api")
    expect(new URL(strippedExact.url).pathname).toBe("/")
    expect(isAuthenticatedRequest(strippedExact)).toBe(true)
    const strippedSub = stripMountPrefix(new Request("http://localhost/api/v1"), "/api")
    expect(new URL(strippedSub.url).pathname).toBe("/v1")

    const resp = new Response("ok")
    expect(BODY_RESPONSE(resp)).toBe(resp)
    await expect(BODY_ERROR(new Error("boom"))).rejects.toThrow("boom")
  })
})

describe("server/websocket/send coverage", () => {
  const syncOkSchema: StandardSchemaV1 = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value) =>
        typeof value === "object" && value !== null && "ok" in value
          ? { value }
          : { issues: [{ message: "missing ok" }] },
    },
  }

  test("covers disabled path, string/Uint8Array/ArrayBuffer, transport, throwing/async schemas, and re-entrancy", () => {
    const sent: unknown[] = []
    const errors: unknown[] = []
    const rawSend = (p: string | ArrayBufferView | ArrayBuffer) => {
      sent.push(p)
    }

    expect(createWebSocketSender(rawSend, undefined, true, undefined, () => {})).toBe(rawSend)
    expect(createWebSocketSender(rawSend, syncOkSchema, false, undefined, () => {})).toBe(rawSend)

    const sender = createWebSocketSender(rawSend, syncOkSchema, true, undefined, (e) =>
      errors.push(e),
    )
    sender('{"ok":true}')
    sender(new TextEncoder().encode('{"ok":true}'))
    sender(new TextEncoder().encode('{"ok":true}').buffer)
    expect(sent).toHaveLength(3)

    sender("not-json")
    sender('{"nope":1}')
    expect(errors).toHaveLength(2)

    const registry = defaultTransportCodecs
    const frame = encodeTransportFrame({ ok: true })
    const tSender1 = createWebSocketSender(rawSend, syncOkSchema, true, { registry }, (e) =>
      errors.push(e),
    )
    tSender1(frame)
    const tSender2 = createWebSocketSender(
      rawSend,
      syncOkSchema,
      true,
      { registry, maxBytes: 1024 },
      (e) => errors.push(e),
    )
    tSender2(frame)
    expect(sent).toHaveLength(5)

    const throwingSchema: StandardSchemaV1 = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => {
          throw new Error("validator-crash")
        },
      },
    }
    const errList: unknown[] = []
    createWebSocketSender(rawSend, throwingSchema, true, undefined, (e) => errList.push(e))(
      '{"ok":true}',
    )
    expect(errList).toHaveLength(1)

    const asyncRejectSchema: StandardSchemaV1 = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => Promise.reject(new Error("async-fail")),
      },
    }
    createWebSocketSender(rawSend, asyncRejectSchema, true, undefined, (e) => errList.push(e))(
      '{"ok":true}',
    )
    expect(errList).toHaveLength(2)

    let reentrantCalls = 0
    const reentrantSender = webSocketSender(
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal WebSocketHandler fixture for webSocketSender re-entrancy test
      {
        sendSchema: syncOkSchema,
        validateSend: true,
        message() {},
      } as never,
      rawSend,
      () => {
        reentrantCalls++
        reentrantSender("bad-again")
      },
    )
    reentrantSender("bad-first")
    expect(reentrantCalls).toBe(1)
  })
})

describe("single-copy/discovery coverage", () => {
  test("covers reachesAppCopy, singleCopyPackageNames, sorting of redirects/skips, and file-linked dirs", () => {
    const base = mkTmp("nifra-sc-")
    const app = join(base, "app")
    const extA = join(base, "ext-a")
    const extB = join(base, "ext-b")
    const extFile = join(base, "ext-file")

    mkdirSync(join(app, ".git"), { recursive: true })
    mkdirSync(join(app, "node_modules/@demo/shared"), { recursive: true })
    mkdirSync(join(app, "node_modules/@demo/skew"), { recursive: true })
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify({ name: "app", nifra: { singleCopy: ["@demo/*"] } }),
    )
    writeFileSync(
      join(app, "node_modules/@demo/shared/package.json"),
      JSON.stringify({ name: "@demo/shared", version: "1.0.0" }),
    )
    writeFileSync(
      join(app, "node_modules/@demo/skew/package.json"),
      JSON.stringify({ name: "@demo/skew", version: "1.0.0" }),
    )

    for (const [ext, name, skewVer] of [
      [extA, "ext-a", "2.0.0"],
      [extB, "ext-b", "3.0.0"],
    ] as const) {
      mkdirSync(join(ext, ".git"), { recursive: true })
      mkdirSync(join(ext, "node_modules/@demo/shared"), { recursive: true })
      mkdirSync(join(ext, "node_modules/@demo/skew"), { recursive: true })
      writeFileSync(join(ext, "package.json"), JSON.stringify({ name, version: "1.0.0" }))
      writeFileSync(
        join(ext, "node_modules/@demo/shared/package.json"),
        JSON.stringify({ name: "@demo/shared", version: "1.0.0" }),
      )
      writeFileSync(
        join(ext, "node_modules/@demo/skew/package.json"),
        JSON.stringify({ name: "@demo/skew", version: skewVer }),
      )
      symlinkSync(ext, join(app, "node_modules", name))
    }

    mkdirSync(join(extFile, ".git"), { recursive: true })
    writeFileSync(join(extFile, "package.json"), JSON.stringify({ name: "ext-file" }))
    mkdirSync(join(app, "node_modules/ext-file"), { recursive: true })
    symlinkSync(join(extFile, "package.json"), join(app, "node_modules/ext-file/package.json"))

    expect(singleCopyPackageNames(app)).toEqual(["@demo/shared", "@demo/skew"])
    expect(singleCopyPackageNames(extFile)).toEqual([])

    expect(reachesAppCopy("@demo/shared", "relative/file.ts", app)).toBe(false)
    expect(reachesAppCopy("not-installed", join(app, "index.ts"), app)).toBe(false)
    expect(reachesAppCopy("@demo/shared", join(app, "index.ts"), app)).toBe(true)
    expect(reachesAppCopy("@demo/shared", join(extA, "index.ts"), app)).toBe(false)

    const plan = planSingleCopy({ cwd: app })
    expect(plan.redirects).toHaveLength(2)
    expect(plan.skipped).toHaveLength(2)
    expect(planSingleCopy({ cwd: extFile }).redirects).toEqual([])
  })
})
