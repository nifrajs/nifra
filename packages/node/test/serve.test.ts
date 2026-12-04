import { afterEach, expect, test } from "bun:test"
import { ServerResponse as NodeServerResponse } from "node:http"
import { connect } from "node:net"
import type { StandardResult, StandardSchemaV1, StandardTypes } from "@nifrajs/core"
import { authenticated, server } from "@nifrajs/core"
import { responseObserver } from "@nifrajs/core/response-observer"
import { status } from "@nifrajs/core/server"
import { compression, logger, type RequestLogFields } from "@nifrajs/middleware"
import { requestTargetApp, requestTargetMismatches } from "../../core/test/request-target-matrix.ts"
import { type NodeServer, serve } from "../src/index.ts"

let running: NodeServer | undefined
afterEach(async () => {
  await running?.stop({ drainMs: 0 })
  running = undefined
})

/** A minimal Standard Schema for the body-cap tests (hand-rolled - no lib dependency). */
const nameBody: StandardSchemaV1<unknown, { name: string }> = {
  "~standard": {
    version: 1,
    vendor: "nifra-test",
    validate: (v): StandardResult<{ name: string }> =>
      typeof v === "object" && v !== null && "name" in v && typeof v.name === "string"
        ? { value: { name: v.name } }
        : { issues: [{ message: "name must be a string" }] },
    types: undefined as unknown as StandardTypes<unknown, { name: string }>,
  },
}

function demoApp() {
  const responseResult = Symbol.for("nifra.response.result")
  const nodeBody = Symbol.for("nifra.response.body")
  return server()
    .get("/users/:id", (c) => ({ id: c.params.id }))
    .post("/echo", (c) => c.req.json())
    .get("/empty", (c) => {
      c.set.status = 204
      return undefined
    })
    .get("/cookies", (c) => {
      c.set.cookie("sid", "a")
      c.set.cookie("csrf", "b")
      return { ok: true }
    })
    .get("/redirect", () => new Response(null, { status: 302, headers: { location: "/dest" } }))
    .get("/lazy-body", (c) => {
      c.set.cookie("csrf", "fresh")
      return {
        [responseResult]: true,
        toResponse() {
          throw new Error("node-direct body should not build a Response")
        },
        toNodeBody() {
          return {
            status: 202,
            headers: { "content-type": "text/plain", "set-cookie": "sid=existing; Path=/" },
            body: "lazy-body",
          }
        },
      }
    })
    .get("/marked-body", (c) => {
      c.set.cookie("sid", "marked")
      const response = new Response(null, {
        headers: { "content-type": "text/plain", "x-fast": "1" },
      })
      Object.defineProperty(response, nodeBody, { value: "marked-body" })
      return response
    })
    .get(
      "/stream",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder()
              controller.enqueue(enc.encode("chunk-"))
              controller.enqueue(enc.encode("data"))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    )
}

