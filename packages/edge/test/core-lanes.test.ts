import { expect, test } from "bun:test"
import { notFound, type StandardSchemaV1, server } from "../src/index.ts"
import { slicePathname } from "../src/shared.ts"

const stringBody: StandardSchemaV1<string> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "string" ? { value } : { issues: [{ message: "expected string" }] },
  },
}

test("lean edge server handles all HTTP verbs, optional params, 405, 404, notFound, and malformed paths", async () => {
  const app = server({
    notFound: notFound(({ pathname }) => new Response(`missing:${pathname}`, { status: 404 })),
  })
    .get("/items/:id?", (c) => ({ id: c.params.id ?? "all", q: c.query().q ?? null }))
    .head("/ping", () => new Response(null, { status: 200, headers: { "x-pong": "1" } }))
    .options("/ping", () => undefined)
    .post("/echo", { body: stringBody }, (c) => ({ verb: "post", body: c.body }))
    .put("/echo", (c) => ({ verb: "put", hdr: c.header("x-tag") }))
    .patch("/echo", { body: stringBody }, (c) => ({ verb: "patch", body: c.body }))
    .delete("/echo", () => undefined)

  expect(await (await app.fetch(new Request("https://edge.test/items?q=1"))).json()).toEqual({
    id: "all",
    q: "1",
  })
  expect(await (await app.fetch(new Request("https://edge.test/items/42"))).json()).toEqual({
    id: "42",
    q: null,
  })
  const headRes = await app.fetch(new Request("https://edge.test/ping", { method: "HEAD" }))
  expect(headRes.status).toBe(200)
  expect(headRes.headers.get("x-pong")).toBe("1")

  const optRes = await app.fetch(new Request("https://edge.test/ping", { method: "OPTIONS" }))
  expect(optRes.status).toBe(204)

  const putRes = await app.fetch(
    new Request("https://edge.test/echo", { method: "PUT", headers: { "x-tag": "v1" } }),
  )
  expect(await putRes.json()).toEqual({ verb: "put", hdr: "v1" })

  const patchRes = await app.fetch(
    new Request("https://edge.test/echo", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("ok"),
    }),
  )
  expect(await patchRes.json()).toEqual({ verb: "patch", body: "ok" })

  const delRes = await app.fetch(new Request("https://edge.test/echo", { method: "DELETE" }))
  expect(delRes.status).toBe(204)

  const mna = await app.fetch(new Request("https://edge.test/ping", { method: "POST" }))
  expect(mna.status).toBe(405)
  expect(mna.headers.get("allow")).toContain("HEAD")

  const miss = await app.fetch(new Request("https://edge.test/nope"))
  expect(miss.status).toBe(404)
  expect(await miss.text()).toBe("missing:/nope")

  const badPath = await app.fetch(new Request("https://edge.test/items/%E0%A4%A"))
  expect(badPath.status).toBe(400)

  const defaultNotFound = await server().fetch(new Request("https://edge.test/absent"))
  expect(defaultNotFound.status).toBe(404)
})

test("lean edge server enforces cross-site form guard, body caps, sync/async errors, and validation failures", async () => {
  const asyncSchema: StandardSchemaV1<string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      async validate(value) {
        if (value === "throw") throw new Error("validator boom")
        if (value === "early") throw new Response("early", { status: 418 })
        return typeof value === "string"
          ? { value: value.toUpperCase() }
          : { issues: [{ message: "not string" }] }
      },
    },
  }
  const syncThrowSchema: StandardSchemaV1<string> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate() {
        throw new Error("sync validator boom")
      },
    },
  }

  const app = server({ maxBodyBytes: 32, formOrigins: ["https://allowed.test"] })
    .post("/form", async (c) => ({ raw: await c.request.text() }))
    .post("/async-schema", { body: asyncSchema }, (c) => ({ got: c.body }))
    .post("/sync-throw-schema", { body: syncThrowSchema }, () => ({ ok: true }))
    .get("/throw-sync", () => {
      throw new Error("boom")
    })
    .get("/throw-res", () => {
      throw new Response("custom", { status: 418 })
    })
    .get("/throw-async", async () => {
      throw new Error("async boom")
    })
    .get("/bad-json", () => {
      const cycle: Record<string, unknown> = {}
      cycle.self = cycle
      return cycle
    })

  // Cross-site form refused on unvalidated POST
  const denied = await app.fetch(
    new Request("https://edge.test/form", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.test",
      },
      body: "a=1",
    }),
  )
  expect(denied.status).toBe(403)

  // Allowed origin succeeds and caches capped request
  const allowed = await app.fetch(
    new Request("https://edge.test/form", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://allowed.test",
      },
      body: "a=1",
    }),
  )
  expect(allowed.status).toBe(200)
  expect(await allowed.json()).toEqual({ raw: "a=1" })

  // Invalid JSON on schema route
  const invalidJson = await app.fetch(
    new Request("https://edge.test/async-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad",
    }),
  )
  expect(invalidJson.status).toBe(400)

  // Async validator success, validation issue, rejection, and thrown Response
  const asyncOk = await app.fetch(
    new Request("https://edge.test/async-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("hi"),
    }),
  )
  expect(await asyncOk.json()).toEqual({ got: "HI" })

  const asyncInvalid = await app.fetch(
    new Request("https://edge.test/async-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(123),
    }),
  )
  expect(asyncInvalid.status).toBe(422)

  const asyncThrow = await app.fetch(
    new Request("https://edge.test/async-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("throw"),
    }),
  )
  expect(asyncThrow.status).toBe(500)

  const asyncEarly = await app.fetch(
    new Request("https://edge.test/async-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("early"),
    }),
  )
  expect(asyncEarly.status).toBe(418)

  const syncSchemaThrow = await app.fetch(
    new Request("https://edge.test/sync-throw-schema", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify("x"),
    }),
  )
  expect(syncSchemaThrow.status).toBe(500)

  expect((await app.fetch(new Request("https://edge.test/throw-sync"))).status).toBe(500)
  expect((await app.fetch(new Request("https://edge.test/throw-res"))).status).toBe(418)
  expect((await app.fetch(new Request("https://edge.test/throw-async"))).status).toBe(500)
  expect((await app.fetch(new Request("https://edge.test/bad-json"))).status).toBe(500)
})

