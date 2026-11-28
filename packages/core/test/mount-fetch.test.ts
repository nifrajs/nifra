import { describe, expect, test } from "bun:test"
import { t } from "../../schema/src/index.ts"
import { RouteConfigError, server } from "../src/index.ts"
import { RESOLVE_NODE_MOUNT } from "../src/server/install.ts"
import { responseContract } from "../src/server/response-contract-lane.ts"

describe("mountFetch", () => {
  test("an app without mounts declines the native lane without inspecting the request", () => {
    const app = server().get("/users/:id", (c) => ({ id: c.params.id }))
    let urlReads = 0
    const request = new Request("http://test/users/123")
    Object.defineProperty(request, "url", {
      get() {
        urlReads++
        return "http://test/users/123"
      },
    })

    expect(app[RESOLVE_NODE_MOUNT](request)).toBeUndefined()
    expect(urlReads).toBe(0)
  })

  test("composed mounts run before parent catch-all routes", async () => {
    const app = server()
      .mount({
        path: "/api",
        app: { fetch: () => Response.json({ source: "mount" }) },
      })
      .get("/*", () => ({ source: "page" }))

    const response = await app.fetch(new Request("http://test/api/health"))
    expect(await response.json()).toEqual({ source: "mount" })
  })

  test("priority and safe 404 fallthrough select the next same-prefix mount", async () => {
    let fallbackCalls = 0
    const app = server()
      .mount({
        path: "/api",
        priority: 10,
        fallbackOn: 404,
        app: { fetch: () => new Response(null, { status: 404 }) },
      })
      .mount({
        path: "/api",
        priority: 0,
        app: {
          fetch: () => {
            fallbackCalls += 1
            return Response.json({ source: "fallback" })
          },
        },
      })

    const response = await app.fetch(new Request("http://test/api/item"))
    expect(await response.json()).toEqual({ source: "fallback" })
    expect(fallbackCalls).toBe(1)
  })

  test("never retries a non-replayable body mount after a 404", async () => {
    let nextCalls = 0
    const app = server()
      .mount({
        path: "/webhook",
        fallbackOn: 404,
        app: { fetch: () => new Response(null, { status: 404 }) },
      })
      .mount({
        path: "/webhook",
        app: {
          fetch: () => {
            nextCalls += 1
            return Response.json({ source: "second" })
          },
        },
      })

    const response = await app.fetch(
      new Request("http://test/webhook", { method: "POST", body: "payload" }),
    )
    expect(response.status).toBe(404)
    expect(nextCalls).toBe(0)
  })

  test("matches a prefix and optionally strips it before invocation", async () => {
    const seen: string[] = []
    const app = server()
      .mountFetch("/legacy/*", (request) => {
        const path = new URL(request.url).pathname
        seen.push(path)
        return new Response(path)
      })
      .mountFetch("/stripped/*", (request) => new Response(new URL(request.url).pathname), {
        stripPrefix: true,
      })

    expect(await (await app.fetch(new Request("http://test/legacy/users"))).text()).toBe(
      "/legacy/users",
    )
    expect(await (await app.fetch(new Request("http://test/stripped/users"))).text()).toBe("/users")
    expect(await (await app.fetch(new Request("http://test/stripped"))).text()).toBe("/")
    expect(seen).toEqual(["/legacy/users"])
  })

  test("keeps a live trailer getter through a stripped mount and supports a decoration override", async () => {
    const child = server().post("/read", async (c) => {
      const body = await c.req.text()
      return { body, trailers: c.trailers }
    })
    const app = server()
      .mountFetch("/sub", (request) => child.fetch(request), { stripPrefix: true })
      .decorate("trailers", { "x-local": "decorated" })
      .get("/local", (c) => c.trailers)
    const request = new Request("http://test/sub/read", { method: "POST", body: "bytes" })
    Object.defineProperty(request, "trailers", { get: () => ({ "x-source": "node" }) })
    const mounted = await app.fetch(request)
    expect(await mounted.json()).toEqual({ body: "bytes", trailers: { "x-source": "node" } })
    const decorated = await app.fetch(new Request("http://test/local"))
    expect(await decorated.json()).toEqual({ "x-local": "decorated" })
  })

  test("typed routes win over a mount, and the longest mount prefix wins", async () => {
    const app = server()
      .mountFetch("/api/*", () => new Response("api"))
      .mountFetch("/api/v2/*", () => new Response("v2"))
      .get("/api/users", () => ({ source: "typed" }))

    expect(await (await app.fetch(new Request("http://test/api/users"))).json()).toEqual({
      source: "typed",
    })
    expect(await (await app.fetch(new Request("http://test/api/v2/things"))).text()).toBe("v2")
    expect(await (await app.fetch(new Request("http://test/api/other"))).text()).toBe("api")
  })

  test("forwards the platform object on edge-style invocation", async () => {
    const waitUntil = (): void => undefined
    const app = server<{ readonly binding: string }>().mountFetch(
      "/legacy/*",
      (_request, platform) =>
        Response.json({
          binding: platform?.env?.binding,
          hasWaitUntil: typeof platform?.waitUntil === "function",
        }),
    )
    const response = await app.fetch(new Request("http://test/legacy/edge"), {
      env: { binding: "ok" },
      waitUntil,
    })
    expect(await response.json()).toEqual({ binding: "ok", hasWaitUntil: true })
  })

  test("bypasses contracts for mounted responses without weakening typed routes", async () => {
    const leaked = { id: "u1", secret: "still-visible" }
    const app = server()
      .use(responseContract("enforce"))
      .mountFetch("/legacy/*", () => Response.json(leaked))
      .get("/typed", { response: t.object({ id: t.string() }) }, () => leaked as never)

    expect(await (await app.fetch(new Request("http://test/legacy/item"))).json()).toEqual(leaked)
    expect((await app.fetch(new Request("http://test/typed"))).status).toBe(500)
  })

  test("a mount that leads back to its parent without stripPrefix is refused when it is made", async () => {
    const app = server().get("/x/ok", () => "ok")
    expect(() => app.mount({ path: "/x", app })).toThrow(
      "mount /x: the app leads back to this one without stripPrefix",
    )

    const a = server().get("/a", () => "a")
    const b = server().mount({ path: "/m/inner", app: a })
    expect(() => a.mount({ path: "/m", app: b })).toThrow(RouteConfigError)
    expect((await b.fetch(new Request("http://h/m/inner/x"))).status).toBe(404)

    // Each pass strips a segment, or the prefixes never share a path: these end.
    const stripped = server().get("/ok", () => "ok")
    stripped.mount({ path: "/self", app: stripped, stripPrefix: true })
    expect(await (await stripped.fetch(new Request("http://h/self/ok"))).json()).toBe("ok")
    const c = server().get("/c", () => "c")
    const d = server().mount({ path: "/to-c", app: c })
    c.mount({ path: "/to-d", app: d })
    expect((await d.fetch(new Request("http://h/to-c/to-d/c"))).status).toBe(404)
  })
})
