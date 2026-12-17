import { describe, expect, test } from "bun:test"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import { server as coreServer } from "../../../packages/core/src/index.ts"
import { server as edgeServer } from "../src/full.ts"

// Intentional differences between @nifrajs/edge/full and @nifrajs/core.
// Every entry must state the concrete reason. Empty until a documented design difference is approved.
const ALLOWED_DIFFERENCES = new Map<string, string>([])

const CHECKED_HEADERS = [
  "allow",
  "content-type",
  "set-cookie",
  "x-static",
  "x-merged-static",
  "x-hook",
  "x-resp",
] as const

interface Snapshot {
  readonly status: number
  readonly headers: Record<string, string[]>
  readonly bodyHex: string
  readonly bodyText: string
}

async function snap(res: Response): Promise<Snapshot> {
  const bytes = new Uint8Array(await res.arrayBuffer())
  const headers: Record<string, string[]> = {}
  for (const name of CHECKED_HEADERS) {
    if (name === "set-cookie") {
      const cookies = res.headers.getSetCookie()
      if (cookies.length > 0) headers[name] = cookies
    } else {
      const val = res.headers.get(name)
      if (val !== null) headers[name] = [val]
    }
  }
  let hex = ""
  for (const b of bytes) hex += b.toString(16).padStart(2, "0")
  return {
    status: res.status,
    headers,
    bodyHex: hex,
    bodyText: new TextDecoder().decode(bytes),
  }
}

function assertParity(id: string, core: Snapshot, edge: Snapshot): void {
  const same =
    core.status === edge.status &&
    JSON.stringify(core.headers) === JSON.stringify(edge.headers) &&
    core.bodyHex === edge.bodyHex
  if (same) {
    if (ALLOWED_DIFFERENCES.has(id)) {
      throw new Error(`Allow-list entry is stale (now identical): ${id}`)
    }
    return
  }
  if (ALLOWED_DIFFERENCES.has(id)) return
  expect({ id, ...edge }).toEqual({ id, ...core })
}

type ParityHandler = (c: unknown) => unknown
type BodySchemaArg = { readonly body?: StandardSchemaV1<unknown> }

interface ParityServer {
  authenticate(stage: {
    id: string
    run(input: { request: Request }): { kind: "authenticated"; principal: { id: string } }
  }): ParityServer
  derive(fn: () => Record<string, unknown>): ParityServer
  decorate(key: string, value: unknown): ParityServer
  beforeHandle(fn: (c: unknown) => unknown): ParityServer
  afterHandle(fn: (result: unknown) => unknown): ParityServer
  around(fn: (c: unknown, next: () => unknown) => unknown): ParityServer
  onError(fn: () => Response): ParityServer
  onRequest(fn: (req: Request) => unknown): ParityServer
  onResponse(fn: (res: Response) => Response): ParityServer
  responseHeaders(headers: Readonly<Record<string, string>>): ParityServer
  group(prefix: string, build: (g: ParityServer) => ParityServer): ParityServer
  merge(other: ParityServer): ParityServer
  get(path: string, handler: ParityHandler): ParityServer
  get(path: string, schema: BodySchemaArg, handler: ParityHandler): ParityServer
  post(path: string, handler: ParityHandler): ParityServer
  post(path: string, schema: BodySchemaArg, handler: ParityHandler): ParityServer
  put(path: string, handler: ParityHandler): ParityServer
  put(path: string, schema: BodySchemaArg, handler: ParityHandler): ParityServer
  patch(path: string, handler: ParityHandler): ParityServer
  patch(path: string, schema: BodySchemaArg, handler: ParityHandler): ParityServer
  delete(path: string, handler: ParityHandler): ParityServer
  delete(path: string, schema: BodySchemaArg, handler: ParityHandler): ParityServer
  register(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    schema: BodySchemaArg | undefined,
    handler: ParityHandler,
  ): ParityServer
  fetch(req: Request): Response | Promise<Response>
}