test("serves GET (JSON) + POST (body), resolves the bound port", async () => {
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  expect(running.port).toBeGreaterThan(0)
  const base = `http://127.0.0.1:${running.port}`

  expect(await (await fetch(`${base}/users/42`)).json()).toEqual({ id: "42" })

  const echoed = await fetch(`${base}/echo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hi: "there" }),
  })
  expect(await echoed.json()).toEqual({ hi: "there" })
})

test("normalizeTarget routes a target with dot segments or a backslash on the path it resolves to", async () => {
  running = await serve(requestTargetApp(server()), {
    port: 0,
    hostname: "127.0.0.1",
    normalizeTarget: true,
  })
  expect(await requestTargetMismatches(running.port)).toEqual([])
})

test("dot segments are routed as sent unless normalizeTarget is set", async () => {
  const app = server()
    .get("/admin", () => ({ where: "admin" }))
    .get("/public/:name", (c) => ({ where: "public", name: c.params.name }))
  const statusOf = (port: number, target: string): Promise<number> =>
    new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () =>
        socket.write(`GET ${target} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`),
      )
      let text = ""
      socket.on("data", (chunk) => {
        text += chunk
      })
      socket.on("error", reject)
      socket.on("close", () => resolve(Number(text.slice(9, 12))))
    })
  running = await serve(app, { port: 0, hostname: "127.0.0.1" })
  expect(await statusOf(running.port, "/public/../admin")).toBe(404)
  await running.stop()
  running = await serve(app, { port: 0, hostname: "127.0.0.1", normalizeTarget: true })
  expect(await statusOf(running.port, "/public/../admin")).toBe(200)
})

test("a request handed over as a Web Request is resolved by the platform whatever normalizeTarget says", async () => {
  const app = server()
    .get("/admin", () => ({ where: "admin" }))
    .get("/public/:name", (c) => ({ where: "public", name: c.params.name }))
  running = await serve(app, { port: 0, hostname: "127.0.0.1", static: () => undefined })
  const res = await new Promise<number>((resolve, reject) => {
    const socket = connect(running!.port, "127.0.0.1", () =>
      socket.write("GET /public/../admin HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n"),
    )
    let text = ""
    socket.on("data", (chunk) => {
      text += chunk
    })
    socket.on("error", reject)
    socket.on("close", () => resolve(Number(text.slice(9, 12))))
  })
  expect(res).toBe(200)
})

test("Node adapter runs the dedicated auth stage before body validation", async () => {
  let validations = 0
  const guarded = server()
    .authenticate({
      id: "node-auth-test",
      mode: "sync",
      run: (input) =>
        input.headers.get("authorization") === "Bearer good"
          ? authenticated({ userId: "u1" })
          : { kind: "rejected", reason: "unauthenticated" as const },
    })
    .post(
      "/private",
      {
        body: {
          "~standard": {
            version: 1,
            vendor: "nifra-node-auth-test",
            validate(value: unknown) {
              validations += 1
              return nameBody["~standard"].validate(value)
            },
          },
        },
      },
      (c) => ({ userId: c.principal.userId, body: c.body }),
    )

  running = await serve(guarded, { hostname: "127.0.0.1", port: 0 })
  const base = `http://127.0.0.1:${running.port}`

  const denied = await fetch(`${base}/private`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "not-json",
  })
  expect(denied.status).toBe(401)
  expect(validations).toBe(0)

  const allowed = await fetch(`${base}/private`, {
    method: "POST",
    headers: { authorization: "Bearer good", "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  })
  expect(allowed.status).toBe(200)
  expect(await allowed.json()).toEqual({ userId: "u1", body: { name: "Ada" } })
  expect(validations).toBe(1)
})

test("allowedHosts rejects an untrusted Host on both fast GET and POST paths", async () => {
  const app = server()
    .get("/host", (c) => ({ origin: new URL(c.req.url).origin }))
    .post("/host", (c) => ({ origin: new URL(c.req.url).origin }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0, allowedHosts: ["app.example"] })
  const base = `http://127.0.0.1:${running.port}`

  const get = await fetch(`${base}/host`, { headers: { host: "evil.example" } })
  expect(get.status).toBe(400)
  const post = await fetch(`${base}/host`, {
    method: "POST",
    headers: { host: "evil.example", "content-type": "application/json" },
    body: "{}",
  })
  expect(post.status).toBe(400)
})

test("a Host name with an underscore is served, as a container service name often has one", async () => {
  const app = server().get("/host", (c) => ({ origin: new URL(c.req.url).origin }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0, allowedHosts: ["api_gateway:3000"] })
  const base = `http://127.0.0.1:${running.port}`
  const ok = await fetch(`${base}/host`, { headers: { host: "api_gateway:3000" } })
  expect(ok.status).toBe(200)
  expect(await ok.json()).toEqual({ origin: "http://api_gateway:3000" })
  const bad = await fetch(`${base}/host`, { headers: { host: "api!gateway:3000" } })
  expect(bad.status).toBe(400)
})

test("Host is matched in any case, a repeat is a 400, and none means localhost", async () => {
  const app = server().get("/host", (c) => ({ origin: new URL(c.req.url).origin }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const port = running.port
  const exchange = (head: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1")
      let received = ""
      socket.on("error", reject)
      socket.on("data", (chunk: Buffer) => {
        received += chunk.toString("latin1")
      })
      socket.on("end", () => resolve(received))
      socket.write(`${head}Connection: close\r\n\r\n`)
    })

  const upper = await exchange("GET /host HTTP/1.1\r\nHOST: first.example\r\n")
  expect(upper).toContain('{"origin":"http://first.example"}')
  const repeated = await exchange(
    "GET /host HTTP/1.1\r\nHOST: first.example\r\nhost: second.example\r\n",
  )
  expect(repeated).toStartWith("HTTP/1.1 400")
  const missing = await exchange("GET /host HTTP/1.0\r\n")
  expect(missing).toContain('{"origin":"http://localhost"}')
})

test("canonicalHost controls request URL construction and the default remains Host-derived", async () => {
  const canonicalApp = server().get("/host", (c) => ({ origin: new URL(c.req.url).origin }))
  running = await serve(canonicalApp, {
    hostname: "127.0.0.1",
    port: 0,
    canonicalHost: "canonical.example",
  })
  let response = await fetch(`http://127.0.0.1:${running.port}/host`, {
    headers: { host: "evil.example" },
  })
  expect(await response.json()).toEqual({ origin: "http://canonical.example" })
  await running.stop({ drainMs: 0 })
  running = undefined

  const defaultApp = server().get("/host", (c) => ({ origin: new URL(c.req.url).origin }))
  running = await serve(defaultApp, { hostname: "127.0.0.1", port: 0 })
  response = await fetch(`http://127.0.0.1:${running.port}/host`, {
    headers: { host: "evil.example" },
  })
  expect(await response.json()).toEqual({ origin: "http://evil.example" })
})

test("emits multiple Set-Cookie headers as separate lines (not comma-joined)", async () => {
  // `Headers.forEach` joins repeated headers with ", "; for Set-Cookie that's wrong (a cookie's
  // `Expires` contains a comma). The adapter must split them via `getSetCookie()` - so a response
  // that sets a session + a CSRF cookie arrives as two distinct header lines.
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/cookies`)
  await res.text()
  const cookies = res.headers.getSetCookie()
  expect(cookies).toHaveLength(2)
  expect(cookies.some((c) => c.startsWith("sid=a"))).toBe(true)
  expect(cookies.some((c) => c.startsWith("csrf=b"))).toBe(true)
})

test("JSON responses carry the application/json content-type (node-direct fast path)", async () => {
  // A nifra app exposes `resolveNode`, so a plain-data result is serialized straight to the socket
  // (no undici Response). The wire bytes must still match: a JSON Content-Type + the JSON body.
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/users/7`)
  expect(res.headers.get("content-type")).toContain("application/json")
  expect(await res.json()).toEqual({ id: "7" })
})

test("node-direct JSON preserves an explicit content-type override", async () => {
  const app = server().get("/custom-type", (c) => {
    c.set.headers["content-type"] = "application/vnd.api+json"
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/custom-type`)
  expect(res.headers.get("content-type")).toBe("application/vnd.api+json")
  expect(await res.json()).toEqual({ ok: true })
})

test("the request logger logs route templates on the Node-direct path", async () => {
  const lines: RequestLogFields[] = []
  const app = server()
    .use(logger({ log: (fields) => lines.push(fields) }))
    .get("/share/:token", (c) => ({ token: c.params.token }))

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/share/k7qx9?sig=abc`)
  expect(await res.json()).toEqual({ token: "k7qx9" })
  await fetch(`http://127.0.0.1:${running.port}/missing/k7qx9`)
  expect(lines.map(({ path, status }) => ({ path, status }))).toEqual([
    { path: "/share/:token", status: 200 },
    { path: "/missing/k7qx9", status: 404 },
  ])
})

test("native response middleware keeps JSON on the Node-direct path", async () => {
  const app = server()
    .use({
      name: "native-headers",
      onResponse: (response) => {
        response.headers.set("x-web-hook", "1")
        return response
      },
      onNodeResponse: (response) => {
        response.headers ??= {}
        response.headers["x-web-hook"] = "1"
      },
    })
    .get("/native-headers", () => ({ ok: true }))

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/native-headers`)
  expect(res.headers.get("x-web-hook")).toBe("1")
  expect(await res.json()).toEqual({ ok: true })

  const outcome = await app.resolveNode(new Request("http://x/native-headers"))
  expect(outcome.kind).toBe("json")
})

test("a Web-only onResponse hook bridges the buffered outcome without losing headers", async () => {
  // With no `onNodeResponse` twin the hook can only run against a real Response, so the adapter has
  // to materialize the buffered node outcome. Repeated Set-Cookie lines are the part a naive
  // record-to-Headers bridge collapses into one, so they are what this asserts.
  const app = server()
    .use({
      name: "web-only",
      onResponse: (response) => {
        response.headers.set("x-bridged", "1")
        return response
      },
    })
    .get("/bridged", (c) => {
      c.set.cookie("sid", "abc")
      c.set.cookie("csrf", "xyz", { sameSite: "strict" })
      c.set.headers["x-custom"] = "kept"
      return { ok: true }
    })

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/bridged`)

  expect(res.headers.get("x-bridged")).toBe("1")
  expect(res.headers.get("x-custom")).toBe("kept")
  expect(res.headers.get("content-type")).toContain("application/json")
  expect(await res.json()).toEqual({ ok: true })

  const cookies = res.headers.getSetCookie()
  expect(cookies).toHaveLength(2) // un-joined, one line each
  expect(cookies.some((c) => c.startsWith("sid=abc"))).toBe(true)
  expect(cookies.some((c) => c.startsWith("csrf=xyz"))).toBe(true)
})

test("a Web-only onResponse hook bridges a bodyless outcome", async () => {
  const app = server()
    .use({
      name: "web-only-204",
      onResponse: (response) => {
        response.headers.set("x-bridged", "1")
        return response
      },
    })
    .get("/nothing", (c) => {
      c.set.status = 204
      return undefined
    })

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/nothing`)
  expect(res.status).toBe(204)
  expect(res.headers.get("x-bridged")).toBe("1")
  expect(await res.text()).toBe("")
})

test("a hook that peeks at the body through req.clone() leaves it readable downstream", async () => {
  const peeked: string[] = []
  const app = server()
    .use({
      name: "peek",
      async onRequest(req) {
        peeked.push(await req.clone().text())
        return undefined
      },
    })
    .post("/text", async (c) => ({ got: await c.req.text() }))
    .post("/json", async (c) => ({ got: await c.req.json() }))

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const text = await fetch(`http://127.0.0.1:${running.port}/text`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: "_csrf=t&name=x",
  })
  expect(text.status).toBe(200)
  expect(await text.json()).toEqual({ got: "_csrf=t&name=x" })

  const json = await fetch(`http://127.0.0.1:${running.port}/json`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 1 }),
  })
  expect(json.status).toBe(200)
  expect(await json.json()).toEqual({ got: { a: 1 } })
  expect(peeked).toEqual(["_csrf=t&name=x", '{"a":1}'])
})

