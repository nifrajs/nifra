import assert from "node:assert/strict"
import http2 from "node:http2"
import net from "node:net"
import { test } from "node:test"
import { getRequestTrailers } from "../dist/index.js"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

// A hang becomes a failure through the test timeout; nothing waits on a clock for a behaviour.
const BOUND = { ...NATIVE_TEST_OPTS, timeout: 12000 }

function defer() {
  let resolve
  const promise = new Promise((res) => {
    resolve = res
  })
  return { promise, resolve }
}

function collect(socket) {
  const chunks = []
  const waiters = []
  const text = () => Buffer.concat(chunks).toString("latin1")
  socket.on("data", (d) => {
    chunks.push(d)
    for (const w of waiters) if (text().includes(w.needle)) w.resolve()
  })
  socket.on("error", () => {})
  return {
    text,
    contains(needle) {
      const w = { needle, ...defer() }
      if (text().includes(needle)) w.resolve()
      else waiters.push(w)
      return w.promise
    },
  }
}

// The handler replies only once it has seen the client's end-of-input.
function replyOnEnd(gate) {
  return async (_req, socket) => {
    if (gate) await gate.promise
    socket.on("data", () => {})
    socket.on("end", () => {
      socket.write("REPLY")
      socket.end()
    })
    socket.write("ACCEPTED")
  }
}

const CONNECT = "CONNECT target.test:443 HTTP/1.1\r\nHost: target.test:443\r\n\r\n"

