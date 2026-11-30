/**
 * A response field value goes on the wire one byte per character (latin-1), the way a request field
 * is read, whichever writer carries it.
 */
import assert from "node:assert/strict"
import { createHook } from "node:async_hooks"
import { connect } from "node:http2"
import { test } from "node:test"
import { gunzipSync } from "node:zlib"
import { server, staticResponse } from "@nifrajs/core"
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

test("buffered HTTP compression runs as Node worker work and preserves pipelined order", async () => {
  const running = await serve(app(), {
    port: 0,
    hostname: "127.0.0.1",
    compression: { minBytes: 64, brotli: false, zstd: false },
  })
  let queued = 0
  const hook = createHook({
    init(_id, type) {
      if (type === "Nifra response compression") queued++
    },
  }).enable()
  try {
    const requests =
      "GET /batched-compressible HTTP/1.1\r\nHost: h\r\nAccept-Encoding: gzip\r\n\r\n" +
      "GET /batched-text HTTP/1.1\r\nHost: h\r\nConnection: close\r\n\r\n"
    const { end, received } = await rawExchange(running.port, requests, () => false, 10_000)
    assert.equal(end, "closed")
    assert.equal(queued, 1)
    const first = parseHead(received)
    assert.equal(first.status, 200)
    assert.deepEqual(first.headers.get("content-encoding"), ["gzip"])
    const length = Number(first.headers.get("content-length")?.[0])
    const decoded = gunzipSync(Buffer.from(first.body.slice(0, length), "latin1"))
    assert.deepEqual(JSON.parse(decoded.toString()), { text: TEXT })
    const next = parseHead(first.body.slice(length))
    assert.equal(next.status, 200)
    assert.equal(next.body, JSON.stringify("ok"))
  } finally {
    hook.disable()
    await running.stop({ drainMs: 50 })
  }
})