test("native request middleware and c.header avoid the Web request path", async () => {
  let nativeCalls = 0
  const app = server()
    .use({
      name: "native-request-async",
      onRequest: () => undefined,
      onNodeRequest: async () => {
        nativeCalls += 1
        return undefined
      },
    })
    .use({
      name: "native-request-sync",
      onRequest: () => undefined,
      onNodeRequest: (request) => {
        nativeCalls += 1
        if (request.header("x-gate") !== "open") return new Response("blocked", { status: 403 })
        return undefined
      },
    })
    .get("/header", (c) => ({ authorization: c.header("authorization") }))

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/header`, {
    headers: { authorization: "Bearer test", "x-gate": "open" },
  })
  expect(await res.json()).toEqual({ authorization: "Bearer test" })
  expect(nativeCalls).toBe(2)

  const blocked = await fetch(`http://127.0.0.1:${running.port}/header`, {
    headers: { "x-gate": "closed" },
  })
  expect(blocked.status).toBe(403)
  expect(nativeCalls).toBe(4)
})

test("serve() installs node-direct on the app - app.resolveNode() works with no user .use()", async () => {
  // Node-direct is adapter plumbing, not a user opt-in: serving on Node enables it, so a direct
  // `app.resolveNode()` call (e.g. a custom integration) renders the plain-data fast path.
  const app = server().get("/u/:id", (c) => ({ id: c.params.id }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const outcome = await app.resolveNode(new Request("http://x/u/9"))
  expect(outcome.kind).toBe("json")
  if (outcome.kind === "json") expect(outcome.body).toBe(JSON.stringify({ id: "9" }))
})

test("a handler-returned Response (redirect) round-trips via the response fallback", async () => {
  // Not the JSON fast path - `resolveNode` returns `{ kind: "response" }`, which the adapter writes
  // the usual Web way (status + headers preserved).
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/redirect`, { redirect: "manual" })
  expect(res.status).toBe(302)
  expect(res.headers.get("location")).toBe("/dest")
})

test("a streaming Response body is written through chunk-by-chunk", async () => {
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/stream`)
  expect(res.headers.get("content-type")).toBe("text/plain")
  expect(await res.text()).toBe("chunk-data")
})

test("writes marked buffered response bodies directly without draining the Web stream", async () => {
  const nodeBody = Symbol.for("nifra.response.body")
  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("stream should not be read"))
      },
    }),
    { headers: { "content-type": "text/html; charset=utf-8" } },
  )
  Object.defineProperty(response, nodeBody, { value: "<h1>fast html</h1>" })
  running = await serve({ fetch: () => response }, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
  expect(await res.text()).toBe("<h1>fast html</h1>")
})

test("writes node-direct buffered body outcomes with headers and cookies", async () => {
  const app = {
    fetch: () => {
      throw new Error("fetch fallback should not run")
    },
    resolveNodeSource: () => ({
      kind: "body" as const,
      status: 203,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "set-cookie": ["sid=a; Path=/", "csrf=b; Path=/"],
        "x-fast": "body",
      },
      body: "<h1>node-direct</h1>",
    }),
  }
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(203)
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8")
  expect(res.headers.get("x-fast")).toBe("body")
  expect(res.headers.getSetCookie()).toEqual(["sid=a; Path=/", "csrf=b; Path=/"])
  expect(await res.text()).toBe("<h1>node-direct</h1>")
})

test("renders response-result and marked-Response bodies through the adapter-supplied runtime", async () => {
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })

  const lazy = await fetch(`http://127.0.0.1:${running.port}/lazy-body`)
  expect(lazy.status).toBe(202)
  expect(await lazy.text()).toBe("lazy-body")
  expect(lazy.headers.getSetCookie()[0]).toBe("sid=existing; Path=/")
  expect(lazy.headers.getSetCookie()[1]?.startsWith("csrf=fresh; Path=/")).toBe(true)

  const marked = await fetch(`http://127.0.0.1:${running.port}/marked-body`)
  expect(marked.headers.get("x-fast")).toBe("1")
  expect(marked.headers.getSetCookie()[0]?.startsWith("sid=marked; Path=/")).toBe(true)
  expect(await marked.text()).toBe("marked-body")
})

test("waits for Node drain when the socket applies response backpressure", async () => {
  const originalWrite = NodeServerResponse.prototype.write
  let forcedBackpressure = false
  NodeServerResponse.prototype.write = function (
    this: NodeServerResponse,
    ...args: Parameters<typeof originalWrite>
  ): boolean {
    const wrote = originalWrite.apply(this, args)
    if (!forcedBackpressure) {
      forcedBackpressure = true
      queueMicrotask(() => this.emit("drain"))
      return false
    }
    return wrote
  } as typeof originalWrite
  try {
    const app = server().get(
      "/backpressure",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              const enc = new TextEncoder()
              controller.enqueue(enc.encode("first-"))
              controller.enqueue(enc.encode("second"))
              controller.close()
            },
          }),
        ),
    )
    running = await serve(app, { hostname: "127.0.0.1", port: 0 })
    const res = await fetch(`http://127.0.0.1:${running.port}/backpressure`)
    expect(await res.text()).toBe("first-second")
    expect(forcedBackpressure).toBe(true)
  } finally {
    NodeServerResponse.prototype.write = originalWrite
  }
})

test("cancels the Web response body when the Node socket closes under backpressure", async () => {
  const originalWrite = NodeServerResponse.prototype.write
  let forcedClose = false
  let cancelled = false
  NodeServerResponse.prototype.write = function (
    this: NodeServerResponse,
    ...args: Parameters<typeof originalWrite>
  ): boolean {
    const wrote = originalWrite.apply(this, args)
    if (!forcedClose) {
      forcedClose = true
      queueMicrotask(() => {
        this.emit("error", new Error("forced write failure"))
        this.destroy()
      })
      return false
    }
    return wrote
  } as typeof originalWrite
  try {
    const app = server().get(
      "/disconnect",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"))
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    )
    running = await serve(app, { hostname: "127.0.0.1", port: 0 })
    await fetch(`http://127.0.0.1:${running.port}/disconnect`)
      .then((res) => res.text())
      .catch(() => undefined)
    for (let i = 0; i < 20 && !cancelled; i++) await Bun.sleep(5)
    expect(forcedClose).toBe(true)
    expect(cancelled).toBe(true)
  } finally {
    NodeServerResponse.prototype.write = originalWrite
  }
})

test("cancels the Web response body on a clean close while waiting for drain", async () => {
  const originalWrite = NodeServerResponse.prototype.write
  let forcedClose = false
  let cancelled = false
  NodeServerResponse.prototype.write = function (
    this: NodeServerResponse,
    ...args: Parameters<typeof originalWrite>
  ): boolean {
    const wrote = originalWrite.apply(this, args)
    if (!forcedClose) {
      forcedClose = true
      queueMicrotask(() => {
        this.emit("close")
        this.destroy()
      })
      return false
    }
    return wrote
  } as typeof originalWrite
  try {
    const app = server().get(
      "/close",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"))
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    )
    running = await serve(app, { hostname: "127.0.0.1", port: 0 })
    await fetch(`http://127.0.0.1:${running.port}/close`)
      .then((res) => res.text())
      .catch(() => undefined)
    for (let i = 0; i < 20 && !cancelled; i++) await Bun.sleep(5)
    expect(forcedClose).toBe(true)
    expect(cancelled).toBe(true)
  } finally {
    NodeServerResponse.prototype.write = originalWrite
  }
})

