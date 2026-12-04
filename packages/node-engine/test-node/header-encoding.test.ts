/**
 * A response field value goes on the wire one byte per character (latin-1), the way a request field
 * is read, whichever writer carries it.
 */
import assert from "node:assert/strict"
import { createHook } from "node:async_hooks"
import { execFileSync } from "node:child_process"
import { closeSync, mkdtempSync, open, openSync, rmSync } from "node:fs"
import { connect } from "node:http2"
import { createConnection, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { gunzipSync } from "node:zlib"
import { server, staticResponse } from "@nifrajs/core"
import { websocket } from "@nifrajs/core/ws"
import { serve, setResponseTrailers, writeInformational } from "../src/index.ts"
import { parseHead, rawExchange } from "./support.ts"

const VALUE = "café ©ÿ"
const BIG = "x".repeat(3 * 1024 * 1024)
const TEXT = "compressible ".repeat(200)

const headers = { "x-v": VALUE }

const PATHS = [
  "batched-json",
  "batched-text",
  "batched-compressible",
  "batched-large",
  "cookie",
  "response-string",
  "response-bytes",
  "response-stream",
  "response-compressible",
  "fixed",
  "echo",
] as const

const app = () =>
  server()
    .get("/batched-json", (c) => {
      c.set.headers["x-v"] = VALUE
      return { ok: true }
    })
    .get("/batched-text", (c) => {
      c.set.headers["x-v"] = VALUE
      return "ok"
    })
    .get("/batched-compressible", (c) => {
      c.set.headers["x-v"] = VALUE
      return { text: TEXT }
    })
    .get("/batched-large", (c) => {
      c.set.headers["x-v"] = VALUE
      return { text: BIG }
    })
    .get("/cookie", (c) => {
      c.set.headers["x-v"] = VALUE
      c.set.cookie("a", "1")
      return { ok: true }
    })
    .get("/response-string", () => new Response("ok", { headers }))
    .get("/response-bytes", () => new Response(new Uint8Array([111, 107]), { headers }))
    .get(
      "/response-stream",
      () =>
        new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([111, 107]))
              controller.close()
            },
          }),
          { headers },
        ),
    )
    .get(
      "/response-compressible",
      () => new Response(TEXT, { headers: { ...headers, "content-type": "text/plain" } }),
    )
    .get("/fixed", staticResponse({ headers }))
    .get("/echo", (c) => {
      c.set.headers["x-v"] = c.req.headers.get("x-in") ?? "missing"
      return { ok: true }
    })
    .get("/informational", (c) => {
      const sent = writeInformational(c.req, 103, { "x-v": VALUE })
      const refused = writeInformational(c.req, 103, { "x-v": "€" })
      return { sent, refused }
    })
    .get("/trailers", (c) => {
      const sent = setResponseTrailers(c.req, { "x-v": VALUE })
      const refused = setResponseTrailers(c.req, { "x-other": "€" })
      c.set.headers["x-sent"] = String(sent)
      c.set.headers["x-refused"] = String(!refused)
      return "ok"
    })
    .get("/wide", (c) => {
      c.set.headers["x-v"] = "€"
      return { ok: true }
    })
    .get("/wide-response", () => new Response("ok", { headers: { "x-v": "Ā" } }))

const SERVERS = {
  plain: {},
  compressing: { compression: { minBytes: 64 } },
} as const

const request = (path: string): Buffer =>
  Buffer.from(
    `GET /${path} HTTP/1.1\r\nHost: h\r\nAccept-Encoding: gzip\r\nX-In: ${VALUE}\r\nConnection: close\r\n\r\n`,
    "latin1",
  )

/** `rawExchange` decodes latin1, so each received character is one wire byte. */
const overH1 = async (port: number, path: string): Promise<string> =>
  (await rawExchange(port, request(path), () => false, 10_000)).received

type H2Reply = {
  headers: Record<string, unknown>
  informational: Record<string, unknown>[]
  trailers: Record<string, unknown>
  body: string
}

