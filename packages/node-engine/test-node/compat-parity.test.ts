import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { get, type IncomingMessage, type ServerResponse } from "node:http"
import { type AddressInfo, connect, createServer, type Server } from "node:net"
import { type Duplex, finished } from "node:stream"
import { test } from "node:test"
import { connect as tlsConnect } from "node:tls"
import { promisify } from "node:util"
import { server } from "@nifrajs/core"
import { t } from "@nifrajs/schema"
import { fromNodeHandler, fromNodeMiddleware, serve } from "../src/index.ts"
import { generateMtlsBundle } from "./mtls-support.ts"

const LOCAL = { port: 0, hostname: "127.0.0.1" }
const BOUND = { timeout: 10_000 }
const CONNECT = "CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n"
const request = (headers: Record<string, string> = {}) => new Request("http://x.test/", { headers })

function exchange(port: number, bytes: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = connect({ port, host: "127.0.0.1" })
    let out = ""
    socket.on("data", (chunk) => {
      out += chunk
    })
    socket.on("close", () => resolve(out))
    socket.on("error", reject)
    socket.write(bytes)
  })
}

test("a rejected thenable counts as a rejected handler", BOUND, async () => {
  const thenable = () => ({
    // biome-ignore lint/suspicious/noThenProperty: a listener built on a non-native promise
    then(_ok: unknown, reject: (error: Error) => void) {
      queueMicrotask(() => reject(new Error("boom")))
    },
  })
  const handler = fromNodeHandler(thenable)
  await assert.rejects(handler(request()), /boom/)
  const middleware = fromNodeMiddleware(thenable)
  await assert.rejects(middleware(request()), /boom/)
})

test("an error after the response ended does not cut it off", BOUND, async () => {
  const body = Buffer.alloc(1 << 20, 0x61)
  const failing = async (_req: unknown, res: { end(chunk: Buffer): void }) => {
    res.end(body)
    throw new Error("late failure")
  }
  for (const run of [fromNodeHandler(failing), fromNodeMiddleware(failing)]) {
    const warned = new Promise<Error>((resolve) => process.once("warning", resolve))
    const response = await run(request())
    assert.equal((await response?.arrayBuffer())?.byteLength, body.byteLength)
    assert.match((await warned).message, /late failure/)
  }
})

test("req.headers holds every header as node:http does", BOUND, async () => {
  const handler = fromNodeHandler((req, res) => {
    res.end(
      JSON.stringify({
        constructed: req.headers.constructor,
        cookies: req.headers["set-cookie"],
      }),
    )
  })
  const response = await handler(request({ constructor: "custom", "set-cookie": "a=1" }))
  assert.deepEqual(await response.json(), { constructed: "custom", cookies: ["a=1"] })
})

test("a Node handler receives the body of a GET request", BOUND, async () => {
  for (const streamRequestBodies of [false, true]) {
    const running = await serve(
      fromNodeHandler((req, res) => {
        const chunks: Buffer[] = []
        req.on("data", (chunk) => chunks.push(chunk))
        req.on("end", () => res.end(`got:${Buffer.concat(chunks)}`))
      }),
      { ...LOCAL, engine: { streamRequestBodies } },
    )
    try {
      const raw = await exchange(
        running.port,
        "GET / HTTP/1.1\r\nHost: x\r\nContent-Length: 3\r\nConnection: close\r\n\r\nabc",
      )
      assert.match(raw, /got:abc/)
    } finally {
      await running.stop({ force: true })
    }
  }
})

test("a Node response emits close once, after it finishes", BOUND, async () => {
  const seen: string[] = []
  const closed = Promise.withResolvers<void>()
  const handler = fromNodeHandler((_req, res) => {
    res.on("finish", () => seen.push("finish"))
    res.on("close", () => {
      seen.push("close")
      closed.resolve()
    })
    res.end("done")
  })
  const response = await handler(request())
  assert.equal(await response.text(), "done")
  await closed.promise
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(seen, ["finish", "close"])
})

