import assert from "node:assert/strict"
import http2 from "node:http2"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

// A hang becomes a failure through the test timeout; nothing waits on a clock for a behaviour.
const BOUND = { ...NATIVE_TEST_OPTS, timeout: 12000 }

function defer() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

const connectHeaders = {
  ":method": "CONNECT",
  ":protocol": "websocket",
  ":scheme": "http",
  ":authority": "127.0.0.1",
  ":path": "/tun",
}

async function openClient(port) {
  const client = http2.connect(`http://127.0.0.1:${port}`)
  client.on("error", () => {})
  await new Promise((resolve) => client.once("remoteSettings", resolve))
  return client
}

function get(client, path) {
  return new Promise((resolve, reject) => {
    const req = client.request({ ":path": path })
    const chunks = []
    req.on("data", (d) => chunks.push(d))
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
    req.end()
  })
}

test(
  "round3 #9: flooding an unaccepted HTTP/2 CONNECT stream resets that stream only",
  BOUND,
  async () => {
    const entered = defer()
    const srv = await serveEngine(
      { fetch: (req) => new Response(`ok:${new URL(req.url).pathname}`) },
      {
        ...LOCAL_SETTINGS,
        http2: true,
        onConnect() {
          entered.resolve()
          return new Promise(() => {})
        },
      },
    )
    try {
      const client = await openClient(srv.port)
      const stream = client.request(connectHeaders, { endStream: false })
      const closed = defer()
      stream.on("error", () => {})
      stream.on("close", () => closed.resolve(stream.rstCode))
      await entered.promise
      const chunk = Buffer.alloc(64, 0x61)
      // One awaited write per DATA frame: unawaited writes are merged into a few large frames.
      for (let i = 0; i < 200; i++) await new Promise((resolve) => stream.write(chunk, resolve))
      const rstCode = await closed.promise
      assert.notEqual(rstCode, undefined)
      assert.equal(await get(client, "/after"), "ok:/after")
      client.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round3 #10: an HTTP/2 CONNECT client half-close still lets the server write",
  BOUND,
  async () => {
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      {
        ...LOCAL_SETTINGS,
        http2: true,
        onConnect(_req, socket) {
          socket.on("data", () => {})
          socket.on("end", () => {
            socket.write("after-eof")
            socket.end()
          })
          socket.write("accepted")
        },
      },
    )
    try {
      const client = await openClient(srv.port)
      const stream = client.request(connectHeaders, { endStream: false })
      stream.on("error", () => {})
      const chunks = []
      const finished = defer()
      stream.on("data", (d) => {
        chunks.push(d)
        if (Buffer.concat(chunks).toString("utf8").includes("accepted")) stream.end()
      })
      stream.on("end", () => finished.resolve(Buffer.concat(chunks).toString("utf8")))
      const text = await finished.promise
      assert.match(text, /accepted/)
      assert.match(text, /after-eof/)
      client.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)