test("cancels the Web response body if the socket closes before waiting for drain", async () => {
  const originalWrite = NodeServerResponse.prototype.write
  let forcedClose = false
  let cancelled = false
  NodeServerResponse.prototype.write = function (
    this: NodeServerResponse,
    ...args: Parameters<typeof originalWrite>
  ): boolean {
    const wrote = originalWrite.apply(this, args)
    if (!forcedClose) {
      forcedClose = true
      this.destroy()
      return false
    }
    return wrote
  } as typeof originalWrite
  try {
    const app = server().get(
      "/already-closed",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"))
            },
            cancel() {
              cancelled = true
            },
          }),
        ),
    )
    running = await serve(app, { hostname: "127.0.0.1", port: 0 })
    await Promise.race([
      fetch(`http://127.0.0.1:${running.port}/already-closed`)
        .then((res) => res.text())
        .catch(() => undefined),
      Bun.sleep(500).then(() => {
        throw new Error("fetch hung after socket close")
      }),
    ])
    for (let i = 0; i < 20 && !cancelled; i++) await Bun.sleep(5)
    expect(forcedClose).toBe(true)
    expect(cancelled).toBe(true)
  } finally {
    NodeServerResponse.prototype.write = originalWrite
  }
})

test("a plain { fetch } handler (no resolveNode) still works via the Web path", async () => {
  // The adapter bridges *any* Web-fetch handler, not only nifra apps. Without a
  // `resolveNode` seam it falls back to `app.fetch` + the Response writer.
  running = await serve(
    { fetch: async () => Response.json({ plain: true }) },
    { hostname: "127.0.0.1", port: 0 },
  )
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(await res.json()).toEqual({ plain: true })
})

