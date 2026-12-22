import assert from "node:assert/strict"
import { connect as h2connect } from "node:http2"
import { connect, type Socket } from "node:net"
import { test } from "node:test"
import { server } from "@nifrajs/core"
import { websocket } from "@nifrajs/core/ws"
import { fromNodeHandler, fromNodeMiddleware, serve } from "../src/index.ts"

const LOCAL = { port: 0, hostname: "127.0.0.1" }
const BOUND = { timeout: 10_000 }
const CONNECT = "CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n"

async function tunnelClient(port: number): Promise<Socket> {
  const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true })
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  return socket
}

test("a rejected async Node handler or middleware rejects the response", BOUND, async () => {
  const handler = fromNodeHandler(async () => {
    throw new Error("boom")
  })
  await assert.rejects(handler(new Request("http://x.test/")), /boom/)

  const middleware = fromNodeMiddleware(async () => {
    throw new Error("boom")
  })
  await assert.rejects(middleware(new Request("http://x.test/")), /boom/)
})

test("a chain that ends after committing headers still returns its response", BOUND, async () => {
  const middleware = fromNodeMiddleware((_req, res, next) => {
    res.statusCode = 201
    res.flushHeaders()
    next()
    setImmediate(() => res.end("done"))
  })
  const response = await middleware(new Request("http://x.test/"))
  assert.equal(response?.status, 201)
  assert.equal(await response?.text(), "done")
})

test("middleware may continue after the response head is published", BOUND, async () => {
  const middleware = fromNodeMiddleware(
    (_req, res, next) => {
      res.write("prefix-")
      setImmediate(next)
    },
    (_req, res) => {
      res.end("suffix")
    },
  )
  const response = await middleware(new Request("http://x.test/"))
  assert.equal(await response?.text(), "prefix-suffix")
})

test("a request with no peer address does not claim to be loopback", BOUND, async () => {
  const handler = fromNodeHandler((req, res) => {
    res.end(`${req.socket.remoteAddress}|${req.socket.remoteFamily}`)
  })
  const response = await handler(new Request("http://x.test/"))
  assert.equal(await response.text(), "undefined|undefined")
})

test("a tunnel handler sees close when the peer resets the connection", BOUND, async () => {
  const closed = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("close", () => closed.resolve())
        socket.resume()
        socket.write("ready")
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    client.write(CONNECT)
    await new Promise((resolve) => client.once("data", resolve))
    client.resetAndDestroy()
    await closed.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("a tunnel that ends its side still receives what the peer sends next", BOUND, async () => {
  const late = Promise.withResolvers<string>()
  const finished = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("data", (chunk) => late.resolve(String(chunk)))
        socket.on("close", () => finished.resolve())
        socket.end("bye")
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    const ended = new Promise((resolve) => client.once("end", resolve))
    client.resume()
    client.write(CONNECT)
    await ended
    client.write("late-bytes")
    assert.equal(await late.promise, "late-bytes")
    // Both halves done: the connection must not be left behind.
    client.end()
    await finished.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("an HTTP/2 WebSocket frame split across DATA frames is reassembled", BOUND, async () => {
  const app = server()
    .use(websocket())
    .ws("/ws", {
      message(ws, data) {
        ws.send(`echo:${String(data)}`)
      },
    })
  const running = await serve(app, { ...LOCAL, http2: true })
  const client = h2connect(`http://127.0.0.1:${running.port}`)
  try {
    await new Promise((resolve) => client.once("remoteSettings", resolve))
    const stream = client.request({
      ":method": "CONNECT",
      ":protocol": "websocket",
      ":scheme": "http",
      ":path": "/ws",
      ":authority": `127.0.0.1:${running.port}`,
      "sec-websocket-version": "13",
    })
    await new Promise((resolve) => stream.once("response", resolve))
    const key = [1, 2, 3, 4]
    const masked = Buffer.from("hello").map((byte, i) => byte ^ (key[i % 4] ?? 0))
    const frame = Buffer.concat([Buffer.from([0x81, 0x85, ...key]), masked])
    const reply = new Promise<Buffer>((resolve) => stream.once("data", resolve))
    // Each write is its own DATA frame once the previous one has flushed.
    for (const piece of [frame.subarray(0, 1), frame.subarray(1, 5), frame.subarray(5)]) {
      await new Promise<void>((resolve) => stream.write(piece, () => resolve()))
      await new Promise((resolve) => client.ping(resolve))
    }
    assert.equal((await reply).subarray(2).toString(), "echo:hello")
  } finally {
    client.destroy()
    await running.stop({ force: true })
  }
})
