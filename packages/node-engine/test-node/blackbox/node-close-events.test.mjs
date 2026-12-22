import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { fromNodeHandler, serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const LOCAL = { port: 0, hostname: "127.0.0.1" }

function connectTo(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true })
    sock.once("connect", () => resolve(sock))
    sock.once("error", reject)
  })
}

test("a Node-style response announces close exactly once", { skip }, async () => {
  let closes = 0
  const handler = fromNodeHandler((_req, res) => {
    res.on("close", () => {
      closes += 1
    })
    res.end("done")
  })
  const res = await handler(new Request("http://x.test/"))
  assert.equal(await res.text(), "done")
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r))
  assert.equal(closes, 1)
})

test("an HTTP/1.1 tunnel handler sees close when the peer resets the connection", {
  skip,
}, async () => {
  let resolveClosed
  const closed = new Promise((r) => {
    resolveClosed = r
  })
  const srv = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("close", () => resolveClosed(true))
        socket.resume()
        socket.write("ready")
      },
    },
  )
  try {
    const sock = await connectTo(srv.port)
    sock.write("CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n")
    await new Promise((r) => sock.once("data", r))
    // A reset is a full closure; a plain FIN would be only the peer's half-close.
    sock.resetAndDestroy()
    assert.equal(await closed, true)
  } finally {
    await srv.stop({ force: true })
  }
})
