import { expect, test } from "bun:test"
import { plainError } from "@nifrajs/kit/edge-kit"
import { INSTALL_RESPONSE_OBSERVER, withResponseObserver } from "@nifrajs/kit/response-observer"
import { replacedRequestOf, requestLocal } from "@nifrajs/kit/server/request-local"
import { TRUSTED_ORIGINS } from "@nifrajs/kit/web-hooks"
import { type EdgeMiddleware, notFound, type StandardSchemaV1, server } from "../src/full.ts"

const stringBody: StandardSchemaV1<string> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "expected string" }] },
  },
}

const asyncStringBody: StandardSchemaV1<string> = {
  "~standard": {
    version: 1,
    vendor: "test",
    async validate(value) {
      if (value === "throw") throw new Error("async validator boom")
      if (value === "early") throw new Response("validator early", { status: 418 })
      return typeof value === "string"
        ? { value: value.toUpperCase() }
        : { issues: [{ message: "expected string" }] }
    },
  },
}

const syncThrowBody: StandardSchemaV1<string> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate() {
      throw new Error("sync validator boom")
    },
  },
}

test("full edge server supports derive, beforeHandle, afterHandle, around, decorate, group, and onResponse", async () => {
  const order: string[] = []
  const app = server()
    .onResponse((res) => {
      const next = new Response(res.body, res)
      next.headers.set("x-edge-full", "1")
      return next
    })
    .decorate("appName", "edge-full")
    .group("/api", (g) =>
      g
        .derive((c) => {
          order.push("derive")
          if (c.header("x-derive-early")) return new Response("derive-stop", { status: 401 })
          if (c.header("x-derive-result")) return plainError(402, "payment_required")
          return { caller: c.header("x-caller") ?? "anon" }
        })
        .beforeHandle((c) => {
          order.push("before")
          return c.header("x-deny") ? new Response("denied", { status: 403 }) : undefined
        })
        .around(async (c, next) => {
          order.push("around-1-in")
          if (c.header("x-double-next")) {
            await next()
            return next()
          }
          if (c.header("x-around-value")) return { short: true }
          const res = await next()
          order.push("around-1-out")
          return res
        })
        .afterHandle((res) => {
          order.push("after")
          return typeof res === "object" && res !== null ? { ...res, after: true } : res
        })
        .get("/hello", (c) => {
          order.push("handler")
          c.set.status = 201
          c.set.headers["x-set-status"] = String(c.set.status)
          return {
            caller: Reflect.get(c, "caller"),
            appName: Reflect.get(c, "appName"),
            q: c.query().q ?? null,
            hasSignal: c.signal instanceof AbortSignal,
            sameReq: c.req === c.request,
          }
        })
        .get("/", () => ({ root: true })),
    )

  const ok = await app.fetch(
    new Request("https://edge.test/api/hello?q=yes", { headers: { "x-caller": "ada" } }),
  )
  expect(ok.status).toBe(201)
  expect(ok.headers.get("x-edge-full")).toBe("1")
  expect(ok.headers.get("x-set-status")).toBe("201")
  expect(await ok.json()).toEqual({
    caller: "ada",
    appName: "edge-full",
    q: "yes",
    hasSignal: true,
    sameReq: true,
    after: true,
  })
  expect(order).toEqual(["around-1-in", "derive", "before", "handler", "after", "around-1-out"])

  const rootRes = await app.fetch(new Request("https://edge.test/api"))
  expect(rootRes.status).toBe(200)
  expect(await rootRes.json()).toEqual({ root: true, after: true })

  const denied = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-deny": "1" } }),
  )
  expect(denied.status).toBe(403)
  expect(denied.headers.get("x-edge-full")).toBe("1")

  const deriveEarly = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-derive-early": "1" } }),
  )
  expect(deriveEarly.status).toBe(401)

  const deriveResult = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-derive-result": "1" } }),
  )
  expect(deriveResult.status).toBe(402)

  const aroundVal = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-around-value": "1" } }),
  )
  expect(aroundVal.status).toBe(200)
  expect(await aroundVal.json()).toEqual({ short: true })

  const doubleNext = await app.fetch(
    new Request("https://edge.test/api/hello", { headers: { "x-double-next": "1" } }),
  )
  expect(doubleNext.status).toBe(500)
})

