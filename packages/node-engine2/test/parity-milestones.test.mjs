import assert from "node:assert/strict"
import diagnosticsChannel from "node:diagnostics_channel"
import { existsSync, unlinkSync } from "node:fs"
import http from "node:http"
import http2 from "node:http2"
import net from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import {
  bindSharedListenerSocket,
  dupSharedListenerFd,
  getRequestTrailers,
  isNativeAvailable,
  probe,
  serve,
  setResponseTrailers,
} from "../dist/index.js"

const skip = process.env.NIFRA_TEST_ENGINE !== "v2"

test("probe() and isNativeAvailable() report engine2 capabilities", { skip }, () => {
  assert.equal(isNativeAvailable(), true)
  const info = probe()
  assert.equal(info.ok, true)
  assert.equal(info.transport, "libuv-poll")
  assert.equal(info.capabilities.http1, true)
  assert.equal(info.capabilities.http2, true)
  assert.equal(info.capabilities.expectContinue, true)
  assert.equal(info.capabilities.unixSocket, true)
  assert.equal(info.capabilities.sharedListenerFd, true)
})

test("Expect: 100-continue sends 100 Continue before reading body", { skip }, async () => {
  const srv = await serve(
    {
      async fetch(req) {
        return new Response(`got:${await req.text()}`, { status: 200 })
      },
    },
    { hostname: "127.0.0.1", port: 0 },
  )
  try {
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "POST /up HTTP/1.1\r\nHost: localhost\r\nExpect: 100-continue\r\nContent-Length: 5\r\nConnection: close\r\n\r\n",
        )
      })
      let buf = ""
      let sentBody = false
      sock.on("data", (chunk) => {
        buf += chunk.toString("latin1")
        if (!sentBody && buf.includes("HTTP/1.1 100 Continue\r\n\r\n")) {
          sentBody = true
          sock.write("hello")
        }
      })
      sock.on("end", () => resolve(buf))
      sock.on("error", reject)
    })
    assert.ok(raw.startsWith("HTTP/1.1 100 Continue\r\n\r\n"))
    assert.ok(raw.includes("HTTP/1.1 200 OK"))
    assert.ok(raw.endsWith("got:hello"))
  } finally {
    await srv.stop()
  }
})

test("node:diagnostics_channel receives start and finish events", { skip }, async () => {
  const events = []
  const onStart = (msg) => events.push(["start", msg.request.method, msg.request.url])
  const onFinish = (msg) => events.push(["finish", msg.response.statusCode])
  diagnosticsChannel.subscribe("http.server.request.start", onStart)
  diagnosticsChannel.subscribe("http.server.response.finish", onFinish)
  const srv = await serve(
    {
      fetch() {
        return new Response("ok", { status: 201 })
      },
    },
    { hostname: "127.0.0.1", port: 0 },
  )
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/diag?x=1`)
    assert.equal(res.status, 201)
    assert.equal(await res.text(), "ok")
    assert.deepEqual(events, [
      ["start", "GET", "/diag?x=1"],
      ["finish", 201],
    ])
  } finally {
    diagnosticsChannel.unsubscribe("http.server.request.start", onStart)
    diagnosticsChannel.unsubscribe("http.server.response.finish", onFinish)
    await srv.stop()
  }
})

test("Unix domain socket (options.path) serves HTTP and cleans up on stop", { skip }, async () => {
  const sockPath = join(tmpdir(), `nifra-e2-${process.pid}-${Date.now()}.sock`)
  if (existsSync(sockPath)) unlinkSync(sockPath)
  const srv = await serve(
    {
      fetch(req) {
        return new Response(`uds:${new URL(req.url).pathname}`)
      },
    },
    { path: sockPath },
  )
  try {
    assert.equal(srv.path, sockPath)
    assert.equal(existsSync(sockPath), true)
    const body = await new Promise((resolve, reject) => {
      const req = http.request({ socketPath: sockPath, path: "/hello" }, (res) => {
        let data = ""
        res.setEncoding("utf8")
        res.on("data", (c) => {
          data += c
        })
        res.on("end", () => resolve(data))
      })
      req.on("error", reject)
      req.end()
    })
    assert.equal(body, "uds:/hello")
  } finally {
    await srv.stop()
  }
  assert.equal(existsSync(sockPath), false)
})

test("bindSharedListenerSocket + dupSharedListenerFd + engine.listenerFd serves requests", {
  skip,
}, async () => {
  const bound = bindSharedListenerSocket(0, "127.0.0.1")
  assert.ok(bound !== undefined && bound.fd >= 0 && bound.port > 0)
  const dup = dupSharedListenerFd(bound.fd)
  assert.ok(dup !== undefined && dup >= 0 && dup !== bound.fd)
  const srv = await serve(
    {
      fetch() {
        return new Response("shared-fd-ok")
      },
    },
    { engine: { listenerFd: dup } },
  )
  try {
    assert.equal(srv.port, bound.port)
    const res = await fetch(`http://127.0.0.1:${srv.port}/`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), "shared-fd-ok")
  } finally {
    await srv.stop()
  }
})

