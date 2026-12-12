import { describe, expect, test } from "bun:test"
import { NIFRA_ASSURANCE, withRouteAssurance } from "../src/assurance.ts"
import { evaluateCapabilityAssurance } from "../src/capabilities.ts"
import {
  canonicalizeIdempotencyBody,
  computeIdempotencyFingerprint,
  createMemoryIdempotencyStore,
  DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES,
  DEFAULT_IDEMPOTENCY_PENDING_TTL_MS,
  IDEMPOTENT_REPLAY_HEADER,
  type IdempotencyBeginInput,
  IdempotencyResponseTooLargeError,
  type IdempotencyStore,
  MemoryIdempotencyStore,
  responseFromStored,
  serializeResponse,
  validIdempotencyKey,
} from "../src/idempotency.ts"
import { idempotency, markIdempotencySafeToRetry } from "../src/idempotency-plugin.ts"
import { authenticated, rejected, server } from "../src/index.ts"
import {
  beginRequestEffectTracking,
  markBeaconEffectBegan,
  markEffectAmbiguous,
  markEffectCommitted,
  markEffectExecuting,
  requestEffectEvidence,
  requestEffectScope,
} from "../src/internal/effect-execution.ts"
import type { RouteEntry } from "../src/internal/route-execution.ts"
import type { IdempotencyResume } from "../src/internal/route-program.ts"
import {
  createIdempotencyRuntime,
  type IdempotencyRuntime,
  type ResolvedIdempotency,
} from "../src/server/idempotency-lane.ts"
import { CONTEXT_REQUEST, PRE_DECODED_BODY } from "../src/server/runtime-core.ts"
import type { RawContext } from "../src/server/server.ts"

/** A POST whose length-less body is still producing when a cap trips: its last chunk is never
 * pulled. */
function overCapPost(url: string, headers: Record<string, string> = {}): Request {
  let sent = 0
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers,
    body: new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent++ >= 2) return controller.close()
        controller.enqueue(new Uint8Array(65_536).fill(32))
      },
    }),
    duplex: "half",
  }
  return new Request(url, init)
}

/** Resolves with the response, or with "no response" once `ms` pass without one. */
function within(
  ms: number,
  response: Promise<Response> | Response,
): Promise<Response | "no response"> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<"no response">((resolve) => {
    timer = setTimeout(() => resolve("no response"), ms)
  })
  return Promise.race([Promise.resolve(response), deadline]).finally(() => clearTimeout(timer))
}

const post = (body: unknown, key?: string, extra?: Record<string, string>): Request =>
  new Request("http://test/pay", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(key !== undefined ? { "idempotency-key": key } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  })

const begin = (
  store: MemoryIdempotencyStore,
  key: string,
  fingerprint: string,
  ttlMs: number,
  namespace = "global",
) => store.begin({ namespace, key, fingerprint, ttlMs })

describe("MemoryIdempotencyStore", () => {
  test("first begin is new; a second with the same fingerprint is in-flight until completed", () => {
    const store = new MemoryIdempotencyStore()
    const first = begin(store, "k1", "fp", 1000)
    expect(first.state).toBe("new")
    expect(begin(store, "k1", "fp", 1000).state).toBe("in-flight")
    if (first.state !== "new") throw new Error("expected reservation")
    store.complete({
      namespace: "global",
      key: "k1",
      reservation: first.reservation,
      response: { status: 200, headers: [], body: "" },
    })
    const replay = begin(store, "k1", "fp", 1000)
    expect(replay.state).toBe("replay")
    if (replay.state === "replay") expect(replay.response.status).toBe(200)
  })

  test("same key, different fingerprint is a mismatch", () => {
    const store = new MemoryIdempotencyStore()
    begin(store, "k1", "fp-a", 1000)
    expect(begin(store, "k1", "fp-b", 1000).state).toBe("mismatch")
  })

  test("an expired entry is treated as absent (new again)", () => {
    let now = 1_000
    const store = new MemoryIdempotencyStore({ now: () => now })
    const first = begin(store, "k1", "fp", 100)
    if (first.state !== "new") throw new Error("expected reservation")
    store.complete({
      namespace: "global",
      key: "k1",
      reservation: first.reservation,
      response: { status: 200, headers: [], body: "" },
    })
    expect(begin(store, "k1", "fp", 100).state).toBe("replay")
    now = 1_101 // past the 100ms ttl
    expect(begin(store, "k1", "fp", 100).state).toBe("new")
  })

  test("abandon releases a pending reservation but never a completed one", () => {
    const store = new MemoryIdempotencyStore()
    const first = begin(store, "k1", "fp", 1000)
    if (first.state !== "new") throw new Error("expected reservation")
    store.abandon({ namespace: "global", key: "k1", reservation: first.reservation })
    const second = begin(store, "k1", "fp", 1000)
    expect(second.state).toBe("new") // released → fresh
    if (second.state !== "new") throw new Error("expected reservation")
    store.complete({
      namespace: "global",
      key: "k1",
      reservation: second.reservation,
      response: { status: 200, headers: [], body: "" },
    })
    store.abandon({ namespace: "global", key: "k1", reservation: second.reservation })
    expect(begin(store, "k1", "fp", 1000).state).toBe("replay") // completed → retained
  })

  test("sweep evicts expired entries", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({ now: () => now })
    begin(store, "k1", "fp", 10)
    expect(store.size).toBe(1)
    now = 100
    store.sweep()
    expect(store.size).toBe(0)
  })

  test("begin sweeps only at capacity and releases counters for expired namespaces", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({ now: () => now, maxEntries: 3 })
    expect(begin(store, "a", "fp", 1, "expired").state).toBe("new")
    now = 2
    expect(begin(store, "b", "fp", 100).state).toBe("new")
    expect(store.size).toBe(2)
    store.sweep()
    expect(store.size).toBe(1)
    // The namespace index must not retain entries after the final reservation is evicted.
    expect(Reflect.get(store, "perNamespace")).toEqual(new Map([["global", 1]]))
  })

  test("createMemoryIdempotencyStore factory yields a working store", () => {
    const store = createMemoryIdempotencyStore()
    expect(begin(store, "k", "fp", 1000).state).toBe("new")
  })

  test("the same client key is isolated by namespace", () => {
    const store = new MemoryIdempotencyStore()
    expect(begin(store, "same", "fp-a", 1000, "tenant-a").state).toBe("new")
    expect(begin(store, "same", "fp-b", 1000, "tenant-b").state).toBe("new")
  })

  test("a stale reservation cannot complete or abandon a newer owner", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({ now: () => now })
    const old = begin(store, "k", "fp", 10)
    if (old.state !== "new") throw new Error("expected reservation")
    now = 11
    const current = begin(store, "k", "fp", 10)
    if (current.state !== "new") throw new Error("expected replacement reservation")
    expect(
      store.complete({
        namespace: "global",
        key: "k",
        reservation: old.reservation,
        response: { status: 200, headers: [], body: "old" },
      }),
    ).toBe(false)
    expect(store.abandon({ namespace: "global", key: "k", reservation: old.reservation })).toBe(
      false,
    )
    expect(begin(store, "k", "fp", 10).state).toBe("in-flight")
  })

  test("an expired owner cannot complete or abandon before another caller re-reserves", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({ now: () => now })
    const expired = begin(store, "k", "fp", 10)
    if (expired.state !== "new") throw new Error("expected reservation")
    now = 11
    expect(
      store.complete({
        namespace: "global",
        key: "k",
        reservation: expired.reservation,
        response: { status: 200, headers: [], body: "" },
      }),
    ).toBe(false)
    expect(store.abandon({ namespace: "global", key: "k", reservation: expired.reservation })).toBe(
      false,
    )
    expect(store.size).toBe(0)
  })

  test("capacity fails closed instead of evicting a live replay/pending reservation", () => {
    const store = new MemoryIdempotencyStore({ maxEntries: 1 })
    expect(begin(store, "a", "fp", 1000).state).toBe("new")
    expect(begin(store, "b", "fp", 1000).state).toBe("capacity")
  })

  test("a namespace bound keeps one namespace from using up the store", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({
      maxEntries: 10,
      maxEntriesPerNamespace: 2,
      now: () => now,
    })
    const first = begin(store, "1", "fp", 1000, "tenant-a")
    expect(begin(store, "2", "fp", 1000, "tenant-a").state).toBe("new")
    expect(begin(store, "3", "fp", 1000, "tenant-a").state).toBe("capacity")
    expect(begin(store, "1", "fp", 1000, "tenant-b").state).toBe("new")
    if (first.state !== "new") throw new Error("expected a reservation")
    expect(store.abandon({ namespace: "tenant-a", key: "1", reservation: first.reservation })).toBe(
      true,
    )
    expect(begin(store, "3", "fp", 1000, "tenant-a").state).toBe("new")
    expect(begin(store, "4", "fp", 1000, "tenant-a").state).toBe("capacity")
    now = 1000
    expect(begin(store, "4", "fp", 1000, "tenant-a").state).toBe("new")
    expect(() => new MemoryIdempotencyStore({ maxEntriesPerNamespace: 0 })).toThrow(
      /maxEntriesPerNamespace/,
    )
  })

  test("a pending reservation lapses after its lease unless renewed, and completes for ttlMs", () => {
    let now = 0
    const store = new MemoryIdempotencyStore({ now: () => now })
    const input = { namespace: "global", key: "k1", fingerprint: "fp", ttlMs: 1000 }
    const first = store.begin({ ...input, pendingTtlMs: 100 })
    if (first.state !== "new") throw new Error("expected a reservation")
    const owner = { namespace: "global", key: "k1", reservation: first.reservation }
    now = 80
    expect(store.renew({ ...owner, ttlMs: 100 })).toBe(true)
    now = 150
    expect(store.begin(input).state).toBe("in-flight")
    now = 181
    expect(store.renew({ ...owner, ttlMs: 100 })).toBe(false)
    const second = store.begin({ ...input, pendingTtlMs: 100 })
    if (second.state !== "new") throw new Error("expected the lapsed key to be reserved again")
    const response = { status: 200, headers: [], body: "" }
    expect(store.complete({ ...owner, response })).toBe(false)
    expect(
      store.complete({ namespace: "global", key: "k1", reservation: second.reservation, response }),
    ).toBe(true)
    expect(store.renew({ ...owner, reservation: second.reservation, ttlMs: 100 })).toBe(false)
    now = 1100
    expect(store.begin(input).state).toBe("replay")
  })
})

