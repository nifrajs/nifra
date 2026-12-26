// PGO training load for the engine addon: every protocol and request shape it serves, weighted
// towards small keep-alive HTTP/1.1. Code that never runs here is optimised as cold, so a new
// native path needs traffic here. Run by build-pgo.sh with NIFRA_RUST_ENGINE_PATH naming the
// instrumented addon, after the packages are built. PGO_SCALE multiplies the request counts.

import assert from "node:assert/strict"
import { Agent, request as httpRequest } from "node:http"
import { connect as h2Connect } from "node:http2"
import { Agent as HttpsAgent, request as httpsRequest } from "node:https"
import { connect as tcpConnect } from "node:net"
import { fileURLToPath } from "node:url"

const root = new URL("../../../", import.meta.url)
const load = (path) => import(fileURLToPath(new URL(path, root)))
const { server, staticResponse } = await load("packages/core/dist/index.js")
const { websocket } = await load("packages/core/dist/ws.js")
const { t } = await load("packages/schema/dist/index.js")
const { serve } = await load("packages/node-engine/dist/index.js")
const { selfSignedCertificate } = await load("internal/test-utils/src/tls.ts")

const scale = Number(process.env.PGO_SCALE ?? 1)
const times = (n) => Math.max(1, Math.round(n * scale))
const HOST = "127.0.0.1"

const big = "x".repeat(256 * 1024)
const app = () =>
  server()
    .use(websocket())
    .get("/", staticResponse())
    .post("/user", staticResponse())
    .get("/user/:id", (c) => ({ id: c.params.id }))
    .get("/query", (c) => ({ q: c.query.q ?? null }))
    .get("/headers", (c) => ({
      agent: c.req.headers.get("user-agent"),
      cookie: c.req.headers.get("cookie"),
      url: c.req.url,
    }))
    .post("/users", { body: t.object({ name: t.string() }) }, (c) => ({ name: c.body.name }))
    .post("/echo", async (c) => ({ got: await c.req.json() }))
    .post("/upload", async (c) => ({ size: (await c.req.arrayBuffer()).byteLength }))
    .get("/big", () => new Response(big, { headers: { "content-type": "text/plain" } }))
    .get("/stream", () => {
      let n = 0
      return new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new TextEncoder().encode(`chunk-${n}\n`))
            if (++n === 4) controller.close()
          },
        }),
      )
    })
    .ws("/live", { message: (socket, data) => socket.send(data) })

const browser = {
  "user-agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36",
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "accept-encoding": "gzip, deflate, br",
  cookie: "session=abcdef0123456789abcdef0123456789; theme=dark",
}
const json = (body) => ({
  method: "POST",
  headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
  body,
})

// [weight, path, options, expected status]
const MIX = [
  [30, "/", {}],
  [10, "/", { headers: browser }],
  [12, "/user", { method: "POST", headers: { "content-type": "text/plain" }, body: "" }],
  [20, "/user/12345678", {}],
  [6, "/query?q=abc&r=1", {}],
  [6, "/headers", { headers: browser }],
  [10, "/users", json('{"name":"ada"}')],
  [4, "/echo", json(JSON.stringify({ items: Array.from({ length: 100 }, (_, id) => ({ id })) }))],
  [1, "/upload", { method: "POST", body: big }],
  [1, "/upload", { method: "POST", body: "chunked", chunked: true }],
  [1, "/big", { headers: { "accept-encoding": "gzip" } }],
  [2, "/stream", {}],
  [1, "/", { method: "HEAD" }],
  [1, "/missing", {}, 404],
  [1, "/users", json('{"name":1}'), 422],
]
const SCHEDULE = MIX.flatMap(([weight, ...entry]) => Array.from({ length: weight }, () => entry))

async function drive(total, concurrency, send) {
  let next = 0
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < total) {
        const i = next++
        // A stride coprime to the schedule length interleaves the shapes instead of running blocks.
        const [path, options, status = 200] = SCHEDULE[(i * 37) % SCHEDULE.length]
        assert.equal(await send(path, options), status, `${options.method ?? "GET"} ${path}`)
      }
    }),
  )
}

