import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE

function rawApp(fetch) {
  return {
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
      entries: () => [
        {
          method: "GET",
          path: "/fast",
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
            staticResponse: { status: 200, headers: [["x-reply", "fast"]] },
          },
        },
      ],
    },
    fetch,
  }
}

function exchange(port, request) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1", () => sock.write(request))
    let buf = ""
    sock.on("data", (chunk) => {
      buf += chunk.toString("latin1")
    })
    sock.on("close", () => resolve(buf))
    sock.on("error", reject)
  })
}

test("a synchronous final reply follows the 100 Continue and earlier fast replies, in order", {
  skip,
}, async () => {
  const srv = await serve(
    rawApp(() => new Response("final")),
    { hostname: "127.0.0.1", port: 0, engine: { streamRequestBodies: true } },
  )
  try {
    const wire = await exchange(
      srv.port,
      "GET /fast HTTP/1.1\r\nHost: a\r\n\r\n" +
        "POST /up HTTP/1.1\r\nHost: a\r\nExpect: 100-continue\r\nContent-Length: 5\r\nConnection: close\r\n\r\n",
    )
    const fast = wire.indexOf("fast")
    const interim = wire.indexOf("HTTP/1.1 100 Continue")
    const final = wire.lastIndexOf("HTTP/1.1 200")
    assert.ok(fast > 0 && interim > fast && final > interim, JSON.stringify(wire))
    assert.ok(wire.endsWith("final"), JSON.stringify(wire))
  } finally {
    await srv.stop({ force: true })
  }
})