test("constructs Request.url with an explicitly configured public protocol", async () => {
  const app = server().get("/url", (c) => ({
    url: c.req.url,
    protocol: new URL(c.req.url).protocol,
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0, protocol: "https" })

  const res = await fetch(`http://127.0.0.1:${running.port}/url?x=1`)
  const body = (await res.json()) as { url: string; protocol: string }
  expect(body.protocol).toBe("https:")
  expect(body.url).toBe(`https://127.0.0.1:${running.port}/url?x=1`)
})

test("does not trust forwarded protocol headers unless configured by the host", async () => {
  const app = server().get("/url", (c) => ({ url: c.req.url }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/url`, {
    headers: { "x-forwarded-proto": "https" },
  })
  expect(await res.json()).toEqual({ url: `http://127.0.0.1:${running.port}/url` })
})

test("plain fetch handlers also receive the configured protocol", async () => {
  running = await serve(
    { fetch: (req) => Response.json({ url: req.url }) },
    { hostname: "127.0.0.1", port: 0, protocol: () => "https" },
  )

  const res = await fetch(`http://127.0.0.1:${running.port}/plain`)
  expect(await res.json()).toEqual({ url: `https://127.0.0.1:${running.port}/plain` })
})

test("rejects invalid node adapter protocol configuration", () => {
  expect(() =>
    serve(demoApp(), { hostname: "127.0.0.1", port: 0, protocol: "ftp" as unknown as "http" }),
  ).toThrow(/protocol/)
})

test("a throwing resolveNode yields a flat 500 (no leak)", async () => {
  // `resolveNode` is the trusted seam, but the adapter still guards it: a throw never leaks a stack.
  const fastThrow = {
    resolveNode: (): Promise<never> => {
      throw new Error("boom")
    },
    fetch: (): Promise<Response> => Promise.resolve(new Response()),
  }
  running = await serve(fastThrow, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  expect(await res.json()).toEqual({ ok: false, error: "internal_error" })
})

test("a resolveNodeSource whose promise REJECTS (async) yields a flat 500 (no stack leak)", async () => {
  // The node-direct seam should never reject - nifra catches internally and renders a 500 outcome - but
  // the adapter still guards it: an async rejection maps to the flat 500, never a leaked stack/detail.
  const asyncReject = {
    resolveNodeSource: (): Promise<never> => Promise.reject(new Error("boom secret detail")),
    fetch: (): Promise<Response> => Promise.resolve(new Response()),
  }
  running = await serve(asyncReject, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  const body = await res.text()
  expect(JSON.parse(body)).toEqual({ ok: false, error: "internal_error" })
  expect(body).not.toContain("secret detail") // the rejection reason must never reach the wire
})

test("a resolveNodeSource that THROWS (sync) yields a flat 500 (no stack leak)", async () => {
  // Same guard, synchronous throw: caught by the fast-path try/catch, mapped to a flat 500.
  const syncThrow = {
    resolveNodeSource: (): Promise<never> => {
      throw new Error("boom secret detail")
    },
    fetch: (): Promise<Response> => Promise.resolve(new Response()),
  }
  running = await serve(syncThrow, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  expect(await res.text()).not.toContain("secret detail")
})

test("a resolveNode (Web seam) whose promise REJECTS (async) yields a flat 500 (no stack leak)", async () => {
  // Same guard on the non-fast Web seam: an async rejection from resolveNode is a flat 500.
  const asyncReject = {
    resolveNode: (): Promise<never> => Promise.reject(new Error("boom secret detail")),
    fetch: (): Promise<Response> => Promise.resolve(new Response()),
  }
  running = await serve(asyncReject, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  expect(await res.text()).not.toContain("secret detail")
})

test("a plain { fetch } whose promise REJECTS (async) yields a flat 500 (no stack leak)", async () => {
  // Web path: even a non-nifra handler whose fetch rejects must not leak a stack.
  running = await serve(
    { fetch: (): Promise<Response> => Promise.reject(new Error("boom secret detail")) },
    { hostname: "127.0.0.1", port: 0 },
  )
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  const body = await res.text()
  expect(JSON.parse(body)).toEqual({ ok: false, error: "internal_error" })
  expect(body).not.toContain("secret detail")
})

test("passes a 204 (no body) through to Node correctly", async () => {
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/empty`)
  expect(res.status).toBe(204)
  expect(await res.text()).toBe("")
})

test("normalizes a body-hook 304 before the Node direct writer", async () => {
  const app = server()
    .use(responseObserver())
    .onResponseBody(() => ({ status: 304 }))
    .get("/doc", () => ({ body: "must not ship" }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/doc`)
  expect(res.status).toBe(304)
  expect(await res.text()).toBe("")
  // Node may synthesize `Content-Length: 0` for a bodyless 304, but the original JSON length must
  // never survive the status replacement.
  expect(res.headers.get("content-length")).not.toBe(
    String(Buffer.byteLength('{"body":"must not ship"}')),
  )
})

test("bodyless native JSON responses discard a hook-supplied content length", async () => {
  const app = server()
    .use(responseObserver())
    .onResponseBody((_body, headers) => {
      headers.set("content-length", "999")
      return { status: 304 }
    })
    .get("/doc", () => ({ ok: true }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/doc`)
  expect(res.status).toBe(304)
  expect(res.headers.get("content-length")).not.toBe("999")
  expect(await res.text()).toBe("")
})

test("raw streamed compression works through the Node adapter", async () => {
  const payload = "z".repeat(3000)
  const app = server()
    .use(compression())
    .get(
      "/raw",
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(payload))
              controller.close()
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/raw`, {
    headers: { "accept-encoding": "gzip" },
  })
  expect(res.headers.get("content-encoding")).toBe("gzip")
  // Undici transparently decodes a server response while retaining the content-encoding header.
  expect(await res.text()).toBe(payload)
})

test("normalizes a body-bearing raw 304 before the Node response writer", async () => {
  const app = server().get(
    "/doc",
    () => new Response("must not ship", { status: 304, headers: { "content-length": "12" } }),
  )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/doc`)
  expect(res.status).toBe(304)
  expect(res.headers.get("content-length")).not.toBe("12")
  expect(await res.text()).toBe("")
})

test("a body-less plain render declares content-length: 0 rather than chunking", async () => {
  // What `redirect()` produces. Node frames `writeHead` + bare `end()` as chunked, so the shortest
  // response the framework emits went out with a chunk terminator and no length; every Web-native
  // runtime sends `content-length: 0` for the same value.
  const app = server().get("/go", () =>
    status(303, undefined, { headers: { location: "/thanks" } }),
  )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/go`, { redirect: "manual" })
  expect(res.status).toBe(303)
  expect(res.headers.get("location")).toBe("/thanks")
  expect(res.headers.get("content-length")).toBe("0")
  expect(res.headers.get("transfer-encoding")).toBeNull()
})

test("a null-body Response declares content-length: 0 rather than chunking", async () => {
  // The same gap on the lane a hand-rolled `Response` takes, which the plain-render fix did not
  // cover: `new Response(null, ...)` is body-less and its length is knowable, so it is declared.
  const app = server().get("/go", () => new Response(null, { status: 303 }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/go`, { redirect: "manual" })
  expect(res.status).toBe(303)
  expect(res.headers.get("content-length")).toBe("0")
  expect(res.headers.get("transfer-encoding")).toBeNull()
})

test("a caller-set content-length on a null-body Response is left alone", async () => {
  // A HEAD-shaped answer built by hand: the length describes a body this response does not carry,
  // and overwriting it with 0 would lie about the resource. Read off the socket rather than through
  // `fetch`, which would sit waiting for the 4096 bytes the response deliberately never sends.
  const app = server().get(
    "/go",
    () => new Response(null, { status: 200, headers: { "content-length": "4096" } }),
  )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  let head = ""
  socket.on("data", (chunk) => {
    head += chunk.toString()
  })
  socket.write("GET /go HTTP/1.1\r\nHost: x\r\n\r\n")
  await Bun.sleep(100)
  socket.destroy()

  expect(head.toLowerCase()).toContain("content-length: 4096")
  expect(head.toLowerCase()).not.toContain("transfer-encoding")
})

test("a Response built from a string declares its length instead of chunking", async () => {
  // `new Response("hi")` hands the bytes over as a stream, same as a live producer, so this lane
  // used to frame it as chunked. One chunk plus a close inside the same turn says otherwise.
  const app = server().get("/s", () => new Response("hi", { status: 200 }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/s`)
  expect(res.headers.get("content-length")).toBe("2")
  expect(res.headers.get("transfer-encoding")).toBeNull()
  expect(await res.text()).toBe("hi")
})

test("a Response over an empty stream declares content-length: 0", async () => {
  const app = server().get(
    "/empty",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.close()
          },
        }),
      ),
  )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/empty`)
  expect(res.headers.get("content-length")).toBe("0")
  expect(await res.text()).toBe("")
})

test("a genuinely streamed Response still chunks, and is not held for its later chunks", async () => {
  // The other side of the same probe: a producer that has not finished within the turn keeps the
  // streaming framing, and the chunk it had ready goes out without waiting for the rest.
  const encoder = new TextEncoder()
  const app = server().get(
    "/stream",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode("a"))
            setTimeout(() => {
              controller.enqueue(encoder.encode("b"))
              controller.close()
            }, 60)
          },
        }),
      ),
  )
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/stream`)
  expect(res.headers.get("transfer-encoding")).toBe("chunked")
  expect(res.headers.get("content-length")).toBeNull()
  expect(await res.text()).toBe("ab")
})

test("a throwing app yields a flat 500 (no leak)", async () => {
  running = await serve(
    {
      fetch: () => {
        throw new Error("boom")
      },
    },
    { hostname: "127.0.0.1", port: 0 },
  )
  const res = await fetch(`http://127.0.0.1:${running.port}/`)
  expect(res.status).toBe(500)
  expect(await res.json()).toEqual({ ok: false, error: "internal_error" })
})

test("a plain render Node refuses to write answers 500 - sync and async - and the server survives", async () => {
  // The plain lane writes straight to the socket, so it never passes through `Headers`, which is
  // what would have rejected this value. Node rejects it at `writeHead` instead: that throw used to
  // escape - synchronously out of `handle`, or as an unhandled rejection on the async lane, which
  // terminates the process by default. Both must answer 500 and leave the server serving.
  const injected = { headers: { "x-bad": "a\r\nInjected: 1" } }
  const app = server()
    .get("/sync", () => status(200, { ok: true }, injected))
    .get("/async", async () => {
      await Bun.sleep(1)
      return status(200, { ok: true }, injected)
    })
    .get("/fine", () => ({ ok: true }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  for (const path of ["/sync", "/async"]) {
    const res = await fetch(`http://127.0.0.1:${running.port}${path}`)
    expect(res.status).toBe(500)
    expect(res.headers.get("x-bad")).toBeNull()
    expect(await res.json()).toEqual({ ok: false, error: "internal_error" })
  }
  expect(await (await fetch(`http://127.0.0.1:${running.port}/fine`)).json()).toEqual({ ok: true })
})

test("status() refuses a code outside 200-599 at the call site", () => {
  // A plain render carries its status to `writeHead` unexamined, so an out-of-range code would be
  // a socket-level throw far from the handler that produced it. Fail where it is written instead.
  for (const bad of [99, 600, 1000, 200.5, Number.NaN]) {
    expect(() => status(bad, { ok: true })).toThrow(RangeError)
  }
  expect(status(204).plain?.status).toBe(204)
})

test("stop() drains an in-flight request, then is idempotent", async () => {
  const entered = Promise.withResolvers<void>()
  const app = server().get("/slow", async () => {
    entered.resolve()
    await Bun.sleep(80)
    return { done: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const inflight = fetch(`http://127.0.0.1:${running.port}/slow`)
    .then((r) => r.json())
    .catch(() => "ERR")
  await entered.promise
  await running.stop({ drainMs: 1000 })
  expect(await inflight).toEqual({ done: true })
  await running.stop() // second call is a no-op (idempotent)
})

test("an async body request is counted in flight exactly once", async () => {
  let gate: Promise<void> | undefined
  let entered = (): void => {}
  const app = server().post("/echo", { body: nameBody }, async (c) => {
    entered()
    await gate
    return { name: c.body.name }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const url = `http://127.0.0.1:${running.port}/echo`
  const post = () =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"name":"ada"}',
    })
      .then((r) => r.json())
      .catch(() => "ERR")
  // Counted twice on the way out, these would leave the count negative and the held one undrained.
  for (let i = 0; i < 3; i++) expect(await post()).toEqual({ name: "ada" })

  const hold = Promise.withResolvers<void>()
  const inside = Promise.withResolvers<void>()
  gate = hold.promise
  entered = () => inside.resolve()
  const held = post()
  await inside.promise
  let stopped = false
  const stopping = running.stop({ drainMs: 60_000 }).then(() => {
    stopped = true
  })
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  expect(stopped).toBe(false)
  hold.resolve()
  expect(await held).toEqual({ name: "ada" })
  // Never settled, the count would hold stop() for the whole drain window.
  await stopping
})

test("stop() runs the app's onStopping hooks, serves through delayMs, then runs onStop", async () => {
  const events: string[] = []
  let entered!: () => void
  const stopping = new Promise<void>((resolve) => {
    entered = resolve
  })
  let stoppingAt = 0
  const app = server()
    .onStopping(() => {
      events.push("stopping")
      stoppingAt = performance.now()
      entered()
    })
    .onStop(() => {
      events.push(
        `stopped after ${performance.now() - stoppingAt >= 290 ? "the delay" : "too soon"}`,
      )
    })
    .get("/", () => ({ ok: true }))
  const node = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const stopped = node.stop({ delayMs: 300, drainMs: 1000 })
  await stopping
  const res = await fetch(`http://127.0.0.1:${node.port}/`)
  events.push(`served ${res.status}`)
  await stopped
  expect(events).toEqual(["stopping", "served 200", "stopped after the delay"])
})

test("stop() on a plain { fetch } handler has no hooks to run", async () => {
  const node = await serve({ fetch: () => new Response("ok") }, { hostname: "127.0.0.1", port: 0 })
  await expect(node.stop({ drainMs: 0 })).resolves.toBeUndefined()
})

test("inherits the app-level requestTimeoutMs (503) through app.fetch", async () => {
  // The timeout lives inside app.fetch (not Bun's listen()), so it applies through any
  // adapter that calls app.fetch - no Node-specific timeout wiring needed.
  const app = server({ requestTimeoutMs: 40 }).get("/slow", async () => {
    await Bun.sleep(200)
    return { done: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/slow`)
  expect(res.status).toBe(503)
  expect(await res.json()).toEqual({ ok: false, error: "request_timeout" })
})

test("the old `signals` option is refused and names gracefulSignals", () => {
  const options = { hostname: "127.0.0.1", port: 0, signals: true }
  expect(() => Reflect.apply(serve, undefined, [demoApp(), options])).toThrow("gracefulSignals")
})

test("gracefulSignals: true installs SIGTERM/SIGINT handlers that stop the server, then cleans up", async () => {
  const sigtermBefore = process.listenerCount("SIGTERM")
  const sigintBefore = process.listenerCount("SIGINT")
  running = await serve(demoApp(), { hostname: "127.0.0.1", port: 0, gracefulSignals: true })
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore + 1)
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore + 1)

  const { port } = running
  // Invoke the registered handler directly - emitting a real signal would kill the test runner.
  const handler = process.listeners("SIGTERM").at(-1) as () => void
  handler()
  await Bun.sleep(20) // let stop() close the listening socket

  await expect(fetch(`http://127.0.0.1:${port}/users/1`)).rejects.toThrow()
  // handlers removed - no leak across serve()/stop() cycles
  expect(process.listenerCount("SIGTERM")).toBe(sigtermBefore)
  expect(process.listenerCount("SIGINT")).toBe(sigintBefore)
  running = undefined // already stopped
})

// ── Lazy RequestSource (node-direct fast path) ───────────────────────────────────────────────────
// The adapter hands nifra a lazy `RequestSource` so the undici `Request` is only built when user code
// reads `c.req`. These tests pin the behaviors that change introduced - c.req materialization and,
// critically, that the body-size cap still holds when the body flows through the lazy source.

test("c.req materializes lazily and exposes method/url/headers", async () => {
  const app = server().get("/whoami", (c) => ({
    method: c.req.method,
    path: new URL(c.req.url).pathname,
    ua: c.req.headers.get("x-probe"),
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/whoami`, {
    headers: { "x-probe": "hi" },
  })
  expect(await res.json()).toEqual({ method: "GET", path: "/whoami", ua: "hi" })
})

test("c.boundedBody on a GET resolves to an empty body through the lean source", async () => {
  const app = server().get("/empty-body", async (c) => ({
    len: (await c.boundedBody()).byteLength,
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/empty-body`)
  expect(await res.json()).toEqual({ len: 0 })
})

test("c.cookies on a GET with no Cookie header stays empty through the lean source", async () => {
  const app = server().get("/no-cookie", (c) => ({
    count: Object.keys(c.cookies).length,
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/no-cookie`)
  expect(await res.json()).toEqual({ count: 0 })
})

test("c.boundedBody on a GET honors Content-Length: 0 through the lean source", async () => {
  const app = server().get("/empty-body-length", async (c) => ({
    len: (await c.boundedBody()).byteLength,
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/empty-body-length`, {
    headers: { "content-length": "0" },
  })
  expect(await res.json()).toEqual({ len: 0 })
})

test("c.boundedJson on a bodyless GET returns invalid_json through the lean source", async () => {
  const app = server().get("/empty-json", async (c) => {
    await c.boundedJson()
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/empty-json`, {
    headers: { "content-length": "0" },
  })
  expect(res.status).toBe(400)
  expect(await res.json()).toEqual({ ok: false, error: "invalid_json" })
})

// Fetch's `json()` drops a leading byte order mark; the lazy source's own decode kept it, so a body
// Bun and workerd parse was refused here. Found by scripts/check-runtime-differential.ts.
test("a JSON body led by a byte order mark parses as Fetch parses it", async () => {
  const app = server()
    .post("/named", { body: nameBody }, (c) => c.body)
    .post("/bounded", (c) => c.boundedJson())
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const body = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('{"name":"Ada"}')])
  for (const path of ["/named", "/bounded"]) {
    const res = await fetch(`http://127.0.0.1:${running.port}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
    expect([path, res.status, await res.json()]).toEqual([path, 200, { name: "Ada" }])
  }
})

test("c.req.json() works through the lazy source on a POST", async () => {
  const app = server().post("/echo", (c) => c.req.json())
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/echo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ a: 1, b: [2, 3] }),
  })
  expect(await res.json()).toEqual({ a: 1, b: [2, 3] })
})

test("a schema-validated body still reaches the handler AND c.req is readable after (one-shot)", async () => {
  // nifra reads + validates the body, then the handler also touches c.req - the lazy source must
  // build a Request whose body is already consumed (no double-read crash), while c.body is intact.
  const app = server().post("/u", { body: nameBody }, (c) => ({
    name: c.body.name,
    method: c.req.method,
  }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/u`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Ada" }),
  })
  expect(await res.json()).toEqual({ name: "Ada", method: "POST" })
})

test("SECURITY: an oversized Content-Length is rejected (413) through the lazy source", async () => {
  // nifra's default cap is 1 MB. A schema route reads the body, so the cap applies - and the lazy
  // source must reject an over-cap Content-Length BEFORE buffering it.
  const app = server().post("/u", { body: nameBody }, (c) => c.body)
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/u`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "a".repeat(1_100_000) }), // ~1.1 MB > 1 MB cap
  })
  expect(res.status).toBe(413)
})

test("SECURITY: an UNDERSTATED Content-Length cannot smuggle a body past the cap", async () => {
  // Sibling of the overstated case above, and the one the JSON lane's `jsonWithByteLength` reader
  // exists for: a client that declares 5 bytes and then writes megabytes. Node's HTTP parser frames
  // the body at the DECLARED length, so the handler can only ever see those 5 bytes - the surplus is
  // left in the buffer as a (garbage) pipelined request, never appended to this one. The property
  // pinned here is that the framing holds end to end: the route sees truncated JSON and answers 400,
  // the oversized payload never reaches validation, and no 200 is ever produced.
  let handlerRan = false
  const app = server().post("/u", { body: nameBody }, (c) => {
    handlerRan = true
    return c.body
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const smuggled = `{"name":"${"a".repeat(1_100_000)}"}` // 1.1 MB, above the default 1 MB cap
  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {}) // the server closes on the garbage pipelined remainder
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  let received = ""
  socket.on("data", (chunk: Buffer) => {
    received += chunk.toString("latin1")
  })
  const responseStarted = new Promise<void>((resolve) => socket.once("data", () => resolve()))
  socket.write(
    `POST /u HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\nContent-Length: 5\r\n\r\n${smuggled}`,
  )
  // Wait for the response rather than assuming a fixed scheduling window. Bun's per-test timeout
  // remains the bound for a missing response, while isolated release runs may be slower under load.
  await responseStarted
  socket.destroy()

  // `{"nam` - the first 5 declared bytes - is not valid JSON, so the route rejects it.
  expect(received.startsWith("HTTP/1.1 400")).toBe(true)
  expect(received).not.toContain("HTTP/1.1 200")
  expect(handlerRan).toBe(false)
})

test("a malformed request with nothing in flight answers 400 and closes", async () => {
  running = await serve(
    server().get("/", () => ({ ok: true })),
    { hostname: "127.0.0.1", port: 0 },
  )
  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {})
  let received = ""
  socket.on("data", (chunk: Buffer) => {
    received += chunk.toString("latin1")
  })
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
  socket.write("GET / HTTP/1.1\r\nHost: x\r\nBad Header\r\n\r\n")
  await closed
  expect(received.startsWith("HTTP/1.1 400 Bad Request\r\n")).toBe(true)
  expect(received).toContain("\r\nConnection: close\r\n")
})

test("a parser error behind pipelined requests closes the socket after their responses, in order", async () => {
  const release = new Map<string, () => void>()
  let allEntered: () => void = () => {}
  const entered = new Promise<void>((resolve) => {
    allEntered = resolve
  })
  const app = server().get("/p/:n", async (c) => {
    await new Promise<void>((resolve) => {
      release.set(c.params.n, resolve)
      if (release.size === 3) allEntered()
    })
    return { n: c.params.n }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  let received = ""
  socket.on("data", (chunk: Buffer) => {
    received += chunk.toString("latin1")
  })
  const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()))
  const get = (n: string): string => `GET /p/${n} HTTP/1.1\r\nHost: x\r\n\r\n`
  socket.write(`${get("a")}${get("b")}${get("c")}GET / HTTP/1.1\r\nHost: x\r\nBad Header\r\n\r\n`)
  // Node dispatches all three before its parser reaches the bad header, in the same read.
  await entered

  // Finish them in reverse: Node still has to write a, then b, then c.
  for (const n of ["c", "b", "a"]) release.get(n)?.()
  await closed
  const order = ["a", "b", "c"].map((n) => received.indexOf(`{"n":"${n}"}`))
  expect(order.every((at) => at > 0)).toBe(true)
  expect(order).toEqual([...order].sort((x, y) => x - y))
  expect(received.match(/HTTP\/1\.1 200 /g)).toHaveLength(3)
  // Bun raises the parser error only once those responses are out, so it can still answer 400 -
  // after them, never in place of one. Node raises it first; test-node pins that no 400 follows.
  const badRequest = received.indexOf("HTTP/1.1 400 ")
  if (badRequest !== -1) expect(badRequest).toBeGreaterThan(Math.max(...order))
})

test("a parser error stops waiting on a response that closes without finishing", async () => {
  const originalWrite = NodeServerResponse.prototype.write
  let streaming: NodeServerResponse | undefined
  NodeServerResponse.prototype.write = function (
    this: NodeServerResponse,
    ...args: Parameters<typeof originalWrite>
  ): boolean {
    streaming = this
    return originalWrite.apply(this, args)
  } as typeof originalWrite

  let socket: ReturnType<typeof connect> | undefined
  try {
    const app = server().get(
      "/slow",
      () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("partial"))
            },
          }),
          { headers: { "content-type": "text/plain" } },
        ),
    )
    running = await serve(app, { hostname: "127.0.0.1", port: 0 })
    socket = connect(running.port, "127.0.0.1")
    socket.on("error", () => {})
    await new Promise<void>((resolve) => socket?.once("connect", resolve))
    const responseStarted = new Promise<void>((resolve) => socket?.once("data", () => resolve()))
    const socketClosed = new Promise<void>((resolve) => socket?.once("close", () => resolve()))
    // The parser fails in the same read that dispatched /slow, so the server is already waiting on
    // /slow's response by the time its first bytes arrive.
    socket.write(
      "GET /slow HTTP/1.1\r\nHost: x\r\n\r\nGET / HTTP/1.1\r\nHost: x\r\nBad Header\r\n\r\n",
    )
    await responseStarted
    // Neither runtime does this to a response whose socket is open; a `close` listener is what
    // keeps a response that ends any other way than `finish` from holding the socket forever.
    streaming?.emit("close")
    await socketClosed
  } finally {
    socket?.destroy()
    NodeServerResponse.prototype.write = originalWrite
  }
})

test("SECURITY: an oversized STREAMED (chunked) body is capped before the handler runs", async () => {
  // No Content-Length → the lazy source exposes the live stream, and nifra's streaming byte-cap must
  // cancel it once over the cap. We assert the SERVER-SIDE property (the handler never sees the
  // oversized body), not the client status: when a server caps + responds mid-upload, the streaming
  // client may observe a reset/odd status - so the reliable signal is that the cap short-circuited
  // *before* validation + the handler. (curl confirms the server stops reading at ~1 MB, not 2 MB.)
  let handlerRan = false
  const app = server().post("/u", { body: nameBody }, (c) => {
    handlerRan = true
    return c.body
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const chunk = new Uint8Array(256 * 1024).fill(97) // 256 KB of 'a'
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 8; i++) controller.enqueue(chunk) // 2 MB total > 1 MB cap
      controller.close()
    },
  })
  try {
    await fetch(`http://127.0.0.1:${running.port}/u`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half", // required for a streamed request body
    } as RequestInit & { duplex: "half" })
  } catch {
    // A streaming client can see a connection reset when the server caps mid-upload - expected.
  }
  await Bun.sleep(50) // let the cap short-circuit settle
  expect(handlerRan).toBe(false) // the body cap rejected the payload before it reached the handler
})

