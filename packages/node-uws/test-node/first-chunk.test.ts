import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import { server } from "@nifrajs/core"
import { serve, type UwsServer } from "../src/index.ts"
import { rawExchange } from "./support.ts"

// What the source does after its first event, held until the client has that event.
type Next = "chunk" | "close" | "error"

const FIRST = "data: first\n\n"
const SECOND = "data: second\n\n"
const gates = new Map<string, () => void>()

function held(next: Next, declared: boolean): Response {
  const encoder = new TextEncoder()
  const release = new Promise<void>((resolve) => gates.set(`${next}-${declared}`, resolve))
  let pulls = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (pulls++ === 0) return controller.enqueue(encoder.encode(FIRST))
      await release
      if (next === "error") return controller.error(new Error("source failed"))
      if (next === "chunk") controller.enqueue(encoder.encode(SECOND))
      controller.close()
    },
  })
  const length = FIRST.length + (next === "chunk" ? SECOND.length : 0)
  const headers: Record<string, string> = { "content-type": "text/event-stream" }
  // A close or an error after the first event leaves a longer declared body unfinished.
  if (declared)
    headers["content-length"] = String(next === "chunk" ? length : length + SECOND.length)
  return new Response(body, { headers })
}

let app: UwsServer
before(async () => {
  let routes = server()
  for (const next of ["chunk", "close", "error"] as const)
    for (const declared of [false, true])
      routes = routes.get(`/${next}-${declared}`, () => held(next, declared))
  app = await serve(routes, { port: 0 })
})
after(() => app.stop())

for (const next of ["chunk", "close", "error"] as const)
  for (const declared of [false, true]) {
    const name = `${next}-${declared}`
    test(`the first event goes out while the second read is pending (${name})`, async () => {
      let sawFirst = false
      const { received: whole, end } = await rawExchange(
        app.port,
        `GET /${name} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`,
        (received) => {
          if (!sawFirst && received.includes(FIRST)) {
            sawFirst = true
            gates.get(name)?.()
          }
          return false
        },
      )
      // Releases a route that held its first event back, so a failure does not strand the server.
      gates.get(name)?.()
      assert.ok(sawFirst, "the first event never arrived on its own")
      assert.equal(end, "closed", "the server never ended the response")
      assert.equal(whole.includes(SECOND), next === "chunk")
      if (!declared) assert.equal(whole.endsWith("0\r\n\r\n"), next !== "error")
    })
  }
