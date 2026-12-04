import { afterEach, expect, test } from "bun:test"
import { server } from "@nifrajs/core"
import { type NodeServer, serve, serveStatic } from "../src/index.ts"

let running: NodeServer | undefined
afterEach(async () => {
  await running?.stop({ drainMs: 50 })
  running = undefined
})

const files = () => serveStatic({ dir: import.meta.dir })
const get = (path: string) => fetch(`http://127.0.0.1:${running?.port}${path}`)

test("a static mount miss still reaches an async route", async () => {
  const app = server().get("/async", async () => ({ ok: true }))
  running = await serve(app, { hostname: "127.0.0.1", port: 0, static: files() })
  expect(await (await get("/async")).json()).toEqual({ ok: true })
})

test("an async app rejection after a static mount miss is a flat 500", async () => {
  const app = {
    resolveNodeSource: (): Promise<never> => Promise.reject(new Error("secret detail")),
    fetch: () => new Response(),
  }
  running = await serve(app, { hostname: "127.0.0.1", port: 0, static: files() })
  const res = await get("/async")
  expect(res.status).toBe(500)
  expect(await res.text()).not.toContain("secret detail")
})

test("a body that fails on its first read is a 500", async () => {
  const app = {
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.error(new Error("body failed"))
          },
        }),
      ),
  }
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  expect((await get("/")).status).toBe(500)
})

test("a body that fails after bytes are out breaks the response off", async () => {
  let pulls = 0
  const app = {
    fetch: () =>
      new Response(
        new ReadableStream({
          pull(controller) {
            pulls += 1
            if (pulls < 3) controller.enqueue(new Uint8Array([pulls]))
            else controller.error(new Error("body failed"))
          },
        }),
      ),
  }
  running = await serve(app, { hostname: "127.0.0.1", port: 0 })
  await expect(get("/").then((res) => res.arrayBuffer())).rejects.toThrow()
})
