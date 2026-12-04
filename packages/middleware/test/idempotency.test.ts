import { afterEach, describe, expect, test } from "bun:test"
import { server } from "@nifrajs/core"
import { authenticated, rejected } from "@nifrajs/core/server"
import {
  apiKey,
  type IdempotencyOptions,
  idempotency,
  MemoryIdempotencyStore,
  methodOverride,
} from "../src/index.ts"

function counterApp(
  options: Omit<IdempotencyOptions, "store"> & { store: MemoryIdempotencyStore },
) {
  let calls = 0
  const app = server()
    .use(idempotency(options))
    .post("/pay", () => {
      calls += 1
      return new Response(JSON.stringify({ charge: calls }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    })
  return { app, calls: () => calls }
}

const post = (key?: string): Request =>
  new Request("http://x/pay", {
    method: "POST",
    body: "{}",
    headers: key === undefined ? {} : { "idempotency-key": key },
  })

describe("idempotency middleware", () => {
  test("replays the first response on a retry with the same key - handler runs once", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })

    const first = await app.fetch(post("k1"))
    const firstBody = await first.json()
    expect(firstBody).toEqual({ charge: 1 })
    expect(first.headers.get("idempotent-replayed")).toBeNull()

    const second = await app.fetch(post("k1"))
    expect(await second.json()).toEqual({ charge: 1 }) // same body, NOT { charge: 2 }
    expect(second.status).toBe(200)
    expect(second.headers.get("idempotent-replayed")).toBe("true")
    expect(calls()).toBe(1) // the side effect ran exactly once
  })

  test("a key too long for the store is refused with a 400, not run", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    const res = await app.fetch(post("k".repeat(2000)))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ ok: false, error: "idempotency_key_too_large" })
    expect(calls()).toBe(0)
  })

  test("a later hook rewriting the request does not lose the claim", async () => {
    let executions = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore() }))
      .use(methodOverride())
      .delete("/orders/1", () => ({ executions: ++executions }))
    const send = () =>
      app.fetch(
        new Request("http://x/orders/1", {
          method: "POST",
          headers: { "x-http-method-override": "DELETE", "idempotency-key": "k1" },
        }),
      )
    expect(await (await send()).json()).toEqual({ executions: 1 })
    const retry = await send()
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual({ executions: 1 })
    expect(executions).toBe(1)
  })

  test("distinct keys run independently", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    expect(await (await app.fetch(post("a"))).json()).toEqual({ charge: 1 })
    expect(await (await app.fetch(post("b"))).json()).toEqual({ charge: 2 })
    expect(calls()).toBe(2)
  })

  test("no key ⇒ pass-through (the handler runs every time, nothing is cached)", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    await app.fetch(post())
    await app.fetch(post())
    expect(calls()).toBe(2)
  })

  test("safe methods are ignored even with a key", async () => {
    let gets = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore() }))
      .get("/", () => {
        gets += 1
        return "ok"
      })
    const withKey = (): Request => new Request("http://x/", { headers: { "idempotency-key": "g" } })
    await app.fetch(withKey())
    await app.fetch(withKey())
    expect(gets).toBe(2) // GET never deduped
  })

  test("a concurrent in-flight request gets a 409 (not a double-run)", async () => {
    const store = new MemoryIdempotencyStore()
    // The default key is scoped by method+path+principal, so seed the lock under the SAME scoped key
    // the request will compute - `post()` sends no credentials, hence the `anon` principal segment.
    await store.begin("POST /pay\nanon\nbusy", 60_000)
    const { app, calls } = counterApp({ store })

    const res = await app.fetch(post("busy"))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({ ok: false, error: "idempotency_in_progress" })
    expect(res.headers.get("retry-after")).not.toBeNull()
    expect(calls()).toBe(0) // the handler never ran
  })

  test("the default key is route-scoped - the same key on a different path does not collide", async () => {
    const store = new MemoryIdempotencyStore()
    const json = (v: unknown) =>
      new Response(JSON.stringify(v), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    const app = server()
      .use(idempotency({ store }))
      .post("/pay", () => json({ which: "pay" }))
      .post("/refund", () => json({ which: "refund" }))
    const headers = { "idempotency-key": "shared" }
    const pay = await app.fetch(
      new Request("http://x/pay", { method: "POST", body: "{}", headers }),
    )
    const refund = await app.fetch(
      new Request("http://x/refund", { method: "POST", body: "{}", headers }),
    )
    // Same key, different routes → NOT a cross-resource replay; each handler runs.
    expect(await pay.json()).toEqual({ which: "pay" })
    expect(await refund.json()).toEqual({ which: "refund" })
    expect(refund.headers.get("idempotent-replayed")).toBeNull()
  })

  // A key is caller-chosen, so without principal scoping "shared" is a guessable address into another
  // user's cached response - the reply to *their* request, headers and all, handed to whoever asks.
  test("the default key is principal-scoped - a second caller's identical key replays nothing", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    const as = (token: string) =>
      new Request("http://x/pay", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "shared", authorization: `Bearer ${token}` },
      })

    expect(await (await app.fetch(as("alice"))).json()).toEqual({ charge: 1 })
    const mallory = await app.fetch(as("mallory"))
    expect(await mallory.json()).toEqual({ charge: 2 }) // her own run, not Alice's stored response
    expect(mallory.headers.get("idempotent-replayed")).toBeNull()
    expect(calls()).toBe(2)
  })

  test("an authenticated caller still dedupes against itself (scoping narrows, it does not disable)", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    const req = () =>
      new Request("http://x/pay", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "k1", cookie: "sid=abc" },
      })

    expect(await (await app.fetch(req())).json()).toEqual({ charge: 1 })
    const retry = await app.fetch(req())
    expect(await retry.json()).toEqual({ charge: 1 })
    expect(retry.headers.get("idempotent-replayed")).toBe("true")
    expect(calls()).toBe(1)
  })

  test("no credential header ⇒ the anonymous scope, which still dedupes", async () => {
    const { app, calls } = counterApp({ store: new MemoryIdempotencyStore() })
    await app.fetch(post("k1"))
    expect((await app.fetch(post("k1"))).headers.get("idempotent-replayed")).toBe("true")
    expect(calls()).toBe(1)
  })

  test("a raw credential never appears in a store key (only its digest)", async () => {
    const store = new MemoryIdempotencyStore()
    const seen: string[] = []
    const spy: MemoryIdempotencyStore = Object.assign(
      Object.create(store) as MemoryIdempotencyStore,
      {
        begin: (key: string, ttl: number) => {
          seen.push(key)
          return store.begin(key, ttl)
        },
      },
    )
    const { app } = counterApp({ store: spy })
    await app.fetch(
      new Request("http://x/pay", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "k1", authorization: "Bearer super-secret-token" },
      }),
    )
    expect(seen).toHaveLength(1)
    expect(seen[0]).not.toContain("super-secret-token")
    expect(seen[0]).toContain("k1")
  })

  // Evicting a live entry to make room would hand out the duplicate execution this middleware exists
  // to prevent, and do it silently. A 503 the client retries is the honest answer.
  test("a full store answers 503, never a silent duplicate execution", async () => {
    const store = new MemoryIdempotencyStore({ maxEntries: 1 })
    const { app, calls } = counterApp({ store })
    expect(await (await app.fetch(post("k1"))).json()).toEqual({ charge: 1 })

    const overflow = await app.fetch(post("k2"))
    expect(overflow.status).toBe(503)
    expect(await overflow.json()).toEqual({ ok: false, error: "idempotency_unavailable" })
    expect(overflow.headers.get("retry-after")).toBe("1")
    expect(calls()).toBe(1) // the handler never ran for k2

    // The retained entry is still the one it was, so k1 replays rather than re-charging.
    expect((await app.fetch(post("k1"))).headers.get("idempotent-replayed")).toBe("true")
    expect(calls()).toBe(1)
  })

  test("a 5xx is not cached - the lock releases so a retry re-runs the handler", async () => {
    let calls = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore() }))
      .post("/flaky", () => {
        calls += 1
        return new Response("upstream down", { status: 503 })
      })
    const flaky = (): Request =>
      new Request("http://x/flaky", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "r" },
      })

    expect((await app.fetch(flaky())).status).toBe(503)
    expect((await app.fetch(flaky())).status).toBe(503)
    expect(calls).toBe(2) // transient 5xx must be retryable, not replayed
  })

  test("a refusal that says the call never ran is not replayed", async () => {
    for (const status of [401, 403, 408, 409, 425, 429]) {
      let calls = 0
      const app = server()
        .use(idempotency({ store: new MemoryIdempotencyStore() }))
        .post("/pay", () => {
          calls += 1
          return calls === 1 ? new Response("not now", { status }) : { paid: true }
        })
      const pay = (): Request =>
        new Request("http://x/pay", {
          method: "POST",
          body: "{}",
          headers: { "idempotency-key": "r" },
        })

      expect((await app.fetch(pay())).status).toBe(status)
      const retry = await app.fetch(pay())
      expect({ status, retried: retry.status, calls }).toEqual({ status, retried: 200, calls: 2 })
    }
  })

  test("Set-Cookie is not cached or replayed (avoids leaking a session to a second caller)", async () => {
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore() }))
      .post("/login", () => {
        return new Response("ok", {
          status: 200,
          headers: { "set-cookie": "sid=secret-session; Path=/; HttpOnly" },
        })
      })
    const login = (): Request =>
      new Request("http://x/login", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "s" },
      })

    const first = await app.fetch(login())
    expect(first.headers.get("set-cookie")).toContain("sid=secret-session") // first caller gets the cookie

    const replayed = await app.fetch(login())
    expect(replayed.headers.get("idempotent-replayed")).toBe("true")
    expect(replayed.headers.get("set-cookie")).toBeNull() // replay must NOT carry the cookie
    expect(await replayed.text()).toBe("ok")
  })

  test("an over-maxBytes response retains a terminal replay", async () => {
    let calls = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore(), maxBytes: 8 }))
      .post("/big", () => {
        calls += 1
        return new Response("x".repeat(64), { status: 200 })
      })
    const big = (): Request =>
      new Request("http://x/big", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "z" },
      })

    expect((await app.fetch(big())).status).toBe(200)
    expect((await app.fetch(big())).status).toBe(507)
    expect(calls).toBe(1)
  })

  test("an over-maxBytes streamed response is returned intact with a terminal replay", async () => {
    const enc = new TextEncoder()
    let calls = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore(), maxBytes: 4 }))
      .post("/stream", () => {
        calls += 1
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(enc.encode("12345"))
            },
            pull(controller) {
              controller.enqueue(enc.encode("67890"))
              controller.close()
            },
          }),
        )
      })
    const stream = (): Request =>
      new Request("http://x/stream", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "stream" },
      })

    expect(await (await app.fetch(stream())).text()).toBe("1234567890")
    expect((await app.fetch(stream())).status).toBe(507)
    expect(calls).toBe(1)
  })

  test("cancelling an over-maxBytes body cancels the upstream and keeps its terminal record", async () => {
    const enc = new TextEncoder()
    let cancelled: unknown
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore(), maxBytes: 4 }))
      .post("/stream", () => {
        const source = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode("12345"))
          },
          pull(controller) {
            controller.enqueue(enc.encode("67890"))
          },
          cancel(reason) {
            cancelled = reason
          },
        })
        return new Response(source)
      })
    const res = await app.fetch(
      new Request("http://x/stream", {
        method: "POST",
        body: "{}",
        headers: { "idempotency-key": "cancel" },
      }),
    )
    // The client walks away after the first buffered chunk. The replay wrapper holds a reader on the
    // upstream, so a cancel that stopped at the wrapper would leave the handler's stream locked open.
    const reader = res.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("12345")
    await reader.cancel("client gone")
    expect(cancelled).toBe("client gone")
  })

  test("validates construction", () => {
    expect(() => idempotency({ store: new MemoryIdempotencyStore(), maxBytes: -1 })).toThrow(
      /maxBytes/,
    )
    expect(() => idempotency({ store: new MemoryIdempotencyStore(), ttlMs: Number.NaN })).toThrow(
      /ttlMs/,
    )
    expect(() =>
      idempotency({ store: new MemoryIdempotencyStore(), lockTtlMs: Number.POSITIVE_INFINITY }),
    ).toThrow(/lockTtlMs/)
  })
})

