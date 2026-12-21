import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

function pair(dir, name, keyArgs) {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      ...keyArgs,
      "-nodes",
      "-keyout",
      `${name}.key`,
      "-out",
      `${name}.crt`,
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
    cert: readFileSync(path.join(dir, `${name}.crt`)),
    key: readFileSync(path.join(dir, `${name}.key`)),
  }
}

const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1"]
const rsa = ["-newkey", "rsa:2048"]
const app = { fetch: () => new Response("ok") }

async function withPairs(run) {
  const dir = mkdtempSync(path.join(tmpdir(), "nifra-r4-tls-"))
  try {
    await run({ ec: pair(dir, "ec", ec), rsa: pair(dir, "rsa", rsa) })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const tls12 = { minVersion: "TLSv1.2", maxVersion: "TLSv1.2" }

test(
  "round4 #20: an empty CA list is accepted when client certificates are not requested",
  NATIVE_TEST_OPTS,
  () =>
    withPairs(async ({ ec }) => {
      const srv = await serveEngine(app, {
        ...LOCAL_SETTINGS,
        tls: { ...ec, requestCert: false, ca: [] },
      })
      await srv.stop({ force: true })
    }),
)

test("round4 #21: SNI names rustls cannot receive are rejected", NATIVE_TEST_OPTS, () =>
  withPairs(async ({ ec }) => {
    const srv = await serveEngine(app, { ...LOCAL_SETTINGS, tls: ec })
    try {
      for (const serverName of ["a!b.example.com", "-foo.example.com", "foo-.example.com"]) {
        assert.throws(() => srv.addServerName({ serverName, ...ec }), undefined, serverName)
      }
      srv.addServerName({ serverName: "good-host.example.com", ...ec })
    } finally {
      await srv.stop({ force: true })
    }
  }),
)

test(
  "round4 #2: a certificate that cannot sign for the configured suites is rejected before publish",
  NATIVE_TEST_OPTS,
  () =>
    withPairs(async ({ ec, rsa }) => {
      const policy = { ...tls12, ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256" }
      await assert.rejects(() =>
        serveEngine(app, { ...LOCAL_SETTINGS, tls: { ...rsa, ...policy } }),
      )
      const srv = await serveEngine(app, { ...LOCAL_SETTINGS, tls: { ...ec, ...policy } })
      try {
        assert.throws(() => srv.reloadTls({ ...rsa, ...policy }))
        assert.throws(() => srv.addServerName({ serverName: "rsa.example.com", ...rsa }))
      } finally {
        await srv.stop({ force: true })
      }
    }),
)

test(
  "round4 #3: a key-exchange group no enabled version can use is rejected",
  NATIVE_TEST_OPTS,
  () =>
    withPairs(async ({ ec }) => {
      await assert.rejects(() =>
        serveEngine(app, {
          ...LOCAL_SETTINGS,
          tls: { ...ec, ...tls12, ecdhCurve: "X25519MLKEM768" },
        }),
      )
    }),
)

test(
  "round5 #18: a TLS 1.2 suite with a TLS 1.3-only group under default bounds is rejected",
  NATIVE_TEST_OPTS,
  () =>
    withPairs(async ({ ec }) => {
      const tls = { ...ec, ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256", ecdhCurve: "X25519MLKEM768" }
      await assert.rejects(() => serveEngine(app, { ...LOCAL_SETTINGS, tls }))
      const srv = await serveEngine(app, {
        ...LOCAL_SETTINGS,
        tls: { ...ec, ciphers: "ECDHE-ECDSA-AES128-GCM-SHA256", ecdhCurve: "X25519:P-256" },
      })
      await srv.stop({ force: true })
    }),
)
