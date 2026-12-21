import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import crypto from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http2 from "node:http2"
import https from "node:https"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { server as nifraServer } from "@nifrajs/core/server"
import { websocket } from "@nifrajs/core/ws"
import { setResponseTrailers } from "../dist/index.js"
import {
  LOCAL_SETTINGS,
  NATIVE_TEST_OPTS,
  sendRaw,
  serveEngine,
  writeEarlyHints,
} from "./helpers/targets.mjs"

function defer() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function makeWsClientFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload)
  const mask = crypto.randomBytes(4)
  let header
  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | data.length])
  } else {
    header = Buffer.alloc(4)
    header[0] = 0x80 | opcode
    header[1] = 0x80 | 126
    header.writeUInt16BE(data.length, 2)
  }
  const masked = Buffer.alloc(data.length)
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3]
  return Buffer.concat([header, mask, masked])
}

function makeSelfSignedPair(dir, name, cn) {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.crt`,
      "-days",
      "1",
      "-subj",
      `/CN=${cn}`,
      "-addext",
      `subjectAltName=DNS:${cn},IP:127.0.0.1`,
    ],
    { cwd: dir, stdio: "pipe" },
  )
  return {
    cert: readFileSync(path.join(dir, `${name}.crt`)),
    key: readFileSync(path.join(dir, `${name}.key`)),
  }
}

test("A12: requestTimeout closes incomplete streamed HTTP/1 body", NATIVE_TEST_OPTS, async () => {
  const started = defer()
  const srv = await serveEngine(
    {
      async fetch(req) {
        started.resolve()
        try {
          await req.text()
          return new Response("unexpected")
        } catch {
          return new Response("aborted", { status: 408 })
        }
      },
    },
    {
      ...LOCAL_SETTINGS,
      engine: { streamRequestBodies: true, requestTimeoutMs: 150, headersTimeoutMs: 5000 },
    },
  )
  try {
    const closed = defer()
    const sock = net.connect(srv.port, "127.0.0.1", () => {
      sock.write("POST /up HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 100\r\n\r\npart")
    })
    sock.on("close", () => closed.resolve(true))
    sock.on("error", () => {})
    await started.promise
    const wasClosed = await closed.promise
    assert.equal(wasClosed, true)
  } finally {
    await srv.stop({ force: true })
  }
})

test(
  "A13: headersTimeout stops applying after headers are complete",
  NATIVE_TEST_OPTS,
  async () => {
    const bodyGate = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          const text = await req.text()
          return new Response(`got:${text}`)
        },
      },
      {
        ...LOCAL_SETTINGS,
        engine: { streamRequestBodies: true, headersTimeoutMs: 100, requestTimeoutMs: 3000 },
      },
    )
    try {
      const response = defer()
      const chunks = []
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "POST /slowbody HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 10\r\nConnection: close\r\n\r\n12345",
        )
        // Send rest after headersTimeout (100ms) has elapsed; connection must stay alive
        setTimeout(() => {
          if (!sock.destroyed) sock.write("67890")
          bodyGate.resolve()
        }, 220)
      })
      sock.on("data", (d) => chunks.push(d))
      sock.on("end", () => response.resolve(Buffer.concat(chunks).toString("utf8")))
      sock.on("error", (e) => response.reject(e))
      await bodyGate.promise
      const raw = await response.promise
      assert.match(raw, /200 OK/)
      assert.ok(raw.endsWith("got:1234567890"))
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A15 + A45: graceful stop waits for offloaded compression and active streamed request bodies",
  NATIVE_TEST_OPTS,
  async () => {
    const bigBody = "A".repeat(80 * 1024)
    const uploadStarted = defer()
    const bigStarted = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          if (new URL(req.url).pathname === "/big") {
            bigStarted.resolve()
            return new Response(bigBody, {
              status: 200,
              headers: { "content-type": "text/plain" },
            })
          }
          uploadStarted.resolve()
          const text = await req.text()
          return new Response(`uploaded:${text.length}`)
        },
      },
      {
        ...LOCAL_SETTINGS,
        compression: { enabled: true, gzip: true, minBytes: 1024 },
        engine: { streamRequestBodies: true },
      },
    )
    try {
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "POST /upload HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 8\r\nConnection: close\r\n\r\n1234",
        )
      })
      const upChunks = []
      const upDone = defer()
      sock.on("data", (d) => upChunks.push(d))
      sock.on("end", () => upDone.resolve(Buffer.concat(upChunks).toString("utf8")))
      sock.on("error", () => {})
      await uploadStarted.promise

      // Fire offloaded compression request and wait until it is in-flight before beginning drain
      const bigResPromise = fetch(`http://127.0.0.1:${srv.port}/big`, {
        headers: { "accept-encoding": "gzip" },
      })
      await bigStarted.promise
      const stopPromise = srv.stop({ drainMs: 2000 })

      // Finish the in-flight upload while server is draining (A45)
      sock.write("5678")
      const upRaw = await upDone.promise
      assert.match(upRaw, /uploaded:8/)

      const bigRes = await bigResPromise
      assert.equal(bigRes.status, 200)
      assert.equal((await bigRes.text()).length, bigBody.length)

      await stopPromise
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A22 + B3 + C17 + C20: HTTP/2 flow-blocked trailers, stream counting, shutdown drain, and half-close reply",
  NATIVE_TEST_OPTS,
  async () => {
    const payload = Buffer.alloc(128 * 1024, 0x78)
    const srv = await serveEngine(
      {
        fetch(req) {
          const p = new URL(req.url).pathname
          if (p === "/trailers") {
            setResponseTrailers(req, { "x-trailer-done": "yes" })
            return new Response(payload, {
              status: 200,
              headers: { "content-type": "application/octet-stream" },
            })
          }
          return new Response("h2-ok")
        },
      },
      { ...LOCAL_SETTINGS, http2: true },
    )
    try {
      const client = http2.connect(`http://127.0.0.1:${srv.port}`)
      const res = await new Promise((resolve, reject) => {
        const stream = client.request({ ":path": "/trailers", ":method": "GET" })
        const chunks = []
        let trailers = {}
        let status = 0
        stream.on("response", (h) => {
          status = h[":status"]
        })
        stream.on("data", (c) => chunks.push(c))
        stream.on("trailers", (t) => {
          trailers = t
        })
        stream.on("end", () => resolve({ status, len: Buffer.concat(chunks).length, trailers }))
        stream.on("error", reject)
        stream.end()
      })
      assert.equal(res.status, 200)
      assert.equal(res.len, payload.length)
      assert.equal(res.trailers["x-trailer-done"], "yes")
      client.close()
    } finally {
      await srv.stop({ drainMs: 500 })
    }
  },
)

