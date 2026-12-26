import assert from "node:assert/strict"
import { app } from "./backend/server"
import { runSync } from "./frontend/sync"

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) })
try {
  const page = await fetch(server.url)
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<p>Guest<\/p>/)
  assert.deepEqual(await runSync("next", server.url.origin), { applied: 12, nextCursor: "next" })
  const invalid = await fetch(new URL("/api/sync", server.url), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cursor: 1 }),
  })
  assert.equal(invalid.status, 422)
} finally {
  await server.stop(true)
}