describe("effect-aware idempotency fallback", () => {
  const routeEntry = (config: ResolvedIdempotency) =>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the gate reads the entry's idempotency and body limit, and a replay spreads its absent program.
    ({ idempotent: config, bodyLimit: 1024 }) as RouteEntry

  const configFor = (store: MemoryIdempotencyStore) => {
    const runtime = createIdempotencyRuntime({ store })
    const config = runtime.resolve(
      { idempotency: { scope: "request", namespace: "test" } },
      false,
      1024,
    )
    if (config === undefined) throw new Error("expected config")
    return { runtime, config }
  }

  /** Enter the gate the way a route program does, with `resume` standing in for the rest of it. It
   * also hands `resume` the prepared request the program would be running on. */
  const gate = (
    runtime: IdempotencyRuntime,
    config: ResolvedIdempotency,
    request: Request,
    resume: (
      ...args: [...Parameters<IdempotencyResume<Response>>, Request, RawContext]
    ) => Promise<Response>,
    fail: (error: unknown) => Response | Promise<Response> = (error) => {
      throw error
    },
    entry = routeEntry(config),
  ) => {
    return runtime.run(request, undefined, (prepared) => {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the gate reads only the request and the deadline signal from its context.
      const ctx = {
        [CONTEXT_REQUEST]: prepared,
        signal: new AbortController().signal,
      } as RawContext
      return runtime.gate(
        entry,
        ctx,
        (r) => r,
        (e, p) => resume(e, p, prepared, ctx),
        fail,
      )
    })
  }

  test("fresh requests reuse the same resumed route entry", async () => {
    const { runtime, config } = configFor(new MemoryIdempotencyStore())
    const entry = routeEntry(config)
    const resumed: RouteEntry[] = []
    const resume = async (next: RouteEntry) => {
      resumed.push(next)
      return new Response("ok")
    }
    for (const key of ["first", "second"]) {
      const response = await gate(runtime, config, post({}, key), resume, undefined, entry)
      expect(await response.text()).toBe("ok")
    }
    expect(resumed).toHaveLength(2)
    expect(resumed[0]).not.toBe(entry)
    expect(resumed[0]?.idempotent).toBeUndefined()
    expect(resumed[1]).toBe(resumed[0])
  })

  test("a resumed error bypasses the already-run error boundary", async () => {
    const { runtime, config } = configFor(new MemoryIdempotencyStore())
    const failure = new Error("resume failed")
    let failCalls = 0
    const result = gate(
      runtime,
      config,
      post({}, "resume-error"),
      async () => {
        throw failure
      },
      () => {
        failCalls++
        return new Response(null, { status: 500 })
      },
    )
    await expect(result).rejects.toBe(failure)
    expect(failCalls).toBe(0)
  })

  test("the gate copies a body using a method that Fetch implementations accept", async () => {
    const original = Request
    class StrictRequest extends original {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        if (init?.method === "GET" && init.body != null) {
          throw new TypeError("GET requests cannot carry a body")
        }
        super(input, init)
      }
    }
    const { runtime, config } = configFor(new MemoryIdempotencyStore())
    const request = post({ value: 1 }, "strict-fetch")
    try {
      globalThis.Request = StrictRequest
      const response = await gate(runtime, config, request, async () => new Response("ok"))
      expect(await response.text()).toBe("ok")
    } finally {
      globalThis.Request = original
    }
  })

  test("an escaped pre-effect failure releases its reservation", async () => {
    const store = new MemoryIdempotencyStore()
    const { runtime, config } = configFor(store)
    let runs = 0
    const run = () =>
      gate(runtime, config, post({ amount: 1 }, "pre-effect"), async () => {
        runs++
        if (runs === 1) throw new Error("framework failure")
        return new Response(null, { status: 204 })
      })
    await expect(run()).rejects.toThrow("framework failure")
    expect((await run()).status).toBe(204)
    expect(runs).toBe(2)
  })

  for (const effectPath of ["beacon", "capability"] as const) {
    test(`an escaped ambiguous ${effectPath} effect is terminal and replayed`, async () => {
      const store = new MemoryIdempotencyStore()
      const { runtime, config } = configFor(store)
      let runs = 0
      const run = () =>
        gate(runtime, config, post({ amount: 1 }, "ambiguous"), async (entry, _p, source, ctx) => {
          // Only a replay's entry carries a handler; the stand-in route has none.
          const replayed =
            typeof entry.handler === "function" ? await entry.handler(ctx) : undefined
          if (replayed instanceof Response) return replayed
          runs++
          if (effectPath === "beacon") markBeaconEffectBegan({ req: source })
          else runtime.trackEffect({ req: source }, false)
          throw new Error("connection dropped after send")
        })
      expect((await run()).status).toBe(500)
      const replay = await run()
      expect(replay.status).toBe(500)
      expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
      expect(runs).toBe(1)
    })
  }

  test("a request the gate cannot copy fails at the gate and reserves no key", async () => {
    const store = new MemoryIdempotencyStore()
    const { runtime, config } = configFor(store)
    const request = post({ amount: 1 }, "invalid-signal")
    // Model an exceptional request source without replacing the global Request constructor.
    Object.defineProperty(request, "signal", { value: {} })
    let resumed = false
    const gated = gate(runtime, config, request, async () => {
      resumed = true
      return new Response(null, { status: 204 })
    })
    // The copy's own construction error, not a later failure that also mentions a signal.
    await expect(gated).rejects.toBeInstanceOf(TypeError)
    await expect(gated).rejects.toThrow(/signal is not of type AbortSignal/)
    expect(resumed).toBe(false)
    expect(store.size).toBe(0)
  })

  test("request-local evidence distinguishes executing, committed, and ambiguous states", () => {
    const request = new Request("http://test/effect")
    const context = { req: request }
    beginRequestEffectTracking(request)
    expect(requestEffectScope(request)).toBeDefined()
    markEffectExecuting(context)
    expect(requestEffectEvidence(request)).toEqual({
      began: true,
      committed: false,
      ambiguous: true,
    })
    markEffectCommitted(context)
    expect(requestEffectEvidence(request)).toEqual({
      began: true,
      committed: true,
      ambiguous: false,
    })
    markEffectAmbiguous(context)
    expect(requestEffectEvidence(request)).toEqual({
      began: true,
      committed: true,
      ambiguous: true,
    })
    expect(() =>
      markIdempotencySafeToRetry({ req: new Request("http://test/not-idempotent") }),
    ).toThrow("requires an active route")
  })
})

