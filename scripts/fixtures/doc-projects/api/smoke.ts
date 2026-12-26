import assert from "node:assert/strict"
import { examples } from "./client"
import { app } from "./server"

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) })
try {
  const results = await examples(server.url.origin)
  assert.deepEqual(results.user.data, { id: "1" })
  assert.deepEqual(results.created.data, { created: "Ada" })
  assert.deepEqual(results.search.data, { page: "3" })
  assert.deepEqual(results.post.data, { postId: "2" })
  assert.deepEqual(results.file.data, { name: "report" })
} finally {
  await server.stop(true)
}
