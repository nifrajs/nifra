import { describe, expect, test } from "bun:test"
import { server } from "../src/server/server.ts"

const DECLARED = { "x-frame-options": "DENY", vary: "Origin" }

/** A declared default and a header the request sets itself, rendered from a plain value. */
const app = server()
  .responseHeaders(DECLARED)
  .get("/plain", (c) => {
    c.set.headers["x-request-id"] = "abc"
    return { ok: true }
  })
  .get("/override", (c) => {
    c.set.headers["X-Frame-Options"] = "SAMEORIGIN"
    c.set.headers["content-type"] = "application/problem+json"
    c.set.status = 201
    return { ok: true }
  })
  .get("/cookie", (c) => {
    c.set.headers["x-request-id"] = "abc"
    c.set.cookie("a", "1")
    return { ok: true }
  })

const get = (path: string) => app.fetch(new Request(`http://x${path}`))

describe("declared headers beside a request's own", () => {
  test("both are sent with the JSON body", async () => {
    const res = await get("/plain")
    expect(res.status).toBe(200)
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(res.headers.get("vary")).toBe("Origin")
    expect(res.headers.get("x-request-id")).toBe("abc")
    expect(res.headers.get("content-type")).toStartWith("application/json")
    expect(await res.json()).toEqual({ ok: true })
  })

  test("the request's value replaces the declared one once, whatever its casing", async () => {
    const res = await get("/override")
    expect(res.status).toBe(201)
    expect(res.headers.get("x-frame-options")).toBe("SAMEORIGIN")
    expect(res.headers.get("vary")).toBe("Origin")
    expect(res.headers.get("content-type")).toBe("application/problem+json")
  })

  test("a queued cookie keeps every header", async () => {
    const res = await get("/cookie")
    expect(res.headers.getSetCookie()).toHaveLength(1)
    expect(res.headers.get("x-frame-options")).toBe("DENY")
    expect(res.headers.get("x-request-id")).toBe("abc")
  })
})