test("shared helpers validate arguments and slice URLs accurately", () => {
  expect(slicePathname("https://edge.test")).toBe("/")
  expect(slicePathname("https://edge.test/a/b?x=1#frag")).toBe("/a/b")
  expect(slicePathname("https://edge.test/a#frag?x=1")).toBe("/a")
  expect(slicePathname("/relative/path?k=v")).toBe("/relative/path")
  expect(slicePathname("bare")).toBe("/")
  // @ts-expect-error exercise runtime guard
  expect(() => notFound("nope")).toThrow(TypeError)
})

test("lean edge server enforces maxBodyBytes, protoPoisoning, GET form tolerance, and undefined validator output", async () => {
  expect(() => server({ maxBodyBytes: -1 })).toThrow()

  const anyObj: StandardSchemaV1<unknown> = {
    "~standard": { version: 1, vendor: "test", validate: (value) => ({ value }) },
  }
  const undefVal: StandardSchemaV1<unknown> = {
    "~standard": { version: 1, vendor: "test", validate: () => ({ value: undefined }) },
  }

  const app = server({ maxBodyBytes: 64 })
    .get("/get-form", () => ({ ok: true }))
    .post("/raw-cap", async (c) => ({ text: await c.request.text() }))
    .post("/proto", { body: anyObj }, (c) => ({ body: c.body }))
    .post("/undef", { body: undefVal }, () => ({ ok: true }))

  const getForm = await app.fetch(
    new Request("https://edge.test/get-form", {
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        origin: "https://evil.test",
      },
    }),
  )
  expect(getForm.status).toBe(200)

  const tooBig = await app.fetch(
    new Request("https://edge.test/raw-cap", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "x".repeat(70),
    }),
  )
  expect(tooBig.status).toBe(413)

  const poisoned = await app.fetch(
    new Request("https://edge.test/proto", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"__proto__":{"a":1},"ok":1}',
    }),
  )
  expect(poisoned.status).toBe(400)

  const stripApp = server({ protoPoisoning: "strip" }).post("/proto", { body: anyObj }, (c) => ({
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test validates object payload returned by anyObj
    hasProto: Object.hasOwn(c.body as object, "__proto__"),
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test validates object payload returned by anyObj
    ok: Reflect.get(c.body as object, "ok"),
  }))
  const stripped = await stripApp.fetch(
    new Request("https://edge.test/proto", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: '{"__proto__":{"a":1},"ok":1}',
    }),
  )
  expect(stripped.status).toBe(200)
  expect(await stripped.json()).toEqual({ hasProto: false, ok: 1 })

  const undefRes = await app.fetch(
    new Request("https://edge.test/undef", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "1",
    }),
  )
  expect(undefRes.status).toBe(422)
})

test("lean fetch returns a promise on every path, rejecting where a sync step throws", async () => {
  const app = server({
    formOrigins: () => {
      throw new Error("lookup failed")
    },
  })
    .get("/", () => "ok")
    .post("/p", () => "ran")
  for (const path of ["/", "/missing"]) {
    expect(app.fetch(new Request(`https://edge.test${path}`))).toBeInstanceOf(Promise)
  }
  const form = new Request("https://edge.test/p", {
    method: "POST",
    headers: { origin: "https://evil.test", "content-type": "text/plain" },
    body: "a",
  })
  const refused = app.fetch(form)
  expect(refused).toBeInstanceOf(Promise)
  await expect(refused).rejects.toThrow("lookup failed")
})
