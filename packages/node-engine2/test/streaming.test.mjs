import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { writeEarlyHints } from "../dist/index.js"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, sendRaw, serveEngine } from "./helpers/targets.mjs"

test("streams multi-chunk ReadableStream responses", NATIVE_TEST_OPTS, async () => {
  const server = await serveEngine(
    {
      fetch() {
        const encoder = new TextEncoder()
        const body = new ReadableStream({
          async start(controller) {
            for (let i = 0; i < 4; i++) {
              controller.enqueue(encoder.encode(`chunk-${i}:`))
              await new Promise((r) => setTimeout(r, 5))
            }
            controller.close()
          },
        })
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
    },
    LOCAL_SETTINGS,
  )
  try {
    const res = await fetch(`http://127.0.0.1:${server.port}/stream`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), "chunk-0:chunk-1:chunk-2:chunk-3:")
  } finally {
    await server.stop({ force: true })
  }
})

test("sends 103 Early Hints before final 200 response", NATIVE_TEST_OPTS, async () => {
  const server = await serveEngine(
    {
      fetch(req) {
        const sent = writeEarlyHints(req, { link: "</app.css>; rel=preload; as=style" })
        assert.equal(sent, true)
        return new Response("ok", { status: 200 })
      },
    },
    LOCAL_SETTINGS,
  )
  try {
    const raw = await sendRaw(
      server.port,
      "GET /hints HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
    )
    assert.match(raw, /^HTTP\/1\.1 103 Early Hints\r\n/i)
    assert.match(raw, /link: <\/app\.css>; rel=preload; as=style\r\n/i)
    assert.match(raw, /HTTP\/1\.1 200 OK\r\n/i)
    assert.ok(raw.endsWith("ok"))
  } finally {
    await server.stop({ force: true })
  }
})

test(
  "delivers TRACE method via RawMethodRequest preserving instanceof Request",
  NATIVE_TEST_OPTS,
  async () => {
    const server = await serveEngine(
      {
        fetch(req) {
          return Response.json({
            method: req.method,
            isRequest: req instanceof Request,
            path: new URL(req.url).pathname,
          })
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      const raw = await sendRaw(
        server.port,
        "TRACE /probe HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n",
      )
      const body = raw.slice(raw.indexOf("\r\n\r\n") + 4)
      assert.deepEqual(JSON.parse(body), {
        method: "TRACE",
        isRequest: true,
        path: "/probe",
      })
    } finally {
      await server.stop({ force: true })
    }
  },
)

test("aborts lazy req.signal when client disconnects mid-response", NATIVE_TEST_OPTS, async () => {
  let abortedResolve
  const aborted = new Promise((resolve) => {
    abortedResolve = resolve
  })

  const server = await serveEngine(
    {
      fetch(req) {
        req.signal.addEventListener("abort", () => abortedResolve(true), { once: true })
        return new Promise((resolve) => {
          const timer = setTimeout(() => resolve(new Response("too late")), 5000)
          req.signal.addEventListener(
            "abort",
            () => {
              clearTimeout(timer)
            },
            { once: true },
          )
        })
      },
    },
    LOCAL_SETTINGS,
  )
  try {
    const socket = net.connect({ host: "127.0.0.1", port: server.port })
    socket.write("GET /slow HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n")
    await new Promise((r) => setTimeout(r, 30))
    socket.resetAndDestroy()

    const didAbort = await Promise.race([
      aborted,
      new Promise((resolve) => setTimeout(() => resolve(false), 1500)),
    ])
    assert.equal(didAbort, true)
  } finally {
    await server.stop({ drainMs: 100 })
  }
})