function overH2(port: number, path: string): Promise<H2Reply> {
  const session = connect(`http://127.0.0.1:${port}`)
  return new Promise<H2Reply>((resolve, reject) => {
    const reply: H2Reply = { headers: {}, informational: [], trailers: {}, body: "" }
    const stream = session.request({
      ":path": `/${path}`,
      "accept-encoding": "gzip",
      "x-in": VALUE,
    })
    stream.on("headers", (got) => reply.informational.push(got))
    stream.on("response", (got) => {
      reply.headers = got
    })
    stream.on("trailers", (got) => {
      reply.trailers = got
    })
    stream.on("data", (part: Buffer) => {
      reply.body += part.toString("latin1")
    })
    stream.on("end", () => resolve(reply))
    stream.on("error", reject)
    stream.end()
  }).finally(() => session.close())
}

for (const [mode, options] of Object.entries(SERVERS)) {
  for (const http2 of [false, true]) {
    const protocol = http2 ? "h2" : "h1"
    test(`${protocol}, ${mode} server: every response path writes field values as latin-1`, async () => {
      const running = await serve(app(), { port: 0, hostname: "127.0.0.1", http2, ...options })
      try {
        const wrong: string[] = []
        for (const path of PATHS) {
          const got = http2
            ? (await overH2(running.port, path)).headers["x-v"]
            : parseHead(await overH1(running.port, path)).headers.get("x-v")?.[0]
          if (got !== VALUE) wrong.push(`${path}: ${JSON.stringify(got)}`)
        }
        assert.deepEqual(wrong, [])
        for (const path of ["wide", "wide-response"]) {
          const status = http2
            ? (await overH2(running.port, path)).headers[":status"]
            : parseHead(await overH1(running.port, path)).status
          assert.equal(status, 500, path)
        }
      } finally {
        await running.stop({ drainMs: 50 })
      }
    })
  }
}