test("full edge server bare and hookless lanes handle sync/async, body schemas, form guard, and errors", async () => {
  const logs: string[] = []
  const logger = {
    error(msg: string) {
      logs.push(msg)
    },
  }

  const app = server({
    maxBodyBytes: 64,
    formOrigins: ["https://ok.test"],
    logger,
    errorLogDetail: "message",
    notFound: notFound(
      async ({ pathname }) => new Response(`async-miss:${pathname}`, { status: 404 }),
    ),
  })
    .responseHeaders({ "x-static": "a" })
    .responseHeaders({ "x-static-2": "b" })
    .get("/bare-sync", () => ({ ok: 1 }))
    .get("/bare-undef", () => undefined)
    .get("/bare-res", () => new Response("raw", { status: 202 }))
    .get("/bare-result", () => plainError(409, "conflict"))
    .get("/bare-async", async () => ({ ok: 2 }))
    .get("/bare-throw-sync", () => {
      throw new Error("sync fail")
    })
    .get("/bare-throw-res", () => {
      throw new Response("thrown", { status: 418 })
    })
    .get("/bare-throw-result", () => {
      throw plainError(429, "rate_limited")
    })
    .get("/bare-throw-async", async () => {
      throw new Error("async fail")
    })
    .get("/bare-bad-json", () => {
      const cycle: Record<string, unknown> = {}
      cycle.self = cycle
      return cycle
    })
    .get("/opt/:id?", (c) => ({ id: c.params.id ?? "none" }))
    .post("/form-hookless", async (c) => ({ text: await c.request.text() }))
    .post("/schema-sync", { body: stringBody }, (c) => ({ body: c.body }))
    .post("/schema-async", { body: asyncStringBody }, async (c) => {
      if (c.body === "HANDLER_FAIL") throw new Error("handler fail")
      return { body: c.body }
    })
    .post("/schema-sync-throw", { body: syncThrowBody }, () => ({ ok: true }))
    .post("/schema-handler-sync-throw", { body: stringBody }, () => {
      throw new Error("sync handler fail")
    })
    .register("PUT", "/registered", { body: stringBody }, (c) => ({ put: c.body }))
    .onStopping(() => {})

  expect(app.routes().length).toBeGreaterThanOrEqual(17)
  expect(app.routes().some((r) => r.path === "/registered" && r.schema?.body === stringBody)).toBe(
    true,
  )

  expect(await (await app.fetch(new Request("https://edge.test/bare-sync"))).json()).toEqual({
    ok: 1,
  })
  const bareUndef = await app.fetch(new Request("https://edge.test/bare-undef"))
  expect(bareUndef.status).toBe(204)
  expect(bareUndef.headers.get("x-static")).toBe("a")
  expect(bareUndef.headers.get("x-static-2")).toBe("b")

  expect((await app.fetch(new Request("https://edge.test/bare-res"))).status).toBe(202)
  expect((await app.fetch(new Request("https://edge.test/bare-result"))).status).toBe(409)
  expect(await (await app.fetch(new Request("https://edge.test/bare-async"))).json()).toEqual({
    ok: 2,
  })
  expect((await app.fetch(new Request("https://edge.test/bare-throw-sync"))).status).toBe(500)
  expect((await app.fetch(new Request("https://edge.test/bare-throw-res"))).status).toBe(418)
  expect((await app.fetch(new Request("https://edge.test/bare-throw-result"))).status).toBe(429)
  expect((await app.fetch(new Request("https://edge.test/bare-throw-async"))).status).toBe(500)
  expect((await app.fetch(new Request("https://edge.test/bare-bad-json"))).status).toBe(500)
  expect(logs.length).toBeGreaterThanOrEqual(3)

  // Optional params, 405, async 404, malformed path
  expect(await (await app.fetch(new Request("https://edge.test/opt"))).json()).toEqual({
    id: "none",
  })
  expect(await (await app.fetch(new Request("https://edge.test/opt/7"))).json()).toEqual({
    id: "7",
  })
  expect(
    (await app.fetch(new Request("https://edge.test/bare-sync", { method: "DELETE" }))).status,
  ).toBe(405)
  const miss = await app.fetch(new Request("https://edge.test/missing"))
  expect(miss.status).toBe(404)
  expect(await miss.text()).toBe("async-miss:/missing")
  expect((await app.fetch(new Request("https://edge.test/opt/%E0%A4%A"))).status).toBe(400)

  // Hookless cross-site form guard
  const formDenied = await app.fetch(
    new Request("https://edge.test/form-hookless", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.test",
      },
      body: "k=v",
    }),
  )
  expect(formDenied.status).toBe(403)
  const formAllowed = await app.fetch(
    new Request("https://edge.test/form-hookless", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://ok.test",
      },
      body: "k=v",
    }),
  )
  expect(await formAllowed.json()).toEqual({ text: "k=v" })

  // Hookless body schema sync/async + error paths
  const syncOk = await app.fetch(
    new Request("https://edge.test/schema-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("hello"),
    }),
  )
  expect(await syncOk.json()).toEqual({ body: "hello" })

  const badJson = await app.fetch(
    new Request("https://edge.test/schema-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    }),
  )
  expect(badJson.status).toBe(400)
  expect(badJson.headers.get("x-static")).toBe("a")

  const badVal = await app.fetch(
    new Request("https://edge.test/schema-sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(42),
    }),
  )
  expect(badVal.status).toBe(422)

  const asyncOk = await app.fetch(
    new Request("https://edge.test/schema-async", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("yo"),
    }),
  )
  expect(await asyncOk.json()).toEqual({ body: "YO" })

  const asyncHandlerFail = await app.fetch(
    new Request("https://edge.test/schema-async", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("handler_fail"),
    }),
  )
  expect(asyncHandlerFail.status).toBe(500)

  const asyncValidatorThrow = await app.fetch(
    new Request("https://edge.test/schema-async", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("throw"),
    }),
  )
  expect(asyncValidatorThrow.status).toBe(500)

  const syncValidatorThrow = await app.fetch(
    new Request("https://edge.test/schema-sync-throw", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("x"),
    }),
  )
  expect(syncValidatorThrow.status).toBe(500)

  const syncHandlerThrow = await app.fetch(
    new Request("https://edge.test/schema-handler-sync-throw", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("x"),
    }),
  )
  expect(syncHandlerThrow.status).toBe(500)
})

