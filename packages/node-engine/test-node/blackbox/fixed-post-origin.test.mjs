import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE

function fixedPostApp(counter) {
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
            staticResponse: { status: 201, headers: [["x-fast", "1"]] },
          },
        },
      ],
    },
    fetch() {
      counter.js += 1
      return new Response("js")
    },
  }
}

function post(port, extraHeaders) {
  return new Promise((resolve) => {
    const socket = net.connect(port, "127.0.0.1")
    let data = ""
    socket.on("data", (chunk) => {
      data += chunk
    })
    socket.on("close", () => resolve(data))
    socket.write(
      `POST /ping HTTP/1.1\r\nHost: a\r\n${extraHeaders}Content-Length: 0\r\nConnection: close\r\n\r\n`,
    )
  })
}

test("a fixed POST route answers natively only when no browser origin header is present", {
  skip,
}, async () => {
  const counter = { js: 0 }
  const srv = await serve(fixedPostApp(counter), { hostname: "127.0.0.1", port: 0 })
  try {
    assert.match(await post(srv.port, ""), /^HTTP\/1\.1 201/)
    assert.equal(counter.js, 0)
    for (const header of [
      "Origin: https://evil.test\r\n",
      "ORIGIN: https://evil.test\r\n",
      "Sec-Fetch-Site: cross-site\r\n",
      "sec-fetch-site: same-origin\r\n",
    ]) {
      const before = counter.js
      assert.match(await post(srv.port, header), /^HTTP\/1\.1 200/, header)
      assert.equal(counter.js, before + 1, header)
    }
  } finally {
    await srv.stop()
  }
})
