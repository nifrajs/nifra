/**
 * `engine.streamRequestBodies`: every body reader gets the whole body however it arrives, and an
 * upload that stalls or overruns its flow-control window is cut off. No sleeps: the client holds the
 * body back until the server has answered the head (`100 Continue`, or a `PING` round trip).
 */
import assert from "node:assert/strict"
import http from "node:http"
import http2 from "node:http2"
import { connect } from "node:net"
import { after, before, test } from "node:test"
import { server } from "../../core/dist/index.js"
import { t } from "../../schema/dist/index.js"
import { type EngineServer, serve } from "../dist/index.js"

type Ctx = { req: Request; boundedBody(): Promise<Uint8Array> }

const decode = (bytes: ArrayBuffer | Uint8Array): string => new TextDecoder().decode(bytes)

const drainStream = async (body: ReadableStream<Uint8Array> | null): Promise<string> => {
  const parts: Uint8Array[] = []
  if (body !== null) for await (const part of body) parts.push(part)
  return Buffer.concat(parts).toString()
}

const READERS: Readonly<Record<string, (c: Ctx) => Promise<string>>> = {
  text: (c) => c.req.text(),
  json: async (c) => JSON.stringify(await c.req.json()),
  arrayBuffer: async (c) => decode(await c.req.arrayBuffer()),
  bytes: async (c) => decode(await c.req.bytes()),
  blob: async (c) => (await c.req.blob()).text(),
  formData: async (c) => String((await c.req.formData()).get("a")),
  clone: (c) => c.req.clone().text(),
  body: (c) => drainStream(c.req.body),
  boundedBody: async (c) => decode(await c.boundedBody()),
  // The request object exists before the read, as after a hook that looked at a header.
  headersThenText: async (c) => {
    c.req.headers.get("host")
    return c.req.text()
  },
}

const SIZES = { small: 7, large: 600_000 } as const

function payload(reader: string, size: number): { sent: string; expected: string } {
  if (reader === "formData") {
    const value = "x".repeat(size)
    return { sent: `a=${value}`, expected: value }
  }
  const sent = JSON.stringify({ a: "x".repeat(size) })
  return { sent, expected: sent }
}

const contentType = (reader: string): string =>
  reader === "formData" ? "application/x-www-form-urlencoded" : "application/json"

let running: EngineServer

before(async () => {
  let app = server().post("/lane", { body: t.object({ a: t.string() }) }, (c) => c.body)
  for (const [name, read] of Object.entries(READERS)) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
    app = app.post(`/${name}`, async (c) => new Response(await read(c))) as typeof app
  }
  running = await serve(app, {
    port: 0,
    hostname: "127.0.0.1",
    http2: true,
    engine: { streamRequestBodies: true },
  })
})

after(() => running.stop({ drainMs: 50 }))

type Send = { path: string; type: string; body: string; held: boolean; declared: boolean }

function framing(send: Send): Record<string, string | number> {
  const headers: Record<string, string | number> = { "content-type": send.type }
  if (send.declared) headers["content-length"] = Buffer.byteLength(send.body)
  return headers
}

function overH1(send: Send): Promise<string> {
  const { path, body, held } = send
  return new Promise((resolve, reject) => {
    const headers = framing(send)
    if (held) headers.expect = "100-continue"
    const req = http.request(
      { host: "127.0.0.1", port: running.port, method: "POST", path, headers, agent: false },
      (res) => {
        const parts: Buffer[] = []
        res.on("data", (part: Buffer) => parts.push(part))
        res.on("end", () => resolve(Buffer.concat(parts).toString()))
      },
    )
    req.on("error", reject)
    if (held) req.on("continue", () => req.end(body))
    else req.end(body)
  })
}

function overH2(session: http2.ClientHttp2Session, send: Send): Promise<string> {
  const { path, body, held } = send
  return new Promise((resolve, reject) => {
    const req = session.request({ ":method": "POST", ":path": path, ...framing(send) })
    const parts: Buffer[] = []
    req.on("data", (part: Buffer) => parts.push(part))
    req.on("end", () => resolve(Buffer.concat(parts).toString()))
    req.on("error", reject)
    // A PING may overtake the HEADERS queued with it; a second one cannot.
    if (held) session.ping(() => session.ping(() => req.end(body)))
    else req.end(body)
  })
}

