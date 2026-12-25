import { describe, expect, setSystemTime, spyOn, test } from "bun:test"
import { NIFRA_DEADLINE_HEADER } from "../src/budget.ts"
import { server } from "../src/index.ts"
import { nodeDirect } from "../src/node-direct.ts"
import { nodeOutcomeToResponse } from "../src/server/node-outcome.ts"

const deadlineRequest = (deadline: string): Request =>
  new Request("http://test/budget", { headers: { [NIFRA_DEADLINE_HEADER]: deadline } })

describe("request deadline admission", () => {
  test.each(["web", "node"])("a pending request hook times out on the %s lane", async (lane) => {
    const pending = Promise.withResolvers<undefined>()
    const app = server({ requestTimeoutMs: 10 })
      .use(nodeDirect())
      .use({
        onRequest: () => pending.promise,
        onNodeRequest: () => pending.promise,
      })
      .get("/budget", () => "route ran")
    const request = new Request("http://test/budget")
    const response =
      lane === "web"
        ? await app.fetch(request)
        : nodeOutcomeToResponse(await app.resolveNode(request))
    pending.resolve(undefined)
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: "request_timeout" })
  })

  test("a Web hook observes timeout cancellation after a request rewrite", async () => {
    const request = new Request("http://test/budget")
    let notified = false
    const app = server({ requestTimeoutMs: 10 })
      .onRequest(() => new Request("http://test/rewritten"))
      .onRequest(
        (req) =>
          new Promise<never>((_resolve, reject) => {
            req.signal.addEventListener("abort", () => {
              notified = true
              reject(req.signal.reason)
            })
          }),
      )
      .get("/rewritten", () => "route ran")
    expect((await app.fetch(request)).status).toBe(503)
    expect(notified).toBe(true)
    // The request itself carries the deadline, so its sender sees the expiry too.
    expect(request.signal.aborted).toBe(true)
  })

  test("a request hook keeps caller cancellation and the request body", async () => {
    const controller = new AbortController()
    const app = server({ requestTimeoutMs: 1000 })
      .onRequest((req) => {
        expect(req.signal.aborted).toBe(false)
        controller.abort()
        expect(req.signal.aborted).toBe(true)
      })
      .post("/budget", async (c) => ({ body: await c.req.text() }))
    const req = new Request("http://test/budget", {
      method: "POST",
      body: "sample",
      signal: controller.signal,
    })
    expect(await (await app.fetch(req)).json()).toEqual({ body: "sample" })
  })

  test.each(["web", "node"])(
    "a late synchronous response times out on the %s lane",
    async (lane) => {
      const start = new Date("2026-01-01T00:00:00Z").getTime()
      setSystemTime(new Date(start))
      try {
        const late = () => {
          setSystemTime(new Date(start + 200))
          return new Response("late")
        }
        const app = server({ requestTimeoutMs: 100 })
          .use(nodeDirect())
          .use({ onRequest: late, onNodeRequest: late })
          .get("/budget", () => "route ran")
        const request = new Request("http://test/budget")
        const response =
          lane === "web"
            ? await app.fetch(request)
            : nodeOutcomeToResponse(await app.resolveNode(request))
        expect(response.status).toBe(503)
      } finally {
        setSystemTime()
      }
    },
  )

  test.each([false, true])(
    "hook time counts against the route budget with inbound deadlines %s",
    async (acceptInboundDeadlines) => {
      const start = new Date("2026-01-01T00:00:00Z").getTime()
      const clock = spyOn(Date, "now").mockReturnValue(start)
      try {
        const app = server({ requestTimeoutMs: 1000, acceptInboundDeadlines })
          .onRequest(async () => {
            await Promise.resolve()
            let reading = start + 500
            clock.mockImplementation(() => reading++)
          })
          .get("/budget", (c) => ({ deadline: c.budget.deadline }))
        const response = await app.fetch(new Request("http://test/budget"))
        expect(await response.json()).toEqual({ deadline: start + 1000 })
      } finally {
        clock.mockRestore()
      }
    },
  )

  test("c.budget shares c.signal and exposes the local absolute deadline", async () => {
    let sameSignal = false
    let remaining = 0
    let deadline = 0
    const before = Date.now()
    // A minute, not a few hundred ms: a loaded host can stall that long before the handler runs.
    const app = server({ requestTimeoutMs: 60_000 }).get("/budget", (c) => {
      sameSignal = c.budget.signal === c.signal
      remaining = c.budget.remaining()
      deadline = c.budget.deadline
      return { ok: true }
    })
    expect((await app.fetch(new Request("http://test/budget"))).status).toBe(200)
    expect(sameSignal).toBe(true)
    expect(remaining).toBeGreaterThan(0)
    expect(remaining).toBeLessThanOrEqual(60_000)
    expect(deadline).toBeGreaterThanOrEqual(before + 59_950)
    expect(deadline).toBeLessThanOrEqual(Date.now() + 60_000)
  })

  test("no configured or inbound deadline preserves the unbounded path", async () => {
    let remaining = 0
    const app = server({ requestTimeoutMs: 0 }).get("/budget", (c) => {
      remaining = c.budget.remaining()
      return "ok"
    })
    expect((await app.fetch(new Request("http://test/budget"))).status).toBe(200)
    expect(remaining).toBe(Number.POSITIVE_INFINITY)
  })

  test("ignores an inbound deadline unless the trust boundary explicitly opts in", async () => {
    let calls = 0
    let remaining = 0
    const app = server({ requestTimeoutMs: 0 }).get("/budget", (c) => {
      calls++
      remaining = c.budget.remaining()
      return "ok"
    })
    const response = await app.fetch(deadlineRequest("hostile-or-untrusted"))
    expect(response.status).toBe(200)
    expect(calls).toBe(1)
    expect(remaining).toBe(Number.POSITIVE_INFINITY)
  })

  test("malformed and already-expired wire deadlines fail before the handler", async () => {
    let calls = 0
    const app = server({ acceptInboundDeadlines: true }).get("/budget", () => {
      calls++
      return "unreachable"
    })
    const malformed = await app.fetch(deadlineRequest("tomorrow"))
    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toEqual({ ok: false, error: "malformed_deadline" })
    const expired = await app.fetch(deadlineRequest(String(Date.now() - 1)))
    expect(expired.status).toBe(408)
    expect(await expired.json()).toEqual({ ok: false, error: "deadline_exceeded" })
    expect(calls).toBe(0)
  })

  test("a hostile far-future deadline is clamped by the local inbound cap", async () => {
    let observed = Number.POSITIVE_INFINITY
    let signal: AbortSignal | undefined
    const app = server({ acceptInboundDeadlines: true, maxInboundDeadlineMs: 20 }).get(
      "/budget",
      async (c) => {
        observed = c.budget.remaining()
        signal = c.signal
        await new Promise((resolve) => setTimeout(resolve, 80))
        return "late"
      },
    )
    const response = await app.fetch(deadlineRequest(String(Date.now() + 3_600_000)))
    expect(observed).toBeLessThanOrEqual(20)
    expect(response.status).toBe(504)
    expect(await response.json()).toEqual({ ok: false, error: "deadline_exceeded" })
    expect(signal?.aborted).toBe(true)
  })

  test("requestTimeoutMs remains the tighter cap when a client asks for longer", async () => {
    let observed = Number.POSITIVE_INFINITY
    const app = server({
      requestTimeoutMs: 15,
      acceptInboundDeadlines: true,
      maxInboundDeadlineMs: 500,
    }).get("/budget", async (c) => {
      observed = c.budget.remaining()
      await new Promise((resolve) => setTimeout(resolve, 60))
      return "late"
    })
    const response = await app.fetch(deadlineRequest(String(Date.now() + 10_000)))
    expect(observed).toBeLessThanOrEqual(15)
    expect(response.status).toBe(504)
  })

  test("invalid local deadline policy is rejected at boot", () => {
    expect(() => server({ requestTimeoutMs: -1 })).toThrow(/requestTimeoutMs/)
    expect(() => server({ maxInboundDeadlineMs: 0 })).toThrow(/maxInboundDeadlineMs/)
  })
})

