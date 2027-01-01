import { describe, expect, test } from "bun:test"
import { methodOverride } from "../../middleware/src/method-override.ts"
import { server, staticResponse } from "../src/index.ts"
import { nodeDirect } from "../src/node-direct.ts"
import { NODE_NATIVE_MOUNT, RESOLVE_NODE_MOUNT } from "../src/server/install.ts"
import { defineIdentityPlugin } from "../src/server/server.ts"

const HEADERS = ["x-http-method-override", "x-method-override", "x-http-method"]
const override = (method: string, name = "x-http-method-override"): RequestInit => ({
  method,
  headers: { [name]: "DELETE" },
})

describe("rejectMethodOverride (default true)", () => {
  test("refuses each override header on fetch(), listen(), and resolveNode()", async () => {
    const app = server()
      .use(nodeDirect())
      .post("/items", () => ({ ok: true }))
    const refused = { ok: false, error: "method_override_not_allowed" }

    for (const header of HEADERS) {
      const res = await app.fetch(new Request("http://t/items", override("POST", header)))
      expect(res.status, header).toBe(400)
      expect(await res.json(), header).toEqual(refused)

      const outcome = await app.resolveNode(new Request("http://t/items", override("POST", header)))
      expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(400)
    }

    const running = app.listen(0, { hostname: "127.0.0.1" })
    try {
      const res = await fetch(`http://127.0.0.1:${running.port}/items`, override("POST"))
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual(refused)
    } finally {
      await app.stop({ drainMs: 0 })
    }
  })

  test("reads no override header when the source reports that none was sent", async () => {
    const app = server()
      .use(nodeDirect())
      .post("/items", () => ({ ok: true }))
    // The header is left on so that the status shows whether it was read.
    for (const [lacksMethodOverride, status] of [
      [true, 200],
      [false, 400],
      [undefined, 400],
    ] as const) {
      const source = Object.assign(new Request("http://t/items", override("POST")), {
        lacksMethodOverride,
      })
      const outcome = await app.resolveNode(source)
      expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(status)
    }
  })

  test("lets an empty override header through", async () => {
    const app = server()
      .use(nodeDirect())
      .post("/items", () => ({ ok: true }))
    const init: RequestInit = { method: "POST", headers: { "x-method-override": "" } }
    const running = app.listen(0, { hostname: "127.0.0.1" })
    try {
      expect((await app.fetch(new Request("http://t/items", init))).status).toBe(200)
      expect((await fetch(`http://127.0.0.1:${running.port}/items`, init)).status).toBe(200)
      const outcome = await app.resolveNode(new Request("http://t/items", init))
      expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(200)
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

    const running = app.listen(0, { hostname: "127.0.0.1" })
    try {
      for (const method of ["GET", "HEAD"]) {
        for (const path of ["/items/1", "/pairs/1/2"]) {
          const init = override(method)
          expect((await app.fetch(new Request(`http://t${path}`, init))).status).toBe(200)
          const res = await fetch(`http://127.0.0.1:${running.port}${path}`, init)
          expect(res.status, `${method} ${path} listen`).toBe(200)
        }
      }
      const outcome = await app.resolveNode(new Request("http://t/items/1", override("GET")))
      expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(200)
    } finally {
      await app.stop({ drainMs: 0 })
    }
  })

  test("answers a fixed POST reply that carries one, the same way on every lane", async () => {
    const app = server().use(nodeDirect()).post("/empty", staticResponse())
    const running = app.listen(0, { hostname: "127.0.0.1" })
    try {
      const url = `http://127.0.0.1:${running.port}/empty`
      expect((await fetch(url, override("POST"))).status).toBe(200)
      expect((await app.fetch(new Request("http://t/empty", override("POST")))).status).toBe(200)
      const outcome = await app.resolveNode(new Request("http://t/empty", override("POST")))
      expect(outcome.kind === "response" ? outcome.response.status : outcome.status).toBe(200)
    } finally {
      await app.stop({ drainMs: 0 })
    }
  })

  test("finds a fixed reply registered under a non-ASCII path", async () => {
    const app = server().post("/caf\u00e9", staticResponse())
    const running = app.listen(0, { hostname: "127.0.0.1" })
    try {
      const url = `http://127.0.0.1:${running.port}/caf%C3%A9`
      expect((await fetch(url, override("POST"))).status).toBe(200)
      const direct = new Request("http://t/caf%C3%A9", override("POST"))
      expect((await app.fetch(direct)).status).toBe(200)
    } finally {
      await app.stop({ drainMs: 0 })
    }
  })

  test("refuses it on a fixed reply that a hook or a mount can touch", async () => {
    const hooked = server()
      .onRequest(() => {})
      .post("/empty", staticResponse())
    const derived = server()
      .derive(() => ({ a: 1 }))
      .post("/empty", staticResponse())
    const mounted = server()
      .post("/empty", staticResponse())
      .mount({ path: "/empty", app: { fetch: () => new Response("mount") } })
    const observed = server()
      .onResponse((res) => res)
      .post("/empty", staticResponse())
    const finalized = server()
      .post("/empty", staticResponse())
      .onResponseFinalized(() => {})
    for (const app of [hooked, derived, mounted, observed, finalized]) {
      const running = app.listen(0, { hostname: "127.0.0.1" })
      try {
        const url = `http://127.0.0.1:${running.port}/empty`
        expect((await fetch(url, override("POST"))).status).toBe(400)
        expect((await app.fetch(new Request("http://t/empty", override("POST")))).status).toBe(400)
      } finally {
        await app.stop({ drainMs: 0 })
      }
    }
  })

  test("keeps a proxy's Node native lane for every request but a refused one", () => {
    const handler = Object.assign(() => new Response(), { [NODE_NATIVE_MOUNT]: () => {} })
    const app = server({ requestTimeoutMs: 0 }).mountFetch("/up", handler)
    const select = (method: string, headers: Record<string, string>): unknown =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the lane reads only these three members of the source.
      app[RESOLVE_NODE_MOUNT]({
        method,
        url: "http://t/up/x",
        header: (name: string) => headers[name] ?? null,
      } as never)
    const sent = { "x-method-override": "DELETE" }

    expect(select("POST", {})).toBeDefined()
    expect(select("GET", sent)).toBeDefined()
    expect(select("POST", sent)).toBeUndefined()
  })

  test("knows methodOverride() by its name, as every @nifrajs/middleware release registers it", async () => {
    const released = defineIdentityPlugin("methodOverride", (app) => app.onRequest(() => {}))
    const app = server()
      .use(released)
      .post("/items", () => ({ ok: true }))
    expect((await app.fetch(new Request("http://t/items", override("POST")))).status).toBe(200)
  })

  test("follows methodOverride() through a merge only where its hook is app-wide", async () => {
    const post = () => new Request("http://t/items", override("POST"))
    const parent = () => server().delete("/items", () => ({ deleted: true }))

    const bundle = server().use(methodOverride())
    for (const source of [bundle, server().merge(bundle)]) {
      const res = await parent().merge(source).fetch(post())
      expect(await res.json()).toEqual({ deleted: true })
    }

    // With routes of its own, the merged hook sees only those, so the parent keeps refusing.
    const routed = server()
      .use(methodOverride())
      .get("/other", () => "ok")
    expect((await parent().merge(routed).fetch(post())).status).toBe(400)
    // An opt-out by option is the merged server's own setting.
    const optedOut = server({ rejectMethodOverride: false })
    expect((await parent().merge(optedOut).fetch(post())).status).toBe(400)
  })

  test("is off when methodOverride() is installed, in a group too, or when opted out", async () => {
    const overridden = server()
      .use(methodOverride())
      .delete("/items", () => ({ deleted: true }))
      .group("/g", (g) => g.post("/items", () => ({ ok: true })))
    const res = await overridden.fetch(new Request("http://t/items", override("POST")))
    expect(await res.json()).toEqual({ deleted: true })

    const optedOut = server({ rejectMethodOverride: false }).post("/items", () => ({ ok: true }))
    expect((await optedOut.fetch(new Request("http://t/items", override("POST")))).status).toBe(200)
  })
})
