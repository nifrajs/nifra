import assert from "node:assert/strict"
import { test } from "node:test"
import { server } from "@nifrajs/core/server"
import {
  LOCAL_SETTINGS,
  NATIVE_TEST_OPTS,
  parseRawResponse,
  sendRaw,
  serveEngine,
} from "./helpers/targets.mjs"

test(
  "RFC 9112 smuggling: bare LF in request line or header is refused with 400",
  NATIVE_TEST_OPTS,
  async () => {
    const app = server().get("/", () => "ok")
    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const bareLfReqLine = parseRawResponse(
        await sendRaw(running.port, "GET / HTTP/1.1\nHost: localhost\r\n\r\n"),
      )
      assert.equal(bareLfReqLine.status, 400)

      const bareLfHeader = parseRawResponse(
        await sendRaw(running.port, "GET / HTTP/1.1\r\nHost: localhost\nX-A: 1\r\n\r\n"),
      )
      assert.equal(bareLfHeader.status, 400)
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "RFC 9112 smuggling: duplicate Host, missing Host, CL+TE, and conflicting CL are refused",
  NATIVE_TEST_OPTS,
  async () => {
    const app = server().post("/", async (c) => await c.req.text())
    const running = await serveEngine(app, LOCAL_SETTINGS)
    try {
      const dupHost = parseRawResponse(
        await sendRaw(running.port, "GET / HTTP/1.1\r\nHost: a.test\r\nHost: b.test\r\n\r\n"),
      )
      assert.equal(dupHost.status, 400)

      const missingHost = parseRawResponse(await sendRaw(running.port, "GET / HTTP/1.1\r\n\r\n"))
      assert.equal(missingHost.status, 400)

      const clAndTe = parseRawResponse(
        await sendRaw(
          running.port,
          "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n",
        ),
      )
      assert.equal(clAndTe.status, 400)

      const conflictingCl = parseRawResponse(
        await sendRaw(
          running.port,
          "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\nContent-Length: 5\r\n\r\nabcde",
        ),
      )
      assert.equal(conflictingCl.status, 400)
    } finally {
      await running.stop({ force: true })
    }
  },
)

test(
  "Host URL-delimiter injection is refused even when validateHost is false",
  NATIVE_TEST_OPTS,
  async () => {
    const app = server().get("/ok", (c) => c.req.url)
    const running = await serveEngine(app, { ...LOCAL_SETTINGS, validateHost: false })
    try {
      const slashHost = parseRawResponse(
        await sendRaw(
          running.port,
          "GET /ok HTTP/1.1\r\nHost: evil.com/admin\r\nConnection: close\r\n\r\n",
        ),
      )
      assert.equal(slashHost.status, 400)

      const atHost = parseRawResponse(
        await sendRaw(
          running.port,
          "GET /ok HTTP/1.1\r\nHost: user@evil.com\r\nConnection: close\r\n\r\n",
        ),
      )
      assert.equal(atHost.status, 400)
    } finally {
      await running.stop({ force: true })
    }
  },
)

test("malformed chunk framing is refused with 400", NATIVE_TEST_OPTS, async () => {
  const app = server().post("/chunk", async (c) => await c.req.text())
  const running = await serveEngine(app, LOCAL_SETTINGS)
  try {
    const badChunk = parseRawResponse(
      await sendRaw(
        running.port,
        "POST /chunk HTTP/1.1\r\nHost: localhost\r\nTransfer-Encoding: chunked\r\n\r\nZZZ\r\nhello\r\n0\r\n\r\n",
      ),
    )
    assert.equal(badChunk.status, 400)
  } finally {
    await running.stop({ force: true })
  }
})

test("oversize body beyond maxBodySize is refused with 413", NATIVE_TEST_OPTS, async () => {
  const app = server().post("/upload", async (c) => await c.req.text())
  const running = await serveEngine(app, { ...LOCAL_SETTINGS, maxBodySize: 64 })
  try {
    const res = await fetch(`http://127.0.0.1:${running.port}/upload`, {
      method: "POST",
      body: "a".repeat(256),
    })
    assert.equal(res.status, 413)
  } finally {
    await running.stop({ force: true })
  }
})