test("a Node response nobody listens to still reads as closed", BOUND, async () => {
  const seen = Promise.withResolvers<ServerResponse>()
  const handler = fromNodeHandler((_req, res) => {
    res.end("done")
    seen.resolve(res)
  })
  await (await handler(request())).text()
  const res = await seen.promise
  // Asked after the fact, as a late logger does.
  await promisify(finished)(res)
  assert.equal(res.closed, true)
})

test("a Node request or response timeout fires", BOUND, async () => {
  const answered = fromNodeHandler((_req, res) => {
    res.setTimeout(10, () => res.end("slow"))
  })
  assert.equal(await (await answered(request())).text(), "slow")

  const asked = fromNodeHandler((req, res) => {
    req.setTimeout(10, () => res.end("waited"))
  })
  // The request hears it while its body is unread.
  const upload = new Request("http://x.test/", { method: "POST", body: "x" })
  assert.equal(await (await asked(upload)).text(), "waited")

  const unheard = fromNodeHandler((req) => {
    req.socket.setTimeout(10)
  })
  await assert.rejects(unheard(request()), /closed/)
})

test("a client certificate has node:tls's shape on the compat socket", BOUND, async () => {
  const bundle = await generateMtlsBundle()
  const middleware = fromNodeMiddleware((req, res) => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion lint/plugin/noChainedTypeAssertions: the request's socket is the compat one, with node:tls's members
    const socket = req.socket as unknown as {
      authorized: boolean
      getPeerCertificate(): { subject: { CN?: string }; issuer: { CN?: string } }
    }
    const cert = socket.getPeerCertificate()
    res.end(JSON.stringify([socket.authorized, cert.subject.CN, cert.issuer.CN]))
  })
  const app = server().get("/", async (c) => (await middleware(c.req)) ?? "pass")
  const running = await serve(app, {
    ...LOCAL,
    tls: {
      cert: bundle.server.cert,
      key: bundle.server.key,
      ca: bundle.ca,
      requestCert: true,
      rejectUnauthorized: true,
    },
  })
  try {
    const socket = tlsConnect({
      host: "127.0.0.1",
      port: running.port,
      ca: bundle.ca,
      cert: bundle.client.cert,
      key: bundle.client.key,
    })
    const chunks: Buffer[] = []
    socket.on("data", (chunk) => chunks.push(chunk))
    const done = new Promise((resolve) => socket.once("close", resolve))
    socket.write("GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
    await done
    assert.match(Buffer.concat(chunks).toString(), /\[true,"client-alice","Test Root CA"\]$/)
  } finally {
    await running.stop({ force: true })
  }
})

test(
  "a client that refuses identity is given a coding whatever the size or type",
  BOUND,
  async () => {
    const small = "x".repeat(16)
    const opaque = randomBytes(4096)
    const running = await serve(
      {
        fetch: (req) =>
          req.url.endsWith("/small")
            ? new Response(small, { headers: { "content-type": "text/plain" } })
            : new Response(opaque, { headers: { "content-type": "application/octet-stream" } }),
      },
      { ...LOCAL, compression: { enabled: true, minBytes: 1024 } },
    )
    const encodingOf = (path: string, accept: string) =>
      new Promise<IncomingMessage>((resolve, reject) => {
        get(
          { port: running.port, host: "127.0.0.1", path, headers: { "accept-encoding": accept } },
          resolve,
        ).on("error", reject)
      }).then((res) => {
        res.resume()
        return [res.statusCode, res.headers["content-encoding"]]
      })
    try {
      for (const path of ["/small", "/opaque"]) {
        assert.deepEqual(await encodingOf(path, "gzip"), [200, undefined])
        assert.deepEqual(await encodingOf(path, "gzip, identity;q=0"), [200, "gzip"])
        assert.deepEqual(await encodingOf(path, "identity;q=0"), [406, undefined])
      }
    } finally {
      await running.stop({ force: true })
    }
  },
)