test("HTTP/2 request and response trailers round-trip", { skip }, async () => {
  const srv = await serve(
    {
      async fetch(req) {
        const body = await req.text()
        const reqTrailers = getRequestTrailers(req)
        setResponseTrailers(req, {
          "grpc-status": "0",
          "x-echo-trailer": reqTrailers["x-client-trailer"] ?? "missing",
        })
        return new Response(`body:${body}`, { status: 200 })
      },
    },
    { hostname: "127.0.0.1", port: 0, http2: true },
  )
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    const result = await new Promise((resolve, reject) => {
      const stream = client.request(
        { ":method": "POST", ":path": "/trailers", "content-type": "text/plain" },
        { waitForTrailers: true },
      )
      let status = 0
      let data = ""
      let trailers = {}
      stream.on("response", (headers) => {
        status = headers[":status"]
      })
      stream.on("wantTrailers", () => {
        stream.sendTrailers({ "x-client-trailer": "checksum-42" })
      })
      stream.setEncoding("utf8")
      stream.on("data", (chunk) => {
        data += chunk
      })
      stream.on("trailers", (t) => {
        trailers = t
      })
      stream.on("end", () => resolve({ status, data, trailers }))
      stream.on("error", reject)
      stream.end("payload")
    })
    assert.equal(result.status, 200)
    assert.equal(result.data, "body:payload")
    assert.equal(result.trailers["grpc-status"], "0")
    assert.equal(result.trailers["x-echo-trailer"], "checksum-42")
  } finally {
    client.close()
    await srv.stop()
  }
})

test("engine.streamRequestBodies streams unbounded req.body while capping req.text() with 413", {
  skip,
}, async () => {
  const srv = await serve(
    {
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/stream") {
          let total = 0
          for await (const chunk of req.body) {
            total += chunk.byteLength
          }
          return new Response(`streamed:${total}`)
        }
        const text = await req.text()
        return new Response(`text:${text.length}`)
      },
    },
    { hostname: "127.0.0.1", port: 0, maxBodySize: 1024, engine: { streamRequestBodies: true } },
  )
  try {
    // 4 KiB exceeds maxBodySize (1 KiB) but succeeds via unbounded req.body streaming.
    const big = "x".repeat(4096)
    const r1 = await fetch(`http://127.0.0.1:${srv.port}/stream`, { method: "POST", body: big })
    assert.equal(r1.status, 200)
    assert.equal(await r1.text(), "streamed:4096")

    // Buffered req.text() enforces maxBodySize and responds 413.
    const r2 = await fetch(`http://127.0.0.1:${srv.port}/buffered`, { method: "POST", body: big })
    assert.equal(r2.status, 413)

    // Small buffered req.text() succeeds.
    const r3 = await fetch(`http://127.0.0.1:${srv.port}/buffered`, {
      method: "POST",
      body: "hello-stream",
    })
    assert.equal(r3.status, 200)
    assert.equal(await r3.text(), "text:12")
  } finally {
    await srv.stop()
  }
})

