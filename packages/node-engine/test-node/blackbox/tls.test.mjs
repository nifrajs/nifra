import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import https from "node:https"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import tls from "node:tls"
import { server } from "@nifrajs/core/server"
import { fromNodeMiddleware } from "../../src/index.ts"
import { getPeerCertificate, LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./engine.mjs"

function generateCerts() {
  const dir = mkdtempSync(path.join(tmpdir(), "nifra-tls2-"))
  const run = (args) => execFileSync("openssl", args, { cwd: dir, stdio: "pipe" })
  const makeSelfSigned = (name, cn, san) => {
    run([
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.crt`,
      "-days",
      "1",
      "-subj",
      `/CN=${cn}`,
      "-addext",
      `subjectAltName=${san}`,
    ])
    return {
      cert: readFileSync(path.join(dir, `${name}.crt`)),
      key: readFileSync(path.join(dir, `${name}.key`)),
    }
  }
  const primary = makeSelfSigned("primary", "default.test", "DNS:default.test,IP:127.0.0.1")
  const rotated = makeSelfSigned("rotated", "rotated.test", "DNS:rotated.test,IP:127.0.0.1")
  const sni = makeSelfSigned("sni", "sni.test", "DNS:sni.test,DNS:*.wild.test")

  // CA + client cert for mTLS
  run([
    "req",
    "-x509",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    "ca.key",
    "-out",
    "ca.crt",
    "-days",
    "1",
    "-subj",
    "/CN=NifraTestCA",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
  ])
  run([
    "req",
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:prime256v1",
    "-nodes",
    "-keyout",
    "client.key",
    "-out",
    "client.csr",
    "-subj",
    "/CN=mtls-client.test",
  ])
  run([
    "x509",
    "-req",
    "-in",
    "client.csr",
    "-CA",
    "ca.crt",
    "-CAkey",
    "ca.key",
    "-CAcreateserial",
    "-out",
    "client.crt",
    "-days",
    "1",
  ])
  const ca = readFileSync(path.join(dir, "ca.crt"))
  const client = {
    cert: readFileSync(path.join(dir, "client.crt")),
    key: readFileSync(path.join(dir, "client.key")),
  }
  return {
    primary,
    rotated,
    sni,
    ca,
    client,
    serverCas: [primary.cert, rotated.cert, sni.cert],
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

function httpsGet(port, reqPath, opts = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        host: "127.0.0.1",
        port,
        path: reqPath,
        method: "GET",
        agent: false,
        ...opts,
      },
      (res) => {
        const chunks = []
        const peerCert = res.socket.getPeerCertificate()
        res.on("data", (c) => chunks.push(c))
        res.on("end", () =>
          resolve({
            status: res.statusCode,
            body: Buffer.concat(chunks).toString("utf8"),
            serverCn: peerCert?.subject?.CN,
          }),
        )
      },
    )
    req.on("error", reject)
    req.end()
  })
}

test(
  "TLS 1.3 HTTPS, SNI (exact + wildcard + runtime add/remove), and hot reloadTls",
  NATIVE_TEST_OPTS,
  async () => {
    const certs = generateCerts()
    const app = server().get("/tls", (c) => ({ ok: true, url: c.req.url }))
    const srv = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      tls: {
        cert: certs.primary.cert,
        key: certs.primary.key,
        serverNames: [{ serverName: "*.wild.test", cert: certs.sni.cert, key: certs.sni.key }],
      },
    })
    try {
      const defRes = await httpsGet(srv.port, "/tls", { ca: certs.serverCas })
      assert.equal(defRes.status, 200)
      assert.equal(defRes.serverCn, "default.test")
      assert.ok(JSON.parse(defRes.body).url.startsWith("https://"))

      const wildRes = await httpsGet(srv.port, "/tls", {
        ca: certs.serverCas,
        servername: "app.wild.test",
      })
      assert.equal(wildRes.status, 200)
      assert.equal(wildRes.serverCn, "sni.test")

      // Runtime SNI add + remove
      srv.addServerName({ serverName: "sni.test", cert: certs.sni.cert, key: certs.sni.key })
      const addedRes = await httpsGet(srv.port, "/tls", {
        ca: certs.serverCas,
        servername: "sni.test",
      })
      assert.equal(addedRes.serverCn, "sni.test")
      assert.equal(srv.removeServerName("sni.test"), true)
      assert.equal(srv.removeServerName("sni.test"), false)

      // Hot cert reload without restarting listener
      srv.reloadTls({ cert: certs.rotated.cert, key: certs.rotated.key })
      const rotRes = await httpsGet(srv.port, "/tls", { ca: certs.serverCas })
      assert.equal(rotRes.status, 200)
      assert.equal(rotRes.serverCn, "rotated.test")
    } finally {
      await srv.stop({ force: true })
      certs.cleanup()
    }
  },
)

test(
  "mTLS rejects unauthenticated clients and exposes getPeerCertificate for valid client certs",
  NATIVE_TEST_OPTS,
  async () => {
    const certs = generateCerts()
    const app = server().get("/whoami", (c) => {
      const peer = getPeerCertificate(c.req)
      return { subject: peer?.subject ?? null }
    })
    const srv = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      tls: {
        cert: certs.primary.cert,
        key: certs.primary.key,
        ca: certs.ca,
        requestCert: true,
        rejectUnauthorized: true,
      },
    })
    try {
      // Valid client cert succeeds and populates getPeerCertificate
      const okRes = await httpsGet(srv.port, "/whoami", {
        ca: certs.serverCas,
        cert: certs.client.cert,
        key: certs.client.key,
      })
      assert.equal(okRes.status, 200)
      assert.match(JSON.parse(okRes.body).subject, /CN=mtls-client\.test/)

      // Missing client cert is rejected at TLS handshake
      await assert.rejects(
        () =>
          new Promise((resolve, reject) => {
            const sock = tls.connect({
              host: "127.0.0.1",
              port: srv.port,
              ca: certs.serverCas,
            })
            sock.on("error", reject)
            sock.on("close", () => reject(new Error("closed")))
            sock.on("data", () => resolve("unexpected"))
            sock.write("GET /whoami HTTP/1.1\r\nHost: localhost\r\n\r\n")
          }),
      )
    } finally {
      await srv.stop({ force: true })
      certs.cleanup()
    }
  },
)

test(
  "a Node middleware sees the client certificate names as objects, as tls.PeerCertificate has them",
  NATIVE_TEST_OPTS,
  async () => {
    const certs = generateCerts()
    const middleware = fromNodeMiddleware((req, res) => {
      const cert = req.socket.getPeerCertificate()
      res.setHeader("content-type", "application/json")
      res.end(
        JSON.stringify({
          subjectIsObject: typeof cert.subject === "object",
          cn: cert.subject?.CN,
          issuerIsObject: typeof cert.issuer === "object",
          issuerCn: cert.issuer?.CN,
        }),
      )
    })
    const app = server().get("/cert", async (c) => (await middleware(c.req)) ?? "pass")
    const srv = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      tls: {
        cert: certs.primary.cert,
        key: certs.primary.key,
        ca: certs.ca,
        requestCert: true,
        rejectUnauthorized: true,
      },
    })
    try {
      const res = await httpsGet(srv.port, "/cert", {
        ca: certs.serverCas,
        cert: certs.client.cert,
        key: certs.client.key,
      })
      assert.equal(res.status, 200)
      const seen = JSON.parse(res.body)
      assert.equal(seen.subjectIsObject, true)
      assert.equal(seen.cn, "mtls-client.test")
      assert.equal(seen.issuerIsObject, true)
      assert.equal(typeof seen.issuerCn, "string")
    } finally {
      await srv.stop({ force: true })
      certs.cleanup()
    }
  },
)
