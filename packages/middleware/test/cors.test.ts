import { describe, expect, test } from "bun:test"
import { server, silentLogger } from "@nifrajs/core"
import { nodeDirect } from "@nifrajs/core/node-direct"
import type { NodeResponseContext } from "@nifrajs/core/server"
import { cors } from "../src/index.ts"

const origin = (value: string) => ({ headers: { origin: value } })

describe("cors", () => {
  test("CORS preserves paired request hooks and their identity", async () => {
    let webRequests = 0
    let nodeRequests = 0
    const seen = new WeakSet<object>()
    const app = server()
      .use(nodeDirect())
      .use(cors())
      .use({
        onRequest() {
          webRequests += 1
          return undefined
        },
        onNodeRequest(request) {
          nodeRequests += 1
          seen.add(request)
        },
        onResponse(response) {
          response.headers.set("x-paired", "yes")
          return response
        },
        onNodeResponse(response, request) {
          expect(seen.has(request)).toBe(true)
          response.headers ??= {}
          response.headers["x-paired"] = "yes"
        },
      })
      .get("/", () => ({ ok: true }))
    const web = await app.fetch(new Request("http://x/"))
    expect(web.headers.get("x-paired")).toBe("yes")
    expect(web.headers.get("access-control-allow-origin")).toBe("*")
    const node = await app.resolveNode(new Request("http://x/"))
    expect(node.kind).toBe("json")
    if (node.kind !== "json") throw new Error("expected native JSON outcome")
    expect(node.headers?.["x-paired"]).toBe("yes")
    expect(node.headers?.["access-control-allow-origin"]).toBe("*")
    expect(webRequests).toBe(1)
    expect(nodeRequests).toBe(1)
  })

  test("a request rewrite still runs after CORS", async () => {
    let rewrites = 0
    const app = server()
      .use(cors())
      .onRequest((request) => {
        rewrites += 1
        return new Request(new URL("/after", request.url), request)
      })
      .get("/before", () => "wrong")
      .get("/after", () => "right")
    const response = await app.fetch(new Request("http://x/before"))
    expect(await response.text()).toBe('"right"')
    expect(response.headers.get("access-control-allow-origin")).toBe("*")
    expect(rewrites).toBe(1)
  })

  test("adds Allow-Origin: * by default", async () => {
    const app = server()
      .use(cors())
      .get("/", () => "ok")
    const res = await app.fetch(new Request("http://x/", origin("https://app.com")))
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
    // `*` should not advertise Vary: Origin.
    expect(res.headers.get("vary")).toBeNull()
  })

  test("handles preflight with 204 + method/header/max-age advertisements", async () => {
    const app = server()
      .use(cors({ maxAge: 600 }))
      .get("/", () => "ok")
    const res = await app.fetch(
      new Request("http://x/", {
        method: "OPTIONS",
        headers: {
          origin: "https://app.com",
          "access-control-request-method": "POST",
          "access-control-request-headers": "content-type",
        },
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-methods")).toContain("POST")
    expect(res.headers.get("access-control-allow-methods")).toContain("QUERY")
    expect(res.headers.get("access-control-allow-headers")).toBe("content-type")
    expect(res.headers.get("access-control-max-age")).toBe("600")
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
  })

  test("preflight without requested headers omits Allow-Headers", async () => {
    const app = server()
      .use(cors())
      .get("/", () => "ok")
    const res = await app.fetch(
      new Request("http://x/", {
        method: "OPTIONS",
        headers: { origin: "https://a.com", "access-control-request-method": "GET" },
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-headers")).toBeNull()
  })

  test("explicit allowedHeaders override the reflected ones", async () => {
    const app = server()
      .use(cors({ allowedHeaders: ["x-custom", "authorization"] }))
      .get("/", () => "ok")
    const res = await app.fetch(
      new Request("http://x/", {
        method: "OPTIONS",
        headers: {
          "access-control-request-method": "GET",
          "access-control-request-headers": "ignored",
        },
      }),
    )
    expect(res.headers.get("access-control-allow-headers")).toBe("x-custom, authorization")
  })

  test("allowlist echoes a listed origin (with Vary), omits an unlisted one", async () => {
    const app = server()
      .use(cors({ origin: ["https://a.com", "https://b.com"] }))
      .get("/", () => "ok")
    const allowed = await app.fetch(new Request("http://x/", origin("https://b.com")))
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://b.com")
    expect(allowed.headers.get("vary")).toContain("Origin")
    const denied = await app.fetch(new Request("http://x/", origin("https://evil.com")))
    expect(denied.headers.get("access-control-allow-origin")).toBeNull()
    // The header-less answer still depends on Origin: a shared cache must not replay it to b.com.
    expect(denied.headers.get("vary")).toContain("Origin")
    const noOrigin = await app.fetch(new Request("http://x/"))
    expect(noOrigin.headers.get("vary")).toContain("Origin")
  })

  test("Vary: Origin is deduplicated and preserves the wildcard form", async () => {
    const middleware = cors({ origin: "https://app.com" })
    const request = {
      method: "GET",
      url: "http://x/",
      header: (name: string) => (name === "origin" ? "https://app.com" : null),
    }
    const wildcard = new Headers({ vary: "*" })
    await middleware.onResponseHeaders!(wildcard, request, 200)
    expect(wildcard.get("vary")).toBe("*")

    const existing = new Headers({ vary: "Accept-Encoding, origin" })
    await middleware.onResponseHeaders!(existing, request, 200)
    expect(existing.get("vary")).toBe("Accept-Encoding, origin")

    const native: NodeResponseContext = {
      status: 200,
      headers: { vary: "*" },
      headersAreLowercase: true,
      cookies: undefined,
      body: "ok",
    }
    await middleware.onNodeResponseHeaders!(native, request)
    expect(native.headers?.vary).toBe("*")
  })

  test("predicate origin", async () => {
    const app = server()
      .use(cors({ origin: (o) => o.endsWith(".trusted.com") }))
      .get("/", () => "ok")
    const res = await app.fetch(new Request("http://x/", origin("https://api.trusted.com")))
    expect(res.headers.get("access-control-allow-origin")).toBe("https://api.trusted.com")
  })

  test("credentials echoes the origin and sets Allow-Credentials + Expose-Headers", async () => {
    const app = server()
      .use(cors({ origin: "https://app.com", credentials: true, exposedHeaders: ["x-total"] }))
      .get("/", () => "ok")
    const res = await app.fetch(new Request("http://x/", origin("https://app.com")))
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.com")
    expect(res.headers.get("access-control-allow-credentials")).toBe("true")
    expect(res.headers.get("access-control-expose-headers")).toBe("x-total")
  })

  test("credentials + origin:* throws at construction", () => {
    expect(() => cors({ credentials: true })).toThrow(/credentials/)
    expect(() => cors({ credentials: true, origin: "*" })).toThrow(/credentials/)
    expect(() => cors({ credentials: true, origin: ["*"] })).toThrow(/credentials/)
    expect(() => cors({ credentials: true, origin: ["https://app.com", "*"] })).toThrow(
      /credentials/,
    )
  })

  test("no Origin header → no Allow-Origin for a non-* policy", async () => {
    const app = server()
      .use(cors({ origin: "https://app.com" }))
      .get("/", () => "ok")
    const res = await app.fetch(new Request("http://x/"))
    expect(res.headers.get("access-control-allow-origin")).toBeNull()
  })

  test("a merged group's cors answers a preflight to its routes", async () => {
    const group = server()
      .use(cors({ origin: "https://app.com" }))
      .post("/items", () => ({ ok: true }))
    const app = server().merge(group)
    const res = await app.fetch(
      new Request("http://x/items", {
        method: "OPTIONS",
        headers: { origin: "https://app.com", "access-control-request-method": "POST" },
      }),
    )
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe("https://app.com")
  })

  test("CORS headers land on error responses too", async () => {
    const app = server({ logger: silentLogger })
      .use(cors())
      .get("/boom", () => {
        throw new Error("x")
      })
    const res = await app.fetch(new Request("http://x/boom", origin("https://app.com")))
    expect(res.status).toBe(500)
    expect(res.headers.get("access-control-allow-origin")).toBe("*")
  })

  test("native preflight hook and portable header hook preserve CORS headers", async () => {
    const middleware = cors({ origin: "https://app.com", credentials: true, maxAge: 60 })
    const request = {
      method: "OPTIONS",
      url: "http://t/resource",
      header: (name: string) =>
        ({
          origin: "https://app.com",
          "access-control-request-method": "POST",
          "access-control-request-headers": "authorization",
        })[name] ?? null,
    }
    const preflight = await middleware.onNodeRequest!(request)
    expect(preflight?.status).toBe(204)
    expect(preflight?.headers.get("access-control-allow-headers")).toBe("authorization")
    expect(preflight?.headers.get("access-control-max-age")).toBe("60")

    // The portable hook runs against any ResponseHeadersView - a real Headers works verbatim.
    const headers = new Headers()
    await middleware.onResponseHeaders!(headers, request, 200)
    expect(headers.get("access-control-allow-origin")).toBe("https://app.com")
    expect(headers.get("access-control-allow-credentials")).toBe("true")

    const nodeResponse: NodeResponseContext = {
      status: 200,
      headers: { Vary: "Accept" },
      headersAreLowercase: false,
      cookies: undefined,
      body: "ok",
    }
    await middleware.onNodeResponseHeaders!(nodeResponse, request)
    expect(nodeResponse.headers?.vary).toBe("Accept, Origin")

    const noVaryResponse: NodeResponseContext = {
      status: 200,
      headers: { "x-other": "1" },
      headersAreLowercase: false,
      cookies: undefined,
      body: "ok",
    }
    await middleware.onNodeResponseHeaders!(noVaryResponse, request)
    expect(noVaryResponse.headers?.vary).toBe("Origin")
  })

  test("Node-direct twin preserves CORS headers without a Web response", async () => {
    const app = server()
      .use(nodeDirect())
      .use(cors({ origin: "https://app.com", credentials: true, exposedHeaders: ["x-total"] }))
      .get("/", () => ({ ok: true }))
    const outcome = await app.resolveNode(new Request("http://x/", origin("https://app.com")))
    expect(outcome.kind).toBe("json")
    if (outcome.kind !== "json") return
    expect(outcome.headers?.["access-control-allow-origin"]).toBe("https://app.com")
    expect(outcome.headers?.["access-control-allow-credentials"]).toBe("true")
    expect(outcome.headers?.["access-control-expose-headers"]).toBe("x-total")
    expect(outcome.headers?.vary).toBe("Origin")
  })
})

describe("cors preflight answers", () => {
  const preflight = (originHeader: string | undefined, requestHeaders?: string) => {
    const headers = new Headers({ "access-control-request-method": "POST" })
    if (originHeader !== undefined) headers.set("origin", originHeader)
    if (requestHeaders !== undefined) headers.set("access-control-request-headers", requestHeaders)
    return new Request("http://x/", { method: "OPTIONS", headers })
  }
  const advertised = (res: Response): Array<string | null> => [
    res.headers.get("access-control-allow-origin"),
    res.headers.get("access-control-allow-methods"),
    res.headers.get("access-control-allow-headers"),
    res.headers.get("access-control-max-age"),
  ]

  test("a listed origin gets the full answer", async () => {
    const app = server().use(cors({ origin: ["https://ok.com", "https://also.com"], maxAge: 60 }))
    const res = await app.fetch(preflight("https://also.com", "x-a, X-B"))
    expect(res.status).toBe(204)
    expect(res.headers.get("access-control-allow-origin")).toBe("https://also.com")
    expect(res.headers.get("access-control-allow-headers")).toBe("x-a, X-B")
    expect(res.headers.get("access-control-allow-methods")).toContain("POST")
    expect(res.headers.get("access-control-max-age")).toBe("60")
  })

  test("an origin that is not allowed learns nothing about methods or headers", async () => {
    const app = server().use(cors({ origin: ["https://ok.com"], maxAge: 60 }))
    for (const sent of ["https://evil.com", undefined]) {
      const res = await app.fetch(preflight(sent, "x-a"))
      expect(res.status).toBe(204)
      expect(advertised(res)).toEqual([null, null, null, null])
    }
  })

  test("requested header names are reflected only when each is a valid token", async () => {
    const app = server().use(cors({ origin: "https://ok.com" }))
    const reflected = async (requested: string) =>
      (await app.fetch(preflight("https://ok.com", requested))).headers.get(
        "access-control-allow-headers",
      )
    expect(await reflected("x-a,, x-b ,")).toBe("x-a, x-b")
    expect(await reflected("x-a, bad header")).toBeNull()
    expect(await reflected("x-a, yé")).toBeNull()
    expect(await reflected(" , ")).toBeNull()
    expect(await reflected("x".repeat(4097))).toBeNull()
  })

  test("a predicate origin and an explicit allowedHeaders list are honoured", async () => {
    const app = server().use(
      cors({ origin: (candidate) => candidate.endsWith(".ok.com"), allowedHeaders: ["x-fixed"] }),
    )
    const allowed = await app.fetch(preflight("https://a.ok.com", "x-other"))
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://a.ok.com")
    expect(allowed.headers.get("access-control-allow-headers")).toBe("x-fixed")
    const refused = await app.fetch(preflight("https://a.evil.com", "x-other"))
    expect(advertised(refused)).toEqual([null, null, null, null])
  })

  test("the native preflight hook withholds the answer from a disallowed origin", async () => {
    const middleware = cors({ origin: ["https://ok.com"], maxAge: 5 })
    const request = (originHeader: string) => ({
      method: "OPTIONS",
      url: "http://t/resource",
      header: (name: string) =>
        ({
          origin: originHeader,
          "access-control-request-method": "POST",
          "access-control-request-headers": "x-a",
        })[name] ?? null,
    })
    const refused = await middleware.onNodeRequest!(request("https://evil.com"))
    expect(refused?.status).toBe(204)
    expect(refused?.headers.get("access-control-allow-methods")).toBeNull()
    const allowed = await middleware.onNodeRequest!(request("https://ok.com"))
    expect(allowed?.headers.get("access-control-allow-methods")).toContain("POST")
    expect(allowed?.headers.get("access-control-allow-headers")).toBe("x-a")
    expect(allowed?.headers.get("access-control-max-age")).toBe("5")
  })
})
