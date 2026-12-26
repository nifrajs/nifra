import assert from "node:assert/strict"
import { userName } from "./client"
import { app as publicApp } from "./public"
import { app } from "./server"

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) })
try {
  assert.equal(await userName(server.url.origin), "Ada")
} finally {
  await server.stop(true)
}
const spec = await publicApp.fetch(new Request("https://example.test/openapi.json"))
assert.equal(spec.status, 200)
assert.match(await spec.text(), /"\/users\/\{id\}"/)