interface ParityOptions {
  readonly maxBodyBytes?: number
  readonly protoPoisoning?: "reject" | "strip"
  readonly formOrigins?: readonly string[]
}

const rawServers = new WeakMap<ParityServer, object>()

function callMethod(target: object, method: string, args: readonly unknown[]): unknown {
  const fn: unknown = Reflect.get(target, method)
  if (typeof fn !== "function") throw new Error(`Missing method ${method}`)
  return Reflect.apply(fn, target, [...args])
}

function wrapServer(raw: object): ParityServer {
  const proxy: ParityServer = {
    authenticate(stage) {
      callMethod(raw, "authenticate", [stage])
      return proxy
    },
    derive(fn) {
      callMethod(raw, "derive", [fn])
      return proxy
    },
    decorate(key, value) {
      callMethod(raw, "decorate", [key, value])
      return proxy
    },
    beforeHandle(fn) {
      callMethod(raw, "beforeHandle", [fn])
      return proxy
    },
    afterHandle(fn) {
      callMethod(raw, "afterHandle", [fn])
      return proxy
    },
    around(fn) {
      callMethod(raw, "around", [fn])
      return proxy
    },
    onError(fn) {
      callMethod(raw, "onError", [fn])
      return proxy
    },
    onRequest(fn) {
      callMethod(raw, "onRequest", [fn])
      return proxy
    },
    onResponse(fn) {
      callMethod(raw, "onResponse", [fn])
      return proxy
    },
    responseHeaders(headers) {
      callMethod(raw, "responseHeaders", [headers])
      return proxy
    },
    group(prefix, build) {
      callMethod(raw, "group", [
        prefix,
        (g: object) => {
          build(wrapServer(g))
          return g
        },
      ])
      return proxy
    },
    merge(other) {
      const otherRaw = rawServers.get(other)
      if (otherRaw === undefined) throw new Error("Unknown server in merge()")
      callMethod(raw, "merge", [otherRaw])
      return proxy
    },
    get(path: string, a: BodySchemaArg | ParityHandler, b?: ParityHandler) {
      callMethod(raw, "get", b === undefined ? [path, a] : [path, a, b])
      return proxy
    },
    post(path: string, a: BodySchemaArg | ParityHandler, b?: ParityHandler) {
      callMethod(raw, "post", b === undefined ? [path, a] : [path, a, b])
      return proxy
    },
    put(path: string, a: BodySchemaArg | ParityHandler, b?: ParityHandler) {
      callMethod(raw, "put", b === undefined ? [path, a] : [path, a, b])
      return proxy
    },
    patch(path: string, a: BodySchemaArg | ParityHandler, b?: ParityHandler) {
      callMethod(raw, "patch", b === undefined ? [path, a] : [path, a, b])
      return proxy
    },
    delete(path: string, a: BodySchemaArg | ParityHandler, b?: ParityHandler) {
      callMethod(raw, "delete", b === undefined ? [path, a] : [path, a, b])
      return proxy
    },
    register(method, path, schema, handler) {
      callMethod(raw, "register", [method, path, schema, handler])
      return proxy
    },
    fetch(req) {
      const out = callMethod(raw, "fetch", [req])
      if (out instanceof Response || out instanceof Promise) return out
      throw new Error("fetch() did not return a Response or Promise")
    },
  }
  rawServers.set(proxy, raw)
  return proxy
}

const makePair = (opts?: ParityOptions) =>
  [
    {
      kind: "core" as const,
      app: wrapServer(coreServer(opts)),
      create: (o?: ParityOptions) => wrapServer(coreServer(o)),
    },
    {
      kind: "edge" as const,
      app: wrapServer(edgeServer(opts)),
      create: (o?: ParityOptions) => wrapServer(edgeServer(o)),
    },
  ] as const

const makeSyncSchema = (allow: boolean): StandardSchemaV1<unknown> => ({
  "~standard": {
    version: 1,
    vendor: "parity",
    validate: (value) =>
      allow && typeof value === "object" && value !== null && Reflect.get(value, "ok") === true
        ? { value }
        : { issues: [{ message: "bad_input" }] },
  },
})

