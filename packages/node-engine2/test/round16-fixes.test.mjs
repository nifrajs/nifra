import assert from "node:assert/strict"
import http2 from "node:http2"
import { test } from "node:test"
import { fromNodeHandler } from "../dist/index.js"
import { LOCAL_SETTINGS, serveEngine } from "./helpers/targets.mjs"

const skip = process.env.NIFRA_TEST_ENGINE !== "v2"

test("response trailers keep repeated values and a field named __proto__", { skip }, async () => {
  const app = {
    fetch: fromNodeHandler((_req, res) => {
      res.writeHead(200, { "content-type": "text/plain" })
      res.addTrailers([
        ["x-proof", "a"],
        ["x-proof", "b"],
        ["__proto__", "kept"],
      ])
      res.end("ok")
    }),
  }
  const srv = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    const trailers = await new Promise((resolve, reject) => {
      const req = client.request({ ":path": "/" })
      req.on("trailers", (t) => resolve({ ...t, own: Object.keys(t) }))
      req.on("error", reject)
      req.resume()
      req.end()
    })
    assert.equal(trailers["x-proof"], "a, b")
    assert.ok(trailers.own.includes("__proto__"), JSON.stringify(trailers.own))
  } finally {
    client.close()
    await srv.stop({ force: true })
  }
})