describe("idempotency and request rejections", () => {
  test("rejected requests with fresh keys never fill the store", async () => {
    const store = new MemoryIdempotencyStore({ maxEntries: 2 })
    let charges = 0
    const app = server()
      .use(idempotency({ store }))
      .post("/charge", () => ({ charged: ++charges }))
    const post = (path: string, key: string) =>
      app.fetch(
        new Request(`http://x${path}`, {
          method: "POST",
          headers: { "idempotency-key": key, "content-length": "0" },
        }),
      )
    for (let i = 0; i < 5; i++) expect((await post("/nope", `atk-${i}`)).status).toBe(404)
    const first = await post("/charge", "user-1")
    expect(first.status).toBe(200)
    const retry = await post("/charge", "user-1")
    expect(retry.headers.get("idempotent-replayed")).toBe("true")
    expect(charges).toBe(1)
  })
})

describe("idempotency with a credential outside principalHeaders", () => {
  const KEY = "k".repeat(40)
  const apps = (principalHeaders?: readonly string[]) => {
    const store = new MemoryIdempotencyStore()
    const options = principalHeaders === undefined ? { store } : { store, principalHeaders }
    const runs = { guard: 0, stage: 0 }
    return {
      runs,
      guard: server()
        .use(apiKey({ keys: [KEY], header: "x-service-key" }))
        .use(idempotency(options))
        .post("/transfers", () => ({ transfer: ++runs.guard })),
      stage: server()
        .use(idempotency({ ...options, store: new MemoryIdempotencyStore() }))
        .authenticate({
          id: "service",
          run: (input) =>
            input.headers.get("x-service-key") === KEY ? authenticated("svc") : rejected(),
        })
        .post("/transfers", () => ({ transfer: ++runs.stage })),
    }
  }
  const post = (
    app: { fetch(req: Request): Response | Promise<Response> },
    headers: Record<string, string>,
  ) =>
    Promise.resolve(
      app.fetch(
        new Request("http://x/transfers", {
          method: "POST",
          headers: { "idempotency-key": "order-1", ...headers },
        }),
      ),
    ).then(
      async (res) => `${res.status} ${res.headers.get("idempotent-replayed")} ${await res.text()}`,
    )

  test("an anonymous caller with the owner's key is never replayed the owner's response", async () => {
    const { guard, stage } = apps()
    for (const app of [guard, stage]) {
      expect(await post(app, { "x-service-key": KEY })).toBe('200 null {"transfer":1}')
      expect(await post(app, {})).toStartWith("401 null")
    }
  })

  test("the credential header in principalHeaders scopes the key, so the owner's retry replays", async () => {
    const { guard, stage, runs } = apps(["x-service-key"])
    for (const app of [guard, stage]) {
      expect(await post(app, { "x-service-key": KEY })).toBe('200 null {"transfer":1}')
      expect(await post(app, { "x-service-key": KEY })).toBe('200 true {"transfer":1}')
      expect(await post(app, {})).toStartWith("401 null")
    }
    expect(runs).toEqual({ guard: 1, stage: 1 })
  })
})