const http1 = (port, agent, request) => (path, options) =>
  new Promise((resolve, reject) => {
    const { body, chunked, ...rest } = options
    const req = request(
      { host: HOST, port, path, agent, rejectUnauthorized: false, ...rest },
      (res) => {
        res.resume()
        res.on("end", () => resolve(res.statusCode))
        res.on("error", reject)
      },
    )
    req.on("error", reject)
    if (chunked) {
      req.write(body)
      req.end(body)
    } else req.end(body)
  })

const http2 = (session) => (path, options) =>
  new Promise((resolve, reject) => {
    const { body, method = "GET", headers = {} } = options
    const stream = session.request({ ":method": method, ":path": path, ...headers })
    let status
    stream.on("response", (head) => {
      status = head[":status"]
    })
    stream.on("end", () => resolve(status))
    stream.on("error", reject)
    stream.resume()
    stream.end(body)
  })

/** Raw bytes on one socket: what a pipelining client, HTTP/1.0 and `Expect` send. */
const raw = (port, bytes, responses) =>
  new Promise((resolve, reject) => {
    const socket = tcpConnect(port, HOST, () => socket.write(bytes))
    let text = ""
    socket.setEncoding("latin1")
    socket.on("data", (chunk) => {
      text += chunk
      if (text.split("HTTP/1.").length - 1 >= responses) socket.end()
    })
    socket.on("close", () => resolve(text))
    socket.on("error", reject)
    socket.setTimeout(10_000, () => socket.destroy(new Error("raw exchange timed out")))
  })

async function rawShapes(port) {
  const get = "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"
  const dynamic = "GET /user/7 HTTP/1.1\r\nHost: localhost\r\n\r\n"
  for (let i = 0; i < times(300); i++) {
    await raw(port, (get + dynamic).repeat(8), 16)
  }
  for (let i = 0; i < times(200); i++) {
    await raw(port, "GET / HTTP/1.0\r\n\r\n", 1)
    await raw(port, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n", 1)
    await raw(
      port,
      "POST /echo HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nExpect: 100-continue\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}",
      2,
    )
    // Refused heads: a proxy in front sees these from scanners.
    await raw(port, "GET / HTTP/1.1\r\n\r\n", 1)
    await raw(port, "GET / HTTP/1.1\nHost: localhost\n\n", 1)
  }
}

async function sockets(port) {
  await Promise.all(
    Array.from({ length: 8 }, async () => {
      const socket = new WebSocket(`ws://${HOST}:${port}/live`)
      await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = reject
      })
      for (let i = 0; i < times(250); i++) {
        const echoed = new Promise((resolve) => {
          socket.onmessage = resolve
        })
        socket.send(i % 10 === 0 ? big.slice(0, 16 * 1024) : `message ${i}`)
        await echoed
      }
      socket.close()
    }),
  )
}

async function withServer(options, body) {
  const running = await serve(app(), { port: 0, hostname: HOST, ...options })
  try {
    await body(running.port)
  } finally {
    await running.stop({ drainMs: 500 })
  }
}

await withServer({}, async (port) => {
  const agent = new Agent({ keepAlive: true, maxSockets: 64 })
  await drive(times(120_000), 64, http1(port, agent, httpRequest))
  agent.destroy()
  await rawShapes(port)
  await sockets(port)
})

const tls = await selfSignedCertificate()

await withServer({ http2: true, compression: true }, async (port) => {
  const session = h2Connect(`http://${HOST}:${port}`)
  await drive(times(20_000), 32, http2(session))
  session.close()
})

await withServer({ tls, http2: true, compression: true }, async (port) => {
  const session = h2Connect(`https://${HOST}:${port}`, { rejectUnauthorized: false })
  await drive(times(20_000), 32, http2(session))
  session.close()
  const agent = new HttpsAgent({ keepAlive: true, maxSockets: 32 })
  await drive(times(20_000), 32, http1(port, agent, httpsRequest))
  agent.destroy()
})

console.log("pgo workload done")
// Profiles are written by an exit handler, so the process must exit rather than be signalled.
process.exit(0)