const CASES = (["h1", "h2"] as const).flatMap((protocol) =>
  Object.entries(SIZES).flatMap(([sizeName, size]) =>
    [false, true].flatMap((held) =>
      [true, false].map((declared) => ({ protocol, sizeName, size, held, declared })),
    ),
  ),
)

for (const { protocol, sizeName, size, held, declared } of CASES) {
  const arrival = held ? "after the head" : "with the head"
  const length = declared ? "declared" : "undeclared"
  test(`${protocol}, ${sizeName} ${length} body ${arrival}: every reader gets all of it`, {
    timeout: 20_000,
  }, async () => {
    const session =
      protocol === "h2" ? http2.connect(`http://127.0.0.1:${running.port}`) : undefined
    if (session !== undefined) {
      await new Promise<void>((resolve) => session.once("connect", () => resolve()))
    }
    try {
      for (const reader of [...Object.keys(READERS), "lane"]) {
        const { sent, expected } = payload(reader, size)
        const send = {
          path: `/${reader}`,
          type: contentType(reader),
          body: sent,
          held,
          declared,
        }
        const got = session === undefined ? await overH1(send) : await overH2(session, send)
        assert.equal(got.length, expected.length, `${reader}: ${got.slice(0, 80)}`)
        assert.ok(got === expected, `${reader}: same length, different bytes`)
      }
    } finally {
      session?.close()
    }
  })
}

for (const sent of ["", "partial"]) {
  test(`h1: an upload stalled after ${sent.length} body bytes meets the request deadline`, {
    timeout: 20_000,
  }, async () => {
    let failed: ((error: unknown) => void) | undefined
    const outcome = new Promise<unknown>((resolve) => {
      failed = resolve
    })
    const app = server().post("/", async (c) => {
      try {
        return await c.req.text()
      } catch (error) {
        failed?.(error)
        throw error
      }
    })
    const srv = await serve(app, {
      port: 0,
      hostname: "127.0.0.1",
      engine: { streamRequestBodies: true, requestTimeoutMs: 1000 },
    })
    try {
      const socket = connect(srv.port, "127.0.0.1", () =>
        socket.write(`POST / HTTP/1.1\r\nHost: h\r\nContent-Length: 100\r\n\r\n${sent}`),
      )
      socket.on("error", () => {})
      socket.resume()
      await new Promise<void>((resolve) => socket.once("close", () => resolve()))
      assert.ok(await outcome, "the handler's read must fail")
    } finally {
      await srv.stop({ drainMs: 50 })
    }
  })
}

/* A raw HTTP/2 client, for peers that ignore flow control. */
const frame = (type: number, flags: number, stream: number, body = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(9)
  head.writeUIntBE(body.length, 0, 3)
  head[3] = type
  head[4] = flags
  head.writeUInt32BE(stream, 5)
  return Buffer.concat([head, body])
}

const literal = (name: string, value: string): Buffer =>
  Buffer.concat([
    Buffer.from([0, name.length]),
    Buffer.from(name),
    Buffer.from([value.length]),
    Buffer.from(value),
  ])

const FRAME_DATA = 0
const FRAME_HEADERS = 1
const FRAME_RST_STREAM = 3
const FRAME_SETTINGS = 4

/** Opens a connection, sends `frames`, and resolves with the error code of the first `RST_STREAM`. */
function resetCode(port: number, frames: Iterable<Buffer>): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, "127.0.0.1")
    let seen = Buffer.alloc(0)
    socket.on("data", (data: Buffer) => {
      seen = Buffer.concat([seen, data])
      while (seen.length >= 9 && seen.length >= 9 + seen.readUIntBE(0, 3)) {
        const length = seen.readUIntBE(0, 3)
        if (seen[3] === FRAME_RST_STREAM) {
          socket.destroy()
          resolve(seen.readUInt32BE(9))
          return
        }
        seen = seen.subarray(9 + length)
      }
    })
    socket.on("error", () => {})
    socket.on("close", () => reject(new Error("closed with no RST_STREAM")))
    socket.on("connect", () => {
      socket.write("PRI * HTTP/2.0\r\n\r\nSM\r\n\r\n")
      for (const each of frames) socket.write(each)
    })
  })
}

