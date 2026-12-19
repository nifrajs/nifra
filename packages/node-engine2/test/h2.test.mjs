import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http2 from "node:http2"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { server as createApp } from "@nifrajs/core/server"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

function h2Request(client, headers, body) {
  return new Promise((resolve, reject) => {
    const req = client.request(headers)
    let status = 0
    let resHeaders = {}
    const chunks = []
    req.on("response", (h) => {
      status = Number(h[":status"])
      resHeaders = h
    })
    req.on("data", (chunk) => chunks.push(chunk))
    req.on("end", () => resolve({ status, headers: resHeaders, body: Buffer.concat(chunks) }))
    req.on("error", reject)
    if (body !== undefined) req.end(body)
    else req.end()
  })
}

function makeSelfSigned(dir) {
  const keyPath = join(dir, "server.key")
  const certPath = join(dir, "server.crt")
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-nodes",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=DNS:localhost,IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  )
  return { cert: readFileSync(certPath), key: readFileSync(keyPath) }
}

test(
  "HTTP/2 h2c prior knowledge: multiplexing, JSON POST, large body flow control, and streaming",
  NATIVE_TEST_OPTS,
  async () => {
    const app = createApp()
      .get("/users/:id", (c) => ({
        id: c.params.id,
        q: new URL(c.req.url).searchParams.get("q"),
      }))
      .post("/echo", async (c) => ({ len: (await c.req.text()).length }))
      .get("/stream", () => {
        const enc = new TextEncoder()
        return new Response(
          new ReadableStream({
            async start(ctrl) {
              ctrl.enqueue(enc.encode("chunk-1-"))
              await new Promise((r) => setTimeout(r, 10))
              ctrl.enqueue(enc.encode("chunk-2"))
              ctrl.close()
            },
          }),
          { headers: { "content-type": "text/plain" } },
        )
      })

    const running = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
    const client = http2.connect(`http://127.0.0.1:${running.port}`)
    try {
      // 1. Multiplexed concurrent GETs on a single H2 connection
      const [r1, r2, r3] = await Promise.all([
        h2Request(client, { ":path": "/users/1?q=a" }),
        h2Request(client, { ":path": "/users/2?q=b" }),
        h2Request(client, { ":path": "/stream" }),
      ])
      assert.equal(r1.status, 200)
      assert.deepEqual(JSON.parse(r1.body.toString()), { id: "1", q: "a" })
      assert.equal(r2.status, 200)
      assert.deepEqual(JSON.parse(r2.body.toString()), { id: "2", q: "b" })
      assert.equal(r3.status, 200)
      assert.equal(r3.body.toString(), "chunk-1-chunk-2")

      // 2. Large POST (> 64 KiB) exercising multi-frame DATA + automatic WINDOW_UPDATE
      const bigPayload = "a".repeat(80 * 1024)
      const rPost = await h2Request(
        client,
        {
          ":method": "POST",
          ":path": "/echo",
          "content-type": "text/plain",
        },
        bigPayload,
      )
      assert.equal(rPost.status, 200)
      assert.deepEqual(JSON.parse(rPost.body.toString()), { len: bigPayload.length })
    } finally {
      client.close()
      await running.stop({ force: true })
    }
  },
)

test("HTTP/2 over TLS negotiates ALPN h2", NATIVE_TEST_OPTS, async () => {
  const dir = mkdtempSync(join(tmpdir(), "nifra-h2-tls-"))
  try {
    const tls = makeSelfSigned(dir)
    const app = createApp().get("/ping", () => ({ ok: true, proto: "h2" }))
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      http2: true,
      tls,
    })
    const client = http2.connect(`https://127.0.0.1:${running.port}`, {
      ca: tls.cert,
      servername: "localhost",
    })
    try {
      const res = await h2Request(client, { ":path": "/ping" })
      assert.equal(client.alpnProtocol, "h2")
      assert.equal(res.status, 200)
      assert.deepEqual(JSON.parse(res.body.toString()), { ok: true, proto: "h2" })
    } finally {
      client.close()
      await running.stop({ force: true })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