test(
  "round5 #17: an HTTP/1.1 client FIN after acceptance leaves the tunnel writable",
  BOUND,
  async () => {
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      { ...LOCAL_SETTINGS, onConnect: replyOnEnd() },
    )
    try {
      const socket = net.connect(srv.port, "127.0.0.1")
      const seen = collect(socket)
      socket.write(CONNECT)
      await seen.contains("ACCEPTED")
      socket.end("payload")
      await seen.contains("REPLY")
      socket.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test("round5 #14: an HTTP/1.1 client FIN before acceptance is replayed as end", BOUND, async () => {
  const entered = defer()
  const release = defer()
  const srv = await serveEngine(
    { fetch: () => new Response("ok") },
    {
      ...LOCAL_SETTINGS,
      onConnect(req, socket) {
        entered.resolve()
        return replyOnEnd(release)(req, socket)
      },
    },
  )
  try {
    const socket = net.connect(srv.port, "127.0.0.1")
    const seen = collect(socket)
    socket.write(CONNECT)
    await entered.promise
    socket.end()
    release.resolve()
    await seen.contains("REPLY")
    socket.destroy()
  } finally {
    await srv.stop({ force: true })
  }
})

const h2Connect = {
  ":method": "CONNECT",
  ":protocol": "websocket",
  ":scheme": "http",
  ":authority": "127.0.0.1",
  ":path": "/tun",
}

async function openH2(port) {
  const client = http2.connect(`http://127.0.0.1:${port}`)
  client.on("error", () => {})
  await new Promise((resolve) => client.once("remoteSettings", resolve))
  return client
}

function readAll(stream) {
  const chunks = []
  const done = defer()
  stream.on("data", (d) => chunks.push(d))
  stream.on("error", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
  stream.on("close", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
  return done.promise
}

test(
  "round5 #13: an HTTP/2 CONNECT that starts with END_STREAM reaches the handler as end",
  BOUND,
  async () => {
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      { ...LOCAL_SETTINGS, http2: true, onConnect: replyOnEnd() },
    )
    try {
      const client = await openH2(srv.port)
      const stream = client.request(h2Connect, { endStream: true })
      assert.match(await readAll(stream), /REPLY/)
      client.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round5 #8: repeated HTTP/2 CONNECT half-closes do not exhaust the stream limit",
  BOUND,
  async () => {
    const srv = await serveEngine(
      { fetch: () => new Response("ok") },
      { ...LOCAL_SETTINGS, http2: true, onConnect: replyOnEnd() },
    )
    try {
      const client = await openH2(srv.port)
      for (let i = 0; i < 300; i++) {
        const stream = client.request(h2Connect, { endStream: false })
        stream.on("error", () => {})
        stream.once("data", () => stream.end())
        assert.match(await readAll(stream), /REPLY/, `tunnel ${i}`)
      }
      client.destroy()
    } finally {
      await srv.stop({ force: true })
    }
  },
)

const traceWithBody =
  "TRACE /t HTTP/1.1\r\nHost: x\r\nConnection: close\r\nContent-Length: 5\r\n\r\nhello"

async function traceResult(handler) {
  const srv = await serveEngine(
    { fetch: handler },
    { ...LOCAL_SETTINGS, engine: { streamRequestBodies: true } },
  )
  try {
    const socket = net.connect(srv.port, "127.0.0.1")
    const done = defer()
    const chunks = []
    socket.on("data", (d) => chunks.push(d))
    socket.on("error", () => {})
    socket.on("close", () => done.resolve(Buffer.concat(chunks).toString("latin1")))
    socket.write(traceWithBody)
    return await done.promise
  } finally {
    await srv.stop({ force: true })
  }
}

test(
  "round5 #19: a body whose cancel was refused while locked is still readable",
  BOUND,
  async () => {
    const raw = await traceResult(async (req) => {
      const reader = req.body.getReader()
      await req.body.cancel().catch(() => {})
      reader.releaseLock()
      return new Response(`text:${await req.text()}`)
    })
    assert.match(raw, /text:hello/)
  },
)

test("round5 #19: a body read through iteration without cancel counts as used", BOUND, async () => {
  const raw = await traceResult(async (req) => {
    for await (const _ of req.body.values({ preventCancel: true })) break
    return new Response(`used:${req.bodyUsed}`)
  })
  assert.match(raw, /used:true/)
})

test(
  "round5 #12: eagerRequestSignal connects a copied Request to the client disconnect",
  BOUND,
  async () => {
    const entered = defer()
    const aborted = defer()
    const srv = await serveEngine(
      {
        fetch(req) {
          const copy = new Request(req)
          copy.signal.addEventListener("abort", () => aborted.resolve())
          entered.resolve()
          return new Promise(() => {})
        },
      },
      { ...LOCAL_SETTINGS, engine: { eagerRequestSignal: true } },
    )
    try {
      const socket = net.connect(srv.port, "127.0.0.1")
      socket.on("error", () => {})
      socket.write("GET /x HTTP/1.1\r\nHost: x\r\n\r\n")
      await entered.promise
      socket.resetAndDestroy()
      await aborted.promise
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round5 #21: HTTP/2 request trailers stay readable after the response completed",
  BOUND,
  async () => {
    const after = defer()
    const srv = await serveEngine(
      {
        async fetch(req) {
          await req.text()
          queueMicrotask(() => {
            // Runs after respondBlock completed the native response and released the request id.
            setImmediate(() => after.resolve(getRequestTrailers(req)))
          })
          return new Response("done")
        },
      },
      { ...LOCAL_SETTINGS, http2: true },
    )
    const client = http2.connect(`http://127.0.0.1:${srv.port}`)
    client.on("error", () => {})
    try {
      const stream = client.request(
        { ":method": "POST", ":path": "/t", "content-type": "text/plain" },
        { waitForTrailers: true },
      )
      stream.on("wantTrailers", () => stream.sendTrailers({ "x-client-trailer": "sum-7" }))
      stream.resume()
      stream.end("payload")
      const trailers = await after.promise
      assert.equal(trailers["x-client-trailer"], "sum-7")
    } finally {
      client.destroy()
      await srv.stop({ force: true })
    }
  },
)

async function declaredLengthReply(chunks, declared) {
  const srv = await serveEngine(
    {
      fetch() {
        const body = new ReadableStream({
          start(controller) {
            for (const c of chunks) controller.enqueue(new TextEncoder().encode(c))
            controller.close()
          },
        })
        return new Response(body, { headers: { "content-length": String(declared) } })
      },
    },
    LOCAL_SETTINGS,
  )
  try {
    const socket = net.connect(srv.port, "127.0.0.1")
    const done = defer()
    const received = []
    socket.on("data", (d) => received.push(d))
    socket.on("error", () => {})
    socket.on("close", () => done.resolve(Buffer.concat(received).toString("latin1")))
    socket.write("GET /x HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
    return await done.promise
  } finally {
    await srv.stop({ force: true })
  }
}

test("round5 #18: a short buffered stream body is not sent as a 200", BOUND, async () => {
  assert.doesNotMatch(await declaredLengthReply(["a"], 3), /^HTTP\/1\.1 200/)
  assert.doesNotMatch(await declaredLengthReply([], 3), /^HTTP\/1\.1 200/)
})

test(
  "round5 #18: a buffered stream body that matches its declared length is sent",
  BOUND,
  async () => {
    assert.match(await declaredLengthReply(["abc"], 3), /^HTTP\/1\.1 200[\s\S]*abc$/)
  },
)

const CHUNK = new Uint8Array(64 * 1024)

function endlessBody() {
  return new ReadableStream({
    pull(controller) {
      controller.enqueue(CHUNK)
    },
  })
}

test(
  "round5 #1: a failed write on one HTTP/1.1 request aborts the pipelined request behind it",
  BOUND,
  async () => {
    const secondEntered = defer()
    const secondAborted = defer()
    const srv = await serveEngine(
      {
        fetch(req) {
          if (new URL(req.url).pathname === "/second") {
            req.signal.addEventListener("abort", () => secondAborted.resolve())
            secondEntered.resolve()
            return new Promise(() => {})
          }
          return new Response(endlessBody())
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      const socket = net.connect(srv.port, "127.0.0.1")
      socket.on("error", () => {})
      socket.pause()
      socket.write("GET /big HTTP/1.1\r\nHost: x\r\n\r\nGET /second HTTP/1.1\r\nHost: x\r\n\r\n")
      await secondEntered.promise
      socket.resetAndDestroy()
      await secondAborted.promise
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round5 #2: a failed write on one HTTP/2 stream aborts the stream beside it",
  BOUND,
  async () => {
    const secondEntered = defer()
    const secondAborted = defer()
    const srv = await serveEngine(
      {
        fetch(req) {
          if (new URL(req.url).pathname === "/second") {
            req.signal.addEventListener("abort", () => secondAborted.resolve())
            secondEntered.resolve()
            return new Promise(() => {})
          }
          return new Response(endlessBody())
        },
      },
      { ...LOCAL_SETTINGS, http2: true },
    )
    const client = http2.connect(`http://127.0.0.1:${srv.port}`)
    client.on("error", () => {})
    try {
      const big = client.request({ ":path": "/big" })
      big.on("error", () => {})
      big.pause()
      const second = client.request({ ":path": "/second" })
      second.on("error", () => {})
      second.resume()
      await secondEntered.promise
      client.socket.resetAndDestroy()
      await secondAborted.promise
    } finally {
      client.destroy()
      await srv.stop({ force: true })
    }
  },
)

test(
  "round5 #3: handlers behind a connection that died in the same batch never run on a live request",
  BOUND,
  async () => {
    const seen = []
    const first = defer()
    const srv = await serveEngine(
      {
        fetch(req) {
          const path = new URL(req.url).pathname
          seen.push([path, req.signal.aborted])
          if (path === "/c") first.resolve()
          return path === "/a" ? new Response(new Uint8Array(8 * 1024 * 1024)) : new Response(path)
        },
      },
      LOCAL_SETTINGS,
    )
    try {
      const socket = net.connect(srv.port, "127.0.0.1")
      socket.on("error", () => {})
      socket.pause()
      socket.write(
        "GET /a HTTP/1.1\r\nHost: x\r\n\r\nGET /b HTTP/1.1\r\nHost: x\r\n\r\nGET /c HTTP/1.1\r\nHost: x\r\n\r\n",
      )
      await first.promise
      socket.resetAndDestroy()
      for (const [path, aborted] of seen) {
        assert.equal(aborted, false, `${path} must not start with an aborted signal`)
      }
    } finally {
      await srv.stop({ force: true })
    }
  },
)

test(
  "round5 #4: a large final chunk behind a tiny window and a tiny backlog limit is delivered whole",
  BOUND,
  async () => {
    const total = 1024 + 4 * 1024 * 1024
    const srv = await serveEngine(
      {
        fetch() {
          const body = new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array(1024))
              controller.enqueue(new Uint8Array(4 * 1024 * 1024))
              controller.close()
            },
          })
          return new Response(body, { headers: { "content-length": String(total) } })
        },
      },
      { ...LOCAL_SETTINGS, http2: true, engine: { responseBackpressureLimit: 1024 } },
    )
    const client = http2.connect(`http://127.0.0.1:${srv.port}`, {
      settings: { initialWindowSize: 1024 },
    })
    client.on("error", () => {})
    try {
      const stream = client.request({ ":path": "/x" })
      let received = 0
      stream.on("data", (d) => {
        received += d.length
      })
      const closed = defer()
      stream.on("error", () => {})
      stream.on("close", () => closed.resolve())
      await closed.promise
      assert.equal(stream.rstCode, 0)
      assert.equal(received, total)
    } finally {
      client.destroy()
      await srv.stop({ force: true })
    }
  },
)
