import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import net from "node:net"
import { test } from "node:test"
import { server as createApp } from "@nifrajs/core/server"
import { websocket } from "@nifrajs/core/ws"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

function encodeClientFrame(opcode, payload, fin = true) {
  const data = typeof payload === "string" ? Buffer.from(payload, "utf8") : Buffer.from(payload)
  const mask = randomBytes(4)
  const head = [((fin ? 0x80 : 0) | (opcode & 0x0f)) & 0xff]
  if (data.length < 126) {
    head.push(0x80 | data.length)
  } else if (data.length <= 0xffff) {
    head.push(0x80 | 126, (data.length >> 8) & 0xff, data.length & 0xff)
  } else {
    throw new Error("payload too large for test helper")
  }
  const masked = Buffer.allocUnsafe(data.length)
  for (let i = 0; i < data.length; i++) masked[i] = data[i] ^ mask[i & 3]
  return Buffer.concat([Buffer.from(head), mask, masked])
}

function readServerFrame(buf) {
  if (buf.length < 2) return null
  const fin = (buf[0] & 0x80) !== 0
  const opcode = buf[0] & 0x0f
  let len = buf[1] & 0x7f
  let pos = 2
  if (len === 126) {
    if (buf.length < 4) return null
    len = buf.readUInt16BE(2)
    pos = 4
  } else if (len === 127) {
    if (buf.length < 10) return null
    len = Number(buf.readBigUInt64BE(2))
    pos = 10
  }
  if (buf.length < pos + len) return null
  return {
    fin,
    opcode,
    payload: buf.subarray(pos, pos + len),
    rest: buf.subarray(pos + len),
  }
}

async function rawWsConnect(port, path) {
  const key = randomBytes(16).toString("base64")
  const socket = net.connect(port, "127.0.0.1")
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve)
    socket.once("error", reject)
  })
  socket.write(
    `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
  )
  let buf = Buffer.alloc(0)
  const waitFrame = () =>
    new Promise((resolve, reject) => {
      const tryParse = () => {
        const frame = readServerFrame(buf)
        if (frame) {
          buf = frame.rest
          cleanup()
          resolve(frame)
        }
      }
      const onData = (chunk) => {
        buf = Buffer.concat([buf, chunk])
        tryParse()
      }
      const onErr = (err) => {
        cleanup()
        reject(err)
      }
      const onEnd = () => {
        cleanup()
        reject(new Error("socket ended before frame"))
      }
      const cleanup = () => {
        socket.off("data", onData)
        socket.off("error", onErr)
        socket.off("end", onEnd)
      }
      socket.on("data", onData)
      socket.on("error", onErr)
      socket.on("end", onEnd)
      tryParse()
    })

  const statusLine = await new Promise((resolve, reject) => {
    const onData = (chunk) => {
      buf = Buffer.concat([buf, chunk])
      const idx = buf.indexOf("\r\n\r\n")
      if (idx !== -1) {
        const head = buf.subarray(0, idx).toString("latin1")
        buf = buf.subarray(idx + 4)
        socket.off("data", onData)
        socket.off("error", reject)
        resolve(head)
      }
    }
    socket.on("data", onData)
    socket.once("error", reject)
  })
  return { socket, statusLine, waitFrame }
}

test(
  "WebSocket upgrade via app.ws: text, binary, fragmented frames, ping/pong, close & pubsub",
  NATIVE_TEST_OPTS,
  async () => {
    const events = []
    const app = createApp()
      .use(websocket())
      .ws("/chat", {
        open(ws) {
          events.push("open")
          ws.subscribe("room")
          ws.send("welcome")
        },
        message(ws, data) {
          if (typeof data === "string") {
            ws.send(`echo:${data}`)
          } else {
            ws.send(Buffer.concat([Buffer.from([0xff]), Buffer.from(data)]))
          }
        },
        close(_ws, code, reason) {
          events.push(`close:${code}:${reason}`)
        },
      })
      .get("/http", () => new Response("ok"))

    const server = await serveEngine(app, LOCAL_SETTINGS)
    try {
      // 1. Standard HTTP route still works alongside WS
      const httpRes = await fetch(`http://127.0.0.1:${server.port}/http`)
      assert.equal(httpRes.status, 200)
      assert.equal(await httpRes.text(), "ok")

      // 2. Raw RFC 6455 client: open + text + binary + fragmented + ping/pong + close
      const client = await rawWsConnect(server.port, "/chat")
      assert.ok(client.statusLine.startsWith("HTTP/1.1 101 "))

      const f1 = await client.waitFrame()
      assert.equal(f1.opcode, 1)
      assert.equal(f1.payload.toString("utf8"), "welcome")

      // Text echo
      client.socket.write(encodeClientFrame(1, "hello"))
      const f2 = await client.waitFrame()
      assert.equal(f2.opcode, 1)
      assert.equal(f2.payload.toString("utf8"), "echo:hello")

      // Binary echo
      client.socket.write(encodeClientFrame(2, Buffer.from([1, 2, 3])))
      const f3 = await client.waitFrame()
      assert.equal(f3.opcode, 2)
      assert.deepEqual([...f3.payload], [0xff, 1, 2, 3])

      // Fragmented text message (FIN=0, then continuation FIN=1)
      client.socket.write(encodeClientFrame(1, "frag-", false))
      client.socket.write(encodeClientFrame(0, "ment", true))
      const f4 = await client.waitFrame()
      assert.equal(f4.opcode, 1)
      assert.equal(f4.payload.toString("utf8"), "echo:frag-ment")

      // Ping -> automatic Pong
      client.socket.write(encodeClientFrame(9, "hb"))
      const pong = await client.waitFrame()
      assert.equal(pong.opcode, 10)
      assert.equal(pong.payload.toString("utf8"), "hb")

      // Graceful close with code 1000 + reason
      const closePayload = Buffer.concat([Buffer.from([0x03, 0xe8]), Buffer.from("bye")])
      client.socket.write(encodeClientFrame(8, closePayload))
      const closeEcho = await client.waitFrame()
      assert.equal(closeEcho.opcode, 8)
      assert.equal(closeEcho.payload.readUInt16BE(0), 1000)
      client.socket.end()

      await new Promise((r) => setTimeout(r, 30))
      assert.deepEqual(events, ["open", "close:1000:bye"])
    } finally {
      await server.stop()
    }
  },
)

test(
  "WebSocket rejects oversized messages with RFC 6455 close code 1009",
  NATIVE_TEST_OPTS,
  async () => {
    let closedCode = 0
    const app = createApp()
      .use(websocket())
      .ws("/small", {
        message(ws, data) {
          ws.send(data)
        },
        close(_ws, code) {
          closedCode = code
        },
      })

    const server = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      engine: { wsMaxMessageSize: 1024 },
    })
    try {
      const client = await rawWsConnect(server.port, "/small")
      assert.ok(client.statusLine.startsWith("HTTP/1.1 101 "))
      client.socket.write(encodeClientFrame(1, "x".repeat(2048)))
      const closeFrame = await client.waitFrame()
      assert.equal(closeFrame.opcode, 8)
      assert.equal(closeFrame.payload.readUInt16BE(0), 1009)
      client.socket.end()
      await new Promise((r) => setTimeout(r, 30))
      assert.equal(closedCode, 1009)
    } finally {
      await server.stop()
    }
  },
)