describe("idempotency primitives", () => {
  test("validIdempotencyKey rejects empty, oversized, and control-char keys", () => {
    expect(validIdempotencyKey("abc-123")).toBe(true)
    expect(validIdempotencyKey("")).toBe(false)
    expect(validIdempotencyKey("x".repeat(256))).toBe(false)
    expect(validIdempotencyKey("bad\nkey")).toBe(false)
  })

  test("fingerprint is deterministic and body-sensitive", async () => {
    const a = await computeIdempotencyFingerprint("POST", "/pay", new TextEncoder().encode("{}"))
    const b = await computeIdempotencyFingerprint("POST", "/pay", new TextEncoder().encode("{}"))
    const c = await computeIdempotencyFingerprint("POST", "/pay", new TextEncoder().encode("{ }"))
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })

  test("JSON canonicalization ignores whitespace and object property order", async () => {
    const a = canonicalizeIdempotencyBody(
      new TextEncoder().encode('{"amount":10,"currency":"INR"}'),
      "application/json",
    )
    const b = canonicalizeIdempotencyBody(
      new TextEncoder().encode('{ "currency": "INR", "amount": 10 }'),
      "application/json; charset=utf-8",
    )
    expect(new TextDecoder().decode(a)).toBe(new TextDecoder().decode(b))
  })

  test("a JSON number a double would round keeps its written value in the fingerprint", () => {
    const canonical = (text: string): string =>
      new TextDecoder().decode(
        canonicalizeIdempotencyBody(new TextEncoder().encode(text), "application/json"),
      )
    // Each pair parses to one double, so only the written text keeps the two requests apart.
    for (const [a, b] of [
      ["12345678901234567890", "12345678901234567891"],
      ["9007199254740992", "9007199254740993"],
      ["0.1", "0.10000000000000000001"],
      ["4e-324", "5e-324"],
      ["0", "1E-400"],
    ]) {
      expect(canonical(`{"n":${a}}`)).not.toBe(canonical(`{"n":${b}}`))
    }
    // Every other number in such a body, and its order and whitespace, canonicalize as before.
    expect(canonical('{ "b": 1.0, "a": [12345678901234567891, -0, 1E2, 1e300] }')).toBe(
      '{"a":[12345678901234567891,0,100,1e+300],"b":1}',
    )
    // A match inside a string takes the slower parse but writes what the plain one would.
    expect(canonical('{"n":1.0,"id":"12345678901234567","note":"see e-1000"}')).toBe(
      '{"id":"12345678901234567","n":1,"note":"see e-1000"}',
    )
    // A number past the largest double is refused, so its body keeps its exact bytes, as before.
    expect(canonical('{ "n": 1e400 }')).toBe('{ "n": 1e400 }')
  })

  test("an engine that cannot keep a number's text fingerprints a lossy body's exact bytes", () => {
    const descriptor = Object.getOwnPropertyDescriptor(JSON, "rawJSON")
    Reflect.deleteProperty(JSON, "rawJSON")
    try {
      const lossy = new TextEncoder().encode('{ "n": 12345678901234567891 }')
      expect(canonicalizeIdempotencyBody(lossy, "application/json")).toBe(lossy)
      const plain = new TextEncoder().encode('{ "n": 1 }')
      expect(new TextDecoder().decode(canonicalizeIdempotencyBody(plain, "application/json"))).toBe(
        '{"n":1}',
      )
    } finally {
      if (descriptor !== undefined) Object.defineProperty(JSON, "rawJSON", descriptor)
    }
  })

  test("a JSON body that is not valid UTF-8 fingerprints its exact bytes", async () => {
    const withBytes = (...bytes: number[]): Uint8Array =>
      new Uint8Array([
        ...new TextEncoder().encode('{"to":"'),
        ...bytes,
        ...new TextEncoder().encode('"}'),
      ])
    // Decoding with replacement would turn both bytes into U+FFFD and give the two bodies one fingerprint.
    const a = withBytes(0xff)
    const b = withBytes(0xfe)
    expect(canonicalizeIdempotencyBody(a, "application/json")).toBe(a)
    // A body that writes U+FFFD itself reads the same as those, so it keeps its bytes as well.
    const replacement = withBytes(0xef, 0xbf, 0xbd)
    expect(canonicalizeIdempotencyBody(replacement, "application/json")).toBe(replacement)
    expect(
      await computeIdempotencyFingerprint(
        "POST",
        "/pay",
        canonicalizeIdempotencyBody(a, "application/json"),
      ),
    ).not.toBe(
      await computeIdempotencyFingerprint(
        "POST",
        "/pay",
        canonicalizeIdempotencyBody(b, "application/json"),
      ),
    )
    // A leading byte order mark still decodes away, as JSON readers do.
    const bom = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode(' { "b": 1, "a": 2 } '),
    ])
    expect(new TextDecoder().decode(canonicalizeIdempotencyBody(bom, "application/json"))).toBe(
      '{"a":2,"b":1}',
    )
  })

  test("serialize/replay round-trips status, headers, and a binary body + stamps the replay header", async () => {
    const bytes = new Uint8Array([0, 1, 2, 255, 254])
    const original = new Response(bytes, { status: 201, headers: { "x-test": "v" } })
    const stored = await serializeResponse(original)
    expect(await original.arrayBuffer()).toBeDefined() // original body still readable (clone was used)
    const replayed = responseFromStored(stored)
    expect(replayed.status).toBe(201)
    expect(replayed.headers.get("x-test")).toBe("v")
    expect(replayed.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(new Uint8Array(await replayed.arrayBuffer())).toEqual(bytes)
  })

  test("standalone serialization applies a bounded default and cancels oversized bodies", async () => {
    let cancelled = false
    const original = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          cancelled = true
        },
      }),
      { headers: { "content-length": String(DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES + 1) } },
    )
    await expect(serializeResponse(original)).rejects.toMatchObject({
      maxBytes: DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES,
    })
    expect(cancelled).toBe(true)
  })

  test("oversized streamed serialization cancels both tee branches promptly", async () => {
    const encoder = new TextEncoder()
    let cancelled = 0
    let resolveCancelled!: () => void
    const sourceCancelled = new Promise<void>((resolve) => {
      resolveCancelled = resolve
    })
    const original = new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode("1234"))
        },
        cancel() {
          cancelled++
          resolveCancelled()
        },
      }),
    )
    await expect(
      Promise.race([
        serializeResponse(original, { maxBytes: 1 }),
        Bun.sleep(250).then(() => {
          throw new Error("serialization timed out")
        }),
      ]),
    ).rejects.toThrow(/response exceeds/i)
    await Promise.race([sourceCancelled, Bun.sleep(250)])
    expect(cancelled).toBe(1)
  })

  test("response bounds reject invalid values and allow an exact-size body", async () => {
    await expect(serializeResponse(new Response(null), { maxBytes: Number.NaN })).rejects.toThrow(
      /non-negative integer/,
    )
    await expect(serializeResponse(new Response(null), { maxBytes: -1 })).rejects.toThrow(
      /non-negative integer/,
    )
    await expect(serializeResponse(new Response(null), { maxBytes: 0 })).resolves.toMatchObject({
      body: "",
    })
    const stored = await serializeResponse(new Response(new Uint8Array([1, 2])), { maxBytes: 2 })
    expect(stored.body).toBe("AQI=")

    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "AQID" }, { maxBytes: Number.NaN }),
    ).toThrow(/non-negative safe integer/)
    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "" }, { maxBytes: 0 }),
    ).not.toThrow()
    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "AQID" }, { maxBytes: 3 }),
    ).not.toThrow()
  })

  test("stream cancellation failures are contained after an oversized read", async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on("unhandledRejection", onUnhandled)
    try {
      const original = new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array([1, 2]))
          },
          cancel() {
            return Promise.reject(new Error("producer already closed"))
          },
        }),
      )
      await expect(serializeResponse(original, { maxBytes: 1 })).rejects.toThrow(
        /response exceeds/i,
      )
      await Bun.sleep(0)
      expect(unhandled).toEqual([])
    } finally {
      process.off("unhandledRejection", onUnhandled)
    }
  })

  test("a response refused by its content-length alone has its body cancelled", async () => {
    let cancelled = false
    const original = new Response(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new Uint8Array(64))
        },
        cancel() {
          cancelled = true
        },
      }),
      { headers: { "content-length": "1000000" } },
    )
    await expect(serializeResponse(original, { maxBytes: 10 })).rejects.toThrow(/response exceeds/i)
    expect(cancelled).toBe(true)
  })

  test("a bodyless response ignores the declared GET representation length", async () => {
    const stored = await serializeResponse(
      new Response(null, {
        status: 304,
        headers: { "content-length": String(DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES + 1) },
      }),
      { maxBytes: 1 },
    )
    expect(stored).toEqual({
      status: 304,
      headers: [["content-length", String(DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES + 1)]],
      body: "",
    })
  })

  test("a refused response whose cancel fails still reports the size error", async () => {
    const original = new Response(
      new ReadableStream<Uint8Array>({
        cancel() {
          throw new Error("producer already closed")
        },
      }),
      { headers: { "content-length": "1000000" } },
    )
    await expect(serializeResponse(original, { maxBytes: 10 })).rejects.toThrow(/response exceeds/i)
  })

  test("replay enforces the configured response bound before decoding store data", () => {
    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "AQID" }, { maxBytes: 2 }),
    ).toThrow(/response exceeds/i)
  })

  test("replay applies the bounded default before decoding oversized store data", () => {
    const encoded = "A".repeat(Math.ceil((DEFAULT_IDEMPOTENCY_MAX_RESPONSE_BYTES + 1) / 3) * 4)
    expect(() => responseFromStored({ status: 200, headers: [], body: encoded })).toThrow(
      /response exceeds/i,
    )
  })

  test("legacy stored records cannot replay session or hop-by-hop headers", () => {
    const replayed = responseFromStored({
      status: 200,
      headers: [
        ["set-cookie", "sid=legacy-secret"],
        ["connection", "keep-alive"],
        ["transfer-encoding", "chunked"],
        ["x-safe", "kept"],
      ],
      body: "",
    })

    expect(replayed.headers.get("set-cookie")).toBeNull()
    expect(replayed.headers.get("connection")).toBeNull()
    expect(replayed.headers.get("transfer-encoding")).toBeNull()
    expect(replayed.headers.get("x-safe")).toBe("kept")
  })
})