test("a bare GET that never reads c.req still serves (the fast path never builds a Request)", async () => {
  const app = server().get("/fast", () => ({ ok: true }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/fast`)
  expect(res.headers.get("content-type")).toContain("application/json")
  expect(await res.json()).toEqual({ ok: true })
})

test("c.boundedBody reads the raw body on Node via the lazy source's arrayBuffer()", async () => {
  // A schema-less POST: nifra does not auto-read the body, so the handler drives the read through
  // c.boundedBody() → readBoundedBytes → the lazy source's arrayBuffer() (Content-Length within the
  // cap → buffered straight off Node's stream, no Request materialized).
  const app = server().post("/raw", async (c) => {
    const bytes = await c.boundedBody()
    return { len: bytes.byteLength, text: new TextDecoder().decode(bytes) }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  const res = await fetch(`http://127.0.0.1:${running.port}/raw`, {
    method: "POST",
    body: "hello-bounded-body",
  })
  expect(await res.json()).toEqual({ len: 18, text: "hello-bounded-body" })
})

test("a client that drops the connection mid-body rejects the read (no hang) and the server stays up", async () => {
  // The body read must not hang if the client disconnects before sending the declared Content-Length.
  // Drive it through c.boundedBody → the lazy source's readNodeBody, drop the socket mid-upload, and
  // assert (a) the read rejected server-side (the close/abort guard fired) and (b) the server survives.
  let readRejected = false
  const app = server().post("/raw", async (c) => {
    try {
      await c.boundedBody()
    } catch {
      readRejected = true
      throw new Error("body read aborted")
    }
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {}) // swallow the client-side reset that destroy() triggers
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  // Announce a 1 KB body but send only 2 bytes, then drop the connection mid-upload.
  socket.write("POST /raw HTTP/1.1\r\nHost: x\r\nContent-Length: 1024\r\n\r\nhi")
  await Bun.sleep(50) // let the handler run → readNodeBody attach its data/close listeners
  socket.destroy()
  await Bun.sleep(50) // let the close propagate → readNodeBody rejects → handler catches

  expect(readRejected).toBe(true) // the dropped connection rejected the read instead of hanging
  // The server survived the abort and still serves a fresh request on a new connection.
  const ok = await fetch(`http://127.0.0.1:${running.port}/raw`, { method: "POST", body: "ok" })
  expect(await ok.json()).toEqual({ ok: true })
})

test("a half-close (FIN) mid-body rejects via the close signal (not just abort/error)", async () => {
  // Sibling of the drop test that exercises the forward-compatible `close`-without-`end` guard
  // (`aborted` is deprecated on newer Node): a graceful FIN mid-upload, not a reset.
  let readRejected = false
  const app = server().post("/half", async (c) => {
    try {
      await c.boundedBody()
    } catch {
      readRejected = true
      throw new Error("body read aborted")
    }
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const socket = connect(running.port, "127.0.0.1")
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  // Announce 1 KB but send 2 bytes, then half-close the write side (FIN) instead of resetting.
  socket.write("POST /half HTTP/1.1\r\nHost: x\r\nContent-Length: 1024\r\n\r\nhi")
  await Bun.sleep(50)
  socket.end()
  await Bun.sleep(80)

  expect(readRejected).toBe(true)
})

test("boundedBody's explicit cap still overrides the route cap after a c.req touch", async () => {
  // The transport cap shadows the materialized request's readers at the route cap, and the lazy
  // Node source delegates its own readers to that request once it exists. The raw-reader stash
  // mirrored onto the source keeps framework reads pre-shadow: an explicit c.boundedBody(1000)
  // must read 100 bytes on a maxBodyBytes: 10 server even though c.req was touched first.
  const app = server({ maxBodyBytes: 10 }).post("/upload", async (c) => {
    const touched = c.req.headers.get("content-type")
    return { len: (await c.boundedBody(1000)).byteLength, touched }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/upload`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: "x".repeat(100),
  })
  expect(res.status).toBe(200)
  expect(await res.json()).toEqual({ len: 100, touched: "application/octet-stream" })
})

test("SECURITY: the transport cap rejects an over-cap direct c.req.json() on the lazy source", async () => {
  // The lazy source hands the cap its own socket readers, so a direct read never routes through a
  // materialized Request. The cap must be exactly as strict on that surface: a 100-byte body on a
  // 10-byte route is a 413 before the handler ever sees a value.
  let handlerValue: unknown
  const app = server({ maxBodyBytes: 10 }).post("/direct", async (c) => {
    handlerValue = await c.req.json()
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/direct`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "a".repeat(100) }),
  })
  expect(res.status).toBe(413)
  expect(handlerValue).toBeUndefined()
})

test("SECURITY: an over-cap CHUNKED body is capped mid-stream on a direct c.req read", async () => {
  // No Content-Length → the cap's raw `body` must still be the LIVE stream, so the streaming guard
  // aborts once the running byte count passes the cap. Buffering first and checking after would
  // defeat the very case the cap exists for.
  let capped: number | undefined
  let completed = false
  const app = server({ maxBodyBytes: 1024 }).post("/stream", async (c) => {
    try {
      await c.req.arrayBuffer()
      completed = true
    } catch (error) {
      if (error instanceof Response) capped = error.status
      throw error
    }
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const chunk = new Uint8Array(4096).fill(97)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let i = 0; i < 4; i++) controller.enqueue(chunk) // 16 KB > 1 KB cap
      controller.close()
    },
  })
  try {
    await fetch(`http://127.0.0.1:${running.port}/stream`, {
      method: "POST",
      body: stream,
      duplex: "half",
    } as RequestInit & { duplex: "half" })
  } catch {
    // A streaming client can see a reset when the server caps mid-upload - expected.
  }
  await Bun.sleep(50)
  expect(capped).toBe(413)
  expect(completed).toBe(false)
})

