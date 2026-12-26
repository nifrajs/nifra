import assert from "node:assert/strict"
import { createWebApp } from "@nifrajs/web"
import { reactAdapter } from "@nifrajs/web-react"
import { i18n } from "./backend/framework"
import { clientEntry, manifest } from "./server-manifest"

const app = createWebApp({ adapter: reactAdapter, i18n, manifest, clientEntry })
const get = (path: string) => app.fetch(new Request(new URL(path, "https://example.test").href))
for (const [path, text] of [
  ["/about", "en:about"],
  ["/fr/a-propos", "fr:about"],
  ["/de/ueber-uns", "de:about"],
  ["/fr/contactez-nous", "fr:contact"],
] as const) {
  const response = await get(path)
  assert.equal(response.status, 200, path)
  assert.ok((await response.text()).includes(`<p>${text}</p>`), path)
}
assert.equal((await get("/fr/missing")).status, 404)
assert.equal((await get("/de/contact")).status, 404)