test("full edge server bare path without static headers covers direct finalizeValue fast path and default 404", async () => {
  const app = server()
    .get("/u", () => undefined)
    .get("/r", () => new Response("direct", { status: 200 }))
    .get("/rr", () => plainError(410, "gone"))
    .get("/j", () => ({ a: 1 }))
    .post("/s", { body: stringBody }, (c) => ({ s: c.body }))
  expect((await app.fetch(new Request("https://edge.test/u"))).status).toBe(204)
  expect(await (await app.fetch(new Request("https://edge.test/r"))).text()).toBe("direct")
  expect((await app.fetch(new Request("https://edge.test/rr"))).status).toBe(410)
  expect(await (await app.fetch(new Request("https://edge.test/j"))).json()).toEqual({ a: 1 })
  expect((await app.fetch(new Request("https://edge.test/missing"))).status).toBe(404)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/s", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{bad",
        }),
      )
    ).status,
  ).toBe(400)
})

test("full edge server authenticate(), onRequest(), onError(), and lifecycle body validation", async () => {
  const seenHeaders: string[] = []
  const app = server()
    .onRequest((req) => {
      const url = new URL(req.url)
      if (url.pathname === "/rewrite") {
        return new Request("https://edge.test/protected", { headers: req.headers })
      }
      if (url.pathname === "/short") return new Response("short-req", { status: 200 })
      if (url.pathname === "/req-throw") throw new Error("onRequest fail")
      return undefined
    })
    .onError((err, c) => {
      if (c.header("x-err-throw-res")) throw new Response("err-res", { status: 418 })
      if (c.header("x-err-throw-plain")) throw new Error("hook crash")
      if (err instanceof Error && err.message === "handled") return { caught: err.message }
      return undefined
    })
    .authenticate({
      id: "bearer",
      run(input) {
        input.headers.forEach((_v, k) => {
          seenHeaders.push(k)
        })
        const mode = input.headers.get("x-auth")
        if (input.headers.has("x-auth-crash")) throw new Error("auth down")
        if (mode === "ok") return { kind: "authenticated", principal: { sub: "u1" } }
        if (mode === "forbidden") return { kind: "rejected", reason: "forbidden" }
        if (mode === "unavailable") return { kind: "rejected", reason: "unavailable" }
        if (mode === "custom") {
          return { kind: "rejected", response: new Response("custom-deny", { status: 407 }) }
        }
        if (mode === "invalid") {
          return JSON.parse('{"kind":"bogus"}')
        }
        return { kind: "rejected" }
      },
    })
    .get("/protected", (c) => ({ principal: c.principal }))
    .get("/err", (c) => {
      if (c.header("x-handled")) throw new Error("handled")
      throw new Error("unhandled")
    })
    .post("/lc-form", async (c) => ({ body: await c.request.text() }))
    .post("/lc-body", { body: asyncStringBody }, (c) => ({
      body: c.body,
      principal: c.principal,
    }))

  // Authenticate validation guards
  // @ts-expect-error exercise runtime guard
  expect(() => server().authenticate(null)).toThrow(TypeError)
  expect(() => server().authenticate({ id: "   ", run: () => ({ kind: "rejected" }) })).toThrow(
    TypeError,
  )

  // onRequest rewrite, short-circuit, and throw
  const rewritten = await app.fetch(
    new Request("https://edge.test/rewrite", { headers: { "x-auth": "ok" } }),
  )
  expect(rewritten.status).toBe(200)
  expect(await rewritten.json()).toEqual({ principal: { sub: "u1" } })
  expect(seenHeaders.length).toBeGreaterThan(0)

  expect(await (await app.fetch(new Request("https://edge.test/short"))).text()).toBe("short-req")
  expect((await app.fetch(new Request("https://edge.test/req-throw"))).status).toBe(500)

  // Authenticate rejection variants + crash -> 503 auth_unavailable
  expect((await app.fetch(new Request("https://edge.test/protected"))).status).toBe(401)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/protected", { headers: { "x-auth": "forbidden" } }),
      )
    ).status,
  ).toBe(403)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/protected", { headers: { "x-auth": "unavailable" } }),
      )
    ).status,
  ).toBe(503)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/protected", { headers: { "x-auth": "custom" } }),
      )
    ).status,
  ).toBe(407)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/protected", { headers: { "x-auth": "invalid" } }),
      )
    ).status,
  ).toBe(503)
  expect(
    (
      await app.fetch(
        new Request("https://edge.test/protected", { headers: { "x-auth-crash": "1" } }),
      )
    ).status,
  ).toBe(503)

  // onError handling, throwing Response, throwing plain Error
  const caught = await app.fetch(
    new Request("https://edge.test/err", { headers: { "x-auth": "ok", "x-handled": "1" } }),
  )
  expect(await caught.json()).toEqual({ caught: "handled" })
  const errThrowRes = await app.fetch(
    new Request("https://edge.test/err", {
      headers: { "x-auth": "ok", "x-err-throw-res": "1" },
    }),
  )
  expect(errThrowRes.status).toBe(418)
  const errThrowPlain = await app.fetch(
    new Request("https://edge.test/err", {
      headers: { "x-auth": "ok", "x-err-throw-plain": "1" },
    }),
  )
  expect(errThrowPlain.status).toBe(500)

  // Lifecycle cross-site form guard + body schema paths
  const lcFormDenied = await app.fetch(
    new Request("https://edge.test/lc-form", {
      method: "POST",
      headers: {
        "x-auth": "ok",
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.test",
      },
      body: "a=1",
    }),
  )
  expect(lcFormDenied.status).toBe(403)

  const lcBodyOk = await app.fetch(
    new Request("https://edge.test/lc-body", {
      method: "POST",
      headers: { "x-auth": "ok", "content-type": "application/json" },
      body: JSON.stringify("hello"),
    }),
  )
  expect(await lcBodyOk.json()).toEqual({ body: "HELLO", principal: { sub: "u1" } })

  const lcBodyInvalidJson = await app.fetch(
    new Request("https://edge.test/lc-body", {
      method: "POST",
      headers: { "x-auth": "ok", "content-type": "application/json" },
      body: "{bad",
    }),
  )
  expect(lcBodyInvalidJson.status).toBe(400)

  const lcBodyInvalidSchema = await app.fetch(
    new Request("https://edge.test/lc-body", {
      method: "POST",
      headers: { "x-auth": "ok", "content-type": "application/json" },
      body: JSON.stringify(99),
    }),
  )
  expect(lcBodyInvalidSchema.status).toBe(422)

  const lcBodyThrow = await app.fetch(
    new Request("https://edge.test/lc-body", {
      method: "POST",
      headers: { "x-auth": "ok", "content-type": "application/json" },
      body: JSON.stringify("throw"),
    }),
  )
  expect(lcBodyThrow.status).toBe(500)
})

