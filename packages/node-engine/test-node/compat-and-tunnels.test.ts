import assert from "node:assert/strict"
import { connect as h2connect } from "node:http2"
import { connect, type Socket } from "node:net"
import { test } from "node:test"
import { server } from "@nifrajs/core"
import { websocket } from "@nifrajs/core/ws"
import { fromNodeHandler, fromNodeMiddleware, serve } from "../src/index.ts"

const LOCAL = { port: 0, hostname: "127.0.0.1" }
const BOUND = { timeout: 10_000 }
const CONNECT = "CONNECT t.example:443 HTTP/1.1\r\nHost: t.example:443\r\n\r\n"

async function tunnelClient(port: number): Promise<Socket> {
  const socket = connect({ port, host: "127.0.0.1", allowHalfOpen: true })
  socket.on("error", () => {})
  await new Promise<void>((resolve) => socket.once("connect", () => resolve()))
  return socket
}

test("a rejected async Node handler or middleware rejects the response", BOUND, async () => {
  const handler = fromNodeHandler(async () => {
    throw new Error("boom")
  })
  await assert.rejects(handler(new Request("http://x.test/")), /boom/)

  const middleware = fromNodeMiddleware(async () => {
    throw new Error("boom")
  })
  await assert.rejects(middleware(new Request("http://x.test/")), /boom/)
})

test("a chain that ends after committing headers still returns its response", BOUND, async () => {
  const middleware = fromNodeMiddleware((_req, res, next) => {
    res.statusCode = 201
    res.flushHeaders()
    next()
    setImmediate(() => res.end("done"))
  })
  const response = await middleware(new Request("http://x.test/"))
  assert.equal(response?.status, 201)
  assert.equal(await response?.text(), "done")
})

test("middleware may continue after the response head is published", BOUND, async () => {
  const middleware = fromNodeMiddleware(
    (_req, res, next) => {
      res.write("prefix-")
      setImmediate(next)
    },
    (_req, res) => {
      res.end("suffix")
    },
  )
  const response = await middleware(new Request("http://x.test/"))
  assert.equal(await response?.text(), "prefix-suffix")
})

test("a request with no peer address does not claim to be loopback", BOUND, async () => {
  const handler = fromNodeHandler((req, res) => {
    res.end(`${req.socket.remoteAddress}|${req.socket.remoteFamily}`)
  })
  const response = await handler(new Request("http://x.test/"))
  assert.equal(await response.text(), "undefined|undefined")
})

