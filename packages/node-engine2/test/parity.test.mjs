import assert from "node:assert/strict"
import { test } from "node:test"
import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"
import {
  LOCAL_SETTINGS,
  NATIVE_TEST_OPTS,
  parseRawResponse,
  sendRaw,
  serveEngine,
  serveNode,
} from "./helpers/targets.mjs"

test(
  "differential parity: GET params, query, JSON POST, and headers match @nifrajs/node",
  NATIVE_TEST_OPTS,
  async () => {
    const makeApp = () =>
      server()
        .get("/users/:id", (c) => ({
          id: c.params.id,
          q: c.query.q ?? null,
          custom: c.req.headers.get("x-test"),
        }))
        .post("/echo", { body: t.object({ name: t.string(), count: t.number() }) }, (c) => ({
          ok: true,
          name: c.body.name,
          count: c.body.count,
        }))

    const engine = await serveEngine(makeApp(), LOCAL_SETTINGS)
    const node = await serveNode(makeApp(), LOCAL_SETTINGS)
    try {
      for (const [path, init] of [
        ["/users/42?q=hello", { headers: { "x-test": "abc" } }],
        [
          "/echo",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "nifra", count: 7 }),
          },
        ],
      ]) {
        const rEngine = await fetch(`http://127.0.0.1:${engine.port}${path}`, init)
        const rNode = await fetch(`http://127.0.0.1:${node.port}${path}`, init)
        assert.equal(rEngine.status, rNode.status)
        assert.deepEqual(await rEngine.json(), await rNode.json())
      }
    } finally {
      await Promise.all([engine.stop({ force: true }), node.stop({ force: true })])
    }
  },
)

test(
  "pipelined HTTP/1.1 requests are answered strictly in request order",
  NATIVE_TEST_OPTS,
  async () => {
    const app = server()
      .get("/slow", async () => {
        await new Promise((r) => setTimeout(r, 25))
        return "first"
      })
      .get("/fast", () => "second")

    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const raw = await sendRaw(
        running.port,
        "GET /slow HTTP/1.1\r\nHost: localhost\r\n\r\n" +
          "GET /fast HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
      )
      const firstIdx = raw.indexOf("first")
      const secondIdx = raw.indexOf("second")
      assert.ok(firstIdx !== -1 && secondIdx !== -1, "both pipelined responses must arrive")
      assert.ok(firstIdx < secondIdx, "pipelined responses must preserve FIFO request order")
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "large string and binary responses beyond slab size transfer losslessly",
  NATIVE_TEST_OPTS,
  async () => {
    const bigText = "x".repeat(128 * 1024)
    const bigBytes = new Uint8Array(128 * 1024)
    for (let i = 0; i < bigBytes.length; i++) bigBytes[i] = i & 0xff

    const app = server()
      .get("/text", () => bigText)
      .get(
        "/bin",
        () => new Response(bigBytes, { headers: { "content-type": "application/octet-stream" } }),
      )

    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const textRes = await fetch(`http://127.0.0.1:${running.port}/text`)
      assert.equal(await textRes.json(), bigText)

      const binRes = await fetch(`http://127.0.0.1:${running.port}/bin`)
      const received = new Uint8Array(await binRes.arrayBuffer())
      assert.equal(received.byteLength, bigBytes.byteLength)
      assert.deepEqual(received, bigBytes)
    } finally {
      await running.stop({ force: true })
    }
  },
)

test("validateHost normalises authority for req.url", NATIVE_TEST_OPTS, async () => {
  const app = server().get("/url", (c) => c.req.url)
  const running = await serveEngine(app, { ...LOCAL_SETTINGS, validateHost: true })
  try {
    const raw = await sendRaw(
      running.port,
      "GET /url HTTP/1.1\r\nHost: LOCALHOST:08080\r\nConnection: close\r\n\r\n",
    )
    const res = parseRawResponse(raw)
    assert.equal(res.status, 200)
    assert.equal(JSON.parse(res.body), "http://localhost:8080/url")
  } finally {
    await running.stop({ force: true })
  }
})

test("HTTP/2 preface returns 505 when http2 is disabled", NATIVE_TEST_OPTS, async () => {
  const app = server().get("/", () => "ok")
  const running = await serveEngine(app, { ...LOCAL_SETTINGS, http2: false })
  try {
    const raw = await sendRaw(running.port, "PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
    const res = parseRawResponse(raw)
    assert.equal(res.status, 505)
  } finally {
    await running.stop({ force: true })
  }
})

test("non-ASCII UTF-8 JSON bodies decode losslessly", NATIVE_TEST_OPTS, async () => {
  const app = server().post("/utf8", async (c) => await c.req.json())
  const running = await serveEngine(app, LOCAL_SETTINGS)
  try {
    const payload = { greeting: "नमस्ते", emoji: "🚀✨", accent: "café naïve" }
    const res = await fetch(`http://127.0.0.1:${running.port}/utf8`, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    })
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), payload)
  } finally {
    await running.stop({ force: true })
  }
})