test("full edge server use(), response observers, trusted origins, group(), and merge()", async () => {
  const finalized: number[] = []
  const logs: string[] = []
  let pluginCalls = 0
  const namedPlugin = Object.assign(
    (app: ReturnType<typeof server>) => {
      pluginCalls++
      return app.get("/from-plugin", () => ({ plugin: true }))
    },
    { pluginName: "demo-plugin" },
  )

  const trustedMw: EdgeMiddleware = {
    name: "trusted-mw",
    responseHeaders: { "x-mw": "1" },
    onRequest: () => undefined,
    around: (_c, next) => next(),
    beforeHandle: () => undefined,
    afterHandle: (res) => res,
    onResponse: (res) => res,
    onResponseFinalized: (outcome) => {
      finalized.push(outcome.response.status)
    },
    onError: () => undefined,
  }
  Object.defineProperty(trustedMw, TRUSTED_ORIGINS, {
    value: (origin: string) => origin === "https://trusted.test",
  })

  const observerMw: EdgeMiddleware = withResponseObserver({
    name: "obs-mw",
    onResponseHeaders(headers) {
      headers.set("x-obs", "yes")
    },
    onResponseBody(body) {
      return typeof body === "string" ? body : undefined
    },
    renderBody() {
      throw new Error("render boom")
    },
    onResponseRaw(res) {
      return res
    },
  })

  const sub = server()
    .onRequest(() => undefined)
    .responseHeaders({ "x-sub": "1" })
    .onResponse((res) => res)
    .onResponseFinalized((o) => {
      finalized.push(o.response.status)
    })
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody: (b) => b,
      }),
    )
    .get("/merged", () => ({ merged: true }))

  const app = server({
    formOrigins: (origin) => origin === "https://fn-allowed.test",
    logger: {
      error(msg) {
        logs.push(msg)
      },
    },
  })
    .use(namedPlugin)
    .use(namedPlugin)
    .use(trustedMw)
    .use(trustedMw)
    .responseHeaders({ "x-after-onres": "1" })
    .use(observerMw)
    .post("/trusted-form", async (c) => ({ ok: await c.request.text() }))
    .group("/scoped", (g) =>
      g
        .onRequest(() => undefined)
        .responseHeaders({ "x-scoped": "1" })
        .onResponse((res) => res)
        .onResponseFinalized((o) => {
          finalized.push(o.response.status)
        })
        .use(
          withResponseObserver<EdgeMiddleware>({
            onResponseBody: (b) => b,
          }),
        )
        .get("/item", () => ({ scoped: true })),
    )
    .merge(sub)

  expect(pluginCalls).toBe(1)

  const fromPlugin = await app.fetch(new Request("https://edge.test/from-plugin"))
  expect(fromPlugin.status).toBe(200)
  expect(fromPlugin.headers.get("x-obs")).toBe("yes")
  expect(fromPlugin.headers.get("x-after-onres")).toBe("1")
  expect(fromPlugin.headers.get("x-scoped")).toBeNull()

  const scopedRes = await app.fetch(new Request("https://edge.test/scoped/item"))
  expect(scopedRes.status).toBe(200)
  expect(scopedRes.headers.get("x-scoped")).toBe("1")

  const mergedRes = await app.fetch(new Request("https://edge.test/merged"))
  expect(mergedRes.status).toBe(200)
  expect(mergedRes.headers.get("x-sub")).toBe("1")

  // Trusted origin via TRUSTED_ORIGINS + function formOrigins
  const trustedForm = await app.fetch(
    new Request("https://edge.test/trusted-form", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://trusted.test",
      },
      body: "ok=1",
    }),
  )
  expect(trustedForm.status).toBe(200)
  const fnAllowedForm = await app.fetch(
    new Request("https://edge.test/trusted-form", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://fn-allowed.test",
      },
      body: "ok=2",
    }),
  )
  expect(fnAllowedForm.status).toBe(200)
  expect(finalized.length).toBeGreaterThan(0)

  // renderBody fast-path failure logs via logger and falls back to onResponseBody
  const renderApp = server({
    logger: {
      error(msg) {
        logs.push(msg)
      },
    },
  })
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody: (b) => b,
        renderBody() {
          throw new Error("render boom")
        },
      }),
    )
    .get("/render", () => ({ ok: true }))
  expect((await renderApp.fetch(new Request("https://edge.test/render"))).status).toBe(200)
  expect(logs.some((m) => m.includes("render-time body hook failed"))).toBe(true)

  // Guard errors for invalid observer runtime, missing observer, invalid group prefix/builder/path
  const badObserver: EdgeMiddleware = {}
  Object.defineProperty(badObserver, INSTALL_RESPONSE_OBSERVER, { value: {} })
  const nullObserver: EdgeMiddleware = {}
  Object.defineProperty(nullObserver, INSTALL_RESPONSE_OBSERVER, { value: null })
  const primObserver: EdgeMiddleware = {}
  Object.defineProperty(primObserver, INSTALL_RESPONSE_OBSERVER, { value: "bad" })
  expect(() => server().use(badObserver)).toThrow(TypeError)
  expect(() => server().use(nullObserver)).toThrow(TypeError)
  expect(() => server().use(primObserver)).toThrow(TypeError)
  expect(() => server().use({ onResponseHeaders: () => {} })).toThrow(TypeError)
  expect(() => server().group("no-slash", (g) => g)).toThrow()
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: exercise runtime guard
  expect(() => server().group("/ok", () => server() as never)).toThrow(TypeError)
  expect(() => server().group("/ok", (g) => g.get("relative", () => "x"))).toThrow()
})