const makeAsyncSchema = (allow: boolean): StandardSchemaV1<unknown> => ({
  "~standard": {
    version: 1,
    vendor: "parity",
    validate: async (value) =>
      allow && typeof value === "object" && value !== null && Reflect.get(value, "ok") === true
        ? { value }
        : { issues: [{ message: "bad_async_input" }] },
  },
})

const HOOKS = [
  "authenticate",
  "derive",
  "decorate",
  "beforeHandle",
  "afterHandle",
  "around",
  "onError",
  "onRequest",
  "onResponse",
  "responseHeaders",
] as const

const SCOPES = ["root", "group", "nested-group", "merge", "merge-in-group"] as const

const REGISTRATIONS = [
  { name: "get", method: "GET" as const, viaRegister: false },
  { name: "post", method: "POST" as const, viaRegister: false },
  { name: "put", method: "PUT" as const, viaRegister: false },
  { name: "patch", method: "PATCH" as const, viaRegister: false },
  { name: "delete", method: "DELETE" as const, viaRegister: false },
  { name: "register-post", method: "POST" as const, viaRegister: true },
] as const

const OUTCOMES = [
  "value",
  "undefined",
  "returned-response",
  "thrown-response",
  "thrown-error",
  "rejected-promise",
] as const

const BODIES = ["no-schema", "sync-schema", "async-schema", "invalid-input"] as const

const REQUESTS = ["same-origin", "cross-site-form", "no-content-type", "oversize-body"] as const

function applyHook(app: ParityServer, hook: (typeof HOOKS)[number]): void {
  switch (hook) {
    case "authenticate":
      app.authenticate({
        id: "parity-auth",
        run: () => ({ kind: "authenticated", principal: { id: "u1" } }),
      })
      break
    case "derive":
      app.derive(() => ({ derived: "d1" }))
      break
    case "decorate":
      app.decorate("decorated", "k1")
      break
    case "beforeHandle":
      app.beforeHandle((c) => {
        if (typeof c === "object" && c !== null) {
          const set: unknown = Reflect.get(c, "set")
          if (typeof set === "object" && set !== null) {
            const headers: unknown = Reflect.get(set, "headers")
            if (typeof headers === "object" && headers !== null) {
              Reflect.set(headers, "x-hook", "before")
            }
          }
        }
      })
      break
    case "afterHandle":
      app.afterHandle((result) =>
        result !== null && typeof result === "object" && !(result instanceof Response)
          ? Object.assign({}, result, { after: true })
          : result,
      )
      break
    case "around":
      app.around(async (_c, next) => {
        const out = await next()
        return out
      })
      break
    case "onError":
      app.onError(
        () =>
          new Response(JSON.stringify({ error: "hooked" }), {
            status: 418,
            headers: { "content-type": "application/json", "x-hook": "error" },
          }),
      )
      break
    case "onRequest":
      app.onRequest(() => undefined)
      break
    case "onResponse":
      app.onResponse((res) => {
        const out = new Response(res.body, res)
        out.headers.set("x-resp", "yes")
        return out
      })
      break
    case "responseHeaders":
      app.responseHeaders({ "x-static": "on" })
      break
  }
}

function readField(obj: unknown, key: string): unknown {
  if (typeof obj !== "object" || obj === null) return null
  return Reflect.get(obj, key) ?? null
}

function makeOutcomeHandler(outcome: (typeof OUTCOMES)[number]): ParityHandler {
  return (c) => {
    switch (outcome) {
      case "value":
        return {
          ok: true,
          derived: readField(c, "derived"),
          decorated: readField(c, "decorated"),
          principal: readField(c, "principal"),
          body: readField(c, "body"),
        }
      case "undefined":
        return undefined
      case "returned-response":
        return new Response("direct", {
          status: 201,
          headers: {
            "content-type": "text/plain",
            "set-cookie": "a=1; Path=/",
          },
        })
      case "thrown-response":
        throw new Response("thrown", {
          status: 409,
          headers: {
            "content-type": "text/plain",
            "set-cookie": "t=1; Path=/",
          },
        })
      case "thrown-error":
        throw new Error("boom")
      case "rejected-promise":
        return Promise.reject(new Error("async-boom"))
    }
  }
}

