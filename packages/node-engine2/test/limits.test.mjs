import assert from "node:assert/strict"
import http2 from "node:http2"
import { createConnection } from "node:net"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

const open = (port) => createConnection(port, LOCAL_SETTINGS.hostname)

function postChunked(port, chunkSize, chunks, writeSize) {
  return new Promise((resolve, reject) => {
    const socket = open(port)
    let out = ""
    socket.setEncoding("latin1")
    socket.on("data", (d) => {
      out += d
    })
    socket.on("close", () => resolve(out))
    socket.on("error", reject)
    let payload = ""
    for (let i = 0; i < chunks; i++) {
      payload += `${chunkSize.toString(16)}\r\n${"a".repeat(chunkSize)}\r\n`
    }
    payload += "0\r\n\r\n"
    socket.write(
      "POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n",
    )
    let off = 0
    const tick = () => {
      if (off >= payload.length) return
      socket.write(payload.slice(off, off + writeSize))
      off += writeSize
      setTimeout(tick, 1)
    }
    tick()
  })
}

test(
  "chunked request bodies below maxBodySize are accepted however they are split",
  NATIVE_TEST_OPTS,
  async () => {
    const app = { fetch: async (req) => new Response(String((await req.arrayBuffer()).byteLength)) }
    const server = await serveEngine(app, LOCAL_SETTINGS)
    try {
      for (const [size, count] of [
        [1000, 1],
        [200_000, 1],
        [500_000, 1],
        [10_000, 50],
      ]) {
        const raw = await postChunked(server.port, size, count, 16 * 1024)
        assert.match(raw, /^HTTP\/1\.1 200 /, `${count} x ${size}`)
        assert.ok(raw.endsWith(String(size * count)), `${count} x ${size} echoed its length`)
      }
    } finally {
      await server.stop({ drainMs: 100 })
    }
  },
)

test("HTTP/2 survives a client advertising a zero HPACK table", NATIVE_TEST_OPTS, async () => {
  const app = { fetch: () => new Response("ok") }
  const server = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
  const session = http2.connect(`http://127.0.0.1:${server.port}`, {
    settings: { headerTableSize: 0 },
  })
  try {
    const statuses = []
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve, reject) => {
        const req = session.request({ ":path": "/", "x-custom-a": `v${i}`, "x-custom-b": "same" })
        req.on("response", (h) => statuses.push(h[":status"]))
        req.on("error", reject)
        req.on("close", resolve)
        req.resume()
      })
    }
    assert.deepEqual(statuses, [200, 200, 200])
  } finally {
    session.close()
    await server.stop({ drainMs: 100 })
  }
})

test(
  "HTTP/2 and HTTP/1 present the same bytes for a non-ASCII header",
  NATIVE_TEST_OPTS,
  async () => {
    const app = {
      fetch: (req) =>
        new Response(
          JSON.stringify([...(req.headers.get("x-name") ?? "")].map((c) => c.charCodeAt(0))),
        ),
    }
    const server = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
    try {
      const viaH1 = await new Promise((resolve, reject) => {
        const socket = open(server.port)
        const parts = []
        socket.on("data", (d) => parts.push(d))
        socket.on("close", () =>
          resolve(Buffer.concat(parts).toString("latin1").split("\r\n\r\n")[1]),
        )
        socket.on("error", reject)
        socket.write(
          Buffer.concat([
            Buffer.from("GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nx-name: Jos"),
            Buffer.from([0xc3, 0xa9]),
            Buffer.from("\r\n\r\n"),
          ]),
        )
      })
      const session = http2.connect(`http://127.0.0.1:${server.port}`)
      const viaH2 = await new Promise((resolve, reject) => {
        const req = session.request({ ":path": "/", "x-name": "JosÃ©" })
        let body = ""
        req.on("data", (d) => {
          body += d
        })
        req.on("close", () => resolve(body))
        req.on("error", reject)
      })
      session.close()
      assert.equal(viaH2, viaH1)
    } finally {
      await server.stop({ drainMs: 100 })
    }
  },
)

function h2Frame(type, flags, streamId, payload) {
  const frame = Buffer.alloc(9 + payload.length)
  frame.writeUIntBE(payload.length, 0, 3)
  frame[3] = type
  frame[4] = flags
  frame.writeUInt32BE(streamId, 5)
  payload.copy(frame, 9)
  return frame
}

test("HTTP/2 caps concurrent streams at the advertised limit", NATIVE_TEST_OPTS, async () => {
  let running = 0
  const app = {
    fetch: (req) => {
      if (new URL(req.url).pathname === "/hold") {
        running++
        return new Promise(() => {})
      }
      return new Response("alive")
    },
  }
  const server = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
  try {
    const socket = open(server.port)
    socket.on("error", () => {})
    const block = Buffer.from([0x82, 0x86, 0x44, 0x05, ...Buffer.from("/hold"), 0x41, 0x01, 0x78])
    const parts = [
      Buffer.from("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n"),
      h2Frame(4, 0, 0, Buffer.alloc(0)),
    ]
    for (let i = 0; i < 1000; i++) parts.push(h2Frame(1, 0x05, 2 * i + 1, block))
    socket.write(Buffer.concat(parts))
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.equal(running, 128)
    socket.destroy()

    // A fresh connection is still served: refusing streams must not wedge the engine.
    const session = http2.connect(`http://127.0.0.1:${server.port}`)
    const body = await new Promise((resolve, reject) => {
      const req = session.request({ ":path": "/" })
      let text = ""
      req.on("data", (d) => {
        text += d
      })
      req.on("close", () => resolve(text))
      req.on("error", reject)
    })
    session.close()
    assert.equal(body, "alive")
  } finally {
    await server.stop({ drainMs: 100 })
  }
})