test("full edge server enforces caps, platform bindings, protoPoisoning, middleware effects, and group/merge isolation", async () => {
  expect(() => server({ maxBodyBytes: -1 })).toThrow()
  // @ts-expect-error exercise runtime guard
  expect(() => server().authenticate("bad")).toThrow(TypeError)
  // @ts-expect-error exercise runtime guard
  expect(() => server().authenticate({ id: "x" })).toThrow(TypeError)

  const anyObj: StandardSchemaV1<unknown> = {
    "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) },
  }
  const undefVal: StandardSchemaV1<unknown> = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: undefined }) },
  }

  // Platform bindings + default waitUntil + unauthenticated principal absence + direct body cap
  const waited: Promise<unknown>[] = []
  const platApp = server<{ flag: string }>({ maxBodyBytes: 64 })
    .get("/plat", (c) => {
      c.waitUntil(Promise.resolve("bg"))
      return {
        env: c.env,
        ip: c.clientIp,
        principal: c.principal ?? null,
      }
    })
    .post("/cap", async (c) => ({ text: await c.request.text() }))
    .post("/proto", { body: anyObj }, (c) => ({ body: c.body }))
    .post("/undef", { body: undefVal }, () => ({ ok: true }))

  const platRes = await platApp.fetch(new Request("https://edge.test/plat"), {
    env: { flag: "on" },
    clientIp: "1.2.3.4",
    waitUntil: (p) => waited.push(p),
  })
  expect(await platRes.json()).toEqual({
    env: { flag: "on" },
    ip: "1.2.3.4",
    principal: null,
  })
  expect(waited.length).toBe(1)

  // Fallback waitUntil when platform omitted
  const noPlat = await platApp.fetch(new Request("https://edge.test/plat"))
  expect(await noPlat.json()).toEqual({ principal: null })

  // Unvalidated POST caps direct body reads
  expect(
    (
      await platApp.fetch(
        new Request("https://edge.test/cap", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "x".repeat(70),
        }),
      )
    ).status,
  ).toBe(413)

  // protoPoisoning reject vs strip + undefined validator output
  expect(
    (
      await platApp.fetch(
        new Request("https://edge.test/proto", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"__proto__":{"a":1},"ok":1}',
        }),
      )
    ).status,
  ).toBe(400)
  const stripFull = server({ protoPoisoning: "strip" }).post("/proto", { body: anyObj }, (c) => ({
    hasProto: typeof c.body === "object" && c.body !== null && Object.hasOwn(c.body, "__proto__"),
    ok: typeof c.body === "object" && c.body !== null ? Reflect.get(c.body, "ok") : undefined,
  }))
  expect(
    await (
      await stripFull.fetch(
        new Request("https://edge.test/proto", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"__proto__":{"a":1},"ok":1}',
        }),
      )
    ).json(),
  ).toEqual({ hasProto: false, ok: 1 })
  expect(
    (
      await platApp.fetch(
        new Request("https://edge.test/undef", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "1",
        }),
      )
    ).status,
  ).toBe(422)

  // Unnamed plugins/middleware run every time; every middleware hook has observable effect
  const mwEvents: string[] = []
  let unnamedRuns = 0
  const mwApp = server()
    .use((a) => {
      unnamedRuns++
      return a
    })
    .use((a) => {
      unnamedRuns++
      return a
    })
    .use({
      onRequest(req) {
        mwEvents.push(`req:${new URL(req.url).pathname}`)
        return undefined
      },
      async around(_c, next) {
        mwEvents.push("around")
        return next()
      },
      beforeHandle() {
        mwEvents.push("before")
        return undefined
      },
      afterHandle(res) {
        mwEvents.push("after")
        return res
      },
      onResponse(res) {
        mwEvents.push("onRes")
        const next = new Response(res.body, res)
        next.headers.set("x-mw-res", "1")
        return next
      },
      responseHeaders: { "x-mw-static": "1" },
      onResponseFinalized(o) {
        mwEvents.push(`fin:${o.response.status}`)
      },
      onError(err) {
        mwEvents.push("onErr")
        return err instanceof Error && err.message === "mw-err" ? { recovered: true } : undefined
      },
    })
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseRaw(res) {
          const next = new Response(res.body, res)
          next.headers.set("x-raw", "1")
          return next
        },
      }),
    )
    .get("/ok", () => ({ ok: true }))
    .get("/raw", () => new Response("raw-body"))
    .get("/fail", () => {
      throw new Error("mw-err")
    })
    .get("/throw-res", () => {
      throw new Response("lc-thrown", { status: 418 })
    })
    .get("/throw-rr", () => {
      throw plainError(429, "lc_limit")
    })

  expect(unnamedRuns).toBe(2)
  const mwOk = await mwApp.fetch(new Request("https://edge.test/ok"))
  expect(mwOk.headers.get("x-mw-res")).toBe("1")
  expect(mwOk.headers.get("x-mw-static")).toBe("1")
  expect(mwEvents).toEqual(["req:/ok", "around", "before", "after", "onRes", "fin:200"])

  const mwRaw = await mwApp.fetch(new Request("https://edge.test/raw"))
  expect(mwRaw.headers.get("x-raw")).toBe("1")

  const mwFail = await mwApp.fetch(new Request("https://edge.test/fail"))
  expect(await mwFail.json()).toEqual({ recovered: true })
  expect(mwEvents).toContain("onErr")

  expect((await mwApp.fetch(new Request("https://edge.test/throw-res"))).status).toBe(418)
  expect((await mwApp.fetch(new Request("https://edge.test/throw-rr"))).status).toBe(429)

  // Lifecycle logger records unhandled errors and honors errorLogDetail
  const lcLogs: Array<{ msg: string; fields?: Record<string, unknown> | undefined }> = []
  const logApp = server({
    errorLogDetail: "none",
    logger: {
      error(msg, fields) {
        lcLogs.push({ msg, fields })
      },
    },
  })
    .beforeHandle(() => undefined)
    .get("/boom", () => {
      throw new Error("secret-detail")
    })
  expect((await logApp.fetch(new Request("https://edge.test/boom"))).status).toBe(500)
  expect(lcLogs.length).toBe(1)
  expect(JSON.stringify(lcLogs[0])).not.toContain("secret-detail")

  // Group inheritance + prefix isolation + merge hook/route propagation
  const scopeTrace: string[] = []
  let namedGroupPluginCalls = 0
  const namedGroupPlugin = Object.assign(
    (a: ReturnType<typeof server>) => {
      namedGroupPluginCalls++
      return a
    },
    { pluginName: "parent-once" },
  )
  const parent = server({ maxBodyBytes: 8 })
    .use(namedGroupPlugin)
    .authenticate({
      id: "p-auth",
      run: () => ({ kind: "authenticated", principal: "p1" }),
    })
    .derive(() => ({ inherited: true }))
    .beforeHandle(() => {
      scopeTrace.push("p-before")
      return undefined
    })
    .afterHandle((r) => {
      scopeTrace.push("p-after")
      return r
    })
    .around((_c, next) => {
      scopeTrace.push("p-around")
      return next()
    })
    .onError((err) =>
      err instanceof Error && err.message === "g-err" ? { gCaught: true } : undefined,
    )
    .get("/outside", () => ({ out: true }))
    .group("/in", (g) =>
      g
        .use(namedGroupPlugin)
        .onRequest(() => {
          scopeTrace.push("g-onReq")
          return undefined
        })
        .onResponse((res) => {
          scopeTrace.push("g-onRes")
          const next = new Response(res.body, res)
          next.headers.set("x-in", "1")
          return next
        })
        .onResponseFinalized(() => {
          scopeTrace.push("g-fin")
        })
        .get("/ok", (c) => ({ p: c.principal, inh: Reflect.get(c, "inherited") }))
        .get("/err", () => {
          throw new Error("g-err")
        }),
    )

  expect(namedGroupPluginCalls).toBe(1)
  expect(parent.routes().some((r) => r.path === "/in/ok")).toBe(true)

  // Outside request must NOT trigger group's onRequest, onResponse, or onResponseFinalized
  scopeTrace.length = 0
  const outRes = await parent.fetch(new Request("https://edge.test/outside"))
  expect(outRes.headers.get("x-in")).toBeNull()
  expect(scopeTrace).not.toContain("g-onReq")
  expect(scopeTrace).not.toContain("g-onRes")
  expect(scopeTrace).not.toContain("g-fin")

  // Inside request triggers both inherited parent hooks and group hooks
  scopeTrace.length = 0
  const inRes = await parent.fetch(new Request("https://edge.test/in/ok"))
  expect(inRes.headers.get("x-in")).toBe("1")
  expect(await inRes.json()).toEqual({ p: "p1", inh: true })
  expect(scopeTrace).toEqual(["g-onReq", "p-around", "p-before", "p-after", "g-onRes", "g-fin"])

  const inErr = await parent.fetch(new Request("https://edge.test/in/err"))
  expect(await inErr.json()).toEqual({ gCaught: true })

  // Merge propagates routes, onRequest, onResponse, onResponseFinalized
  const mergeTrace: string[] = []
  const child = server()
    .onRequest(() => {
      mergeTrace.push("m-req")
      return undefined
    })
    .onResponse((res) => {
      mergeTrace.push("m-res")
      return res
    })
    .onResponseFinalized(() => {
      mergeTrace.push("m-fin")
    })
    .get("/m", () => ({ m: 1 }))
  const host = server().merge(child)
  expect(host.routes().some((r) => r.path === "/m")).toBe(true)
  expect(await (await host.fetch(new Request("https://edge.test/m"))).json()).toEqual({ m: 1 })
  expect(mergeTrace).toEqual(["m-req", "m-res", "m-fin"])
})