function schemaForBody(body: (typeof BODIES)[number]): StandardSchemaV1<unknown> | undefined {
  switch (body) {
    case "no-schema":
      return undefined
    case "sync-schema":
      return makeSyncSchema(true)
    case "async-schema":
      return makeAsyncSchema(true)
    case "invalid-input":
      return makeSyncSchema(false)
  }
}

function registerOn(
  app: ParityServer,
  reg: (typeof REGISTRATIONS)[number],
  path: string,
  schema: BodySchemaArg | undefined,
  handler: ParityHandler,
): void {
  if (reg.viaRegister) {
    app.register(reg.method, path, schema, handler)
    return
  }
  const hasSchema = schema?.body !== undefined
  switch (reg.method) {
    case "GET":
      if (hasSchema) app.get(path, schema, handler)
      else app.get(path, handler)
      break
    case "POST":
      if (hasSchema) app.post(path, schema, handler)
      else app.post(path, handler)
      break
    case "PUT":
      if (hasSchema) app.put(path, schema, handler)
      else app.put(path, handler)
      break
    case "PATCH":
      if (hasSchema) app.patch(path, schema, handler)
      else app.patch(path, handler)
      break
    case "DELETE":
      if (hasSchema) app.delete(path, schema, handler)
      else app.delete(path, handler)
      break
  }
}

function buildRequest(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  kind: (typeof REQUESTS)[number],
  withPayload: boolean,
): Request {
  const url = `http://localhost${path}`
  if (method === "GET") return new Request(url, { method })
  switch (kind) {
    case "same-origin": {
      const init: RequestInit = {
        method,
        headers: { "content-type": "application/json", origin: "http://localhost" },
      }
      if (withPayload) init.body = JSON.stringify({ ok: true })
      return new Request(url, init)
    }
    case "cross-site-form":
      return new Request(url, {
        method,
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          origin: "https://evil.example",
        },
        body: "ok=true",
      })
    case "no-content-type": {
      const init: RequestInit = { method }
      if (withPayload) init.body = '{"ok":true}'
      return new Request(url, init)
    }
    case "oversize-body":
      return new Request(url, {
        method,
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        body: JSON.stringify({ ok: true, pad: "x".repeat(512) }),
      })
  }
}

