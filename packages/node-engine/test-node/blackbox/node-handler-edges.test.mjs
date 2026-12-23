import assert from "node:assert/strict"
import { test } from "node:test"
import { fromNodeHandler, fromNodeMiddleware } from "../../src/index.ts"

const request = (headers = {}) => new Request("http://x.test/path?q=1", { headers })

test("a rejected async Node handler rejects the response instead of hanging", async () => {
  const handler = fromNodeHandler(async () => {
    throw new Error("boom")
  })
  await assert.rejects(handler(request()), /boom/)
})

test("a rejected async Node middleware rejects instead of hanging", async () => {
  const middleware = fromNodeMiddleware(async () => {
    throw new Error("boom")
  })
  await assert.rejects(middleware(request()), /boom/)
})

test("a request header named constructor does not shadow the headers object", async () => {
  const handler = fromNodeHandler((req, res) => {
    const own = Object.hasOwn(req.headers, "constructor")
    res.end(`${own}:${req.headers.constructor}:${req.headers.toString === undefined}`)
  })
  const res = await handler(request({ constructor: "custom" }))
  assert.equal(await res.text(), "true:custom:false")
})

test("a request with no peer address reports none instead of loopback", async () => {
  const handler = fromNodeHandler((req, res) => {
    res.end(`${req.socket.remoteAddress}:${req.socket.remoteFamily}`)
  })
  const res = await handler(request())
  assert.equal(await res.text(), "undefined:undefined")
})