test("c.req.body replays after a direct c.req.json() instead of re-entering the capped readers", async () => {
  // The capped `body` getter reads the raw surface, and on the lazy source that surface must not
  // route back through `c.req` - which is the capped getter itself. A consumed body replays.
  const app = server().post("/twice", async (c) => {
    const parsed = (await c.req.json()) as { n: number }
    const body = c.req.body
    const replayed =
      body === null
        ? ""
        : new TextDecoder().decode((await new Response(body).bytes()) as Uint8Array)
    return { parsed, replayed }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/twice`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ n: 7 }),
  })
  expect(await res.json()).toEqual({ parsed: { n: 7 }, replayed: '{"n":7}' })
})

test("c.req.json() is complete after a non-body member already materialized the Request", async () => {
  // Reading a non-body member (`bodyUsed`) builds the real Request and hands it the body stream. The
  // cap's raw readers must then drain THAT stream rather than re-listening on the node request,
  // which would split the body between two readers.
  const app = server().post("/late", (c) => {
    void c.req.bodyUsed
    return c.req.json()
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/late`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ hello: "world" }),
  })
  expect(await res.json()).toEqual({ hello: "world" })
})

test("SECURITY: c.req.clone() inherits the route cap on the lazy source", async () => {
  // A clone must not mint an uncapped escape hatch: the same 413 applies to the copy.
  let cloneStatus: number | undefined
  const app = server({ maxBodyBytes: 10 }).post("/clone", async (c) => {
    try {
      await c.req.clone().text()
    } catch (error) {
      if (error instanceof Response) cloneStatus = error.status
      throw error
    }
    return { ok: true }
  })
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })

  const res = await fetch(`http://127.0.0.1:${running.port}/clone`, {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "x".repeat(100),
  })
  expect(res.status).toBe(413)
  expect(cloneStatus).toBe(413)
})