describe("edge/full parity against core (axis-generated)", () => {
  test("hook x outcome axis", async () => {
    for (const hook of HOOKS) {
      for (const outcome of OUTCOMES) {
        const id = `hook=${hook}|outcome=${outcome}`
        const [core, edge] = makePair()
        for (const side of [core, edge]) {
          applyHook(side.app, hook)
          side.app.get("/t", makeOutcomeHandler(outcome))
        }
        const cSnap = await snap(await core.app.fetch(new Request("http://localhost/t")))
        const eSnap = await snap(await edge.app.fetch(new Request("http://localhost/t")))
        assertParity(id, cSnap, eSnap)
      }
    }
  })

  test("scope axis (including merge inside group refusal)", async () => {
    for (const scope of SCOPES) {
      const id = `scope=${scope}`
      const [core, edge] = makePair()
      if (scope === "merge-in-group") {
        const errOf = (side: typeof core | typeof edge): string => {
          try {
            side.app.group("/g", (g) => g.merge(side.create().get("/m", () => ({ ok: 1 }))))
            return "NO_THROW"
          } catch {
            return "THREW"
          }
        }
        expect(errOf(edge)).toBe(errOf(core))
        continue
      }
      let targetPath = "/t"
      for (const side of [core, edge]) {
        const handler = makeOutcomeHandler("value")
        switch (scope) {
          case "root":
            applyHook(side.app, "derive")
            side.app.get("/t", handler)
            targetPath = "/t"
            break
          case "group":
            side.app.group("/g", (g) => {
              applyHook(g, "derive")
              return g.get("/t", handler)
            })
            targetPath = "/g/t"
            break
          case "nested-group":
            side.app.group("/g", (g) =>
              g.group("/n", (n) => {
                applyHook(n, "derive")
                return n.get("/t", handler)
              }),
            )
            targetPath = "/g/n/t"
            break
          case "merge": {
            const child = side.create()
            applyHook(child, "derive")
            child.get("/m", handler)
            side.app.merge(child)
            targetPath = "/m"
            break
          }
        }
      }
      const cSnap = await snap(await core.app.fetch(new Request(`http://localhost${targetPath}`)))
      const eSnap = await snap(await edge.app.fetch(new Request(`http://localhost${targetPath}`)))
      assertParity(id, cSnap, eSnap)
    }
  })

  test("registration x body x request axis", async () => {
    for (const reg of REGISTRATIONS) {
      for (const body of BODIES) {
        if (reg.method === "GET" && body !== "no-schema") continue
        for (const reqKind of REQUESTS) {
          if (reg.method === "GET" && reqKind !== "same-origin") continue
          const id = `reg=${reg.name}|body=${body}|req=${reqKind}`
          const [core, edge] = makePair({ maxBodyBytes: 128 })
          const schema = schemaForBody(body)
          for (const side of [core, edge]) {
            registerOn(
              side.app,
              reg,
              "/r",
              schema !== undefined ? { body: schema } : undefined,
              makeOutcomeHandler("value"),
            )
          }
          const cSnap = await snap(
            await core.app.fetch(buildRequest(reg.method, "/r", reqKind, body !== "no-schema")),
          )
          const eSnap = await snap(
            await edge.app.fetch(buildRequest(reg.method, "/r", reqKind, body !== "no-schema")),
          )
          assertParity(id, cSnap, eSnap)
        }
      }
    }
  })

  test("options axis on merged server (maxBodyBytes, protoPoisoning, formOrigins)", async () => {
    const cases: {
      readonly id: string
      readonly parentOpts: ParityOptions
      readonly childOpts: ParityOptions
      readonly req: () => Request
    }[] = [
      {
        id: "merge-opts=maxBodyBytes-child-smaller",
        parentOpts: { maxBodyBytes: 1024 },
        childOpts: { maxBodyBytes: 64 },
        req: () =>
          new Request("http://localhost/m", {
            method: "POST",
            headers: { "content-type": "application/json", origin: "http://localhost" },
            body: JSON.stringify({ ok: true, pad: "a".repeat(200) }),
          }),
      },
      {
        id: "merge-opts=protoPoisoning-child-strip",
        parentOpts: { protoPoisoning: "reject" },
        childOpts: { protoPoisoning: "strip" },
        req: () =>
          new Request("http://localhost/m", {
            method: "POST",
            headers: { "content-type": "application/json", origin: "http://localhost" },
            body: '{"ok":true,"__proto__":{"polluted":true}}',
          }),
      },
      {
        id: "merge-opts=formOrigins-child-allows",
        parentOpts: { formOrigins: [] },
        childOpts: { formOrigins: ["https://partner.example"] },
        req: () =>
          new Request("http://localhost/m", {
            method: "POST",
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              origin: "https://partner.example",
            },
            body: "ok=true",
          }),
      },
    ]

    for (const tc of cases) {
      const [core, edge] = makePair(tc.parentOpts)
      for (const side of [core, edge]) {
        const child = side
          .create(tc.childOpts)
          .responseHeaders({ "x-merged-static": "child" })
          .post("/m", { body: makeSyncSchema(true) }, (c) => ({ got: readField(c, "body") }))
        side.app.merge(child)
      }
      const cSnap = await snap(await core.app.fetch(tc.req()))
      const eSnap = await snap(await edge.app.fetch(tc.req()))
      assertParity(tc.id, cSnap, eSnap)
    }
  })
})