test("a tunnel handler sees close when the peer resets the connection", BOUND, async () => {
  const closed = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("close", () => closed.resolve())
        socket.resume()
        socket.write("ready")
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    client.write(CONNECT)
    await new Promise((resolve) => client.once("data", resolve))
    client.resetAndDestroy()
    await closed.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("a tunnel that ends its side still receives what the peer sends next", BOUND, async () => {
  const late = Promise.withResolvers<string>()
  const finished = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("data", (chunk) => late.resolve(String(chunk)))
        socket.on("close", () => finished.resolve())
        socket.end("bye")
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    const ended = new Promise((resolve) => client.once("end", resolve))
    client.resume()
    client.write(CONNECT)
    await ended
    client.write("late-bytes")
    assert.equal(await late.promise, "late-bytes")
    // Both halves done: the connection must not be left behind.
    client.end()
    await finished.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("an HTTP/2 WebSocket frame split across DATA frames is reassembled", BOUND, async () => {
  const app = server()
    .use(websocket())
    .ws("/ws", {
      message(ws, data) {
        ws.send(`echo:${String(data)}`)
      },
    })
  const running = await serve(app, { ...LOCAL, http2: true })
  const client = h2connect(`http://127.0.0.1:${running.port}`)
  try {
    await new Promise((resolve) => client.once("remoteSettings", resolve))
    const stream = client.request({
      ":method": "CONNECT",
      ":protocol": "websocket",
      ":scheme": "http",
      ":path": "/ws",
      ":authority": `127.0.0.1:${running.port}`,
      "sec-websocket-version": "13",
    })
    await new Promise((resolve) => stream.once("response", resolve))
    const key = [1, 2, 3, 4]
    const masked = Buffer.from("hello").map((byte, i) => byte ^ (key[i % 4] ?? 0))
    const frame = Buffer.concat([Buffer.from([0x81, 0x85, ...key]), masked])
    const reply = new Promise<Buffer>((resolve) => stream.once("data", resolve))
    // Each write is its own DATA frame once the previous one has flushed.
    for (const piece of [frame.subarray(0, 1), frame.subarray(1, 5), frame.subarray(5)]) {
      await new Promise<void>((resolve) => stream.write(piece, () => resolve()))
      await new Promise((resolve) => client.ping(resolve))
    }
    assert.equal((await reply).subarray(2).toString(), "echo:hello")
  } finally {
    client.destroy()
    await running.stop({ force: true })
  }
})

test("a tunnel cut with unread data closes without waiting for a reader", BOUND, async () => {
  const closed = Promise.withResolvers<void>()
  const arrived = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.on("close", () => closed.resolve())
        // Paused mode: the bytes are noticed and left unread.
        socket.once("readable", () => arrived.resolve())
        socket.write("ready")
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    client.once("data", () => client.write("unread"))
    client.write(CONNECT)
    await arrived.promise
    client.resetAndDestroy()
    await closed.promise
  } finally {
    await running.stop({ force: true })
  }
})

test("a tunnel both sides ended keeps what was not read yet", BOUND, async () => {
  const tunnel = Promise.withResolvers<NodeJS.ReadWriteStream>()
  const arrived = Promise.withResolvers<void>()
  const running = await serve(
    { fetch: () => new Response("no") },
    {
      ...LOCAL,
      onConnect(_request, socket) {
        socket.once("readable", () => arrived.resolve())
        socket.write("ready")
        tunnel.resolve(socket)
      },
    },
  )
  try {
    const client = await tunnelClient(running.port)
    client.once("data", () => client.end("unread"))
    client.write(CONNECT)
    const socket = await tunnel.promise
    await arrived.promise
    const gone = new Promise((resolve) => client.once("close", resolve))
    socket.end()
    await gone
    const chunks: string[] = []
    socket.on("data", (chunk) => chunks.push(String(chunk)))
    await new Promise((resolve) => socket.once("close", resolve))
    assert.equal(chunks.join(""), "unread")
  } finally {
    await running.stop({ force: true })
  }
})

/** Everything the server sends for one CONNECT, until it closes. */
async function tunnelTranscript(
  onConnect: NonNullable<Parameters<typeof serve>[1]["onConnect"]>,
): Promise<string> {
  const running = await serve({ fetch: () => new Response("no") }, { ...LOCAL, onConnect })
  try {
    const client = await tunnelClient(running.port)
    let out = ""
    client.on("data", (chunk) => {
      out += chunk
    })
    const done = new Promise((resolve) => client.once("end", resolve))
    client.write(CONNECT)
    await done
    client.destroy()
    return out
  } finally {
    await running.stop({ force: true })
  }
}

test("a status line finished after the handler returned is the only one", BOUND, async () => {
  const split = await tunnelTranscript((_request, socket) => {
    socket.write("HT")
    setImmediate(() => socket.end("TP/1.1 200 OK\r\n\r\nbody"))
    return undefined
  })
  assert.equal(split, "HTTP/1.1 200 OK\r\n\r\nbody")

  // A lead that never becomes a status line is data, sent behind the engine's own.
  const lone = await tunnelTranscript((_request, socket) => {
    socket.write("HT")
    setImmediate(() => socket.end())
    return undefined
  })
  assert.match(lone, /^HTTP\/1\.1 200 [^\r]*\r\n\r\nHT$/)
})

/** A rejection from something that is not a native promise. */
const rejectingThenable = () => ({
  // biome-ignore lint/suspicious/noThenProperty: the thenable under test
  then(_ok: unknown, reject: (error: Error) => void) {
    queueMicrotask(() => reject(new Error("boom")))
  },
})

test("a rejected thenable fails a CONNECT handler", BOUND, async () => {
  // @ts-expect-error: the type asks for a native promise, which a JavaScript handler need not return
  const transcript = await tunnelTranscript(rejectingThenable)
  assert.match(transcript, /^HTTP\/1\.1 500 /)
})

test("a rejected thenable reaches a WebSocket route's error handler", BOUND, async () => {
  const failed = Promise.withResolvers<string>()
  const app = server()
    .use(websocket())
    .ws("/ws", {
      // @ts-expect-error: the type asks for a native promise, which a JavaScript handler need not return
      message: () => rejectingThenable(),
      error(_ws, error) {
        failed.resolve(error instanceof Error ? error.message : "")
      },
    })
  const running = await serve(app, LOCAL)
  const socket = new WebSocket(`ws://127.0.0.1:${running.port}/ws`)
  try {
    socket.addEventListener("open", () => socket.send("x"))
    assert.equal(await failed.promise, "boom")
  } finally {
    socket.close()
    await running.stop({ force: true })
  }
})

test("a tunnel not yet accepted closes when its request is gone", BOUND, async () => {
  // A handler holding half a status line, and one still working when the peer leaves.
  for (const pending of [false, true]) {
    const called = Promise.withResolvers<void>()
    const closed = Promise.withResolvers<void>()
    const running = await serve(
      { fetch: () => new Response("no") },
      {
        ...LOCAL,
        onConnect(_request, socket) {
          socket.on("close", () => closed.resolve())
          called.resolve()
          if (pending) return new Promise<undefined>(() => {})
          socket.write("HT")
          return undefined
        },
      },
    )
    try {
      const client = await tunnelClient(running.port)
      client.write(CONNECT)
      await called.promise
      client.resetAndDestroy()
      await closed.promise
    } finally {
      await running.stop({ force: true })
    }
  }
})

test("a thenable that fulfills leaves the response alone", BOUND, async () => {
  const handler = fromNodeHandler((_req, res) => {
    res.write("part")
    setImmediate(() => res.end("-rest"))
    // biome-ignore lint/suspicious/noThenProperty: the thenable under test
    return { then: (resolve: () => void) => resolve() }
  })
  const response = await handler(new Request("http://x.test/"))
  assert.equal(await response.text(), "part-rest")
})

test("a read refused for a locked body can be tried again", BOUND, async () => {
  const SIZE = 4 * 1024 * 1024
  const running = await serve(
    {
      fetch: () => new Response("unused"),
      async resolveNodeSource(reading: { request: Request; arrayBuffer(): Promise<ArrayBuffer> }) {
        const lock = reading.request.body?.getReader()
        const refused = await reading.arrayBuffer().then(
          () => "read",
          () => "refused",
        )
        lock?.releaseLock()
        const length = (await reading.arrayBuffer()).byteLength
        return { kind: "response" as const, response: new Response(`${refused} ${length}`) }
      },
    },
    { ...LOCAL, maxBodySize: SIZE, engine: { streamRequestBodies: true } },
  )
  try {
    const response = await fetch(`http://127.0.0.1:${running.port}/`, {
      method: "POST",
      // Too large to arrive with the head, so it is streamed.
      body: "x".repeat(SIZE),
    })
    assert.equal(await response.text(), `refused ${SIZE}`)
  } finally {
    await running.stop({ force: true })
  }
})

test("a close listener added just after end() still hears it", BOUND, async () => {
  const closed = Promise.withResolvers<void>()
  const handler = fromNodeHandler((_req, res) => {
    res.end("done")
    process.nextTick(() => res.once("close", () => closed.resolve()))
  })
  await (await handler(new Request("http://x.test/"))).text()
  await closed.promise
})

test("a drained body is read again after the request was cloned", BOUND, async () => {
  const SIZE = 4 * 1024 * 1024
  const running = await serve(
    {
      fetch: () => new Response("unused"),
      async resolveNodeSource(reading: { request: Request; arrayBuffer(): Promise<ArrayBuffer> }) {
        reading.request.clone()
        const lengths: number[] = []
        for (let i = 0; i < 2; i++) lengths.push((await reading.arrayBuffer()).byteLength)
        return { kind: "response" as const, response: new Response(lengths.join(" ")) }
      },
    },
    { ...LOCAL, maxBodySize: SIZE, engine: { streamRequestBodies: true } },
  )
  try {
    const response = await fetch(`http://127.0.0.1:${running.port}/`, {
      method: "POST",
      body: "x".repeat(SIZE),
    })
    assert.equal(await response.text(), `${SIZE} ${SIZE}`)
  } finally {
    await running.stop({ force: true })
  }
})

interface Reading {
  readonly aborted: boolean
  readonly body: ReadableStream<Uint8Array> | null
  readonly request: Request
  arrayBuffer(): Promise<ArrayBuffer>
}

/** Hand `act` a streamed request of which only `part` bytes of twice that have been sent. */
async function halfSent(
  method: string,
  part: number,
  act: (reading: Reading, sendRest: () => void, drop: () => void) => Promise<string>,
): Promise<string> {
  const done = Promise.withResolvers<string>()
  let client: Socket | undefined
  const running = await serve(
    {
      fetch: () => new Response("unused"),
      async resolveNodeSource(reading: Reading) {
        const sendRest = () => client?.write(Buffer.alloc(part))
        done.resolve(await act(reading, sendRest, () => client?.resetAndDestroy()))
        return { kind: "response" as const, response: new Response("ok") }
      },
    },
    { ...LOCAL, maxBodySize: 2 * part, engine: { streamRequestBodies: true } },
  )
  try {
    client = await tunnelClient(running.port)
    client.write(`${method} / HTTP/1.1\r\nHost: x\r\nContent-Length: ${2 * part}\r\n\r\n`)
    client.write(Buffer.alloc(part))
    return await done.promise
  } finally {
    client?.destroy()
    await running.stop({ force: true })
  }
}

test("a body stream made while a reader waits leaves that reader whole", BOUND, async () => {
  // Large enough to be paused, so a reader that stops being fed never finishes.
  const PART = 2 * 1024 * 1024
  for (const use of ["read", "cancel"]) {
    const lengths = await halfSent("POST", PART, async (reading, sendRest) => {
      const waiting = reading.arrayBuffer()
      const stream = reading.request.body
      const other = use === "read" ? new Response(stream).arrayBuffer() : stream?.cancel()
      sendRest()
      const [whole, second] = await Promise.all([waiting, other])
      return `${whole.byteLength} ${second?.byteLength ?? "cancelled"}`
    })
    assert.equal(lengths, `${2 * PART} ${use === "read" ? 2 * PART : "cancelled"}`)
  }
})

test("a body the peer never finished is not read as complete", BOUND, async () => {
  const readers: Record<string, (reading: Reading) => Promise<ArrayBuffer>> = {
    source: (reading) => reading.arrayBuffer(),
    stream: (reading) => new Response(reading.body).arrayBuffer(),
    request: (reading) => reading.request.arrayBuffer(),
  }
  for (const method of ["GET", "POST"]) {
    for (const [name, read] of Object.entries(readers)) {
      // A GET request carries no body to read.
      if (method === "GET" && name === "request") continue
      const outcome = await halfSent(method, 1000, async (reading, _sendRest, drop) => {
        drop()
        while (!reading.aborted) await new Promise((resolve) => setImmediate(resolve))
        return read(reading).then(
          (bytes) => `read ${bytes.byteLength}`,
          () => "refused",
        )
      })
      assert.equal(outcome, "refused", `${method} ${name}`)
    }
  }
})