test("h2: a peer that overruns a paused stream's window has the stream reset", {
  timeout: 20_000,
}, async () => {
  const app = server().post("/", () => new Promise<string>(() => {}))
  const srv = await serve(app, {
    port: 0,
    hostname: "127.0.0.1",
    http2: true,
    engine: { streamRequestBodies: true },
  })
  try {
    const head = Buffer.concat([
      literal(":method", "POST"),
      literal(":scheme", "http"),
      literal(":path", "/"),
      literal(":authority", "h"),
    ])
    const data = frame(FRAME_DATA, 0, 1, Buffer.alloc(16_384, 1))
    const code = await resetCode(srv.port, [
      frame(FRAME_SETTINGS, 0, 0),
      frame(FRAME_HEADERS, 4, 1, head),
      // 8 MiB against a 1 MiB window.
      ...Array<Buffer>(512).fill(data),
    ])
    assert.equal(code, 3, "FLOW_CONTROL_ERROR")
  } finally {
    await srv.stop({ drainMs: 50 })
  }
})

test("h2: a client that honours the window uploads past it to a slow reader", {
  timeout: 20_000,
}, async () => {
  const app = server().post("/", async (c) => {
    let length = 0
    for await (const part of c.req.body ?? []) {
      length += part.length
      await new Promise((resolve) => setImmediate(resolve))
    }
    return String(length)
  })
  const srv = await serve(app, {
    port: 0,
    hostname: "127.0.0.1",
    http2: true,
    maxBodySize: 16 * 1024 * 1024,
    engine: { streamRequestBodies: true },
  })
  const session = http2.connect(`http://127.0.0.1:${srv.port}`)
  try {
    const size = 900_000
    const answers = await Promise.all(
      Array.from(
        { length: 8 },
        () =>
          new Promise<string>((resolve, reject) => {
            const req = session.request({ ":method": "POST", ":path": "/" })
            let got = ""
            req.setEncoding("utf8")
            req.on("data", (part: string) => {
              got += part
            })
            req.on("end", () => resolve(got))
            req.on("error", reject)
            req.end(Buffer.alloc(size, 1))
          }),
      ),
    )
    assert.deepEqual(answers, Array(8).fill(JSON.stringify(String(size))))
  } finally {
    session.close()
    await srv.stop({ drainMs: 50 })
  }
})

test("h2 WebSocket: pings behind a closed window reset the stream, not grow it", {
  timeout: 20_000,
}, async () => {
  let closed: ((code: number) => void) | undefined
  const closeCode = new Promise<number>((resolve) => {
    closed = resolve
  })
  const { websocket } = await import("../../core/dist/ws.js")
  const app = server()
    .use(websocket())
    .ws("/ws", { message: () => {}, close: (_ws, code) => closed?.(code) })
  const srv = await serve(app, {
    port: 0,
    hostname: "127.0.0.1",
    http2: { maxSendBuffer: 64 * 1024 },
  })
  try {
    const noWindow = Buffer.from([0, 4, 0, 0, 0, 0])
    const head = Buffer.concat([
      literal(":method", "CONNECT"),
      literal(":protocol", "websocket"),
      literal(":scheme", "http"),
      literal(":path", "/ws"),
      literal(":authority", "h"),
      literal("sec-websocket-version", "13"),
    ])
    const ping = Buffer.concat([Buffer.from([0x89, 0xfd, 0, 0, 0, 0]), Buffer.alloc(125, 1)])
    const data = frame(FRAME_DATA, 0, 1, Buffer.concat(Array<Buffer>(125).fill(ping)))
    const code = await resetCode(srv.port, [
      frame(FRAME_SETTINGS, 0, 0, noWindow),
      frame(FRAME_HEADERS, 4, 1, head),
      ...Array<Buffer>(64).fill(data),
    ])
    assert.equal(code, 11, "ENHANCE_YOUR_CALM")
    assert.equal(await closeCode, 1006)
  } finally {
    await srv.stop({ drainMs: 50 })
  }
})