test("h1: an informational response writes latin-1 and refuses a wider character", async () => {
  const running = await serve(app(), { port: 0, hostname: "127.0.0.1" })
  try {
    const received = await overH1(running.port, "informational")
    const split = received.indexOf("\r\n\r\n")
    assert.deepEqual(parseHead(received.slice(0, split)).headers.get("x-v"), [VALUE])
    assert.match(received.slice(split), /\{"sent":true,"refused":false\}/)
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

test("h2: informational fields and trailers write latin-1 and refuse a wider character", async () => {
  const running = await serve(app(), { port: 0, hostname: "127.0.0.1", http2: true })
  try {
    const early = await overH2(running.port, "informational")
    assert.equal(early.informational[0]?.["x-v"], VALUE)
    assert.equal(early.body, '{"sent":true,"refused":false}')
    const trailed = await overH2(running.port, "trailers")
    assert.equal(trailed.headers["x-sent"], "true")
    assert.equal(trailed.headers["x-refused"], "true")
    assert.equal(trailed.trailers["x-v"], VALUE)
  } finally {
    await running.stop({ drainMs: 50 })
  }
})

const compressing = () =>
  server()
    .get("/text", () => ({ text: TEXT }))
    .get("/tiny", () => "a")

const gzipOnly = { brotli: false, zstd: false } as const

/** Runs `body` against a server, counting the compression jobs its worker pool was given. */
async function withCompression(
  options: {
    app?: ReturnType<typeof server>
    minBytes?: number
    maxPendingBytes?: number
    http2?: boolean
  },
  body: (port: number, queued: () => number) => Promise<void>,
): Promise<void> {
  const running = await serve(options.app ?? compressing(), {
    port: 0,
    hostname: "127.0.0.1",
    compression: { minBytes: options.minBytes ?? 64, ...gzipOnly },
    http2: options.http2 === true,
    engine: { maxPendingBytes: options.maxPendingBytes },
  })
  let queued = 0
  const hook = createHook({
    init(_id, type) {
      if (type === "Nifra response compression") queued++
    },
  }).enable()
  try {
    await body(running.port, () => queued)
  } finally {
    hook.disable()
    await running.stop({ drainMs: 50 })
  }
}

const get = (path: string, fields = "") => `GET ${path} HTTP/1.1\r\nHost: h\r\n${fields}\r\n`
const last = "Connection: close\r\n"

const gunzipped = (reply: ReturnType<typeof parseHead>) => {
  const length = Number(reply.headers.get("content-length")?.[0])
  return gunzipSync(Buffer.from(reply.body.slice(0, length), "latin1")).toString()
}

const exchange = async (port: number, requests: string) =>
  (await rawExchange(port, requests, () => false, 10_000)).received

test("a lone buffered reply is compressed on Node's worker pool", async () => {
  await withCompression({}, async (port, queued) => {
    const reply = parseHead(await exchange(port, get("/text", `Accept-Encoding: gzip\r\n${last}`)))
    assert.equal(queued(), 1)
    assert.deepEqual(JSON.parse(gunzipped(reply)), { text: TEXT })
  })
})

test("a pipelined reply is compressed at once, so later ones are not held against the cap", async () => {
  // The first reply waits for the second request, so both are in flight however the bytes arrive.
  const arrived = Promise.withResolvers<void>()
  const app = server()
    .get("/first", async () => {
      await arrived.promise
      return { text: TEXT }
    })
    .get("/text", async () => {
      arrived.resolve()
      // The first answers meanwhile, with this one still behind it.
      await new Promise((resolve) => setImmediate(resolve))
      return { text: TEXT }
    })
  await withCompression({ app, maxPendingBytes: 512 }, async (port, queued) => {
    const received = await exchange(
      port,
      get("/first", "Accept-Encoding: gzip\r\n") + get("/text", last),
    )
    assert.equal(queued(), 0)
    const first = parseHead(received)
    assert.deepEqual(JSON.parse(gunzipped(first)), { text: TEXT })
    const next = parseHead(first.body.slice(Number(first.headers.get("content-length")?.[0])))
    assert.equal(next.status, 200)
    assert.deepEqual(JSON.parse(next.body), { text: TEXT })
  })
})

// Each open of an unwritten FIFO holds one pool thread until a writer arrives, so a compression job
// queued behind them does not run before the returned release.
function holdWorkerPool(): () => void {
  const directory = mkdtempSync(join(tmpdir(), "nifra-pool-"))
  const fifo = join(directory, "gate")
  execFileSync("mkfifo", [fifo])
  for (let i = 0; i < Number(process.env.UV_THREADPOOL_SIZE ?? 4); i++) {
    open(fifo, "r", (error, descriptor) => {
      if (error === null) closeSync(descriptor)
    })
  }
  let held = true
  return () => {
    if (!held) return
    held = false
    closeSync(openSync(fifo, "w"))
    rmSync(directory, { recursive: true, force: true })
  }
}

const until = async (done: () => boolean) => {
  for (let turn = 0; turn < 1_000 && !done(); turn++) await delay(5)
  assert.ok(done(), "gave up waiting")
}

for (const [name, send] of [
  [
    "a request read while a reply is compressing does not count against the cap",
    async (socket: Socket) => {
      socket.write(get("/text", last))
    },
  ],
  [
    "a half-closed client still gets the reply that is compressing",
    async (socket: Socket) => {
      socket.end()
    },
  ],
] as const) {
  test(name, { skip: process.platform === "win32" }, async () => {
    await withCompression({ maxPendingBytes: 512 }, async (port, queued) => {
      const release = holdWorkerPool()
      const socket = createConnection({ port, host: "127.0.0.1", allowHalfOpen: true })
      let received = ""
      socket.setEncoding("latin1")
      socket.on("data", (chunk: string) => {
        received += chunk
      })
      // Half-open on this side, so the server's end is the signal, not `close`.
      const ended = new Promise<void>((resolve) => {
        socket.on("end", () => resolve())
        socket.on("close", () => resolve())
      })
      try {
        socket.write(get("/text", "Accept-Encoding: gzip\r\n"))
        await until(() => queued() === 1)
        await send(socket)
        // Past the half-close grace of 250 ms and a sweep, which runs once a second.
        await delay(2_500)
        release()
        // Chunks are not responses: the whole first body has to be here, or the socket gone.
        const wholeFirst = () => {
          const end = received.indexOf("\r\n\r\n")
          if (end < 0) return false
          const length = Number(/content-length: (\d+)/i.exec(received.slice(0, end))?.[1])
          return received.length >= end + 4 + length
        }
        await until(() => wholeFirst() || socket.closed)
        assert.ok(wholeFirst(), "the connection closed before the reply arrived")
        if (name.startsWith("a request")) await ended
        const first = parseHead(received)
        assert.deepEqual(JSON.parse(gunzipped(first)), { text: TEXT })
        if (name.startsWith("a request")) {
          const next = parseHead(first.body.slice(Number(first.headers.get("content-length")?.[0])))
          assert.deepEqual(JSON.parse(next.body), { text: TEXT })
        }
      } finally {
        release()
        socket.destroy()
      }
    })
  })
}

test("a client that refuses identity gets an encoding or a refusal, never the plain body", async () => {
  await withCompression({ minBytes: 1 }, async (port) => {
    for (const refused of ["*;q=0", "identity;q=0"]) {
      const reply = parseHead(
        await exchange(port, get("/text", `Accept-Encoding: ${refused}\r\n${last}`)),
      )
      assert.equal(reply.status, 406, refused)
      assert.equal(reply.headers.get("retry-after"), undefined)
    }
    const grown = parseHead(
      await exchange(port, get("/tiny", `Accept-Encoding: gzip, identity;q=0\r\n${last}`)),
    )
    assert.equal(grown.status, 200)
    assert.equal(gunzipped(grown), '"a"')
  })
})

// `async_hooks` runs `init` inside the call that creates the job, so a hook can re-enter the server
// right there: the engine must hold none of its state then.
test("an async hook may call the server while a compression job is created", async () => {
  const app = server()
    .use(websocket())
    .get("/text", () => ({ text: TEXT }))
  // Only an app with a WebSocket route publishes through the engine.
  app.ws("/ws", { message() {} })
  const running = await serve(app, {
    port: 0,
    hostname: "127.0.0.1",
    compression: { minBytes: 64, ...gzipOnly },
  })
  let failure: unknown = "the hook did not run"
  const hook = createHook({
    init(_id, type) {
      if (type !== "Nifra response compression") return
      try {
        app.publish("topic", "message")
        failure = undefined
      } catch (error) {
        failure = error
      }
    },
  }).enable()
  try {
    const reply = parseHead(
      await exchange(running.port, get("/text", `Accept-Encoding: gzip\r\n${last}`)),
    )
    assert.equal(reply.status, 200)
    assert.equal(failure, undefined)
  } finally {
    hook.disable()
    await running.stop({ drainMs: 50 })
  }
})

// Stopping while a reply is still being compressed has to wait for it.
for (const [when, defer] of [
  ["from inside the job's init hook", (run: () => void) => run()],
  ["while the reply is still being compressed", (run: () => void) => setImmediate(run)],
] as const) {
  test(`a graceful stop ${when} still delivers the reply`, async () => {
    const running = await serve(compressing(), {
      port: 0,
      hostname: "127.0.0.1",
      compression: { minBytes: 64, ...gzipOnly },
    })
    let stopped: Promise<unknown> | undefined
    const hook = createHook({
      init(_id, type) {
        if (type === "Nifra response compression") {
          defer(() => {
            stopped = running.stop({ drainMs: 5_000 })
          })
        }
      },
    }).enable()
    try {
      const reply = parseHead(
        await exchange(running.port, get("/text", "Accept-Encoding: gzip\r\n")),
      )
      assert.equal(reply.status, 200)
      assert.deepEqual(JSON.parse(gunzipped(reply)), { text: TEXT })
      assert.ok(stopped !== undefined, "the stop did not start while the job was out")
    } finally {
      hook.disable()
      await (stopped ?? running.stop({ drainMs: 50 }))
    }
  })
}

test("h2: Accept-Encoding fields sent apart are negotiated together", async () => {
  await withCompression({ http2: true }, async (port) => {
    const session = connect(`http://127.0.0.1:${port}`)
    try {
      const encoding = await new Promise((resolve, reject) => {
        const stream = session.request({
          ":path": "/text",
          "accept-encoding": ["deflate;q=0", "gzip"],
        })
        stream.on("response", (fields) => resolve(fields["content-encoding"]))
        stream.on("error", reject)
        stream.resume()
        stream.end()
      })
      assert.equal(encoding, "gzip")
    } finally {
      session.close()
    }
  })
})
