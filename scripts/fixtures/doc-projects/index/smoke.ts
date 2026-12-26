import assert from "node:assert/strict"
import { inProcessClient } from "@nifrajs/client"
import { createWebApp } from "@nifrajs/web"
import { reactAdapter } from "@nifrajs/web-react"
import { backend } from "./backend/app"
import { getUser } from "./client"
import { clientEntry, manifest } from "./server-manifest"

const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: (req) => backend.fetch(req) })
try {
  assert.deepEqual((await getUser(server.url.origin)).data, { id: "7" })
} finally {
  await server.stop(true)
}

const app = createWebApp({
  adapter: reactAdapter,
  manifest,
  clientEntry,
  api: inProcessClient(backend),
})
const page = await app.fetch(new Request("https://example.test/"))
assert.equal(page.status, 200)
assert.match(await page.text(), /<h1>7<\/h1>/)
