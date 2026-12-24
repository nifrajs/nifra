/**
 * Every middleware behaves on `@nifrajs/edge/full` as it does on core's `server()`. The list is
 * checked against the package's exports, so a new middleware cannot skip the comparison.
 */

import { describe, expect, test } from "bun:test"
import { server as coreServer } from "@nifrajs/core/server"
import { server as edgeServer } from "../../edge/src/full.ts"
import { contextStorage, getContext } from "../src/context-storage.ts"
import * as mw from "../src/index.ts"
import { cases, token } from "./middleware-cases.ts"

/** The chain both servers share, without either one's route types. */
interface App {
  use(middleware: unknown): App
  get(path: string, handler: Handler): App
  post(path: string, handler: Handler): App
  post(path: string, options: object, handler: Handler): App
  delete(path: string, handler: Handler): App
  beforeHandle(hook: () => Response | undefined): App
  onRequest(hook: (request: Request) => Request): App
  fetch(request: Request): Response | Promise<Response>
}
type Handler = (c: Record<string, unknown>) => unknown

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: both servers have every method of `App`; their generics cannot be named together.
const appOf = (make: () => unknown): App => make() as App

const headers = {
  authorization: "Bearer good",
  "x-key": "good",
  "x-jwt": token,
  "accept-language": "fr",
  "accept-encoding": "gzip",
  origin: "https://other.test",
}
const post = { "content-type": "application/json", "idempotency-key": "k1" }
const requests: [string, string, Record<string, string>, string?][] = [
  ["GET", "/x", {}],
  ["OPTIONS", "/x", { "access-control-request-method": "POST" }],
  ["GET", "/x/", {}],
  ["POST", "/x", post, '{"amount":12345}'],
  ["POST", "/x", post, '{"amount":12345}'],
  ["GET", "/health", {}],
  ["GET", "/openapi.json", {}],
  ["GET", "/x?pretty", {}],
]

const VOLATILE =
  /^(x-request-id|server-timing|set-cookie|content-length|x-ratelimit-reset|ratelimit-reset|retry-after)$/

async function transcript(make: () => unknown, use: () => unknown): Promise<string[]> {
  let app: App
  let n = 0
  const handler: Handler = (c) => ({
    ok: true,
    n: ++n,
    id: typeof c.requestId,
    lang: c.language ?? null,
    timing: typeof c.timing,
    who: c.principal ?? c.user ?? c.claims ?? null,
    big: "a".repeat(1500),
  })
  try {
    app = appOf(make).use(use()).get("/x", handler).post("/x", handler)
  } catch (error) {
    return [`APPLY THROWS ${String(error).slice(0, 110)}`]
  }
  const out: string[] = []
  for (const [method, path, extra, body] of requests) {
    try {
      const res = await app.fetch(
        new Request(`http://t.test${path}`, {
          method,
          headers: { ...headers, ...extra },
          body: body ?? null,
        }),
      )
      // A value that differs run to run is blanked, never the header: a missing one must still show.
      const kept = [...res.headers]
        .filter(([k]) => k !== "date")
        .map(
          ([k, v]) =>
            `${k}=${VOLATILE.test(k) ? v.replace(/[^;,=]+(?=[,;]|$)|(?<==)[^;,]+/g, "*") : v}`,
        )
        .sort()
        .join(";")
      const bytes = new Uint8Array(await res.arrayBuffer())
      const text = res.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(bytes) : bytes
      out.push(`${method} ${path} -> ${res.status} {${kept}} ${new TextDecoder().decode(text)}`)
    } catch (error) {
      out.push(`${method} ${path} -> THROWS ${String(error).slice(0, 90)}`)
    }
  }
  return out
}

/** Exports that build no middleware. */
const NOT_MIDDLEWARE = new Set([
  "MemoryIdempotencyStore",
  "MemoryResponseCache",
  "MemoryStore",
  "buildOpenApiDocument",
  "conditionalResponse",
  "createAdmissionController",
  "createCsrfToken",
  "createEventLoopLagSampler",
  "jwk",
  "jwks",
  "multipartResponse",
  "negotiateContentType",
  "parseAcceptHeader",
  "parseByteRange",
  "pickLanguage",
  "rangeResponse",
  "tryVerifyJwt",
  "verifyCsrfToken",
  "verifyJwt",
])

const servers = [
  ["core", coreServer],
  ["edge", edgeServer],
] as const

test("every factory is compared or named as not middleware", () => {
  const factories = Object.entries(mw)
    .filter(([, value]) => typeof value === "function")
    .map(([name]) => name)
  expect(factories.filter((name) => !(name in cases) && !NOT_MIDDLEWARE.has(name))).toEqual([])
})

/** What the first request gets where it is not a 200. */
const FIRST_STATUS: Readonly<Record<string, number>> = {
  appendTrailingSlash: 308,
  basicAuth: 401,
  ipRestriction: 403,
}

describe("edge/full answers as core does", () => {
  test.each(Object.entries(cases))("%s", async (_name, use) => {
    const core = await transcript(coreServer, use)
    // A wrong option would make both sides answer alike while testing nothing.
    expect(core[0]).toStartWith(`GET /x -> ${FIRST_STATUS[_name] ?? 200} `)
    expect(await transcript(edgeServer, use)).toEqual(core)
  })
})

const schema = {
  "~standard": {
    version: 1 as const,
    vendor: "parity",
    validate: (value: unknown) => ({ value }),
  },
}

