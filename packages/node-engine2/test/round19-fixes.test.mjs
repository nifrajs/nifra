import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import net from "node:net"
import { test } from "node:test"
import { server as createApp } from "@nifrajs/core/server"
import { websocket } from "@nifrajs/core/ws"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

async function connectTunnel(port, target) {
  const sock = net.connect(port, "127.0.0.1")
  await new Promise((res, rej) => {
    sock.once("connect", res)
    sock.once("error", rej)
  })
  sock.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`)
  const chunks = []
  const waiters = []
  const text = () => Buffer.concat(chunks).toString("latin1")
  const settle = () => {
    for (const w of [...waiters]) {
      if (w.pred(text())) {
        waiters.splice(waiters.indexOf(w), 1)
        w.resolve()
      }
    }
  }
  sock.on("data", (d) => {
    chunks.push(d)
    settle()
  })
  return {
    sock,
    text,
    until: (pred) =>
      new Promise((resolve) => {
        waiters.push({ pred, resolve })
        settle()
      }),
  }
}

const countOf = (text, needle) => text.split(needle).length - 1

test(
  "a status line the handler writes in pieces is not preceded by a second one",
  NATIVE_TEST_OPTS,
  async () => {
    const app = createApp().get("/health", () => "ok")
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      async onConnect(_request, socket) {
        socket.write("HTTP/")
        await new Promise((r) => setImmediate(r))
        socket.write("1.1 200 Custom\r\n\r\npayload")
        return undefined
      },
    })
    try {
      const tunnel = await connectTunnel(running.port, "split.example:443")
      await tunnel.until((t) => t.includes("payload"))
      const seen = tunnel.text()
      assert.equal(countOf(seen, "HTTP/1.1 200"), 1, seen)
      assert.ok(seen.startsWith("HTTP/1.1 200 Custom\r\n\r\npayload"), seen)
      tunnel.sock.destroy()
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "bytes that merely begin like a status line are tunnel payload",
  NATIVE_TEST_OPTS,
  async () => {
    const app = createApp().get("/health", () => "ok")
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      async onConnect(_request, socket) {
        socket.write("HTTP")
        await new Promise((r) => setImmediate(r))
        socket.write("S is not a status line")
        return undefined
      },
    })
    try {
      const tunnel = await connectTunnel(running.port, "prefix.example:443")
      await tunnel.until((t) => t.includes("a status line"))
      const seen = tunnel.text()
      assert.ok(seen.startsWith("HTTP/1.1 200 "), seen)
      assert.ok(seen.endsWith("\r\n\r\nHTTPS is not a status line"), seen)
      tunnel.sock.destroy()
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "a handler that ends the tunnel after a short write still delivers the bytes",
  NATIVE_TEST_OPTS,
  async () => {
    const app = createApp().get("/health", () => "ok")
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      onConnect(_request, socket) {
        socket.end("HTT")
        return undefined
      },
    })
    try {
      const tunnel = await connectTunnel(running.port, "short.example:443")
      await tunnel.until((t) => t.endsWith("HTT"))
      assert.ok(tunnel.text().endsWith("\r\n\r\nHTT"), tunnel.text())
      tunnel.sock.destroy()
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "a response produced after the client left has its body cancelled",
  NATIVE_TEST_OPTS,
  async () => {
    let release
    const gate = new Promise((r) => {
      release = r
    })
    let started
    const handlerStarted = new Promise((r) => {
      started = r
    })
    let aborted
    const sawAbort = new Promise((r) => {
      aborted = r
    })
    let cancelled
    const bodyCancelled = new Promise((r) => {
      cancelled = r
    })
    const app = {
      async fetch(req) {
        req.signal.addEventListener("abort", () => aborted(), { once: true })
        started()
        await gate
        return new Response(
          new ReadableStream({
            pull(controller) {
              controller.enqueue(new Uint8Array([1]))
            },
            cancel() {
              cancelled(true)
            },
          }),
        )
      },
    }
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      engine: { eagerRequestSignal: true },
    })
    try {
      const sock = net.connect(running.port, "127.0.0.1")
      await new Promise((res, rej) => {
        sock.once("connect", res)
        sock.once("error", rej)
      })
      sock.write("GET /slow HTTP/1.1\r\nHost: x\r\n\r\n")
      await handlerStarted
      sock.resetAndDestroy()
      await sawAbort
      release()
      assert.equal(await bodyCancelled, true)
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "an error handler that throws is reported once, not handed back to itself",
  NATIVE_TEST_OPTS,
  async () => {
    let errorCalls = 0
    let called
    const firstCall = new Promise((r) => {
      called = r
    })
    const rejectEverything = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: () => ({ issues: [{ message: "no" }] }),
      },
    }
    const app = createApp()
      .use(websocket())
      .ws("/out", {
        sendSchema: rejectEverything,
        validateSend: true,
        open(ws) {
          ws.send(JSON.stringify({ a: 1 }))
        },
        error() {
          errorCalls++
          called()
          throw new Error("the handler itself failed")
        },
      })
    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const sock = net.connect(running.port, "127.0.0.1")
      await new Promise((res, rej) => {
        sock.once("connect", res)
        sock.once("error", rej)
      })
      sock.write(
        `GET /out HTTP/1.1\r\nHost: 127.0.0.1:${running.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${randomBytes(16).toString("base64")}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      )
      await firstCall
      await new Promise((r) => setImmediate(r))
      assert.equal(errorCalls, 1)
      sock.destroy()
    } finally {
      await running.stop({ force: true })
    }
  },
)

function h2Frame(type, flags, streamId, payload = Buffer.alloc(0)) {
  const head = Buffer.alloc(9)
  head.writeUIntBE(payload.length, 0, 3)
  head[3] = type
  head[4] = flags
  head.writeUInt32BE(streamId, 5)
  return Buffer.concat([head, payload])
}

test(
  "an HTTP/2 header block left open past the headers timeout closes the connection",
  NATIVE_TEST_OPTS,
  async () => {
    const running = await serveEngine(
      { fetch: () => new Response("ok") },
      {
        ...LOCAL_SETTINGS,
        http2: true,
        engine: { idleTimeoutMs: 0, requestTimeoutMs: 0, headersTimeoutMs: 300 },
      },
    )
    try {
      const sock = net.connect(running.port, "127.0.0.1")
      sock.on("error", () => {})
      sock.resume()
      const closed = new Promise((resolve) => sock.once("close", resolve))
      await new Promise((res) => sock.once("connect", res))
      // HEADERS without END_HEADERS: the rest of the block never arrives. The peer's bytes are all
      // consumed into the connection, so the transport buffer shows nothing pending.
      const block = Buffer.from([0x82, 0x86, 0x44, 0x05, ...Buffer.from("/hold"), 0x41, 0x01, 0x78])
      sock.write(
        Buffer.concat([
          Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"),
          h2Frame(4, 0, 0),
          h2Frame(1, 0x01, 1, block),
        ]),
      )
      await closed
    } finally {
      await running.stop({ force: true })
    }
  },
)
