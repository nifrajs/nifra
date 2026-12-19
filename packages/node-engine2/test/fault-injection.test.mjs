import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

// Needs an addon built with `--features fault-injection` and NIFRA_RUST_ENGINE2_PATH pointing at it:
//   CARGO_TARGET_DIR=/tmp/nifra-fi cargo build --release -p nifra-napi2 --features fault-injection
const ENABLED = process.env.NIFRA_FAULT_INJECTION === "1"
const OPTS = { ...NATIVE_TEST_OPTS, skip: NATIVE_TEST_OPTS.skip || !ENABLED, timeout: 12000 }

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
  socket.on("error", () => closed.resolve())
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

async function fetchText(port, path = "/ok", headers = "") {
  const socket = net.connect(port, "127.0.0.1")
  const seen = collect(socket)
  socket.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n${headers}\r\n`)
  await seen.closed
  return seen.text()
}

test("fault injection: a panic while reading a connection closes only that connection", OPTS, async () => {
  const srv = await serveEngine({ fetch: () => new Response("alive") }, LOCAL_SETTINGS)
  try {
    const bad = net.connect(srv.port, "127.0.0.1")
    const seen = collect(bad)
    bad.write("PANIC trigger\r\n\r\n")
    await seen.closed
    assert.doesNotMatch(seen.text(), /alive/)
    assert.match(await fetchText(srv.port), /alive/)
  } finally {
    await srv.stop({ force: true })
  }
})

test("fault injection: a panic inside getHeaders answers 500 and the server keeps serving", OPTS, async () => {
  const srv = await serveEngine({ fetch: (req) => new Response(`ok:${[...req.headers].length > 0}`) }, LOCAL_SETTINGS)
  try {
    assert.match(await fetchText(srv.port, "/ok", "x-nifra-panic: 1\r\n"), /^HTTP\/1\.1 500/)
    assert.match(await fetchText(srv.port), /ok:true/)
  } finally {
    await srv.stop({ force: true })
  }
})

// Found by this test: after the panic the client never sees the connection close, with or without a
// pipelined sibling, although the recovery path in flush.rs calls close_conn. Remove `todo` once fixed.
const FLUSH_BUG = { ...OPTS, todo: "flush panic leaves the connection open" }

test("fault injection: a panic while flushing a response closes the connection and aborts the request behind it", FLUSH_BUG, async () => {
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
        return new Response("first")
      },
    },
    LOCAL_SETTINGS,
  )
  try {
    const socket = net.connect(srv.port, "127.0.0.1")
    const seen = collect(socket)
    socket.write(
      "GET /first HTTP/1.1\r\nHost: x\r\nx-nifra-panic-flush: 1\r\n\r\nGET /second HTTP/1.1\r\nHost: x\r\n\r\n",
    )
    await seen.closed
    assert.doesNotMatch(seen.text(), /first/)
    await secondAborted.promise
    assert.match(await fetchText(srv.port), /first/)
  } finally {
    await srv.stop({ force: true })
  }
})