test("a streamed body the framework read is still there for the request", BOUND, async () => {
  const payload = JSON.stringify({ n: "x".repeat(300 * 1024) })
  const app = server().post("/", { body: t.looseObject({ n: t.string() }) }, async (c) => {
    const first = await c.req.text()
    return { len: first.length, parsed: c.body.n.length }
  })
  const running = await serve(app, { ...LOCAL, engine: { streamRequestBodies: true } })
  try {
    const response = await fetch(`http://127.0.0.1:${running.port}/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: payload,
    })
    assert.deepEqual(await response.json(), { len: payload.length, parsed: 300 * 1024 })
  } finally {
    await running.stop({ force: true })
  }
})

test("an over-limit read of a streamed body answers 413", BOUND, async () => {
  const running = await serve(
    { fetch: async (req) => new Response(await req.text()) },
    { ...LOCAL, maxBodySize: 64 * 1024, engine: { streamRequestBodies: true } },
  )
  try {
    const chunk = `10000\r\n${"a".repeat(0x10000)}\r\n`
    const raw = await exchange(
      running.port,
      `POST / HTTP/1.1\r\nHost: x\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${chunk}${chunk}0\r\n\r\n`,
    )
    assert.match(raw, /^HTTP\/1\.1 413 /)
  } finally {
    await running.stop({ force: true })
  }
})

test("a tunnel closes when the peer ends its side and then goes away", BOUND, async () => {
  const ended = Promise.withResolvers<Duplex>()
  const closed = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("close", () => closed.resolve())
        socket.on("end", () => ended.resolve(socket))
        socket.resume()
        socket.write("ready")
      },
    },
  )
  try {
    const client = connect({ port: running.port, host: "127.0.0.1", allowHalfOpen: true })
    client.on("error", () => {})
    client.once("data", () => client.end())
    client.write(CONNECT)
    const tunnel = await ended.promise
    client.destroy()
    // A half-closed connection is found gone by writing to it, and a first write can still succeed.
    const probe = (): void => {
      if (!tunnel.destroyed) tunnel.write("anyone there", () => setImmediate(probe))
    }
    probe()
    await closed.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("a tunnel ended by the server is dropped once the peer goes quiet", BOUND, async () => {
  const closed = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      engine: { idleTimeoutMs: 200 },
      onConnect(_request, socket) {
        socket.on("close", () => closed.resolve())
        socket.resume()
        socket.end("bye")
      },
    },
  )
  // A peer that reads the FIN and never ends its own side.
  const client = connect({ port: running.port, host: "127.0.0.1", allowHalfOpen: true })
  client.on("error", () => {})
  try {
    client.resume()
    client.write(CONNECT)
    await closed.promise
  } finally {
    client.destroy()
    await running.stop({ force: true })
  }
})

/** Forward to `port`, holding back the server's FIN: only its TLS `close_notify` can end the client. */
function withoutFin(port: number, open: Duplex[]): Promise<Server> {
  const proxy = createServer({ allowHalfOpen: true }, (down) => {
    const up = connect({ port, host: "127.0.0.1", allowHalfOpen: true })
    open.push(down, up)
    down.on("error", () => up.destroy())
    up.on("error", () => down.destroy())
    down.pipe(up, { end: false })
    up.pipe(down, { end: false })
  })
  return new Promise((resolve) => proxy.listen(0, "127.0.0.1", () => resolve(proxy)))
}

test("a TLS tunnel's end is a close_notify, and the peer can still send", BOUND, async () => {
  const bundle = await generateMtlsBundle()
  const late = Promise.withResolvers<string>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      tls: { cert: bundle.server.cert, key: bundle.server.key },
      onConnect(_request, socket) {
        socket.on("data", (chunk) => late.resolve(String(chunk)))
        socket.end("bye")
      },
    },
  )
  const sockets: Duplex[] = []
  const proxy = await withoutFin(running.port, sockets)
  const client = tlsConnect({
    host: "127.0.0.1",
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a listening TCP server has an AddressInfo
    port: (proxy.address() as AddressInfo).port,
    servername: "localhost",
    ca: bundle.ca,
    allowHalfOpen: true,
  })
  try {
    let received = ""
    client.on("data", (chunk) => {
      received += chunk
    })
    const end = new Promise((resolve) => client.once("end", resolve))
    client.write(CONNECT)
    await end
    assert.match(received, /bye$/)
    client.write("late-bytes")
    assert.equal(await late.promise, "late-bytes")
  } finally {
    client.destroy()
    for (const socket of sockets) socket.destroy()
    proxy.close()
    await running.stop({ force: true })
  }
})