describe("server({ idempotency }) - request path", () => {
  test("durable scope rejects an in-memory store at registration", () => {
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/pay",
          {
            idempotency: {
              scope: "durable",
              namespace: "public:pay",
              store: new MemoryIdempotencyStore(),
            },
          },
          () => ({ ok: true }),
        ),
    ).toThrow(/durable idempotency requires a durable store/i)
  })

  test("replays the stored response on a repeated key without re-running the handler", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, () => {
        runs += 1
        return { charged: true, run: runs }
      })
    const first = await app.fetch(post({ amount: 10 }, "key-1"))
    const second = await app.fetch(post({ amount: 10 }, "key-1"))
    expect(runs).toBe(1) // handler ran once
    expect(await first.json()).toEqual({ charged: true, run: 1 })
    expect(await second.json()).toEqual({ charged: true, run: 1 }) // identical replay
    expect(first.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBeNull()
    expect(second.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
  })

  test("never replays a session cookie from a successful response", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post(
        "/session",
        { idempotency: { scope: "request", namespace: "principal:user-1" } },
        () =>
          new Response(JSON.stringify({ run: ++runs }), {
            headers: {
              "content-type": "application/json",
              "set-cookie": "sid=secret-session; Path=/; HttpOnly; Secure",
            },
          }),
      )
    const request = () =>
      new Request("http://x/session", {
        method: "POST",
        headers: { "content-type": "application/json", "idempotency-key": "session-key" },
        body: JSON.stringify({ login: true }),
      })

    const first = await app.fetch(request())
    const replay = await app.fetch(request())

    expect(first.headers.get("set-cookie")).toContain("sid=secret-session")
    expect(replay.headers.get("set-cookie")).toBeNull()
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(await replay.json()).toEqual({ run: 1 })
    expect(runs).toBe(1)
  })

  test("a missing key on an idempotency-required route fails closed with 400", async () => {
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, () => ({
        ok: true,
      }))
    const res = await app.fetch(post({ amount: 1 }))
    expect(res.status).toBe(400)
  })

  test("reusing a key with a different body is rejected 409", async () => {
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, () => ({
        ok: true,
      }))
    expect((await app.fetch(post({ amount: 1 }, "k"))).status).toBe(200)
    const reused = await app.fetch(post({ amount: 999 }, "k"))
    expect(reused.status).toBe(409)
  })

  test("a concurrent duplicate (still in flight) is rejected 409 with Retry-After", async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => {
      release = r
    })
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, async () => {
        await gate
        return { ok: true }
      })
    const first = app.fetch(post({ amount: 1 }, "dup"))
    await new Promise((r) => setTimeout(r, 0))
    const second = await app.fetch(post({ amount: 1 }, "dup")) // key reserved, not completed
    expect(second.status).toBe(409)
    expect(second.headers.get("retry-after")).toBe("1")
    release()
    expect((await first).status).toBe(200)
  })

  test("an error response is terminal so a retry cannot duplicate an already-finished effect", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, (c) => {
        runs += 1
        return c.json({ error: "boom" }, 500)
      })
    expect((await app.fetch(post({ amount: 1 }, "e"))).status).toBe(500)
    const replay = await app.fetch(post({ amount: 1 }, "e"))
    expect(replay.status).toBe(500)
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(runs).toBe(1)
  })

  test("a handler's refusal with no owned effect releases its key", async () => {
    const store = new MemoryIdempotencyStore()
    let runs = 0
    const app = server()
      .use(idempotency({ store }))
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, (c) => {
        runs += 1
        if (c.req.headers.get("authorization") !== "Bearer good")
          return c.json({ error: "unauthorized" }, 401)
        if (c.req.headers.get("x-hold") === "1") {
          markEffectExecuting(c)
          return c.json({ error: "conflict" }, 409)
        }
        return { paid: true }
      })
    for (let i = 0; i < 3; i++)
      expect((await app.fetch(post({ amount: 1 }, `anonymous-${i}`))).status).toBe(401)
    expect(store.size).toBe(0)
    expect((await app.fetch(post({ amount: 1 }, "k"))).status).toBe(401)
    const paid = await app.fetch(post({ amount: 1 }, "k", { authorization: "Bearer good" }))
    expect(paid.status).toBe(200)
    expect(paid.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBeNull()
    expect(store.size).toBe(1)
    // Once an owned effect began, even a refusal is the key's answer.
    const held = { authorization: "Bearer good", "x-hold": "1" }
    expect((await app.fetch(post({ amount: 2 }, "held", held))).status).toBe(409)
    const replay = await app.fetch(post({ amount: 2 }, "held", held))
    expect(replay.status).toBe(409)
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(runs).toBe(6)
  })

  test("a response body that fails while being stored never leaves its key in progress", async () => {
    let runs = 0
    const errors: unknown[] = []
    const broken = () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("upstream broke"))
          },
        }),
      )
    const app = server()
      .use(idempotency())
      .onError((error) => {
        errors.push(error)
        return new Response(null, { status: 500 })
      })
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, (c) => {
        runs += 1
        if (c.req.headers.get("x-effect") === "1") markEffectExecuting(c)
        return broken()
      })
    const outcome = (request: Request) =>
      Promise.resolve(app.fetch(request)).then(
        (response) => response.status,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      )
    // No owned effect began: the key is released, so the retry runs again.
    expect(await outcome(post({ amount: 1 }, "free"))).toBe(500)
    expect(await outcome(post({ amount: 1 }, "free"))).toBe(500)
    expect(runs).toBe(2)
    expect(errors).toHaveLength(2)
    for (const error of errors) expect(error).toEqual(new Error("upstream broke"))
    // An owned effect began: the key keeps a terminal 500 that the retry replays.
    expect(await outcome(post({ amount: 1 }, "owned", { "x-effect": "1" }))).toBe(500)
    const replay = await app.fetch(post({ amount: 1 }, "owned", { "x-effect": "1" }))
    expect(replay.status).toBe(500)
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(runs).toBe(3)
  })

  test("an explicit no-effect outcome releases a resolved 5xx for a safe retry", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, (c) => {
        runs += 1
        if (runs === 1) {
          markIdempotencySafeToRetry(c)
          return c.json({ error: "dependency_unavailable" }, 503)
        }
        return { charged: true }
      })

    expect((await app.fetch(post({ amount: 1 }, "retry-safe"))).status).toBe(503)
    expect((await app.fetch(post({ amount: 1 }, "retry-safe"))).status).toBe(200)
    expect(runs).toBe(2)
  })

  test("a later effect invalidates an earlier safe-retry declaration", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay" } }, (c) => {
        runs += 1
        markIdempotencySafeToRetry(c)
        markEffectExecuting(c)
        return c.json({ error: "provider_outcome_unknown" }, 503)
      })

    expect((await app.fetch(post({ amount: 1 }, "retry-invalidated"))).status).toBe(503)
    const replay = await app.fetch(post({ amount: 1 }, "retry-invalidated"))
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(runs).toBe(1)
  })

  test("honors a custom header name", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post(
        "/pay",
        {
          idempotency: {
            scope: "request",
            namespace: "public:pay",
            headerName: "X-Idem",
          },
        },
        () => {
          runs += 1
          return { ok: true }
        },
      )
    await app.fetch(post({ a: 1 }, undefined, { "x-idem": "ck" }))
    await app.fetch(post({ a: 1 }, undefined, { "x-idem": "ck" }))
    expect(runs).toBe(1)
  })

  test("a namespace resolver isolates identical keys for different tenants", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post(
        "/pay",
        {
          idempotency: {
            scope: "request",
            namespace: (request) => request.headers.get("x-tenant") ?? "missing",
          },
        },
        () => ({ run: ++runs }),
      )
    const request = (tenant: string) => post({ amount: 1 }, "same", { "x-tenant": tenant })
    expect(await (await app.fetch(request("a"))).json()).toEqual({ run: 1 })
    expect(await (await app.fetch(request("b"))).json()).toEqual({ run: 2 })
    expect(await (await app.fetch(request("a"))).json()).toEqual({ run: 1 })
  })

  test("a namespace resolver sees the method, URL and headers but no body", async () => {
    let view: Record<string, unknown> = {}
    const app = server({ maxBodyBytes: 1024 })
      .use(idempotency())
      .post(
        "/pay",
        {
          idempotency: {
            scope: "request",
            namespace: (request) => {
              view = {
                method: request.method,
                url: request.url,
                body: Reflect.get(request, "body"),
                text: Reflect.get(request, "text"),
              }
              return "tenant:a"
            },
          },
        },
        async (c) => ({ body: await c.req.json() }),
      )
    const response = await app.fetch(post({ amount: 1 }, "key-view"))
    expect(await response.json()).toEqual({ body: { amount: 1 } })
    expect(view.body).toBeUndefined()
    expect(view.text).toBeUndefined()
    expect(view.method).toBe("POST")
    expect(view.url).toBe("http://test/pay")
  })

  test("a namespace resolver does not hold up the 413 for a length-less body over the cap", async () => {
    const app = server({ maxBodyBytes: 1024 })
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: () => "tenant:a" } }, () => ({
        ok: true,
      }))
    const response = await within(
      2000,
      app.fetch(
        overCapPost("http://test/pay", {
          "content-type": "application/json",
          "idempotency-key": "key-1",
        }),
      ),
    )
    expect(response === "no response" ? response : response.status).toBe(413)
  })

  test("a request rejected before its handler runs releases its key instead of storing it", async () => {
    const store = new MemoryIdempotencyStore({ maxEntries: 2 })
    let runs = 0
    const named = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value: unknown) =>
          typeof value === "object" && value !== null && "name" in value
            ? { value }
            : { issues: [{ message: "name is required" }] },
      },
    } as const
    const app = server()
      .authenticate({
        id: "bearer",
        mode: "sync",
        run: (input) =>
          input.headers.get("authorization") === "Bearer good"
            ? authenticated({ userId: "u1" })
            : rejected(),
      })
      .use(idempotency({ store }))
      .post(
        "/pay",
        {
          body: named,
          idempotency: {
            scope: "request",
            namespace: (request) =>
              request.headers.get("authorization") === "Bearer good"
                ? "principal:u1"
                : "principal:anonymous",
          },
        },
        () => ({ run: ++runs }),
      )
    const order = (key: string, body: unknown, authorization?: string) =>
      post(body, key, authorization === undefined ? {} : { authorization })
    for (let i = 0; i < 5; i++) {
      expect((await app.fetch(order(`anonymous-${i}`, { name: "x" }))).status).toBe(401)
    }
    expect((await app.fetch(order("bad-body", { nope: 1 }, "Bearer good"))).status).toBe(422)
    expect(store.size).toBe(0)
    const fresh = await app.fetch(order("bad-body", { name: "x" }, "Bearer good"))
    expect(fresh.status).toBe(200)
    expect(await fresh.json()).toEqual({ run: 1 })
    expect(store.size).toBe(1)
  })

  test("registration rejects invalid TTL/header configuration and idempotent SSE", () => {
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/unbounded",
          {
            bodyLimit: "unlimited",
            bodyLimitReason: "streaming integration",
            idempotency: { scope: "request", namespace: "public:unbounded" },
          },
          () => ({}),
        ),
    ).toThrow(/cannot be used with idempotency/)
    expect(() =>
      server()
        .use(idempotency())
        .post("/x", { idempotency: { scope: "request" } as never }, () => ({})),
    ).toThrow(/namespace.*required/i)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          { idempotency: { scope: "request", namespace: "public:x", ttlMs: 0 } },
          () => ({}),
        ),
    ).toThrow(/ttlMs/)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          {
            idempotency: {
              scope: "request",
              namespace: "public:x",
              ttlMs: Number.MAX_SAFE_INTEGER + 1,
            },
          },
          () => ({}),
        ),
    ).toThrow(/ttlMs/)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          {
            idempotency: {
              scope: "request",
              namespace: "public:x",
              headerName: "bad header",
            },
          },
          () => ({}),
        ),
    ).toThrow(/header name/)
    expect(() =>
      server()
        .use(idempotency())
        .post("/x", { idempotency: { scope: "request", namespace: "not namespaced" } }, () => ({})),
    ).toThrow(/invalid idempotency namespace/i)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          {
            idempotency: {
              scope: "request",
              namespace: "public:x",
              maxResponseBytes: 0,
            },
          },
          () => ({}),
        ),
    ).toThrow(/maxResponseBytes/i)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/stream",
          {
            idempotency: { scope: "request", namespace: "public:stream" },
            sse: {} as never,
          },
          () => ({}),
        ),
    ).toThrow(/streaming/i)
  })

  test("an authenticated route requires a principal namespace resolver", () => {
    const authenticated = withRouteAssurance(
      { name: "test-auth", beforeHandle: () => undefined },
      {
        id: NIFRA_ASSURANCE.AUTHENTICATED,
        source: "test-auth",
        scope: "subsequent",
      },
    )

    expect(() =>
      server()
        .use(idempotency())
        .use(authenticated)
        .post("/account", { idempotency: { scope: "request", namespace: "shared" } }, () => ({
          ok: true,
        })),
    ).toThrow(/authenticated.*namespace resolver/i)

    expect(() =>
      server()
        .use(idempotency())
        .use(authenticated)
        .post(
          "/account",
          { idempotency: { scope: "request", namespace: () => "principal:user-1" } },
          () => ({ ok: true }),
        ),
    ).not.toThrow()
  })

  test("an oversized response is replaced and replayed without re-running the effect", async () => {
    let runs = 0
    const app = server()
      .use(idempotency())
      .post(
        "/pay",
        {
          idempotency: {
            scope: "request",
            namespace: "public:pay",
            maxResponseBytes: 8,
          },
        },
        () => ({ value: "this is intentionally too large", run: ++runs }),
      )
    const first = await app.fetch(post({ amount: 1 }, "large"))
    const replay = await app.fetch(post({ amount: 1 }, "large"))
    expect(first.status).toBe(507)
    expect(replay.status).toBe(507)
    expect(replay.headers.get(IDEMPOTENT_REPLAY_HEADER)).toBe("1")
    expect(runs).toBe(1)
  })

  test("a key whose process stopped renewing frees after the pending lease, not the replay TTL", async () => {
    let now = 1_000_000
    const store = new MemoryIdempotencyStore({ now: () => now })
    let runs = 0
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const route = (block: boolean) =>
      server()
        .use(idempotency())
        .post(
          "/pay",
          { idempotency: { scope: "request", namespace: "public:pay", store } },
          async () => {
            runs++
            if (block) {
              entered()
              await gate
            }
            return { ok: true }
          },
        )
    // The first process reserves the key and never gets to renew it, as if it died mid-handler.
    const stalled = route(true).fetch(post({ amount: 1 }, "crash"))
    await started
    const survivor = route(false)
    expect((await survivor.fetch(post({ amount: 1 }, "crash"))).status).toBe(409)
    now += DEFAULT_IDEMPOTENCY_PENDING_TTL_MS + 1
    expect((await survivor.fetch(post({ amount: 1 }, "crash"))).status).toBe(200)
    expect(runs).toBe(2)
    release()
    const late = await stalled
    expect(late.status).toBe(503)
    expect(await late.json()).toMatchObject({ error: "idempotency_reservation_lost" })
  })

  test("the lease is renewed while the handler runs and stops once it settles", async () => {
    // The store's clock moves only when the test moves it, so a stalled event loop delays a
    // renewal without letting the lease lapse; the heartbeat itself still runs on real timers.
    let now = 1_000_000
    const memory = new MemoryIdempotencyStore({ now: () => now })
    const renewals: number[] = []
    let renewed = (): void => {}
    const store: IdempotencyStore = {
      begin: (input) => memory.begin(input),
      complete: (input) => memory.complete(input),
      abandon: (input) => memory.abandon(input),
      renew: (input) => {
        renewals.push(input.ttlMs)
        const kept = memory.renew(input)
        renewed()
        return kept
      },
    }
    let runs = 0
    let entered!: () => void
    const started = new Promise<void>((resolve) => {
      entered = resolve
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const app = server()
      .use(idempotency())
      .post(
        "/pay",
        { idempotency: { scope: "request", namespace: "public:pay", store, pendingTtlMs: 300 } },
        async () => {
          runs++
          entered()
          await gate
          return { ok: true }
        },
      )
    const first = app.fetch(post({ amount: 1 }, "slow"))
    await started
    for (let step = 0; step < 2; step++) {
      now += 200
      await new Promise<void>((resolve) => {
        renewed = resolve
      })
    }
    // Past the 300ms lease: only the renewals keep a duplicate from running the handler again.
    expect((await app.fetch(post({ amount: 1 }, "slow"))).status).toBe(409)
    release()
    expect((await first).status).toBe(200)
    expect(runs).toBe(1)
    expect(renewals.length).toBeGreaterThanOrEqual(2)
    expect(new Set(renewals)).toEqual(new Set([300]))
    const settled = renewals.length
    await new Promise((resolve) => setTimeout(resolve, 250))
    expect(renewals.length).toBe(settled)
  })

  test("a renewal that fails lets the lease lapse, which completion reports", async () => {
    const memory = new MemoryIdempotencyStore()
    let attempts = 0
    const store: IdempotencyStore = {
      begin: (input) => memory.begin(input),
      complete: (input) => memory.complete(input),
      abandon: (input) => memory.abandon(input),
      renew: () => {
        attempts++
        throw new Error("store unreachable")
      },
    }
    const app = server()
      .use(idempotency())
      .post(
        "/pay",
        { idempotency: { scope: "request", namespace: "public:pay", store, pendingTtlMs: 30 } },
        async () => {
          await new Promise((resolve) => setTimeout(resolve, 120))
          return { ok: true }
        },
      )
    const res = await app.fetch(post({ amount: 1 }, "flaky"))
    expect(attempts).toBeGreaterThanOrEqual(1)
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: "idempotency_reservation_lost" })
  })

  test("a store without renew() holds a pending key for ttlMs, and pendingTtlMs on it is refused", async () => {
    const memory = new MemoryIdempotencyStore()
    const begun: IdempotencyBeginInput[] = []
    const store: IdempotencyStore = {
      begin: (input) => {
        begun.push(input)
        return memory.begin(input)
      },
      complete: (input) => memory.complete(input),
      abandon: (input) => memory.abandon(input),
    }
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay", store } }, () => ({
        ok: true,
      }))
    expect((await app.fetch(post({ amount: 1 }, "plain"))).status).toBe(200)
    expect(begun[0]?.pendingTtlMs).toBeUndefined()
    const declare = (pendingTtlMs: number, target: IdempotencyStore) => () =>
      server()
        .use(idempotency())
        .post(
          "/pay",
          {
            idempotency: { scope: "request", namespace: "public:pay", store: target, pendingTtlMs },
          },
          () => ({ ok: true }),
        )
    expect(declare(30_000, store)).toThrow(/pendingTtlMs .* on a store that implements renew\(\)/)
    expect(declare(0, memory)).toThrow(/pendingTtlMs must be a positive integer/)
    expect(declare(1.5, memory)).toThrow(/pendingTtlMs must be a positive integer/)
    expect(declare(30_000, memory)).not.toThrow()
  })

  test("an injected store receives the completed response", async () => {
    const store = new MemoryIdempotencyStore()
    const app = server()
      .use(idempotency())
      .post("/pay", { idempotency: { scope: "request", namespace: "public:pay", store } }, () => ({
        ok: true,
      }))
    await app.fetch(post({ a: 1 }, "s1"))
    expect(store.size).toBe(1)
    const replay = begin(store, "s1", await fingerprintOf({ a: 1 }), 1000, "public:pay")
    expect(replay.state).toBe("replay")
  })
})

