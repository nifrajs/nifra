/**
 * Every middleware behaves on `@nifrajs/edge/full` as it does on core's `server()`. The list is
 * checked against the package's exports, so a new middleware cannot skip the comparison.
 */
import { describe, expect, test } from "bun:test"
import { createHmac } from "node:crypto"
import {
  createDurableEffectJournal,
  MemoryDurableEffectStore,
} from "@nifrajs/core/durable-execution"
import { server as coreServer } from "@nifrajs/core/server"
import { server as edgeServer } from "../../edge/src/full.ts"
import * as mw from "../src/index.ts"

/** The chain both servers share, without either one's route types. */
interface App {
  use(middleware: unknown): App
  get(path: string, handler: Handler): App
  post(path: string, handler: Handler): App
  post(path: string, options: object, handler: Handler): App
  beforeHandle(hook: () => Response | undefined): App
  onRequest(hook: (request: Request) => Request): App
  fetch(request: Request): Response | Promise<Response>
}
type Handler = (c: Record<string, unknown>) => unknown

// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: both servers have every method of `App`; their generics cannot be named together.
const appOf = (make: () => unknown): App => make() as App

const journal = () =>
  createDurableEffectJournal({ store: new MemoryDurableEffectStore(), allowMemoryStore: true })
const secret = "s".repeat(32)
const encoded = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString("base64url")
const unsigned = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ sub: "u", exp: 4_000_000_000 })}`
const token = `${unsigned}.${createHmac("sha256", secret).update(unsigned).digest("base64url")}`
const cases: Record<string, () => unknown> = {
  apiKey: () => mw.apiKey({ keys: ["good"], header: "x-key" }),
  appendTrailingSlash: () => mw.appendTrailingSlash(),
  basicAuth: () => mw.basicAuth({ username: "u", password: "p" }),
  bearer: () => mw.bearer({ verify: (t: string) => (t === "good" ? { id: 1 } : undefined) }),
  bodyLimit: () => mw.bodyLimit({ maxBytes: 8 }),
  cache: () => mw.cache({ store: new mw.MemoryResponseCache(), ttlMs: 60_000 }),
  cacheControl: () => mw.cacheControl("no-store"),
  combine: () => mw.combine(mw.cors(), mw.poweredBy()),
  compression: () => mw.compression(),
  cors: () => mw.cors({ origin: "https://other.test" }),
  csrf: () => mw.csrf({ secret }),
  durableCommand: () => mw.durableCommand({ journal: journal() }),
  etag: () => mw.etag(),
  healthcheck: () => mw.healthcheck(),
  idempotency: () => mw.idempotency({ store: new mw.MemoryIdempotencyStore() }),
  ipRestriction: () => mw.ipRestriction({ allow: ["1.1.1.1"], clientIp: () => "2.2.2.2" }),
  jwt: () => mw.jwt({ key: secret, algorithms: ["HS256"], header: "x-jwt" }),
  language: () => mw.language({ supported: ["en", "fr"], defaultLanguage: "en" }),
  logger: () => mw.logger({ log: () => {} }),
  methodOverride: () => mw.methodOverride(),
  openapi: () => mw.openapi(),
  poweredBy: () => mw.poweredBy(),
  prettyJson: () => mw.prettyJson(),
  problemDetails: () => mw.problemDetails(),
  rateLimit: () =>
    mw.rateLimit({ store: new mw.MemoryStore(), max: 2, windowMs: 60_000, key: () => "k" }),
  namedCombine: () => mw.namedCombine("pair", mw.cors(), mw.poweredBy()),
  rateLimitTiers: () =>
    mw.rateLimitTiers({
      store: new mw.MemoryStore(),
      key: () => "k",
      tiers: [{ prefix: "/x", max: 2, windowMs: 60_000 }],
    }),
  responseCache: () => mw.responseCache({ store: new mw.MemoryResponseCache(), ttlMs: 60_000 }),
  requestId: () => mw.requestId(),
  securityHeaders: () => mw.securityHeaders(),
  timing: () => mw.timing(),
  trimTrailingSlash: () => mw.trimTrailingSlash(),
}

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
      const kept = [...res.headers]
        .filter(
          ([k]) =>
            !/^(date|x-request-id|server-timing|set-cookie|content-length|x-ratelimit-reset|ratelimit-reset|retry-after)$/.test(
              k,
            ),
        )
        .map(([k, v]) => `${k}=${v}`)
        .sort()
        .join(";")
      const bytes = new Uint8Array(await res.arrayBuffer())
      const text = res.headers.get("content-encoding") === "gzip" ? Bun.gunzipSync(bytes) : bytes
      out.push(
        `${method} ${path} -> ${res.status} {${kept}} ${new TextDecoder()
          .decode(text)
          .replace(/a{20,}/, "a..")
          .slice(0, 100)}`,
      )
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