describe("idempotency replays only what current authentication admits", () => {
  const send = (app: { fetch(req: Request): Response | Promise<Response> }, key: string) =>
    Promise.resolve(
      app.fetch(
        new Request("http://x/protected", {
          method: "POST",
          headers: { authorization: "Bearer token-1", "idempotency-key": key },
        }),
      ),
    ).then(
      async (res) => `${res.status} ${res.headers.get("idempotent-replayed")} ${await res.text()}`,
    )

  test("a revoked credential's retry gets the auth answer; restored, it replays", async () => {
    let allowed = true
    let runs = 0
    const app = server()
      .use(idempotency({ store: new MemoryIdempotencyStore() }))
      .authenticate({
        id: "bearer",
        run: () => (allowed ? authenticated("u1") : rejected("forbidden")),
      })
      .post("/protected", () => ({ run: ++runs }))

    expect(await send(app, "k1")).toBe('200 null {"run":1}')
    allowed = false
    expect(await send(app, "k1")).toStartWith("403 null")
    allowed = true
    expect(await send(app, "k1")).toBe('200 true {"run":1}')
    expect(runs).toBe(1)
  })

  test("a route declared before the middleware is rejected at configuration time", () => {
    expect(() =>
      server()
        .post("/protected", () => ({ private: true }))
        .use(idempotency({ store: new MemoryIdempotencyStore() })),
    ).toThrow(/before.*route/)
  })
})

