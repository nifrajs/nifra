import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { randomBytes } from "node:crypto"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import http from "node:http"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fromNodeHandler, serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const LOCAL = { port: 0, hostname: "127.0.0.1" }

function connectTo(port) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true })
    sock.once("connect", () => resolve(sock))
    sock.once("error", reject)
  })
}

function until(sock, predicate) {
  return new Promise((resolve, reject) => {
    let buf = ""
    const onData = (d) => {
      buf += d.toString("latin1")
      if (predicate(buf)) {
        sock.off("data", onData)
        resolve(buf)
      }
    }
    sock.on("data", onData)
    sock.once("error", reject)
  })
}

test("an HTTP/1.1 tunnel handler that ends its side still receives what the peer sends next", {
  skip,
}, async () => {
  let resolveLate
  const late = new Promise((r) => {
    resolveLate = r
  })
  const srv = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("data", (chunk) => resolveLate(chunk.toString("latin1")))
        socket.end("bye")
      },
    },
  )
  try {
    const sock = await connectTo(srv.port)
    sock.write("CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n")
    const seen = until(sock, (b) => b.includes("bye"))
    const ended = new Promise((r) => sock.once("end", r))
    assert.ok((await seen).startsWith("HTTP/1.1 200 "))
    await ended
    sock.write("late-bytes")
    assert.equal(await late, "late-bytes")
    sock.end()
  } finally {
    await srv.stop({ force: true })
  }
})

test("a client that refuses identity gets the compressed body even when it did not shrink", {
  skip,
}, async () => {
  const body = randomBytes(4096)
  const srv = await serve(
    {
      fetch: () => new Response(body, { headers: { "content-type": "application/octet-stream" } }),
    },
    { ...LOCAL, compression: { enabled: true, minBytes: 64 } },
  )
  try {
    const res = await new Promise((resolve, reject) => {
      http
        .get(
          {
            port: srv.port,
            host: "127.0.0.1",
            headers: { "accept-encoding": "gzip, identity;q=0" },
          },
          resolve,
        )
        .on("error", reject)
    })
    res.resume()
    assert.equal(res.headers["content-encoding"], "gzip")
    const plain = await new Promise((resolve, reject) => {
      http
        .get({ port: srv.port, host: "127.0.0.1", headers: { "accept-encoding": "gzip" } }, resolve)
        .on("error", reject)
    })
    plain.resume()
    assert.equal(plain.headers["content-encoding"], undefined, "identity stays when it is allowed")
  } finally {
    await srv.stop({ force: true })
  }
})

test("a streamed request blob follows Fetch MIME extraction", { skip }, async () => {
  const srv = await serve(
    {
      async fetch(req) {
        const blob = await req.blob()
        return Response.json({ type: blob.type, size: blob.size })
      },
    },
    { ...LOCAL, engine: { streamRequestBodies: true } },
  )
  try {
    const answer = (contentType) =>
      new Promise((resolve, reject) => {
        const r = http.request(
          {
            port: srv.port,
            host: "127.0.0.1",
            method: "POST",
            headers: { "content-type": contentType },
          },
          (res) => {
            let text = ""
            res.on("data", (c) => {
              text += c
            })
            res.on("end", () => resolve(JSON.parse(text)))
          },
        )
        r.on("error", reject)
        r.end("hello")
      })
    assert.deepEqual(await answer("NOT A MIME"), { type: "", size: 5 })
    assert.deepEqual(await answer("Text/Plain; Charset=UTF-8"), {
      type: "text/plain;charset=utf-8",
      size: 5,
    })
  } finally {
    await srv.stop({ force: true })
  }
})

test("a Node-style response announces close after it finishes", { skip }, async () => {
  const handler = fromNodeHandler((_req, res) => {
    res.once("close", () => {
      closed = true
    })
    res.end("done")
  })
  let closed = false
  const res = await handler(new Request("http://x.test/"))
  assert.equal(await res.text(), "done")
  await new Promise((r) => setImmediate(r))
  assert.equal(closed, true)
})

function tlsPair() {
  const dir = mkdtempSync(path.join(tmpdir(), "nifra-r10-tls-"))
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:prime256v1",
        "-nodes",
        "-keyout",
        "k.key",
        "-out",
        "c.crt",
        "-days",
        "1",
        "-subj",
        "/CN=one.test",
        "-addext",
        "subjectAltName=DNS:one.test,IP:127.0.0.1",
      ],
      { cwd: dir, stdio: "pipe" },
    )
    return {
      cert: readFileSync(path.join(dir, "c.crt")),
      key: readFileSync(path.join(dir, "k.key")),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a TLS handshake that never completes is closed by the receive deadline", {
  skip,
}, async () => {
  const srv = await serve(
    { fetch: () => new Response("ok") },
    {
      ...LOCAL,
      tls: tlsPair(),
      engine: { idleTimeoutMs: 0, requestTimeoutMs: 300, headersTimeoutMs: 300 },
    },
  )
  try {
    const sock = await connectTo(srv.port)
    // No byte is sent: only the accept time can start the handshake clock.
    // The server's FIN arrives as `end`; this client keeps its half open, so `close` would not fire.
    await new Promise((resolve) => sock.once("end", resolve))
    sock.destroy()
  } finally {
    await srv.stop({ force: true })
  }
})
