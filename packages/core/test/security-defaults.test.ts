import { describe, expect, test } from "bun:test"
import { methodOverride } from "../../middleware/src/method-override.ts"
import { server, staticResponse } from "../src/index.ts"
import { nodeDirect } from "../src/node-direct.ts"
import { websocket } from "../src/ws.ts"

const deepJson = (depth: number): string => `${"[".repeat(depth)}0${"]".repeat(depth)}`
const anySchema = {
  "~standard": {
    version: 1 as const,
    vendor: "test",
    validate: (value: unknown) => ({ value }),
  },
}
const silentLogger = { debug() {}, info() {}, warn() {}, error() {} }

describe("security defaults", () => {
  describe("maxJsonDepth (default 64)", () => {
    test("rejects >64 nested JSON on schema-validated body, allows <=64, respects custom cap and 0", async () => {
      const app = server().post("/echo", { body: anySchema }, (c) => ({ ok: true, got: c.body }))
      const ok = await app.fetch(
        new Request("http://t/echo", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: deepJson(64),
        }),
      )
      expect(ok.status).toBe(200)

      const rejected = await app.fetch(
        new Request("http://t/echo", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: deepJson(65),
        }),
      )
      expect(rejected.status).toBe(400)

      const strict = server({ maxJsonDepth: 4 }).post("/echo", { body: anySchema }, () => ({
        ok: true,
      }))
      const tooDeep = await strict.fetch(
        new Request("http://t/echo", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: deepJson(5),
        }),
      )
      expect(tooDeep.status).toBe(400)

      const unlimited = server({ maxJsonDepth: 0 }).post("/echo", { body: anySchema }, () => ({
        ok: true,
      }))
      const allowed = await unlimited.fetch(
        new Request("http://t/echo", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: deepJson(100),
        }),
      )
      expect(allowed.status).toBe(200)
    })

    test("enforces maxJsonDepth on c.boundedJson() and c.req.json()", async () => {
      const app = server()
        .post("/bounded", async (c) => {
          await c.boundedJson()
          return { ok: true }
        })
        .post("/raw", async (c) => {
          await c.req.json()
          return { ok: true }
        })

      for (const path of ["/bounded", "/raw"]) {
        const res = await app.fetch(
          new Request(`http://t${path}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: deepJson(65),
          }),
        )
        expect(res.status).toBe(400)
      }
    })

    test("enforces maxJsonDepth on WebSocket messageSchema", async () => {
      const received: unknown[] = []
      const errors: unknown[] = []
      const app = server({ maxJsonDepth: 4 })
        .use(websocket())
        .ws("/ws", {
          messageSchema: anySchema,
          message(_ws, msg) {
            received.push(msg)
          },
          onInvalidMessage(_ws, issues) {
            errors.push(issues)
          },
        })
      const running = app.listen(0)
      try {
        const ws = new WebSocket(`ws://127.0.0.1:${running.port}/ws`)
        await new Promise<void>((resolve, reject) => {
          ws.onopen = () => resolve()
          ws.onerror = () => reject(new Error("ws failed"))
        })
        ws.send(deepJson(5))
        ws.send(deepJson(4))
        await Bun.sleep(50)
        ws.close()
        expect(errors.length).toBe(1)
        expect(received.length).toBe(1)
      } finally {
        await app.stop({ drainMs: 0 })
      }
    })
  })

  describe("securityHeaders (default true)", () => {
    test("sets nosniff, DENY, no-referrer on 200, 404, 500, c.text, staticResponse, group, and resolveNode", async () => {
      const app = server({ logger: silentLogger })
        .use(nodeDirect())
        .get("/json", () => ({ ok: true }))
        .get("/text", (c) => c.text("hi"))
        .get("/static", staticResponse())
        .get("/boom", () => {
          throw new Error("boom")
        })
        .group("/g", (g) => g.get("/hi", () => ({ grouped: true })))

      for (const path of ["/json", "/text", "/static", "/missing", "/boom", "/g/hi"]) {
        const res = await app.fetch(new Request(`http://t${path}`))
        expect(res.headers.get("x-content-type-options"), path).toBe("nosniff")
        expect(res.headers.get("x-frame-options"), path).toBe("DENY")
        expect(res.headers.get("referrer-policy"), path).toBe("no-referrer")
      }

      const nodeOutcome = await app.resolveNode(new Request("http://t/json"))
      expect(nodeOutcome.kind).toBe("json")
      if (nodeOutcome.kind === "json") {
        expect(nodeOutcome.headers?.["x-content-type-options"]).toBe("nosniff")
        expect(nodeOutcome.headers?.["x-frame-options"]).toBe("DENY")
        expect(nodeOutcome.headers?.["referrer-policy"]).toBe("no-referrer")
      }
    })

    test("allows per-handler and .responseHeaders() overrides, and securityHeaders: false disables", async () => {
      const overridden = server()
        .responseHeaders({ "x-frame-options": "SAMEORIGIN" })
        .get("/a", () => ({ ok: true }))
        .get("/b", (c) => {
          c.set.headers["x-frame-options"] = "ALLOWALL"
          return { ok: true }
        })
      const resA = await overridden.fetch(new Request("http://t/a"))
      expect(resA.headers.get("x-frame-options")).toBe("SAMEORIGIN")
      expect(resA.headers.get("x-content-type-options")).toBe("nosniff")

      const resB = await overridden.fetch(new Request("http://t/b"))
      expect(resB.headers.get("x-frame-options")).toBe("ALLOWALL")

      const disabled = server({ securityHeaders: false }).get("/a", () => ({ ok: true }))
      const resDisabled = await disabled.fetch(new Request("http://t/a"))
      expect(resDisabled.headers.get("x-content-type-options")).toBeNull()
      expect(resDisabled.headers.get("x-frame-options")).toBeNull()
      expect(resDisabled.headers.get("referrer-policy")).toBeNull()
    })
  })

  describe("requestTimeoutMs (default 30_000)", () => {
    test("bounds c.budget.remaining() by default, aborts slow async handlers, and 0 disables", async () => {
      let remaining = Number.POSITIVE_INFINITY
      const app = server().get("/sync", (c) => {
        remaining = c.budget.remaining()
        return { ok: true }
      })
      const res = await app.fetch(new Request("http://t/sync"))
      expect(res.status).toBe(200)
      expect(remaining).toBeGreaterThan(0)
      expect(remaining).toBeLessThanOrEqual(30_000)

      let aborted = false
      const short = server({ requestTimeoutMs: 25 }).get("/slow", async (c) => {
        c.signal.addEventListener("abort", () => {
          aborted = true
        })
        await Bun.sleep(200)
        return { ok: true }
      })
      const timedOut = await short.fetch(new Request("http://t/slow"))
      expect(timedOut.status).toBe(503)
      expect(await timedOut.json()).toEqual({ ok: false, error: "request_timeout" })
      expect(aborted).toBe(true)

      let unbounded = false
      const off = server({ requestTimeoutMs: 0 }).get("/u", (c) => {
        unbounded = c.budget.remaining() === Number.POSITIVE_INFINITY
        return { ok: true }
      })
      await off.fetch(new Request("http://t/u"))
      expect(unbounded).toBe(true)
    })

    test("serves sync fused routes over Bun listen() with default requestTimeoutMs", async () => {
      const app = server().get("/ping/:id", (c) => ({ id: c.params.id }))
      const running = app.listen(0)
      try {
        const res = await fetch(`http://127.0.0.1:${running.port}/ping/42`)
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ id: "42" })
        expect(res.headers.get("x-content-type-options")).toBe("nosniff")
      } finally {
        await app.stop({ drainMs: 0 })
      }
    })
  })

  describe("rejectMethodOverride (default true)", () => {
    test("rejects method-override headers with 400 on fetch(), listen(), and resolveNode()", async () => {
      const app = server()
        .use(nodeDirect())
        .post("/items", () => ({ ok: true }))
        .delete("/items", () => ({ deleted: true }))

      for (const header of ["x-http-method-override", "x-method-override", "x-http-method"]) {
        const res = await app.fetch(
          new Request("http://t/items", {
            method: "POST",
            headers: { [header]: "DELETE" },
          }),
        )
        expect(res.status, header).toBe(400)
        expect(await res.json(), header).toEqual({
          ok: false,
          error: "method_override_not_allowed",
        })
        expect(res.headers.get("x-content-type-options"), header).toBe("nosniff")

        const nodeOutcome = await app.resolveNode(
          new Request("http://t/items", {
            method: "POST",
            headers: { [header]: "DELETE" },
          }),
        )
        expect(
          nodeOutcome.kind === "response" ? nodeOutcome.response.status : nodeOutcome.status,
        ).toBe(400)
      }

      const running = app.listen(0)
      try {
        const res = await fetch(`http://127.0.0.1:${running.port}/items`, {
          method: "POST",
          headers: { "x-http-method-override": "DELETE" },
        })
        expect(res.status).toBe(400)
        expect(await res.json()).toEqual({ ok: false, error: "method_override_not_allowed" })
      } finally {
        await app.stop({ drainMs: 0 })
      }
    })

    test("serves GET and HEAD that carry an override header", async () => {
      // Both Bun native lanes: the direct one (at most one param) and the general one.
      const app = server()
        .use(nodeDirect())
        .get("/items/:id", (c) => ({ id: c.params.id }))
        .get("/pairs/:a/:b", (c) => ({ a: c.params.a }))
      const init = { headers: { "x-http-method-override": "DELETE" } }

      const running = app.listen(0)
      try {
        for (const method of ["GET", "HEAD"]) {
          for (const path of ["/items/1", "/pairs/1/2"]) {
            const request = new Request(`http://t${path}`, { ...init, method })
            expect((await app.fetch(request)).status, `${method} ${path}`).toBe(200)
            const res = await fetch(`http://127.0.0.1:${running.port}${path}`, { ...init, method })
            expect(res.status, `${method} ${path} listen`).toBe(200)
          }
        }
        const outcome = await app.resolveNode(new Request("http://t/items/1", init))
        expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(200)
      } finally {
        await app.stop({ drainMs: 0 })
      }
    })

    test("auto-disables when .use(methodOverride()) is installed,and respects rejectMethodOverride: false", async () => {
      const withMw = server()
        .use(methodOverride())
        .delete("/items", () => ({ deleted: true }))
      const resMw = await withMw.fetch(
        new Request("http://t/items", {
          method: "POST",
          headers: { "x-http-method-override": "DELETE" },
        }),
      )
      expect(resMw.status).toBe(200)
      expect(await resMw.json()).toEqual({ deleted: true })

      const optedOut = server({ rejectMethodOverride: false }).post("/items", () => ({ ok: true }))
      const resOptOut = await optedOut.fetch(
        new Request("http://t/items", {
          method: "POST",
          headers: { "x-http-method-override": "DELETE" },
        }),
      )
      expect(resOptOut.status).toBe(200)
    })
  })
})