test("WebSocket cork, bufferedAmount, permessage-deflate, and native pubsub", {
  skip,
}, async () => {
  const INSTALL_NATIVE_PUBLISH = Symbol.for("@nifrajs/core/install-native-publish")
  let nativePublish = null
  const pubsub = {
    subscribe() {},
    unsubscribe() {},
    unsubscribeAll() {},
    [INSTALL_NATIVE_PUBLISH](fn) {
      nativePublish = fn
    },
  }
  const srv = await serve(
    {
      fetch() {
        return new Response("not-ws", { status: 404 })
      },
      resolveWebSocketUpgrade(req) {
        if (new URL(req.url).pathname !== "/ws") return { kind: "pass" }
        return {
          kind: "upgrade",
          data: null,
          pubsub,
          handler: {
            open(ws) {
              ws.subscribe("room1")
              assert.equal(typeof ws.getBufferedAmount?.(), "number")
              ws.cork?.(() => {
                ws.send("a")
                ws.send("b")
              })
            },
            message(ws, data) {
              if (data === "broadcast" && nativePublish) {
                nativePublish("room1", "from-native-pubsub")
              } else {
                ws.send(data)
              }
            },
          },
        }
      },
    },
    {
      hostname: "127.0.0.1",
      port: 0,
      engine: { wsDeflate: { enabled: true, threshold: 16 } },
    },
  )
  try {
    // 1. Verify Sec-WebSocket-Extensions negotiation over raw TCP upgrade.
    const upgradeHead = await new Promise((resolve, reject) => {
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "GET /ws HTTP/1.1\r\n" +
            "Host: localhost\r\n" +
            "Upgrade: websocket\r\n" +
            "Connection: Upgrade\r\n" +
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n" +
            "Sec-WebSocket-Version: 13\r\n" +
            "Sec-WebSocket-Extensions: permessage-deflate; client_max_window_bits\r\n\r\n",
        )
      })
      let buf = ""
      sock.on("data", (c) => {
        buf += c.toString("latin1")
        if (buf.includes("\r\n\r\n")) {
          sock.destroy()
          resolve(buf.split("\r\n\r\n")[0])
        }
      })
      sock.on("error", reject)
    })
    assert.ok(upgradeHead.includes("101 Switching Protocols"))
    assert.ok(upgradeHead.toLowerCase().includes("sec-websocket-extensions: permessage-deflate"))

    // 2. Verify corked open frames + native pubsub broadcast with Node's WebSocket client.
    const ws1 = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`)
    const ws2 = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`)
    const msgs1 = []
    const msgs2 = []
    const waitFor = (arr, ws, count) =>
      new Promise((resolve, reject) => {
        const onMsg = (ev) => {
          arr.push(ev.data)
          if (arr.length >= count) {
            ws.removeEventListener("message", onMsg)
            resolve()
          }
        }
        ws.addEventListener("message", onMsg)
        ws.addEventListener("error", reject, { once: true })
      })

    const p1 = waitFor(msgs1, ws1, 2)
    const p2 = waitFor(msgs2, ws2, 2)
    await Promise.all([p1, p2])
    assert.deepEqual(msgs1, ["a", "b"])
    assert.deepEqual(msgs2, ["a", "b"])
    assert.equal(typeof nativePublish, "function")

    const b1 = waitFor(msgs1, ws1, 3)
    const b2 = waitFor(msgs2, ws2, 3)
    ws1.send("broadcast")
    await Promise.all([b1, b2])
    assert.equal(msgs1[2], "from-native-pubsub")
    assert.equal(msgs2[2], "from-native-pubsub")

    ws1.close()
    ws2.close()
  } finally {
    await srv.stop()
  }
})

test("HTTP/2 Extended CONNECT (RFC 8441) advertises setting and relays tunnel bytes", {
  skip,
}, async () => {
  const srv = await serve(
    {
      fetch() {
        return new Response("not-connect", { status: 404 })
      },
    },
    {
      hostname: "127.0.0.1",
      port: 0,
      http2: true,
      onConnect(_req, socket) {
        socket.on("data", (chunk) => {
          socket.write(Buffer.concat([Buffer.from("h2-echo:"), chunk]))
          socket.end()
        })
      },
    },
  )
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    await new Promise((resolve, reject) => {
      client.once("remoteSettings", (settings) => {
        assert.equal(settings.enableConnectProtocol, true)
        resolve()
      })
      client.once("error", reject)
    })
    const echoed = await new Promise((resolve, reject) => {
      const stream = client.request({
        ":method": "CONNECT",
        ":protocol": "websocket",
        ":scheme": "http",
        ":path": "/h2-tunnel",
        ":authority": `127.0.0.1:${srv.port}`,
      })
      let status = 0
      let data = ""
      stream.on("response", (headers) => {
        status = headers[":status"]
        stream.write("ping-h2")
      })
      stream.setEncoding("utf8")
      stream.on("data", (c) => {
        data += c
      })
      stream.on("end", () => resolve({ status, data }))
      stream.on("error", reject)
    })
    assert.equal(echoed.status, 200)
    assert.equal(echoed.data, "h2-echo:ping-h2")
  } finally {
    client.close()
    await srv.stop()
  }
})