test("full edge server covers sync notFound, authenticated mark, hookless schema onResponse, group/merge body observers, and lifecycle caps", async () => {
  const { isAuthenticatedRequest } = await import("@nifrajs/kit/auth")
  const undefVal: StandardSchemaV1<unknown> = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: undefined }) },
  }

  // Sync notFound + bare error without logger + renderBody throw without logger
  const noLogApp = server({
    notFound: notFound(({ pathname }) => new Response(`sync-miss:${pathname}`, { status: 404 })),
  })
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody: (b) => b,
        renderBody() {
          throw new Error("no-log-render")
        },
      }),
    )
    .get("/ok", () => ({ ok: true }))
    .get("/boom", () => {
      throw new Error("bare-no-log")
    })
  expect(await (await noLogApp.fetch(new Request("https://edge.test/absent"))).text()).toBe(
    "sync-miss:/absent",
  )
  expect((await noLogApp.fetch(new Request("https://edge.test/ok"))).status).toBe(200)
  expect((await noLogApp.fetch(new Request("https://edge.test/boom"))).status).toBe(500)

  // Hookless body-schema route with onResponse hook (sync + async)
  const hooklessOnRes = server()
    .onResponse((res) => {
      const next = new Response(res.body, res)
      next.headers.set("x-after-schema", "yes")
      return next
    })
    .post("/sync", { body: stringBody }, (c) => ({ v: c.body }))
    .post("/async", { body: asyncStringBody }, (c) => ({ v: c.body }))

  const hs = await hooklessOnRes.fetch(
    new Request("https://edge.test/sync", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("a"),
    }),
  )
  expect(hs.headers.get("x-after-schema")).toBe("yes")
  const ha = await hooklessOnRes.fetch(
    new Request("https://edge.test/async", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("b"),
    }),
  )
  expect(ha.headers.get("x-after-schema")).toBe("yes")

  // Group body observer + parent maxBodyBytes inheritance + merge body observer
  const mergedObs = server()
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody: (b) => (typeof b === "string" ? `${b}!` : b),
      }),
    )
    .get("/m-obs", () => ({ m: 1 }))

  const obsParent = server({ maxBodyBytes: 8 })
    .group("/g", (g) =>
      g
        .use(
          withResponseObserver<EdgeMiddleware>({
            onResponseBody: (b) => (typeof b === "string" ? `${b}?` : b),
          }),
        )
        .get("/obs", () => ({ g: 1 }))
        .post("/cap", async (c) => ({ t: await c.request.text() })),
    )
    .merge(mergedObs)

  expect(await (await obsParent.fetch(new Request("https://edge.test/g/obs"))).text()).toBe(
    '{"g":1}?!',
  )
  expect(await (await obsParent.fetch(new Request("https://edge.test/m-obs"))).text()).toBe(
    '{"m":1}!',
  )
  expect(
    (
      await obsParent.fetch(
        new Request("https://edge.test/g/cap", {
          method: "POST",
          headers: { "content-type": "text/plain" },
          body: "0123456789",
        }),
      )
    ).status,
  ).toBe(413)

  // Lifecycle: markAuthenticatedRequest, default rejected error code, derive null/primitive, unvalidated cap, undefined schema value
  const lcApp = server({ maxBodyBytes: 8 })
    .authenticate({
      id: "check",
      run: (input) =>
        input.headers.get("x-ok") === "1"
          ? { kind: "authenticated", principal: "u" }
          : { kind: "rejected" },
    })
    .derive(() => null)
    .get("/mark", (c) => ({ marked: isAuthenticatedRequest(c.request) }))
    .post("/cap", async (c) => ({ text: await c.request.text() }))
    .post("/undef", { body: undefVal }, () => ({ ok: true }))

  const rej = await lcApp.fetch(new Request("https://edge.test/mark"))
  expect(rej.status).toBe(401)
  expect(await rej.json()).toEqual({ ok: false, error: "unauthenticated" })

  const marked = await lcApp.fetch(
    new Request("https://edge.test/mark", { headers: { "x-ok": "1" } }),
  )
  expect(await marked.json()).toEqual({ marked: true })

  expect(
    (
      await lcApp.fetch(
        new Request("https://edge.test/cap", {
          method: "POST",
          headers: { "x-ok": "1", "content-type": "text/plain" },
          body: "0123456789",
        }),
      )
    ).status,
  ).toBe(413)

  expect(
    (
      await lcApp.fetch(
        new Request("https://edge.test/undef", {
          method: "POST",
          headers: { "x-ok": "1", "content-type": "application/json" },
          body: "1",
        }),
      )
    ).status,
  ).toBe(422)

  // responseHeaders before vs after onResponse ordering
  const seen: { before: string | null; after: string | null } = { before: null, after: null }
  const orderApp = server()
    .responseHeaders({ "x-before": "1" })
    .onResponse((res) => {
      seen.before = res.headers.get("x-before")
      seen.after = res.headers.get("x-after")
      return res
    })
    .responseHeaders({ "x-after": "1" })
    .get("/ord", () => ({ ok: true }))
  const ordRes = await orderApp.fetch(new Request("https://edge.test/ord"))
  expect(ordRes.headers.get("x-before")).toBe("1")
  expect(ordRes.headers.get("x-after")).toBe("1")
  expect(seen.before).toBe("1")
  expect(seen.after).toBeNull()

  // renderBody fast-path succeeds once (without re-running onResponseBody) and is skipped when not first
  let bodyHookCalls = 0
  const renderFirst = server()
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody(b) {
          bodyHookCalls++
          return typeof b === "string" ? `${b}-body` : b
        },
        renderBody(body) {
          return new TextEncoder().encode(`${body}-rendered`)
        },
      }),
    )
    .get("/r", () => ({ r: 1 }))
  expect(await (await renderFirst.fetch(new Request("https://edge.test/r"))).text()).toBe(
    '{"r":1}-rendered',
  )
  expect(bodyHookCalls).toBe(0)

  let renderSecondCalls = 0
  const renderSecond = server()
    .onResponse((res) => res)
    .use(
      withResponseObserver<EdgeMiddleware>({
        onResponseBody(b) {
          return typeof b === "string" ? `${b}-body` : b
        },
        renderBody() {
          renderSecondCalls++
          return new TextEncoder().encode("should-not-run")
        },
      }),
    )
    .get("/r", () => ({ r: 2 }))
  expect(await (await renderSecond.fetch(new Request("https://edge.test/r"))).text()).toBe(
    '{"r":2}-body',
  )
  expect(renderSecondCalls).toBe(0)

  // Named function plugin without pluginName runs twice; nifra:response-observer is re-applicable in group
  let fnPlugRuns = 0
  function namedFnPlugin(app: ReturnType<typeof server>) {
    fnPlugRuns++
    return app
  }
  let obsGroupRuns = 0
  const reApplicableObs = Object.assign(
    (app: ReturnType<typeof server>) => {
      obsGroupRuns++
      return app
    },
    { pluginName: "nifra:response-observer" },
  )
  server()
    .use(namedFnPlugin)
    .use(namedFnPlugin)
    .use(reApplicableObs)
    .group("/g", (g) => g.use(reApplicableObs))
  expect(fnPlugRuns).toBe(2)
  expect(obsGroupRuns).toBe(2)

  // Named middleware object is idempotent via arg.name (not arg.pluginName)
  let namedMwHits = 0
  const namedMw: EdgeMiddleware = {
    name: "idempotent-mw",
    onResponse(res) {
      namedMwHits++
      return res
    },
  }
  const mwDedupe = server()
    .use(namedMw)
    .use(namedMw)
    .get("/x", () => ({ ok: true }))
  expect((await mwDedupe.fetch(new Request("https://edge.test/x"))).status).toBe(200)
  expect(namedMwHits).toBe(1)
})

