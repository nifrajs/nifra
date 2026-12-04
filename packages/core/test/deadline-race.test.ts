import { describe, expect, test } from "bun:test"
import { server, silentLogger } from "../src/server.ts"

const get = (path: string): Request => new Request(`http://test${path}`)

describe("a route under requestTimeoutMs", () => {
  test("answers with the handler's own result when it settles first", async () => {
    const app = server({ requestTimeoutMs: 60_000 }).get("/ok", async () => ({ ok: true }))
    expect(await (await app.fetch(get("/ok"))).json()).toEqual({ ok: true })
  })

  test("answers a handler's rejection as the usual 500", async () => {
    const app = server({ requestTimeoutMs: 60_000, logger: silentLogger }).get(
      "/fail",
      async () => {
        throw new Error("boom")
      },
    )
    expect((await app.fetch(get("/fail"))).status).toBe(500)
  })

  test("answers 503 when an abort listener fails the work in place", async () => {
    const app = server({ requestTimeoutMs: 1, logger: silentLogger }).get(
      "/stuck",
      (c) =>
        new Promise<never>((_resolve, reject) => {
          c.signal.addEventListener("abort", () => reject(new Error("aborted")))
        }),
    )
    const response = await app.fetch(get("/stuck"))
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: "request_timeout" })
  })
})
