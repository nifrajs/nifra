import assert from "node:assert/strict"
import { startTurn } from "./client"

const token = crypto.randomUUID()
process.env.CONTROL_TOKEN = token
const { app } = await import("./control")
const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) })
try {
  const create = new URL("/session/create", server.url)
  const denied = await fetch(create, { method: "POST" })
  assert.equal(denied.status, 401)
  const headers = { authorization: `Bearer ${token}`, "content-type": "application/json" }
  const invalid = await fetch(create, { method: "POST", headers, body: "{}" })
  assert.equal(invalid.status, 422)

  const events: [number, string][] = []
  const done = Promise.withResolvers<void>()
  const subscription = await startTurn(server.url.origin, token, (seq, text) => {
    events.push([seq, text])
    if (events.length === 3) done.resolve()
  })
  try {
    await done.promise
    assert.deepEqual(events, [
      [0, "part 0"],
      [1, "part 1"],
      [2, "part 2"],
    ])
  } finally {
    subscription.close()
  }
} finally {
  await server.stop(true)
}