test("a local timeout leaves the request itself in place for hooks and the route", async () => {
  const seen: Request[] = []
  const app = server({ requestTimeoutMs: 5_000 })
    .onRequest((req) => {
      seen.push(req)
      return undefined
    })
    .post("/same", async (c) => {
      seen.push(c.req)
      return { body: await c.req.text() }
    })
  const request = new Request("http://x/same", { method: "POST", body: "hi" })
  const response = await app.fetch(request)
  expect(await response.json()).toEqual({ body: "hi" })
  expect(seen).toHaveLength(2)
  expect(seen.every((each) => each === request)).toBe(true)
})

test("a request served twice does not inherit the earlier deadline", async () => {
  let hang = true
  const app = server({ requestTimeoutMs: 20 })
    .onRequest((req) => {
      const { signal } = req
      if (!hang) return new Response(String(signal.aborted))
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason))
      })
    })
    .get("/again", () => "unreached")
  const request = new Request("http://x/again")
  expect((await app.fetch(request)).status).toBe(503)
  hang = false
  expect(await (await app.fetch(request)).text()).toBe("false")
})

test("a forwarded request keeps the outer app's deadline on its signal", async () => {
  const signals: AbortSignal[] = []
  const leaf = server({ requestTimeoutMs: 5_000 })
    .onRequest((req) => {
      const { signal } = req
      return new Promise<never>((_resolve, reject) => {
        signals.push(signal)
        signal.addEventListener("abort", () => reject(signal.reason))
      })
    })
    .get("/deep", () => "unreached")
  const middle = server({ requestTimeoutMs: 5_000 })
    .onRequest(() => undefined)
    .get("/deep", (c) => leaf.fetch(c.req))
  const outer = server({ requestTimeoutMs: 20 })
    .onRequest(() => undefined)
    .get("/deep", (c) => middle.fetch(c.req))
  expect((await outer.fetch(new Request("http://x/deep"))).status).toBe(503)
  expect(signals.map((signal) => signal.aborted)).toEqual([true])
})

test("a deadline that expired in one app does not carry into the next", async () => {
  const slow = server({ requestTimeoutMs: 20 })
    .onRequest(() => undefined)
    .get("/fallback", () => new Promise<never>(() => {}))
  const spare = server({ requestTimeoutMs: 5_000 })
    .onRequest((req) => new Response(String(req.signal.aborted)))
    .get("/fallback", () => "unreached")
  const parent = server({ requestTimeoutMs: 5_000 })
    .onRequest(() => undefined)
    .get("/fallback", async (c) => {
      await slow.fetch(c.req)
      return spare.fetch(c.req)
    })
  expect(await (await parent.fetch(new Request("http://x/fallback"))).text()).toBe("false")
})
