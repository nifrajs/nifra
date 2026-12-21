import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import zlib from "node:zlib"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

function sendRawBytes(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: "127.0.0.1", port })
    const chunks = []
    socket.on("data", (chunk) => chunks.push(chunk))
    socket.on("end", () => resolve(Buffer.concat(chunks)))
    socket.on("error", reject)
    socket.end(payload)
  })
}

function parseHttpResponse(buf) {
  const sep = buf.indexOf("\r\n\r\n")
  const head = buf.subarray(0, sep).toString("latin1")
  const body = buf.subarray(sep + 4)
  const lines = head.split("\r\n")
  const headers = {}
  for (let i = 1; i < lines.length; i++) {
    const colon = lines[i].indexOf(":")
    if (colon > 0) {
      headers[lines[i].slice(0, colon).trim().toLowerCase()] = lines[i].slice(colon + 1).trim()
    }
  }
  return { statusLine: lines[0], headers, body }
}

const BIG_PAYLOAD = "nifra-compression-payload-".repeat(120)

test("negotiates gzip, br, and deflate compression losslessly", NATIVE_TEST_OPTS, async () => {
  const server = await serveEngine(
    {
      fetch() {
        return new Response(BIG_PAYLOAD, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
    },
    {
      ...LOCAL_SETTINGS,
      compression: { enabled: true, brotli: true, gzip: true, deflate: true, minBytes: 64 },
    },
  )
  try {
    const cases = [
      ["gzip", (b) => zlib.gunzipSync(b).toString("utf8")],
      ["br", (b) => zlib.brotliDecompressSync(b).toString("utf8")],
      ["deflate", (b) => zlib.inflateSync(b).toString("utf8")],
    ]
    for (const [enc, decode] of cases) {
      const raw = await sendRawBytes(
        server.port,
        `GET /data HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept-Encoding: ${enc}\r\nConnection: close\r\n\r\n`,
      )
      const res = parseHttpResponse(raw)
      assert.equal(res.headers["content-encoding"], enc)
      assert.match(res.headers.vary ?? "", /accept-encoding/i)
      assert.equal(decode(res.body), BIG_PAYLOAD)
      assert.ok(res.body.byteLength < BIG_PAYLOAD.length)
    }
  } finally {
    await server.stop({ force: true })
  }
})

test("respects minBytes threshold and q=0 exclusion", NATIVE_TEST_OPTS, async () => {
  const server = await serveEngine(
    {
      fetch(req) {
        const url = new URL(req.url)
        return new Response(url.pathname === "/small" ? "tiny" : BIG_PAYLOAD, {
          headers: { "content-type": "text/plain; charset=utf-8" },
        })
      },
    },
    {
      ...LOCAL_SETTINGS,
      compression: { enabled: true, minBytes: 1024 },
    },
  )
  try {
    const smallRaw = await sendRawBytes(
      server.port,
      "GET /small HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept-Encoding: gzip, br\r\nConnection: close\r\n\r\n",
    )
    const small = parseHttpResponse(smallRaw)
    assert.equal(small.headers["content-encoding"], undefined)
    assert.equal(small.body.toString("utf8"), "tiny")

    const excludedRaw = await sendRawBytes(
      server.port,
      "GET /big HTTP/1.1\r\nHost: 127.0.0.1\r\nAccept-Encoding: gzip;q=0, br;q=0, deflate;q=0\r\nConnection: close\r\n\r\n",
    )
    const excluded = parseHttpResponse(excludedRaw)
    assert.equal(excluded.headers["content-encoding"], undefined)
    assert.equal(excluded.body.toString("utf8"), BIG_PAYLOAD)
  } finally {
    await server.stop({ force: true })
  }
})