test("a thrown Response ships the c.set state queued before it, as a returned one does", async () => {
  // Write-guarded headers, as `Response.redirect()` has on Node (Bun leaves them writable).
  class GuardedHeaders extends Headers {
    override append(): void {
      throw new TypeError("immutable")
    }
    override set(): void {
      throw new TypeError("immutable")
    }
  }
  const redirect = (guarded: boolean): Response => {
    const response = new Response(null, { status: 303, headers: { location: "/home" } })
    if (guarded) {
      Object.defineProperty(response, "headers", {
        value: new GuardedHeaders({ location: "/home" }),
      })
    }
    return response
  }
  const app = server()
    .get("/thrown", (c) => {
      c.set.cookie("sid", "abc")
      c.set.headers["x-from-set"] = "1"
      throw redirect(false)
    })
    .get("/returned", (c) => {
      c.set.cookie("sid", "abc")
      return redirect(false)
    })
    .get("/thrown-guarded", (c) => {
      c.set.cookie("sid", "abc")
      c.set.headers["x-from-set"] = "1"
      throw redirect(true)
    })
    .get("/returned-guarded", (c) => {
      c.set.cookie("sid", "abc")
      return redirect(true)
    })

  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  for (const path of ["/thrown", "/returned", "/thrown-guarded", "/returned-guarded"]) {
    const res = await fetch(`http://127.0.0.1:${running.port}${path}`, { redirect: "manual" })
    expect(res.status).toBe(303)
    expect(res.headers.get("location")).toBe("/home")
    expect(res.headers.get("x-from-set")).toBe(path.startsWith("/thrown") ? "1" : null)
    expect(res.headers.getSetCookie()).toEqual(["sid=abc; Path=/; HttpOnly; Secure; SameSite=Lax"])
  }
})