async function fingerprintOf(body: unknown): Promise<string> {
  return computeIdempotencyFingerprint(
    "POST",
    "/pay",
    new TextEncoder().encode(JSON.stringify(body)),
    "application/json",
  )
}

describe("idempotency ↔ capability assurance (F-loop closure)", () => {
  const writePolicy = {
    definitions: [{ id: "db.write", zone: "domain", access: "write", idempotency: "request" }],
    provenance: { imports: [], forbiddenImports: [] },
  } as const

  test("declaring idempotency clears the missing-request-idempotency finding for a write capability", () => {
    const withIdem = server()
      .use(idempotency())
      .post(
        "/pay",
        {
          capabilities: ["db.write"],
          idempotency: { scope: "request", namespace: "public:pay" },
        },
        () => ({ ok: true }),
      )
    const report = evaluateCapabilityAssurance(withIdem, writePolicy, {
      routes: [
        {
          method: "POST",
          path: "/pay",
          covered: true,
          evidence: [{ id: "db.write", kind: "static", source: "repo" }],
        },
      ],
    })
    expect(report.findings.some((f) => f.code === "missing-request-idempotency")).toBe(false)
  })

  test("without idempotency, the write capability still reports missing-request-idempotency", () => {
    const noIdem = server()
      .use(idempotency())
      .post("/pay", { capabilities: ["db.write"] }, () => ({ ok: true }))
    const report = evaluateCapabilityAssurance(noIdem, writePolicy, {
      routes: [
        {
          method: "POST",
          path: "/pay",
          covered: true,
          evidence: [{ id: "db.write", kind: "static", source: "repo" }],
        },
      ],
    })
    expect(report.findings.some((f) => f.code === "missing-request-idempotency")).toBe(true)
  })

  test("durable response replay does not falsely prove a durable command", () => {
    const durableStore = Object.assign(new MemoryIdempotencyStore(), {
      durability: "durable" as const,
    })
    const app = server()
      .use(idempotency())
      .post(
        "/charge",
        {
          capabilities: ["billing.charge"],
          idempotency: {
            scope: "durable",
            namespace: "public:charge",
            store: durableStore,
          },
        },
        () => ({ ok: true }),
      )
    const report = evaluateCapabilityAssurance(
      app,
      {
        definitions: [
          {
            id: "billing.charge",
            zone: "domain",
            access: "write",
            idempotency: "durable",
          },
        ],
        provenance: { imports: [], forbiddenImports: [] },
      },
      {
        routes: [
          {
            method: "POST",
            path: "/charge",
            covered: true,
            evidence: [{ id: "billing.charge", kind: "static", source: "billing" }],
          },
        ],
      },
    )
    expect(report.findings.some((finding) => finding.code === "missing-durable-idempotency")).toBe(
      true,
    )
  })
})

