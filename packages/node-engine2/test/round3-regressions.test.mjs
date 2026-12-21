import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

// A hang becomes a failure through the test timeout; nothing waits on a clock for a behaviour.
const FAIL_AFTER_MS = 8000
const BOUND = { ...NATIVE_TEST_OPTS, timeout: FAIL_AFTER_MS + 4000 }

function defer() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function collect(socket) {
  const chunks = []
  const closed = defer()
  const waiters = []
  const text = () => Buffer.concat(chunks).toString("latin1")
  socket.on("data", (d) => {
    chunks.push(d)
    for (const w of waiters) if (text().includes(w.needle)) w.resolve()
  })
  socket.on("error", () => {})
  socket.on("close", () => closed.resolve())
  return {
    text,
    closed: closed.promise,
    contains(needle) {
      const w = { needle, ...defer() }
      if (text().includes(needle)) w.resolve()
      else waiters.push(w)
      return w.promise
    },
  }
}

test(
  "round3 #17: clone().text() over maxBodySize answers 413 instead of hanging",
  BOUND,
  async () => {
    const srv = await serveEngine(
      {
        async fetch(req) {
          try {
            return new Response(`len:${(await req.clone().text()).length}`)
          } catch (err) {
            if (err instanceof Response) return err
            throw err
          }
        },
      },
      { ...LOCAL_SETTINGS, maxBodySize: 1024, engine: { streamRequestBodies: true } },
    )
    try {
      // The upload is left open: the 413 must not wait for the rest of the body.
      const open = net.connect(srv.port, "127.0.0.1")
      const seen = collect(open)
      open.write(
        `POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\n\r\n1000\r\n${"x".repeat(4096)}\r\n`,
      )
      await seen.contains("413 ")
      open.destroy()

      const small = net.connect(srv.port, "127.0.0.1")
      const done = collect(small)
      small.write(
        "POST / HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: 5\r\n\r\nhello",
      )
      await done.closed
      assert.match(done.text(), /200[\s\S]*len:5/)
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round3 #24: a locked body rejects a buffered read without marking it consumed",
  BOUND,
  async () => {
    const srv = await serveEngine(
      {
        async fetch(req) {
          const reader = req.body.getReader()
          let lockedMessage = ""
          try {
            await req.text()
          } catch (err) {
            lockedMessage = err instanceof TypeError ? err.message : `unexpected:${err}`
          }
          reader.releaseLock()
          const text = await req.text()
          return Response.json({ lockedMessage, text })
        },
      },
      { ...LOCAL_SETTINGS, engine: { streamRequestBodies: true } },
    )
    try {
      const res = await fetch(`http://127.0.0.1:${srv.port}/`, {
        method: "POST",
        body: "payload",
        signal: AbortSignal.timeout(FAIL_AFTER_MS),
      })
      assert.deepEqual(await res.json(), {
        lockedMessage: "Body is unusable: Body is locked",
        text: "payload",
      })
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round3 #6: CONNECT bytes sent before tunnelAccept are replayed to the tunnel",
  BOUND,
  async () => {
    const entered = defer()
    const release = defer()
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      {
        ...LOCAL_SETTINGS,
        async onConnect(_req, socket) {
          entered.resolve()
          await release.promise
          socket.on("data", (d) => socket.write(`echo:${d.toString("latin1")}`))
          socket.write("READY")
        },
      },
    )
    try {
      const socket = net.connect(srv.port, "127.0.0.1")
      const seen = collect(socket)
      socket.write("CONNECT target.test:443 HTTP/1.1\r\nHost: target.test:443\r\n\r\n")
      await entered.promise
      socket.write("EARLY")
      release.resolve()
      await seen.contains("echo:EARLY")
      socket.destroy()
      assert.match(seen.text(), /200 Connection Established/)
      assert.match(seen.text(), /echo:EARLY/)
    } finally {
      await srv.stop({ force: true })
    }
  },
)