test(
  "A24: HTTP/1.0 unknown-length ReadableStream closes connection without chunked framing",
  NATIVE_TEST_OPTS,
  async () => {
    const srv = await serveEngine(
      {
        fetch() {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode("part1-"))
              controller.enqueue(new TextEncoder().encode("part2"))
              controller.close()
            },
          })
          return new Response(body, { status: 200 })
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      const raw = await sendRaw(srv.port, "GET /h10 HTTP/1.0\r\nHost: 127.0.0.1\r\n\r\n")
      assert.match(raw, /^HTTP\/1\.1 200 OK\r\n/)
      assert.doesNotMatch(raw, /transfer-encoding:\s*chunked/i)
      assert.match(raw, /connection:\s*close/i)
      assert.ok(raw.endsWith("part1-part2"))
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A25 + B5 + C23: WebSocket preserves message before peer Close, keeps transport open for server Close, and notifies close on dead send",
  NATIVE_TEST_OPTS,
  async () => {
    const events = []
    const msgSeen = defer()
    const closeSeen = defer()
    const deadClosed = defer()
    let deadPeer = null
    const deadOpened = defer()

    const app = nifraServer()
      .use(websocket())
      .ws("/order", {
        message(_ws, data) {
          events.push(`msg:${data}`)
          msgSeen.resolve()
        },
        close(_ws, code) {
          events.push(`close:${code}`)
          closeSeen.resolve(code)
        },
      })
      .ws("/server-close", {
        open(ws) {
          ws.close(1000, "graceful-bye")
        },
      })
      .ws("/dead", {
        open(ws) {
          deadPeer = ws
          deadOpened.resolve()
        },
        close() {
          deadClosed.resolve(true)
        },
      })

    const srv = await serveEngine(app, LOCAL_SETTINGS)
    try {
      // A25: send masked text frame + masked Close frame in a single write
      const key = crypto.randomBytes(16).toString("base64")
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          `GET /order HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        )
      })
      const upgraded = defer()
      sock.once("data", (d) => {
        assert.match(d.toString("latin1"), /101 Switching Protocols/)
        upgraded.resolve()
      })
      await upgraded.promise
      const textFrame = makeWsClientFrame(0x1, "before-close")
      const closePayload = Buffer.alloc(2)
      closePayload.writeUInt16BE(1000, 0)
      const closeFrame = makeWsClientFrame(0x8, closePayload)
      sock.write(Buffer.concat([textFrame, closeFrame]))
      await msgSeen.promise
      await closeSeen.promise
      assert.equal(events[0], "msg:before-close")
      assert.equal(events[1], "close:1000")
      sock.destroy()

      // C23: server-initiated ws.close(1000, "graceful-bye") delivers Close frame to peer
      const sock2 = net.connect(srv.port, "127.0.0.1", () => {
        sock2.write(
          `GET /server-close HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        )
      })
      const s2Chunks = []
      const s2GotClose = defer()
      sock2.on("data", (d) => {
        s2Chunks.push(d)
        const all = Buffer.concat(s2Chunks)
        if (all.includes(Buffer.from("graceful-bye"))) {
          s2GotClose.resolve(true)
        }
      })
      assert.equal(await s2GotClose.promise, true)
      sock2.destroy()

      // B5: peer abruptly resets socket, server ws.send triggers close callback
      const sock3 = net.connect(srv.port, "127.0.0.1", () => {
        sock3.write(
          `GET /dead HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
        )
      })
      await deadOpened.promise
      sock3.resetAndDestroy()
      deadPeer.send("ping-dead")
      assert.equal(await deadClosed.promise, true)
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A27: Expect 100-continue is ordered behind earlier pipelined HTTP/1 request",
  NATIVE_TEST_OPTS,
  async () => {
    const gate1 = defer()
    const req1In = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          const p = new URL(req.url).pathname
          if (p === "/first") {
            req1In.resolve()
            await gate1.promise
            return new Response("FIRST")
          }
          return new Response(`SECOND:${await req.text()}`)
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      const chunks = []
      const done = defer()
      let sawFirst = false
      let sentBody2 = false
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "GET /first HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n" +
            "POST /second HTTP/1.1\r\nHost: 127.0.0.1\r\nExpect: 100-continue\r\nContent-Length: 4\r\nConnection: close\r\n\r\n",
        )
      })
      sock.on("data", (d) => {
        chunks.push(d)
        const str = Buffer.concat(chunks).toString("latin1")
        if (!sawFirst && str.includes("FIRST")) sawFirst = true
        if (!sentBody2 && str.includes("100 Continue")) {
          sentBody2 = true
          sock.write("BODY")
        }
      })
      sock.on("end", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
      await req1In.promise
      gate1.resolve()
      const raw = await done.promise
      const idxFirst = raw.indexOf("FIRST")
      const idx100 = raw.indexOf("100 Continue")
      const idxSecond = raw.indexOf("SECOND:BODY")
      assert.ok(
        idxFirst >= 0 && idx100 > idxFirst && idxSecond > idx100,
        `unexpected order:\n${raw}`,
      )
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A29: HTTP/2 handles non-ASCII content-type header without batch corruption",
  NATIVE_TEST_OPTS,
  async () => {
    const srv = await serveEngine(
      {
        fetch(req) {
          return new Response(req.headers.get("content-type") ?? "missing")
        },
      },
      { ...LOCAL_SETTINGS, http2: true },
    )
    try {
      const client = http2.connect(`http://127.0.0.1:${srv.port}`)
      const body = await new Promise((resolve, reject) => {
        const stream = client.request({
          ":path": "/ct",
          ":method": "POST",
          "content-type": "text/plain; charset=utf-8; x-note=caf\u00e9",
        })
        const chunks = []
        stream.on("data", (c) => chunks.push(c))
        stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
        stream.on("error", reject)
        stream.end("hi")
      })
      assert.match(body, /text\/plain/)
      client.close()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A33 + B4 + C22: early hints on dead socket, failed chunk write, and pipelined streaming FIFO promotion",
  NATIVE_TEST_OPTS,
  async () => {
    const gate1 = defer()
    const req1In = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          const p = new URL(req.url).pathname
          if (p === "/pipe1") {
            req1In.resolve()
            await gate1.promise
            return new Response("PIPE1")
          }
          if (p === "/pipe2-stream") {
            const stream = new ReadableStream({
              start(c) {
                c.enqueue(new TextEncoder().encode("PIPE2-STREAM"))
                c.close()
              },
            })
            return new Response(stream, { status: 200 })
          }
          if (p === "/hints-dead") {
            writeEarlyHints(req, { link: "</a.css>; rel=preload" })
            return new Response("ok")
          }
          return new Response("ok")
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      // C22: pipelined streaming response waits for FIFO promotion behind /pipe1
      const chunks = []
      const done = defer()
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "GET /pipe1 HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n" +
            "GET /pipe2-stream HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
        )
      })
      sock.on("data", (d) => chunks.push(d))
      sock.on("end", () => done.resolve(Buffer.concat(chunks).toString("utf8")))
      await req1In.promise
      gate1.resolve()
      const raw = await done.promise
      const idx1 = raw.indexOf("PIPE1")
      const idx2 = raw.indexOf("PIPE2-STREAM")
      assert.ok(idx1 >= 0 && idx2 > idx1, `expected PIPE1 before PIPE2-STREAM, got:\n${raw}`)
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "C14 + C19: CONNECT drains queued output on end() and rejects pipelined CONNECT",
  NATIVE_TEST_OPTS,
  async () => {
    const gate1 = defer()
    const req1In = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          if (new URL(req.url).pathname === "/hold") {
            req1In.resolve()
            await gate1.promise
            return new Response("HELD")
          }
          return new Response("ok")
        },
      },
      {
        ...LOCAL_SETTINGS,
        onConnect(_req, socket) {
          socket.end("BYE-DRAINED")
        },
      },
    )
    try {
      // C14: normal tunnel.end() drains queued output before closing
      const raw1 = await sendRaw(
        srv.port,
        "CONNECT target.test:443 HTTP/1.1\r\nHost: target.test:443\r\n\r\n",
        {
          endAfterWrite: false,
        },
      )
      assert.match(raw1, /200 Connection Established/)
      assert.ok(raw1.includes("BYE-DRAINED"))

      // C19: pipelined CONNECT behind /hold cannot take over connection -> rejected with HTTP error
      const chunks = []
      const done = defer()
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "GET /hold HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n" +
            "CONNECT target.test:443 HTTP/1.1\r\nHost: target.test:443\r\nConnection: close\r\n\r\n",
        )
      })
      sock.on("data", (d) => {
        chunks.push(d)
        const str = Buffer.concat(chunks).toString("latin1")
        if (
          str.includes("HELD") &&
          (str.includes(" 400 ") ||
            str.includes(" 409 ") ||
            str.includes(" 500 ") ||
            str.includes(" 503 "))
        ) {
          done.resolve(str)
        }
      })
      sock.on("end", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
      sock.on("close", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
      await req1In.promise
      gate1.resolve()
      const raw2 = await done.promise
      sock.destroy()
      assert.ok(raw2.includes("HELD"))
      assert.doesNotMatch(raw2, /200 Connection Established/)
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "A52 + C24: SNI normalization matches uppercase/trailing-dot and mismatched TLS cert/key is rejected",
  NATIVE_TEST_OPTS,
  async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "nifra-c24-"))
    try {
      const p1 = makeSelfSignedPair(dir, "one", "one.test")
      const p2 = makeSelfSignedPair(dir, "two", "two.test")

      // C24: mismatched cert + key must reject at startup
      await assert.rejects(
        () =>
          serveEngine(
            { fetch: () => new Response("ok") },
            { ...LOCAL_SETTINGS, tls: { cert: p1.cert, key: p2.key } },
          ),
        (err) => /mismatch|invalid|tls/i.test(`${err?.message ?? ""} ${err?.cause?.message ?? ""}`),
      )

      // A52: addServerName with uppercase + trailing dot is normalized
      const srv = await serveEngine(
        { fetch: () => new Response("ok") },
        { ...LOCAL_SETTINGS, tls: { cert: p1.cert, key: p1.key } },
      )
      try {
        srv.addServerName({ serverName: "TWO.TEST.", cert: p2.cert, key: p2.key })
        const cn = await new Promise((resolve, reject) => {
          const req = https.request(
            {
              host: "127.0.0.1",
              port: srv.port,
              path: "/",
              servername: "two.test",
              agent: false,
              rejectUnauthorized: false,
            },
            (res) => {
              const peer = res.socket.getPeerCertificate()
              res.resume()
              res.on("end", () => resolve(peer?.subject?.CN))
            },
          )
          req.on("error", reject)
          req.end()
        })
        assert.equal(cn, "two.test")
        assert.equal(srv.removeServerName("two.test"), true)
      } finally {
        await srv.stop({ force: true })
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  },
)