describe("idempotency & idempotency-lane mutation boundaries", () => {
  test("validIdempotencyKey enforces exact ASCII 33..126 and length 1..255 bounds", () => {
    expect(validIdempotencyKey("!")).toBe(true)
    expect(validIdempotencyKey("~")).toBe(true)
    expect(validIdempotencyKey("a".repeat(255))).toBe(true)
    expect(validIdempotencyKey("a".repeat(256))).toBe(false)
    expect(validIdempotencyKey("a b")).toBe(false)
    expect(validIdempotencyKey("a\x7fb")).toBe(false)
    expect(validIdempotencyKey("")).toBe(false)
    // @ts-expect-error testing non-string runtime guard
    expect(validIdempotencyKey(123)).toBe(false)
  })

  test("canonicalizeIdempotencyBody preserves lossy 16-digit numbers, negative exponents, and falls back when rawJSON is absent", () => {
    const enc = new TextEncoder()
    const dec = new TextDecoder()

    // 16-digit integer at index 15 boundary vs 15-digit
    const a16 = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"n":1234567890123456}'), "application/json"),
    )
    const b16 = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"n":1234567890123457}'), "application/json"),
    )
    expect(a16).not.toBe(b16)

    // 16-char decimal across index 15
    const decA = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"x":1.23456789012345}'), "application/json"),
    )
    const decB = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"x":1.23456789012346}'), "application/json"),
    )
    expect(decA).not.toBe(decB)

    // Negative exponent with >= 3 digits (including leading zero) that both parse to 0 in IEEE-754
    const expA = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"e":1e-00400}'), "application/json"),
    )
    const expB = dec.decode(
      canonicalizeIdempotencyBody(enc.encode('{"e":2e-00400}'), "application/json"),
    )
    expect(expA).not.toBe(expB)

    // Fallback when JSON.rawJSON is unavailable keeps exact raw bytes
    const rawDesc = Object.getOwnPropertyDescriptor(JSON, "rawJSON")
    try {
      Object.defineProperty(JSON, "rawJSON", { value: undefined, configurable: true })
      const raw = enc.encode('{"n": 1234567890123456 }')
      expect(canonicalizeIdempotencyBody(raw, "application/json")).toBe(raw)
    } finally {
      if (rawDesc !== undefined) Object.defineProperty(JSON, "rawJSON", rawDesc)
    }
  })

  test("serializeResponse and responseFromStored enforce chunked base64, padding lengths, status bounds, and Content-Length boundaries", async () => {
    const empty = await serializeResponse(new Response(new Uint8Array(0), { status: 204 }))
    expect(empty.body).toBe("")
    expect(responseFromStored(empty).status).toBe(204)

    // Exact 32768 + 1 bytes exercises multi-chunk base64 roundtrip
    const big = new Uint8Array(0x8001)
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff
    const storedBig = await serializeResponse(new Response(big, { status: 200 }))
    const restoredBig = new Uint8Array(
      await responseFromStored(storedBig, { maxBytes: big.length }).arrayBuffer(),
    )
    expect(restoredBig).toEqual(big)

    // Exact padding lengths: 1 byte ('YQ=='), 2 bytes ('YWI='), 3 bytes ('YWJj')
    expect(
      responseFromStored({ status: 200, headers: [], body: "YQ==" }, { maxBytes: 1 }).status,
    ).toBe(200)
    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "YQ==" }, { maxBytes: 0 }),
    ).toThrow(/exceeds/)
    expect(
      responseFromStored({ status: 200, headers: [], body: "YWI=" }, { maxBytes: 2 }).status,
    ).toBe(200)
    expect(() =>
      responseFromStored({ status: 200, headers: [], body: "YWI=" }, { maxBytes: 1 }),
    ).toThrow(/exceeds/)
    expect(
      responseFromStored({ status: 200, headers: [], body: "YWJj" }, { maxBytes: 3 }).status,
    ).toBe(200)

    // Status boundaries: 200 and 599 valid; 199, 600, 200.5 invalid; bad base64 invalid
    expect(responseFromStored({ status: 599, headers: [], body: "" }).status).toBe(599)
    for (const badStatus of [199, 600, 200.5]) {
      expect(() => responseFromStored({ status: badStatus, headers: [], body: "" })).toThrow(
        /corrupt stored response status/,
      )
    }
    expect(() => responseFromStored({ status: 200, headers: [], body: "!" })).toThrow(
      /corrupt stored response body/,
    )

    // Content-Length exact boundary: equal passes, +1 throws, non-digit falls through
    const exact5 = new Response("12345", { headers: { "content-length": "5" } })
    expect((await serializeResponse(exact5, { maxBytes: 5 })).body).toBe(btoa("12345"))
    const over5 = new Response("123456", { headers: { "content-length": "6" } })
    await expect(serializeResponse(over5, { maxBytes: 5 })).rejects.toThrow(/exceeds/)
    const nonDigit = new Response("123", { headers: { "content-length": "abc" } })
    expect((await serializeResponse(nonDigit, { maxBytes: 5 })).body).toBe(btoa("123"))
  })

  test("MemoryIdempotencyStore enforces constructor bounds, exact TTL boundaries, capacity, and drop cleanup", () => {
    expect(() => new MemoryIdempotencyStore({ maxEntries: 0 })).toThrow(RangeError)
    expect(() => new MemoryIdempotencyStore({ maxEntries: 1.5 })).toThrow(RangeError)
    expect(() => new MemoryIdempotencyStore({ maxEntriesPerNamespace: 0 })).toThrow(RangeError)

    let now = 1_000
    const store = new MemoryIdempotencyStore({
      now: () => now,
      maxEntries: 2,
      maxEntriesPerNamespace: 1,
    })
    const b1 = store.begin({ namespace: "ns1", key: "k1", fingerprint: "f1", ttlMs: 100 })
    expect(b1.state).toBe("new")
    // Per-namespace capacity at 1/1
    expect(store.begin({ namespace: "ns1", key: "k2", fingerprint: "f2", ttlMs: 100 })).toEqual({
      state: "capacity",
    })
    // Global capacity 2/2 after ns2
    expect(store.begin({ namespace: "ns2", key: "k3", fingerprint: "f3", ttlMs: 100 }).state).toBe(
      "new",
    )
    expect(store.begin({ namespace: "ns3", key: "k4", fingerprint: "f4", ttlMs: 100 })).toEqual({
      state: "capacity",
    })

    // Exact expiry boundary now === 1100: renew, complete, abandon all treat <= now as expired
    now = 1_100
    if (b1.state === "new") {
      expect(
        store.renew({ namespace: "ns1", key: "k1", reservation: b1.reservation, ttlMs: 50 }),
      ).toBe(false)
      expect(
        store.complete({
          namespace: "ns1",
          key: "k1",
          reservation: b1.reservation,
          response: { status: 200, headers: [], body: "" },
        }),
      ).toBe(false)
      // complete dropped expired entry
      expect(store.size).toBe(1)
    }
    // abandon on expired entry returns false AND drops it (freeing ns2 slot)
    expect(store.abandon({ namespace: "ns2", key: "k3", reservation: "any" })).toBe(false)
    expect(store.size).toBe(0)
    expect(store.begin({ namespace: "ns2", key: "k3", fingerprint: "f3", ttlMs: 100 }).state).toBe(
      "new",
    )
  })

  test("idempotency-lane handles invalid dynamic namespace, signal abort before/after begin, capacity, and lost reservations", async () => {
    const emptyNsApp = server()
      .use(idempotency())
      .post("/bad-ns", { idempotency: { scope: "request", namespace: () => "" } }, () => ({
        ok: true,
      }))
    const badNsRes = await emptyNsApp.fetch(
      new Request("http://test/bad-ns", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(badNsRes.status).toBe(500)
    expect(await badNsRes.json()).toEqual({ ok: false, error: "idempotency_namespace_invalid" })

    const capStore: IdempotencyStore = {
      begin: () => ({ state: "capacity" }),
      complete: () => true,
      abandon: () => true,
    }
    const capApp = server()
      .use(idempotency({ store: capStore }))
      .post("/cap", { idempotency: { scope: "request", namespace: "ns" } }, () => ({ ok: true }))
    const capRes = await capApp.fetch(
      new Request("http://test/cap", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(capRes.status).toBe(503)
    expect(capRes.headers.get("retry-after")).toBe("1")
    expect(await capRes.json()).toEqual({ ok: false, error: "idempotency_store_capacity" })

    // Lost reservation on complete() and on abandon()
    const lostComplete = server()
      .use(
        idempotency({
          store: {
            begin: () => ({ state: "new", reservation: "r1" }),
            complete: () => false,
            abandon: () => true,
          },
        }),
      )
      .post("/lost", { idempotency: { scope: "request", namespace: "ns" } }, () => ({ ok: true }))
    const lostRes = await lostComplete.fetch(
      new Request("http://test/lost", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(lostRes.status).toBe(503)
    expect(lostRes.headers.get("retry-after")).toBe("1")
    expect(await lostRes.json()).toEqual({ ok: false, error: "idempotency_reservation_lost" })

    const lostAbandon = server()
      .use(
        idempotency({
          store: {
            begin: () => ({ state: "new", reservation: "r1" }),
            complete: () => true,
            abandon: () => false,
          },
        }),
      )
      .post("/lost-ab", { idempotency: { scope: "request", namespace: "ns" } }, (c) => {
        c.set.status = 409
        return { ok: false }
      })
    const lostAbRes = await lostAbandon.fetch(
      new Request("http://test/lost-ab", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(lostAbRes.status).toBe(503)
    expect(await lostAbRes.json()).toEqual({ ok: false, error: "idempotency_reservation_lost" })

    // Abort during namespace (before begin) and during store.begin (after begin, calls abandon)
    let abandonedAfterAbort = 0
    let beginBeforeAbort = 0
    const namespace = Promise.withResolvers<string>()
    const abortBeforeApp = server({ requestTimeoutMs: 15 })
      .use(
        idempotency({
          store: {
            begin: () => {
              beginBeforeAbort++
              return { state: "new", reservation: "never" }
            },
            complete: () => true,
            abandon: () => true,
          },
        }),
      )
      .post(
        "/ab-ns",
        {
          idempotency: {
            scope: "request",
            namespace: () => namespace.promise,
          },
        },
        () => ({ ok: true }),
      )
    const abNsRes = await abortBeforeApp.fetch(
      new Request("http://test/ab-ns", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(abNsRes.status).toBe(503)
    namespace.resolve("ns")
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(beginBeforeAbort).toBe(0)

    const abortApp = server({ requestTimeoutMs: 15 })
      .use(
        idempotency({
          store: {
            begin: async () => {
              await new Promise((r) => setTimeout(r, 30))
              return { state: "new", reservation: "r-abort" }
            },
            complete: () => true,
            abandon: () => {
              abandonedAfterAbort++
              return true
            },
          },
        }),
      )
      .post("/ab", { idempotency: { scope: "request", namespace: "ns" } }, () => ({ ok: true }))
    const abRes = await abortApp.fetch(
      new Request("http://test/ab", {
        method: "POST",
        headers: { "idempotency-key": "k1" },
      }),
    )
    expect(abRes.status).toBe(503)
    expect(await abRes.json()).toEqual({ ok: false, error: "request_timeout" })
    await new Promise((r) => setTimeout(r, 30))
    expect(abandonedAfterAbort).toBe(1)

    // Streaming body cancelled cleanly when gate rejects early (missing key) without reading body
    let upstreamCancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(ctrl) {
        ctrl.enqueue(new TextEncoder().encode("chunk"))
      },
      cancel() {
        upstreamCancelled = true
      },
    })
    const streamApp = server()
      .use(idempotency())
      .post("/str", { idempotency: { scope: "request", namespace: "ns" } }, () => ({ ok: true }))
    const strRes = await streamApp.fetch(
      new Request("http://test/str", {
        method: "POST",
        body: stream,
        // @ts-expect-error Bun RequestInit supports duplex
        duplex: "half",
      }),
    )
    expect(strRes.status).toBe(400)
    await new Promise((r) => setTimeout(r, 10))
    expect(upstreamCancelled).toBe(true)
  })

  test("idempotency canonicalization, lossy bounds, and reservation loss edges", async () => {
    // Canonicalization media types (+json vs text/plain), error name, maxEntries validation, and lossy exponent detection
    const te = new TextEncoder()
    const td = new TextDecoder()
    expect(
      td.decode(
        canonicalizeIdempotencyBody(te.encode('{"b":1,"a":2}'), "application/problem+json"),
      ),
    ).toBe('{"a":2,"b":1}')
    expect(td.decode(canonicalizeIdempotencyBody(te.encode('{"b":1,"a":2}'), "text/plain"))).toBe(
      '{"b":1,"a":2}',
    )

    const rawDesc = Object.getOwnPropertyDescriptor(JSON, "rawJSON")
    Object.defineProperty(JSON, "rawJSON", { value: undefined, configurable: true })
    try {
      // A short run crossing the sample point and a minus sign outside an exponent are safe.
      for (const n of ["1234567890", "-123"]) {
        const bytes = te.encode(`{"n": ${n}}`)
        expect(td.decode(canonicalizeIdempotencyBody(bytes, "application/json"))).toBe(`{"n":${n}}`)
      }
      // Digits in a string can trigger the reviver even when the only numeric token is safe.
      const conservative = te.encode('{"n": 123, "note": "1234567890123456"}')
      expect(canonicalizeIdempotencyBody(conservative, "application/json")).toBe(conservative)
      // Non-lossy 2-digit exponent followed by `}` must NOT trigger the lossy parser (`isDigit` `&& -> ||` guard)
      expect(
        td.decode(
          canonicalizeIdempotencyBody(te.encode('{"b" : 1, "a" : 1e-12}'), "application/json"),
        ),
      ).toBe('{"a":1e-12,"b":1}')
      // Non-lossy 15-digit integer must NOT trigger the lossy parser
      expect(
        td.decode(
          canonicalizeIdempotencyBody(
            te.encode('{"b" : 1, "a" :123456789012345}'),
            "application/json",
          ),
        ),
      ).toBe('{"a":123456789012345,"b":1}')
      const adjacentNumbers = "[ 1234567890123,1234567890123 ]"
      expect(adjacentNumbers[15]).toBe(",")
      expect(
        td.decode(canonicalizeIdempotencyBody(te.encode(adjacentNumbers), "application/json")),
      ).toBe("[1234567890123,1234567890123]")
      const lossy = '{"b" : 1, "a" :9007199254740993}'
      expect(lossy[15]).toBe("9")
      const lossyBytes = te.encode(lossy)
      expect(canonicalizeIdempotencyBody(lossyBytes, "application/json")).toBe(lossyBytes)
      // Lossy 3-digit negative exponent falls back to raw bytes when rawJSON is absent; leading zeros (1e-005) are NOT lossy
      expect(
        td.decode(
          canonicalizeIdempotencyBody(te.encode('{"b" : 1, "a" : 1e-005}'), "application/json"),
        ),
      ).toBe('{"a":0.00001,"b":1}')
      expect(
        td.decode(
          canonicalizeIdempotencyBody(te.encode('{"b" : 1, "a" : 1e-100}'), "application/json"),
        ),
      ).toBe('{"b" : 1, "a" : 1e-100}')
    } finally {
      if (rawDesc) Object.defineProperty(JSON, "rawJSON", rawDesc)
      else Reflect.deleteProperty(JSON, "rawJSON")
    }

    // Corrupt base64 length (not divisible by 4 despite matching regex) and 204 null-body status replay
    expect(() => responseFromStored({ status: 200, headers: [], body: "abcde" })).toThrow(TypeError)
    const empty204 = responseFromStored({ status: 204, headers: [], body: "" })
    expect(empty204.status).toBe(204)

    const tooLargeErr = new IdempotencyResponseTooLargeError(10)
    expect(tooLargeErr.name).toBe("IdempotencyResponseTooLargeError")

    expect(() => new MemoryIdempotencyStore({ maxEntries: 0, maxEntriesPerNamespace: 1 })).toThrow(
      RangeError,
    )
    expect(
      () => new MemoryIdempotencyStore({ maxEntries: 1.5, maxEntriesPerNamespace: 1 }),
    ).toThrow(RangeError)
    let memClock = 1_000
    // Expired same-key overwrite when namespace is NOT full still drops old entry from perNamespace count
    const nsTwo = new MemoryIdempotencyStore({
      now: () => memClock,
      maxEntries: 5,
      maxEntriesPerNamespace: 2,
    })
    const n1 = await nsTwo.begin({ namespace: "ns", key: "k1", fingerprint: "f1", ttlMs: 100 })
    expect(n1.state).toBe("new")
    memClock += 200
    const n1Again = await nsTwo.begin({ namespace: "ns", key: "k1", fingerprint: "f1", ttlMs: 100 })
    expect(n1Again.state).toBe("new")
    const n2 = await nsTwo.begin({ namespace: "ns", key: "k2", fingerprint: "f2", ttlMs: 100 })
    expect(n2.state).toBe("new")

    // Replaying empty 200 cached response produces null ReadableStream body (stored.body === "" -> null)
    const replay200 = await import("../src/idempotency.ts").then((m) =>
      m.responseFromStored({ status: 200, headers: [], body: "" }),
    )
    expect(replay200.body).toBeNull()

    // Safe-to-retry returning exact HTTP 500 abandons (>= 500 vs > 500) so retry re-executes handler
    let retry500Count = 0
    const retry500App = server()
      .use(idempotency())
      .post("/item", { idempotency: { scope: "request", namespace: "ns" } }, (c) => {
        retry500Count++
        markIdempotencySafeToRetry(c)
        return new Response("err", { status: 500 })
      })
    const retry500Req = () =>
      new Request("http://test/item", {
        method: "POST",
        headers: { "Idempotency-Key": "safe-500-key" },
      })
    expect((await retry500App.fetch(retry500Req())).status).toBe(500)
    expect((await retry500App.fetch(retry500Req())).status).toBe(500)
    expect(retry500Count).toBe(2)
    memClock = 1_000
    const memExact = new MemoryIdempotencyStore({
      now: () => memClock,
      maxEntries: 2,
      maxEntriesPerNamespace: 1,
    })
    const b1 = await memExact.begin({
      namespace: "ns",
      key: "k1",
      fingerprint: "f1",
      ttlMs: 500,
    })
    if (b1.state !== "new") throw new Error("expected reservation")
    const storedResponse = { status: 200, headers: [], body: "" }
    expect(
      await memExact.complete({
        namespace: "ns",
        key: "k1",
        reservation: b1.reservation,
        response: storedResponse,
      }),
    ).toBe(true)
    expect(begin(memExact, "k1", "f1", 500, "ns")).toEqual({
      state: "replay",
      response: storedResponse,
    })
    memClock = 1_500 // exact expiry boundary expiresAt === now(); drop() must free namespace slot too
    const b2 = await memExact.begin({
      namespace: "ns",
      key: "k1",
      fingerprint: "f2",
      ttlMs: 500,
    })
    expect(b2.state).toBe("new")

    // maxResponseBytes < 1 validation and = 1 acceptance (configured on route schema.idempotency)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          { idempotency: { scope: "request", namespace: "ns", maxResponseBytes: 0 } },
          () => ({ ok: true }),
        ),
    ).toThrow(/maxResponseBytes/)
    expect(() =>
      server()
        .use(idempotency())
        .post(
          "/x",
          { idempotency: { scope: "request", namespace: "ns", maxResponseBytes: 1 } },
          () => ({ ok: true }),
        ),
    ).not.toThrow()

    // 503 reservation_lost when store.complete returns false after effect-began throw, or store.abandon returns false on refusal/500
    const lostCompleteApp = server()
      .use(
        idempotency({
          store: {
            begin: () => ({ state: "new", reservation: "r1" }),
            complete: () => false,
            abandon: () => true,
          },
        }),
      )
      .post("/lost", { idempotency: { scope: "request", namespace: "ns" } }, (c) => {
        markBeaconEffectBegan(c)
        const failing = new ReadableStream<Uint8Array>({
          pull(ctrl) {
            ctrl.error(new Error("boom-after-effect"))
          },
        })
        return new Response(failing, { status: 200 })
      })
    const lostRes = await lostCompleteApp.fetch(
      new Request("http://test/lost", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(lostRes.status).toBe(503)
    expect(lostRes.headers.get("retry-after")).toBe("1")
    expect(await lostRes.json()).toEqual({ ok: false, error: "idempotency_reservation_lost" })

    const lostAbandonApp = server()
      .use(
        idempotency({
          store: {
            begin: () => ({ state: "new", reservation: "r2" }),
            complete: () => true,
            abandon: () => false,
          },
        }),
      )
      .beforeHandle(() => new Response("nope", { status: 400 }))
      .post("/pre", { idempotency: { scope: "request", namespace: "ns" } }, () => ({ ok: true }))
    const preRes = await lostAbandonApp.fetch(
      new Request("http://test/pre", { method: "POST", headers: { "idempotency-key": "k1" } }),
    )
    expect(preRes.status).toBe(503)
    expect(await preRes.json()).toEqual({ ok: false, error: "idempotency_reservation_lost" })

    // Safe-method exact status 500 abandons when abandon succeeds, and returns 503 when abandon fails
    let abandoned500 = 0
    const put500App = server()
      .use(
        idempotency({
          store: {
            begin: () => ({ state: "new", reservation: "r3" }),
            complete: () => true,
            abandon: () => {
              abandoned500++
              return abandoned500 === 1
            },
          },
        }),
      )
      .put("/p", { idempotency: { scope: "request", namespace: "ns" } }, (c) => {
        markIdempotencySafeToRetry(c)
        return new Response("err", { status: 500 })
      })
    expect(
      (
        await put500App.fetch(
          new Request("http://test/p", { method: "PUT", headers: { "idempotency-key": "k1" } }),
        )
      ).status,
    ).toBe(500)
    expect(
      (
        await put500App.fetch(
          new Request("http://test/p", { method: "PUT", headers: { "idempotency-key": "k2" } }),
        )
      ).status,
    ).toBe(503)

    // Pre-decoded body / bodyLimit boundary (`> maxBodyBytes` returns 413 vs `=== maxBodyBytes` allowed) + streaming read error returns 400
    const preDecodedApp = server({ maxBodyBytes: 5 })
      .use(idempotency())
      .post(
        "/cap",
        { idempotency: { scope: "request", namespace: "ns", maxResponseBytes: 64 } },
        () => ({ ok: true }),
      )
    expect(
      (
        await preDecodedApp.fetch(
          new Request("http://test/cap", {
            method: "POST",
            headers: { "idempotency-key": "k1", "content-length": "6" },
            body: "123456",
          }),
        )
      ).status,
    ).toBe(413)
    expect(
      (
        await preDecodedApp.fetch(
          new Request("http://test/cap", {
            method: "POST",
            headers: { "idempotency-key": "k2", "content-length": "5" },
            body: "12345",
          }),
        )
      ).status,
    ).toBe(200)
    // Invalid Content-Length returns 400 "bad_request" (distinct from 413 "payload_too_large")
    const badLenRes = await preDecodedApp.fetch(
      new Request("http://test/cap", {
        method: "POST",
        headers: { "idempotency-key": "k3", "content-length": "not-a-number" },
        body: "",
      }),
    )
    expect(badLenRes.status).toBe(400)
    expect(await badLenRes.json()).toEqual({ ok: false, error: "bad_request" })

    // Pre-decoded body stash (`PRE_DECODED_BODY`) checks `decoded.byteLength > maxBodyBytes` and `contentType`
    const decodedOver = new Request("http://test/cap", {
      method: "POST",
      headers: { "idempotency-key": "k4" },
    })
    Object.defineProperty(decodedOver, PRE_DECODED_BODY, {
      value: {
        encoded: new Uint8Array(6),
        byteLength: 6,
        value: {},
        contentType: "application/json",
      },
    })
    const decodedOverRes = await preDecodedApp.fetch(decodedOver)
    expect(decodedOverRes.status).toBe(413)
    expect(await decodedOverRes.json()).toEqual({ ok: false, error: "payload_too_large" })

    const decodedOk = new Request("http://test/cap", {
      method: "POST",
      headers: { "idempotency-key": "k5" },
    })
    const exactBytes = new TextEncoder().encode("[1,2]")
    Object.defineProperty(decodedOk, PRE_DECODED_BODY, {
      value: {
        encoded: exactBytes,
        byteLength: exactBytes.byteLength,
        value: [1, 2],
        contentType: "application/json",
      },
    })
    const decodedOkRes = await preDecodedApp.fetch(decodedOk)
    expect(decodedOkRes.status).toBe(200)

    // Escaped error from resume() must NOT invoke route error hooks a second time (`escaped` guard)
    let onErrorCalls = 0
    const errOnceApp = server()
      .onError(() => {
        onErrorCalls++
        return undefined
      })
      .use(idempotency())
      .post("/err-once", { idempotency: { scope: "request", namespace: "ns" } }, () => {
        throw new Error("boom-once")
      })
    const errOnceRes = await errOnceApp.fetch(
      new Request("http://test/err-once", {
        method: "POST",
        headers: { "idempotency-key": "k-err" },
      }),
    )
    expect(errOnceRes.status).toBe(500)
    expect(onErrorCalls).toBe(1)
  })
})
