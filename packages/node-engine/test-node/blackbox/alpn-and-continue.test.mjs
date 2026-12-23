import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import tls from "node:tls"
import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"
import { serve } from "../../src/index.ts"
import { HAS_NATIVE_ENGINE, LOCAL_SETTINGS, serveEngine } from "./engine.mjs"

const skip = !HAS_NATIVE_ENGINE
const LOCAL = { port: 0, hostname: "127.0.0.1" }

function selfSigned() {
  const dir = mkdtempSync(path.join(tmpdir(), "nifra-r14-"))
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
        "k.crt",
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
      cert: readFileSync(path.join(dir, "k.crt")),
      key: readFileSync(path.join(dir, "k.key")),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("a client offering only an unsupported ALPN protocol receives the TLS alert", {
  skip,
}, async () => {
  const pair = selfSigned()
  const srv = await serveEngine(
    { fetch: () => new Response("ok") },
    { ...LOCAL_SETTINGS, tls: pair },
  )
  try {
    const err = await new Promise((resolve, reject) => {
      const sock = tls.connect({
        port: srv.port,
        host: "127.0.0.1",
        ca: pair.cert,
        ALPNProtocols: ["acme-tls/1"],
      })
      sock.on("error", resolve)
      sock.on("secureConnect", () => reject(new Error("handshake must fail")))
    })
    assert.match(
      String(err.code ?? err.message),
      /NO_APPLICATION_PROTOCOL|no application protocol/i,
    )
  } finally {
    await srv.stop({ force: true })
  }
})

test("a request body drained by a reader stays available to the request object", {
  skip,
}, async () => {
  const payload = JSON.stringify({ n: "x".repeat(300 * 1024) })
  const app = server().post("/echo", { body: t.looseObject({ n: t.string() }) }, async (c) => {
    const viaRequest = await c.req.text()
    return { len: viaRequest.length, parsed: c.body.n.length }
  })
  const srv = await serve(app, { ...LOCAL, engine: { streamRequestBodies: true } })
  try {
    const res = await fetch(`http://127.0.0.1:${srv.port}/echo`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    })
    assert.deepEqual(await res.json(), { len: payload.length, parsed: 300 * 1024 })
  } finally {
    await srv.stop({ force: true })
  }
})

test("an HTTP/2 request that expects 100-continue is told to proceed", { skip }, async () => {
  const http2 = await import("node:http2")
  const app = server().post("/up", { body: t.looseObject({ n: t.string() }) }, (c) => ({
    n: c.body.n,
  }))
  const srv = await serveEngine(app, { ...LOCAL_SETTINGS, http2: true })
  const client = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    const out = await new Promise((resolve, reject) => {
      const req = client.request({
        ":method": "POST",
        ":path": "/up",
        "content-type": "application/json",
        expect: "100-continue",
      })
      let proceeded = false
      let body = ""
      req.on("continue", () => {
        proceeded = true
        req.end(JSON.stringify({ n: "ok" }))
      })
      req.on("data", (d) => {
        body += d
      })
      req.on("end", () => resolve({ proceeded, body }))
      req.on("error", reject)
    })
    assert.equal(out.proceeded, true)
    assert.deepEqual(JSON.parse(out.body), { n: "ok" })
  } finally {
    client.close()
    await srv.stop({ force: true })
  }
})
