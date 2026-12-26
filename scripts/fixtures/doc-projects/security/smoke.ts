import assert from "node:assert/strict"
import { app } from "./listings"
import { upload } from "./upload"

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => app.fetch(req) })
try {
  const png = new File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], "photo.png")
  const result = await upload([png, png, png], server.url.origin)
  assert.ok(result.ok)
  assert.equal(result.data.photos, 2)
  assert.match(result.data.key, /\.png$/)
  const invalid = new File(["plain text"], "photo.png", { type: "image/png" })
  assert.equal((await upload([invalid], server.url.origin)).status, 422)
} finally {
  await server.stop(true)
}