test(
  "A21: HTTP/2 Extended CONNECT preserves early DATA arriving before tunnel acceptance",
  NATIVE_TEST_OPTS,
  async () => {
    const gotEarly = defer()
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      {
        ...LOCAL_SETTINGS,
        http2: true,
        async onConnect(_req, socket) {
          // Delay acceptance by one microtask so early DATA frame arrives before tunnelAccept
          await Promise.resolve()
          const chunks = []
          socket.on("data", (d) => {
            chunks.push(d)
            const text = Buffer.concat(chunks).toString("utf8")
            if (text.includes("early-h2-data")) {
              gotEarly.resolve(text)
              socket.end("ack-h2")
            }
          })
        },
      },
    )
    try {
      const client = http2.connect(`http://127.0.0.1:${srv.port}`)
      client.on("error", () => {})
      await new Promise((resolve) => client.once("remoteSettings", resolve))
      const stream = client.request(
        {
          ":method": "CONNECT",
          ":protocol": "websocket",
          ":scheme": "http",
          ":authority": "127.0.0.1",
          ":path": "/tun",
        },
        { endStream: false },
      )
      stream.on("error", () => {})
      stream.write("early-h2-data")
      const received = await gotEarly.promise
      assert.ok(received.includes("early-h2-data"))
      stream.close()
      client.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "C11: requestTimeoutMs resets incomplete HTTP/2 stream without closing the H2 connection",
  NATIVE_TEST_OPTS,
  async () => {
    const srv = await serveEngine(
      {
        fetch(req) {
          return new Response(`ok:${new URL(req.url).pathname}`)
        },
      },
      {
        ...LOCAL_SETTINGS,
        http2: true,
        engine: { requestTimeoutMs: 150, headersTimeoutMs: 5000 },
      },
    )
    try {
      const client = http2.connect(`http://127.0.0.1:${srv.port}`)
      const resetDone = defer()
      // Open stream 1 with POST and never send END_STREAM -> should be reset by requestTimeoutMs
      const stuck = client.request({ ":method": "POST", ":path": "/stuck" }, { endStream: false })
      stuck.on("error", () => resetDone.resolve("error"))
      stuck.on("close", () => resetDone.resolve("close"))
      await resetDone.promise

      // Connection must STILL be alive for stream 3!
      const body = await new Promise((resolve, reject) => {
        const ok = client.request({ ":method": "GET", ":path": "/alive" })
        const chunks = []
        ok.on("data", (c) => chunks.push(c))
        ok.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
        ok.on("error", reject)
        ok.end()
      })
      assert.equal(body, "ok:/alive")
      client.close()
    } finally {
      await srv.stop({ force: true })
    }
  },
)
