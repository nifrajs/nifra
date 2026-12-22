import assert from "node:assert/strict"
import http2 from "node:http2"
import net from "node:net"
import { test } from "node:test"
import { server } from "@nifrajs/core/server"
import { fromNodeMiddleware, serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const LOCAL = { port: 0, hostname: "127.0.0.1" }

function rawExchange(port, payload) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ port, host: "127.0.0.1" })
    let out = ""
    sock.on("data", (d) => {
      out += d
    })
    sock.on("close", () => resolve(out))
    sock.on("error", reject)
    sock.write(payload)
  })
}

test("a HEAD response keeps the representation's Content-Type", { skip }, async () => {
  const app = server().get("/j", () => ({ ok: true }))
  const srv = await serve(app, LOCAL)
  try {
    const raw = await rawExchange(
      srv.port,
      "HEAD /j HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n",
    )
    assert.match(raw, /content-type: application\/json/i)
    assert.doesNotMatch(raw, /\r\n\r\n.+/s)
  } finally {
    await srv.stop({ force: true })
  }
})

test("middleware may continue after an earlier one published the response head", {
  skip,
}, async () => {
  const handler = fromNodeMiddleware(
    (_req, res, next) => {
      res.write("prefix-")
      setImmediate(next)
    },
    (_req, res) => {
      res.end("suffix")
    },
  )
  const response = await handler(new Request("http://x.test/"))
  assert.equal(await response.text(), "prefix-suffix")
})

test("a leading blank line does not hide an HTTP/1.0 request line", { skip }, async () => {
  const srv = await serve({ fetch: () => new Response("ok") }, LOCAL)
  try {
    const raw = await rawExchange(srv.port, "\r\nGET / HTTP/1.0\r\nHost: x\r\n\r\n")
    assert.doesNotMatch(raw, /transfer-encoding: chunked/i)
    assert.match(raw, /\r\n\r\nok$/)
  } finally {
    await srv.stop({ force: true })
  }
})

test("an HTTP/2 stream reset aborts the signal of a pending WebSocket resolver", {
  skip,
}, async () => {
  let resolverSignal
  let release
  const pendingResolver = new Promise((r) => {
    release = r
  })
  const aborted = new Promise((resolve) => {
    globalThis.__nifraSignalProbe = (signal) => {
      resolverSignal = signal
      signal.addEventListener("abort", () => resolve(true), { once: true })
    }
  })
  const srv = await serve(
    {
      fetch: () => new Response("no", { status: 404 }),
      resolveWebSocketUpgrade(req) {
        if (req.method !== "GET" || req.headers.get("upgrade")?.toLowerCase() !== "websocket") {
          return { kind: "pass" }
        }
        globalThis.__nifraSignalProbe(req.signal)
        return pendingResolver
      },
    },
    { ...LOCAL, http2: true },
  )
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    await new Promise((resolve) => client.once("remoteSettings", resolve))
    const stream = client.request({
      ":method": "CONNECT",
      ":protocol": "websocket",
      ":scheme": "http",
      ":path": "/ws",
      ":authority": `127.0.0.1:${srv.port}`,
      "sec-websocket-version": "13",
    })
    stream.on("error", () => {})
    while (resolverSignal === undefined) await new Promise((r) => setImmediate(r))
    stream.close(http2.constants.NGHTTP2_CANCEL)
    assert.equal(await aborted, true)
    release({ kind: "pass" })
  } finally {
    delete globalThis.__nifraSignalProbe
    client.destroy()
    await srv.stop({ force: true })
  }
})
