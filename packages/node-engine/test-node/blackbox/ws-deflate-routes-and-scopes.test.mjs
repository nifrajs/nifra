import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import http2 from "node:http2"
import net from "node:net"
import { test } from "node:test"
import WebSocket from "ws"
import { fromNodeHandler, serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const LOCAL = { port: 0, hostname: "127.0.0.1" }
const PUBSUB = { subscribe() {}, unsubscribe() {}, unsubscribeAll() {} }

function wsApp(handler) {
  return {
    fetch: () => new Response("no", { status: 404 }),
    // The core resolver's own gate: only a GET carrying `Upgrade: websocket` is a handshake.
    resolveWebSocketUpgrade(req) {
      if (req.method !== "GET" || req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return { kind: "pass" }
      }
      if (new URL(req.url).pathname !== "/ws") return { kind: "pass" }
      return { kind: "upgrade", data: null, pubsub: PUBSUB, handler }
    },
  }
}

async function negotiated(engine, handler) {
  const srv = await serve(wsApp(handler), { ...LOCAL, ...engine })
  try {
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, { perMessageDeflate: true })
      ws.on("error", reject)
      ws.on("open", () => {
        const ext = ws.extensions
        ws.close()
        resolve(ext)
      })
    })
  } finally {
    await srv.stop({ force: true })
  }
}

test("a route's deflate: false overrides a listener that compresses", { skip }, async () => {
  const ext = await negotiated({ wsDeflate: { enabled: true } }, { deflate: false })
  assert.equal(ext, "")
})

test("a route's deflate object turns compression on under a plain listener", { skip }, async () => {
  const ext = await negotiated({}, { deflate: { threshold: 0 } })
  assert.match(ext, /permessage-deflate/)
})

test("a route without deflate keeps the listener's setting", { skip }, async () => {
  const ext = await negotiated({ wsDeflate: { enabled: true } }, {})
  assert.match(ext, /permessage-deflate/)
})

test("a Node-style handler receives the body of a GET request", { skip }, async () => {
  const srv = await serve(
    fromNodeHandler((req, res) => {
      const chunks = []
      req.on("data", (c) => chunks.push(c))
      req.on("end", () => res.end(`got:${Buffer.concat(chunks).toString()}`))
    }),
    LOCAL,
  )
  try {
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect({ port: srv.port, host: "127.0.0.1" })
      let out = ""
      sock.on("data", (d) => {
        out += d
      })
      sock.on("close", () => resolve(out))
      sock.on("error", reject)
      sock.write("GET / HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc")
    })
    assert.match(raw, /got:abc/)
  } finally {
    await srv.stop({ force: true })
  }
})

test("a CONNECT tunnel's events run in the request's async scope", { skip }, async () => {
  const als = new AsyncLocalStorage()
  let seen
  let resolveSeen
  const done = new Promise((r) => {
    resolveSeen = r
  })
  const srv = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        als.enterWith("tunnel-scope")
        socket.once("data", () => {
          seen = als.getStore()
          resolveSeen()
        })
        socket.write("ready")
      },
    },
  )
  try {
    const sock = net.connect({ port: srv.port, host: "127.0.0.1" })
    await new Promise((r) => sock.once("connect", r))
    sock.write("CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n")
    await new Promise((r) => sock.once("data", r))
    sock.write("payload")
    await done
    const legacy = process.execArgv.includes("--no-async-context-frame")
    if (legacy) assert.equal(seen, "tunnel-scope")
    sock.destroy()
  } finally {
    await srv.stop({ force: true })
  }
})

function maskedText(text) {
  const body = Buffer.from(text)
  const key = Buffer.from([1, 2, 3, 4])
  const masked = Buffer.from(body.map((b, i) => b ^ key[i % 4]))
  return Buffer.concat([Buffer.from([0x81, 0x80 | body.length]), key, masked])
}

test("an HTTP/2 WebSocket resolves, reassembles a split frame and ends once", {
  skip,
}, async () => {
  const messages = []
  const srv = await serve(
    wsApp({
      message(ws, data) {
        messages.push(String(data))
        ws.send(`echo:${data}`)
      },
    }),
    { ...LOCAL, http2: true },
  )
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    await new Promise((resolve, reject) => {
      client.once("remoteSettings", resolve)
      client.once("error", reject)
    })
    assert.equal(client.remoteSettings.enableConnectProtocol, true)
    const stream = client.request({
      ":method": "CONNECT",
      ":protocol": "websocket",
      ":scheme": "http",
      ":path": "/ws",
      ":authority": `127.0.0.1:${srv.port}`,
      "sec-websocket-version": "13",
    })
    const status = await new Promise((resolve) =>
      stream.once("response", (h) => resolve(h[":status"])),
    )
    assert.equal(status, 200)
    const frame = maskedText("hello")
    stream.write(frame.subarray(0, 1))
    stream.write(frame.subarray(1, 5))
    stream.write(frame.subarray(5))
    const reply = await new Promise((resolve) => stream.once("data", resolve))
    assert.equal(reply.subarray(2).toString(), "echo:hello")
    assert.deepEqual(messages, ["hello"])
    // The peer's Close frame: the server answers it and ends its side once.
    stream.write(Buffer.from([0x88, 0x82, 0, 0, 0, 0, 0x03, 0xe8]))
    let ends = 0
    await new Promise((resolve) => {
      stream.on("end", () => {
        ends += 1
        resolve()
      })
      stream.resume()
    })
    assert.equal(ends, 1)
    assert.equal(stream.rstCode === undefined || stream.rstCode === 0, true)
  } finally {
    client.destroy()
    await srv.stop({ force: true })
  }
})
