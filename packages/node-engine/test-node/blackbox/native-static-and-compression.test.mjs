import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const ECHO_PARAM_SYM = Symbol.for("@nifrajs/core/echo-param")

test("Native declarative fast routes answer GET, POST, and param echo without JS dispatch", {
  skip,
}, async () => {
  let jsCalls = 0
  const echoHandler = () => {
    jsCalls += 1
    return new Response("js-echo-fallback")
  }
  echoHandler[ECHO_PARAM_SYM] = "/users/:id"

  const app = {
    sealed: false,
    validateHost: false,
    normalizeTarget: false,
    requestTimeoutMs: 0,
    acceptInboundDeadlines: false,
    onRequestHooks: [],
    onResponseHooks: [],
    onResponseFinalizedHooks: [],
    wsRoutes: [],
    fetchMounts: [],
    catalog: {
      entries() {
        return [
          {
            method: "GET",
            path: "/health",
            pattern: { paramNames: [], segments: [] },
            assurance: [],
            descriptor: {},
            entry: {
              derives: [],
              authStages: [],
              beforeHandle: [],
              afterHandle: [],
              onError: [],
              around: [],
              staticResponse: {
                status: 200,
                headers: [["content-type", "text/plain"]],
              },
            },
          },
          {
            method: "POST",
            path: "/ping",
            pattern: { paramNames: [], segments: [] },
            assurance: [],
            descriptor: {},
            entry: {
              derives: [],
              authStages: [],
              beforeHandle: [],
              afterHandle: [],
              onError: [],
              around: [],
              staticResponse: {
                status: 201,
                headers: [["x-fast", "1"]],
              },
            },
          },
          {
            method: "GET",
            path: "/users/:id",
            pattern: {
              paramNames: ["id"],
              segments: [{ kind: "static", value: "users" }, { kind: "param" }],
            },
            assurance: [],
            descriptor: {},
            entry: {
              derives: [],
              authStages: [],
              beforeHandle: [],
              afterHandle: [],
              onError: [],
              around: [],
              handler: echoHandler,
            },
          },
        ]
      },
    },
    fetch() {
      jsCalls += 1
      return new Response("js-fallback")
    },
  }

  const srv = await serve(app, { hostname: "127.0.0.1", port: 0 })
  try {
    const r1 = await fetch(`http://127.0.0.1:${srv.port}/health`)
    assert.equal(r1.status, 200)
    assert.equal(await r1.text(), "")

    const r2 = await fetch(`http://127.0.0.1:${srv.port}/ping`, { method: "POST" })
    assert.equal(r2.status, 201)
    assert.equal(r2.headers.get("x-fast"), "1")
    assert.equal(await r2.text(), "")

    const r3 = await fetch(`http://127.0.0.1:${srv.port}/users/alice42`)
    assert.equal(r3.status, 200)
    assert.equal(await r3.text(), "alice42")

    assert.equal(jsCalls, 0)

    const r4 = await fetch(`http://127.0.0.1:${srv.port}/other`)
    assert.equal(await r4.text(), "js-fallback")
    assert.equal(jsCalls, 1)
  } finally {
    await srv.stop()
  }
})

test("Off-thread compression (>= 64 KiB) compresses losslessly and preserves HTTP/1.1 FIFO", {
  skip,
}, async () => {
  const bigPayload = "nifra-engine-offthread-compress-".repeat(3000) // ~99 KiB
  const srv = await serve(
    {
      fetch(req) {
        const path = new URL(req.url).pathname
        if (path === "/big") {
          return new Response(bigPayload, { headers: { "content-type": "text/plain" } })
        }
        return new Response("small-second", { headers: { "content-type": "text/plain" } })
      },
    },
    { hostname: "127.0.0.1", port: 0, compression: { enabled: true, threshold: 1024 } },
  )
  try {
    const r1 = await fetch(`http://127.0.0.1:${srv.port}/big`, {
      headers: { "accept-encoding": "gzip" },
    })
    assert.equal(r1.status, 200)
    assert.equal(r1.headers.get("content-encoding"), "gzip")
    assert.equal(await r1.text(), bigPayload)

    // Pipelined: /big (off-thread) followed immediately by /small (inline) must arrive in order.
    const raw = await new Promise((resolve, reject) => {
      const sock = net.connect(srv.port, "127.0.0.1", () => {
        sock.write(
          "GET /big HTTP/1.1\r\nHost: localhost\r\nAccept-Encoding: gzip\r\n\r\n" +
            "GET /small HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
        )
      })
      const chunks = []
      sock.on("data", (c) => chunks.push(c))
      sock.on("end", () => resolve(Buffer.concat(chunks)))
      sock.on("error", reject)
    })
    const text = raw.toString("latin1")
    const firstIdx = text.indexOf("content-encoding: gzip")
    const secondIdx = text.indexOf("small-second")
    assert.ok(firstIdx > 0 && secondIdx > firstIdx, "pipelined responses arrived out of FIFO order")
  } finally {
    await srv.stop()
  }
})