test("register() holds an unsafe route without a body schema to the form origin check", async () => {
  const post = () =>
    new Request("https://edge.test/p", {
      method: "POST",
      headers: { origin: "https://evil.test", "content-type": "application/x-www-form-urlencoded" },
      body: "a=1",
    })
  for (const method of ["POST", "PUT", "PATCH", "DELETE"] as const) {
    const app = server().register(method, "/p", undefined, () => "ran")
    expect((await app.fetch(new Request(post(), { method }))).status).toBe(403)
  }
  const open = server({ formOrigins: ["https://evil.test"] }).register(
    "POST",
    "/p",
    undefined,
    () => "ran",
  )
  expect((await open.fetch(post())).status).toBe(200)
})

test("merge() inside a group is refused instead of publishing outside the prefix", () => {
  const other = server().get("/secret", () => "ok")
  expect(() => server().group("/api", (g) => g.merge(other))).toThrow("merge() inside a group")
})

test("a decoration that names a context accessor fails the request, not fetch()", async () => {
  const app = server()
    .decorate("request", 1)
    .get("/", () => "ok")
  expect((await app.fetch(new Request("https://edge.test/"))).status).toBe(500)
})

test("state keyed on the arriving request is reachable after onRequest replaces it", async () => {
  const slot = requestLocal<string>()
  const seen: unknown[] = []
  const app = server()
    .onRequest((req) => {
      slot.set(req, "arrived")
      return undefined
    })
    .onRequest((req) => new Request(req.url.replace("/old", "/new"), req))
    .onResponse((res, req) => {
      seen.push(replacedRequestOf(req)?.url, slot.get(req))
      return res
    })
    .post("/new", (c) => ({ held: slot.get(c.req) }))
  const res = await app.fetch(new Request("http://t.test/old", { method: "POST", body: "{}" }))
  expect(await res.json()).toEqual({ held: "arrived" })
  expect(seen).toEqual(["http://t.test/old", "arrived"])
})