describe("MemoryIdempotencyStore", () => {
  const ORIGINAL = process.env.NODE_ENV
  afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = ORIGINAL
  })

  test("new → in_flight → replay → released lifecycle", async () => {
    const store = new MemoryIdempotencyStore()
    const record = { status: 200, headers: [["content-type", "text/plain"]] as const, body: "" }

    const first = await store.begin("k", 60_000)
    expect(first.state).toBe("new")
    expect(await store.begin("k", 60_000)).toEqual({ state: "in_flight" }) // lock held
    if (first.state !== "new") throw new Error("expected a reservation")
    expect(await store.complete("k", first.reservation, record, 60_000)).toBe(true)
    expect(await store.begin("k", 60_000)).toEqual({ state: "replay", record })

    const second = await store.begin("k2", 60_000)
    if (second.state !== "new") throw new Error("expected a reservation")
    expect(await store.release("k2", second.reservation)).toBe(true)
    expect((await store.begin("k2", 60_000)).state).toBe("new") // released ⇒ free again
  })

  test("a late completion cannot overwrite a newer reservation", async () => {
    const store = new MemoryIdempotencyStore()
    const first = await store.begin("race", 10)
    if (first.state !== "new") throw new Error("expected a reservation")
    await Bun.sleep(30)
    const second = await store.begin("race", 60_000)
    if (second.state !== "new") throw new Error("expected a replacement reservation")
    const oldRecord = { status: 200, headers: [], body: "b2xk" }
    const newRecord = { status: 200, headers: [], body: "bmV3" }
    expect(await store.complete("race", first.reservation, oldRecord, 60_000)).toBe(false)
    expect(await store.complete("race", second.reservation, newRecord, 60_000)).toBe(true)
    expect(await store.begin("race", 60_000)).toEqual({ state: "replay", record: newRecord })
  })

  test("rejects non-finite TTLs instead of creating immediately-expired entries", async () => {
    const store = new MemoryIdempotencyStore()
    expect(() => store.begin("bad", Number.NaN)).toThrow(/lockTtlMs/)
    expect(() =>
      store.complete("bad", "reservation", { status: 200, headers: [], body: "" }, Number.NaN),
    ).toThrow(/ttlMs/)
  })

  test("an expired lock frees the key (a crashed handler can't wedge it forever)", async () => {
    const store = new MemoryIdempotencyStore()
    expect((await store.begin("k", 20)).state).toBe("new")
    expect(await store.begin("k", 20)).toEqual({ state: "in_flight" })
    await Bun.sleep(40)
    expect((await store.begin("k", 20)).state).toBe("new") // lock expired
  })

  test("refuses to construct in production unless explicitly allowed", () => {
    process.env.NODE_ENV = "production"
    expect(() => new MemoryIdempotencyStore()).toThrow(/per-instance/)
    expect(() => new MemoryIdempotencyStore({ allowInProduction: true })).not.toThrow()
  })
})