const CAP = 100_000
const BUFFERING = ["text", "json", "arrayBuffer", "bytes", "blob", "formData", "headersThenText"]
const unlimited = { bodyLimit: "unlimited", bodyLimitReason: "the test reads past it" } as const

/** A reader's answer is the length it held, or the status of the `Response` it was refused with. */
async function held(read: () => Promise<number>): Promise<string> {
  try {
    return String(await read())
  } catch (error) {
    if (error instanceof Response) return `refused ${error.status}`
    throw error
  }
}

function cappedApp() {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
  let app = server().onRequest(async (request) => {
    if (new URL(request.url).pathname !== "/hook") return undefined
    return new Response(await held(async () => (await request.text()).length))
  }) as ReturnType<typeof server>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
  app = app.post("/hook", () => "unreached") as typeof app
  for (const reader of [...BUFFERING, "clone"]) {
    const read = READERS[reader]
    assert.ok(read)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
    app = app.post(`/${reader}`, unlimited, async (c) => {
      return new Response(await held(async () => (await read(c)).length))
    }) as typeof app
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
  app = app.post("/own-limit", { bodyLimit: 1_000_000 }, async (c) => {
    return new Response(await held(async () => (await c.req.text()).length))
  }) as typeof app
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
  app = app.post("/bounded", async (c) => {
    return new Response(await held(async () => (await c.boundedBody(1_000_000)).length))
  }) as typeof app
  // Reading the stream holds nothing, so it is not capped.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the route map's type is not read, only the app is served
  return app.post("/body", unlimited, async (c) => {
    return new Response(await held(async () => (await drainStream(c.req.body)).length))
  }) as typeof app
}

/** Like `overH1`, but the connection stays open for the answer to an upload cut short. */
function post(port: number, send: Send): Promise<string> {
  return new Promise((resolve, reject) => {
    const headers = { ...framing(send), connection: "keep-alive" }
    if (send.held) Object.assign(headers, { expect: "100-continue" })
    const req = http.request(
      { host: "127.0.0.1", port, method: "POST", path: send.path, headers, agent: false },
      (res) => {
        const parts: Buffer[] = []
        res.on("data", (part: Buffer) => parts.push(part))
        res.on("end", () => {
          resolve(Buffer.concat(parts).toString())
          req.destroy()
        })
      },
    )
    req.on("error", reject)
    if (send.held) req.on("continue", () => req.end(send.body))
    else req.end(send.body)
  })
}

for (const protocol of ["h1", "h2"] as const) {
  test(`${protocol}: a body reader holds at most maxBodySize, however the body is framed`, {
    timeout: 30_000,
  }, async () => {
    const srv = await serve(cappedApp(), {
      port: 0,
      hostname: "127.0.0.1",
      http2: true,
      maxBodySize: CAP,
      engine: { streamRequestBodies: true },
    })
    const session = protocol === "h2" ? http2.connect(`http://127.0.0.1:${srv.port}`) : undefined
    if (session !== undefined) {
      await new Promise<void>((resolve) => session.once("connect", () => resolve()))
    }
    try {
      const wrong: string[] = []
      for (const reader of [...BUFFERING, "clone", "hook", "body", "own-limit", "bounded"]) {
        for (const size of [CAP, CAP + 1, 600_000]) {
          for (const arrival of [false, true]) {
            for (const declared of [true, false]) {
              const value = "x".repeat(size - (reader === "formData" ? 2 : 8))
              const body = reader === "formData" ? `a=${value}` : JSON.stringify({ a: value })
              assert.equal(body.length, size)
              const send = {
                path: `/${reader}`,
                type: contentType(reader),
                body,
                held: arrival,
                declared,
              }
              const got =
                session === undefined ? await post(srv.port, send) : await overH2(session, send)
              const whole = reader === "formData" ? value.length : size
              const ownLimit = reader === "body" || reader === "own-limit" || reader === "bounded"
              const expected = size > CAP && !ownLimit ? "refused 413" : String(whole)
              if (got !== expected) {
                wrong.push(`${reader} ${size} held=${arrival} declared=${declared}: ${got}`)
              }
            }
          }
        }
      }
      assert.deepEqual(wrong, [])
    } finally {
      session?.close()
      await srv.stop({ drainMs: 50 })
    }
  })
}
