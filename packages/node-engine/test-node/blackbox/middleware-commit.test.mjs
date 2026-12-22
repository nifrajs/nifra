import assert from "node:assert/strict"
import { test } from "node:test"
import { fromNodeMiddleware } from "../../src/index.ts"

test("a middleware that commits headers and then ends the chain still returns its response", async () => {
  const handler = fromNodeMiddleware((_req, res, next) => {
    res.statusCode = 201
    res.flushHeaders()
    next()
    setImmediate(() => res.end("done"))
  })
  const response = await handler(new Request("http://x.test/"))
  assert.notEqual(
    response,
    undefined,
    "the committed response must not be reported as a pass-through",
  )
  assert.equal(response.status, 201)
  assert.equal(await response.text(), "done")
})

test("a middleware chain that commits nothing still passes through", async () => {
  const handler = fromNodeMiddleware((_req, res, next) => {
    res.setHeader("x-seen", "1")
    next()
  })
  assert.equal(await handler(new Request("http://x.test/")), undefined)
})