describe.each(servers)("%s", (_label, make) => {
  // A route with no body schema reads the body lazily; state keyed on the request must follow.
  test.each([
    ["with a body schema", { body: schema }],
    ["without one", {}],
  ])("an idempotent replay answers only what a later guard admits, %s", async (_name, options) => {
    let revoked = false
    let ran = 0
    const app = appOf(make)
      .use(mw.idempotency({ store: new mw.MemoryIdempotencyStore() }))
      .beforeHandle(() => (revoked ? new Response("forbidden", { status: 403 }) : undefined))
      .post("/pay", options, () => ({ charge: ++ran }))
    const send = async () => {
      const res = await app.fetch(
        new Request("http://t.test/pay", {
          method: "POST",
          body: '{"a":1}',
          headers: { "content-type": "application/json", "idempotency-key": "k" },
        }),
      )
      return `${res.status} ${await res.text()}`
    }
    expect(await send()).toBe('200 {"charge":1}')
    expect(await send()).toBe('200 {"charge":1}')
    revoked = true
    expect(await send()).toBe("403 forbidden")
    expect(ran).toBe(1)
  })

  test("state set on the arriving request is found after an onRequest replaces it", async () => {
    const app = appOf(make)
      .use(mw.idempotency({ store: new mw.MemoryIdempotencyStore() }))
      .onRequest((req: Request) => new Request(req.url.replace("/old", "/pay"), req))
    let ran = 0
    app.post("/pay", () => ({ charge: ++ran }))
    const send = async () => {
      const res = await app.fetch(
        new Request("http://t.test/old", {
          method: "POST",
          body: "{}",
          headers: { "idempotency-key": "k" },
        }),
      )
      return res.text()
    }
    expect([await send(), await send()]).toEqual(['{"charge":1}', '{"charge":1}'])
  })
})

describe.each(servers)("%s keeps one caller's answer from another", (_label, make) => {
  // The credential travels in a header the idempotency key does not cover, so only the
  // authentication mark keeps the reply out of the anonymous store.
  test.each([
    ["with a body schema", { body: schema }],
    ["without one", {}],
  ])(
    "an optionally authenticated reply is never replayed to nobody, %s",
    async (_name, options) => {
      let ran = 0
      const app = appOf(make)
        .use(mw.idempotency({ store: new mw.MemoryIdempotencyStore() }))
        .use(mw.apiKey({ keys: ["good"], header: "x-custom-key", optional: true }))
        .post("/pay", options, () => ({ charge: ++ran }))
      const send = async (credential: Record<string, string>) => {
        const res = await app.fetch(
          new Request("http://t.test/pay", {
            method: "POST",
            body: "{}",
            headers: { "content-type": "application/json", "idempotency-key": "k", ...credential },
          }),
        )
        return res.text()
      }
      expect(await send({ "x-custom-key": "good" })).toBe('{"charge":1}')
      expect(await send({})).toBe('{"charge":2}')
    },
  )

  test("a cached reply is not filed under the URL an onRequest rewrote away from", async () => {
    const app = appOf(make)
      .use(mw.cache({ store: new mw.MemoryResponseCache(), ttlMs: 60_000 }))
      .onRequest(
        (req) => new Request(`http://t.test/${req.headers.get("x-tenant") ?? "none"}`, req),
      )
      .get("/one", () => ({ tenant: "one" }))
      .get("/two", () => ({ tenant: "two" }))
    const send = async (tenant: string) => {
      const res = await app.fetch(
        new Request("http://t.test/page", { headers: { "x-tenant": tenant } }),
      )
      return res.text()
    }
    expect(await send("one")).toBe('{"tenant":"one"}')
    expect(await send("two")).toBe('{"tenant":"two"}')
  })
})

describe.each(servers)("%s provides the portable context", (_label, make) => {
  test("every member the accessor's default names exists at run time", async () => {
    const app = appOf(make)
      .use(contextStorage())
      .get("/portable", () => {
        const c = getContext()
        return {
          same: c.req === c.request,
          header: c.header("x-a"),
          params: Object.keys(c.params).length,
          signal: c.signal instanceof AbortSignal,
          waitUntil: typeof c.waitUntil,
          members: ["env", "clientIp"].filter((name) => name in c),
        }
      })
    const res = await app.fetch(new Request("http://t.test/portable", { headers: { "x-a": "1" } }))
    expect(await res.json()).toEqual({
      same: true,
      header: "1",
      params: 0,
      signal: true,
      waitUntil: "function",
      members: ["env", "clientIp"],
    })
  })
})

describe.each(servers)("%s keeps telemetry across a method override", (_label, make) => {
  test("quota headers, timing and the logged duration survive the replaced request", async () => {
    const entries: string[] = []
    const app = appOf(make)
      .use(mw.logger({ log: (entry) => entries.push(JSON.stringify(entry)) }))
      .use(mw.timing())
      .use(
        mw.rateLimit({
          store: new mw.MemoryStore(),
          max: 5,
          windowMs: 60_000,
          allowGlobalKey: true,
        }),
      )
      .use(mw.methodOverride())
      .delete("/item", async () => {
        await Bun.sleep(5)
        return "gone"
      })
    const res = await app.fetch(
      new Request("http://t.test/item", {
        method: "POST",
        headers: { "x-http-method-override": "DELETE" },
      }),
    )
    expect(await res.json()).toBe("gone")
    expect(res.headers.get("ratelimit-limit")).toBe("5")
    expect(res.headers.get("server-timing")).toContain("total")
    expect(entries.join()).not.toContain('"ms":0,')
  })
})
