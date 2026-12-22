/** The Web `Request` the engine builds on demand: its lazy signal and lazy body. */

import assert from "node:assert/strict"
import { once } from "node:events"
import { connect } from "node:net"
import { test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { server } from "@nifrajs/core"
import { capBodyBytes } from "@nifrajs/core/edge-kit"
import { serve } from "../src/index.ts"

const options = { port: 0, hostname: "127.0.0.1" } as const

const within = <T>(promise: Promise<T>, ms = 3000): Promise<T> =>
  Promise.race([
    promise,
    sleep(ms).then(() => {
      throw new Error(`no result within ${ms} ms`)
    }),
  ])

test("req.signal is one stable object, live while the client is connected, aborted once it leaves", async () => {
  const seen = Promise.withResolvers<{ stable: boolean; aborted: boolean; signal: AbortSignal }>()
  const running = await serve(
    {
      async fetch(req) {
        const signal = req.signal
        seen.resolve({ stable: signal === req.signal, aborted: signal.aborted, signal })
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }))
        return new Response("gone")
      },
    },
    options,
  )
  const socket = connect(running.port, "127.0.0.1")
  try {
    socket.on("error", () => {})
    socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
    const info = await within(seen.promise)
    assert.equal(info.stable, true)
    assert.equal(info.aborted, false)
    const aborted = once(info.signal, "abort")
    socket.destroy()
    await within(aborted)
    assert.equal(info.signal.aborted, true)
  } finally {
    socket.destroy()
    await running.stop({ drainMs: 0 })
  }
})

for (const size of [10, 5000, 70_000, 300_000]) {
  test(`a ${size}-byte body is still readable from a request kept past its response`, async () => {
    let kept = Promise.withResolvers<Request>()
    // A raw route never reads the body itself, so the engine still holds it when the response ends.
    const app = server().post("/", { wire: "raw" }, (c) => {
      kept.resolve(c.request)
      return c.text("ok")
    })
    const running = await serve(app, options)
    try {
      const body = Buffer.alloc(size, 0x61 + (size % 26))
      const url = `http://127.0.0.1:${running.port}/`
      const reply = await fetch(url, { method: "POST", body })
      assert.equal(await reply.text(), "ok")
      await sleep(50) // The engine has released the request by now.
      const req = await within(kept.promise)
      assert.equal(Buffer.from(await req.arrayBuffer()).equals(body), true)

      kept = Promise.withResolvers<Request>()
      await (await fetch(url, { method: "POST", body })).text()
      await sleep(50)
      assert.equal(await (await within(kept.promise)).text(), body.toString())
    } finally {
      await running.stop({ drainMs: 0 })
    }
  })
}

test("a body read through the stream and through a clone is the same bytes", async () => {
  const seen = Promise.withResolvers<{ viaStream: string; viaClone: string }>()
  const running = await serve(
    {
      async fetch(req) {
        const clone = req.clone()
        assert.ok(req.body)
        const chunks: Uint8Array[] = []
        for await (const chunk of req.body) chunks.push(chunk)
        seen.resolve({
          viaStream: Buffer.concat(chunks).toString(),
          viaClone: await clone.text(),
        })
        return new Response("ok")
      },
    },
    options,
  )
  try {
    const reply = await fetch(`http://127.0.0.1:${running.port}/`, {
      method: "POST",
      body: "héllo wörld",
    })
    await reply.text()
    const got = await within(seen.promise)
    assert.equal(got.viaStream, "héllo wörld")
    assert.equal(got.viaClone, "héllo wörld")
  } finally {
    await running.stop({ drainMs: 0 })
  }
})

test("a request that carried no body has none", async () => {
  const seen = Promise.withResolvers<{ post: boolean; get: boolean }>()
  let post: boolean | undefined
  const running = await serve(
    {
      fetch(req) {
        if (req.method === "POST") post = req.body === null
        else seen.resolve({ post: post ?? false, get: req.body === null })
        return new Response("ok")
      },
    },
    options,
  )
  try {
    const base = `http://127.0.0.1:${running.port}/`
    await (await fetch(base, { method: "POST" })).text()
    await (await fetch(base)).text()
    assert.deepEqual(await within(seen.promise), { post: true, get: true })
  } finally {
    await running.stop({ drainMs: 0 })
  }
})

for (const size of [70_000, 300_000]) {
  test(`a ${size}-byte body read by the capped reader is still whole through the request`, async () => {
    const seen = Promise.withResolvers<{ first: number; second: number; same: boolean }>()
    const app = server().post("/", { wire: "raw" }, async (c) => {
      const first = await c.boundedBody(1_000_000)
      const second = await c.request.arrayBuffer()
      seen.resolve({
        first: first.byteLength,
        second: second.byteLength,
        same: Buffer.from(first).equals(Buffer.from(second)),
      })
      return c.text("ok")
    })
    const running = await serve(app, options)
    try {
      const body = Buffer.alloc(size, 0x62)
      await (await fetch(`http://127.0.0.1:${running.port}/`, { method: "POST", body })).text()
      assert.deepEqual(await within(seen.promise), { first: size, second: size, same: true })
    } finally {
      await running.stop({ drainMs: 0 })
    }
  })
}

test("c.boundedBody hands out the kept bytes, and c.request reads into its own", async () => {
  const seen = Promise.withResolvers<{ replayed: number; borrowedAfter: number }>()
  const app = server().post("/", { wire: "raw" }, async (c) => {
    const borrowed = await c.boundedBody(1_000_000)
    if (borrowed.buffer.byteLength !== borrowed.byteLength)
      throw new Error("the reader exposed a larger buffer")
    borrowed[0] = 0x71
    const own = new Uint8Array(await c.request.arrayBuffer())
    const replayed = own[0] ?? -1
    own[0] = 0x7a
    seen.resolve({ replayed, borrowedAfter: borrowed[0] ?? -1 })
    return c.text("ok")
  })
  const running = await serve(app, options)
  try {
    const body = Buffer.alloc(300_000, 0x62)
    await (await fetch(`http://127.0.0.1:${running.port}/`, { method: "POST", body })).text()
    assert.deepEqual(await within(seen.promise), { replayed: 0x71, borrowedAfter: 0x71 })
  } finally {
    await running.stop({ drainMs: 0 })
  }
})

test("a request kept past a body-less reply still reads its large body", async () => {
  const kept = Promise.withResolvers<Request>()
  const running = await serve(
    {
      fetch(req) {
        kept.resolve(req)
        return new Response(null, { status: 204 })
      },
    },
    options,
  )
  try {
    const body = Buffer.alloc(300_000, 0x62)
    const res = await fetch(`http://127.0.0.1:${running.port}/`, { method: "POST", body })
    assert.equal(res.status, 204)
    assert.equal((await within((await kept.promise).arrayBuffer())).byteLength, 300_000)
  } finally {
    await running.stop({ drainMs: 0 })
  }
})

test("a clone of the request aborts when the client leaves", async () => {
  const seen = Promise.withResolvers<AbortSignal>()
  const running = await serve(
    {
      async fetch(req) {
        const copy = req.clone()
        seen.resolve(copy.signal)
        await new Promise((resolve) =>
          copy.signal.addEventListener("abort", resolve, { once: true }),
        )
        return new Response("gone")
      },
    },
    options,
  )
  const socket = connect(running.port, "127.0.0.1")
  try {
    socket.on("error", () => {})
    socket.write("GET / HTTP/1.1\r\nHost: localhost\r\n\r\n")
    const signal = await within(seen.promise)
    assert.equal(signal.aborted, false)
    const aborted = once(signal, "abort")
    socket.destroy()
    await within(aborted)
    assert.equal(signal.aborted, true)
  } finally {
    socket.destroy()
    await running.stop({ drainMs: 0 })
  }
})

test("a clone of a streamed request aborts when the client leaves", async () => {
  const seen = Promise.withResolvers<AbortSignal>()
  const running = await serve(
    {
      async fetch(req) {
        const copy = req.clone()
        seen.resolve(copy.signal)
        await new Promise((resolve) =>
          copy.signal.addEventListener("abort", resolve, { once: true }),
        )
        return new Response("gone")
      },
    },
    { ...options, engine: { streamRequestBodies: true } },
  )
  const socket = connect(running.port, "127.0.0.1")
  try {
    socket.on("error", () => {})
    socket.write("POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100000\r\n\r\nabc")
    const signal = await within(seen.promise)
    assert.equal(signal.aborted, false)
    const aborted = once(signal, "abort")
    socket.destroy()
    await within(aborted)
    assert.equal(signal.aborted, true)
  } finally {
    socket.destroy()
    await running.stop({ drainMs: 0 })
  }
})

for (const [label, request, engine] of [
  ["buffered", "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n", { eagerRequestSignal: true }],
  [
    "streamed",
    "POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 100000\r\n\r\nabc",
    { eagerRequestSignal: true, streamRequestBodies: true },
  ],
] as const) {
  test(`with eagerRequestSignal, a ${label} request's Request copy aborts when the client leaves`, async () => {
    const seen = Promise.withResolvers<AbortSignal>()
    const running = await serve(
      {
        async fetch(req) {
          const copy = new Request(req)
          seen.resolve(copy.signal)
          await new Promise((resolve) =>
            copy.signal.addEventListener("abort", resolve, { once: true }),
          )
          return new Response("gone")
        },
      },
      { ...options, engine },
    )
    const socket = connect(running.port, "127.0.0.1")
    try {
      socket.on("error", () => {})
      socket.write(request)
      const signal = await within(seen.promise)
      assert.equal(signal.aborted, false)
      const aborted = once(signal, "abort")
      socket.destroy()
      await within(aborted)
      assert.equal(signal.aborted, true)
    } finally {
      socket.destroy()
      await running.stop({ drainMs: 0 })
    }
  })
}

test("engine.eagerRequestSignal must be a boolean", () => {
  assert.throws(
    () =>
      serve(
        { fetch: () => new Response("x") },
        { ...options, engine: JSON.parse('{"eagerRequestSignal":1}') },
      ),
    /eagerRequestSignal` must be a boolean/,
  )
})

test("a body not yet read is still whole after the client has left", async () => {
  const size = 300_000
  const started = Promise.withResolvers<void>()
  const length = Promise.withResolvers<number>()
  const running = await serve(
    {
      async fetch(req) {
        started.resolve()
        await new Promise((resolve) =>
          req.signal.addEventListener("abort", resolve, { once: true }),
        )
        length.resolve((await req.arrayBuffer()).byteLength)
        return new Response("gone")
      },
    },
    options,
  )
  const socket = connect(running.port, "127.0.0.1")
  try {
    socket.on("error", () => {})
    socket.write(
      `POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: ${size}\r\n\r\n${"b".repeat(size)}`,
    )
    await within(started.promise)
    socket.destroy()
    assert.equal(await within(length.promise), size)
  } finally {
    socket.destroy()
    await running.stop({ drainMs: 0 })
  }
})

for (const size of [2, 300_000]) {
  test(`a ${size}-byte body changed in one branch of a clone is unchanged in the other`, async () => {
    const running = await serve(
      {
        async fetch(req) {
          const copy = req.clone()
          const chunk = await req.body?.getReader().read()
          chunk?.value?.fill(0x7a)
          return new Response(String((await copy.text()).split("b").length - 1))
        },
      },
      options,
    )
    try {
      const res = await fetch(`http://127.0.0.1:${running.port}/`, {
        method: "POST",
        body: Buffer.alloc(size, 0x62),
      })
      assert.equal(await res.text(), String(size))
    } finally {
      await running.stop({ drainMs: 0 })
    }
  })
}

test("the transport body cap's copy of a request aborts when the client leaves", async () => {
  const seen = Promise.withResolvers<AbortSignal>()
  const running = await serve(
    {
      async fetch(req) {
        const capped = capBodyBytes(req, 1000)
        seen.resolve(capped.signal)
        await new Promise((resolve) =>
          capped.signal.addEventListener("abort", resolve, { once: true }),
        )
        return new Response("gone")
      },
    },
    options,
  )
  const socket = connect(running.port, "127.0.0.1")
  try {
    socket.on("error", () => {})
    socket.write("POST / HTTP/1.1\r\nHost: localhost\r\nContent-Length: 4\r\n\r\nabcd")
    const signal = await within(seen.promise)
    assert.equal(signal.aborted, false)
    const aborted = once(signal, "abort")
    socket.destroy()
    await within(aborted)
    assert.equal(signal.aborted, true)
  } finally {
    socket.destroy()
    await running.stop({ drainMs: 0 })
  }
})

type Read = () => Promise<Uint8Array>

/** Posts `body` to a route that runs `check` on its own request, and returns what `check` returned. */
async function uploadTo(
  body: string,
  check: (read: Read, request: () => Request) => Promise<unknown>,
  engine: { streamRequestBodies?: boolean } = {},
): Promise<unknown> {
  const app = server().post("/up", async (c) => ({
    seen: await check(
      () => c.boundedBody(),
      () => c.req,
    ),
  }))
  const running = await serve(app, { ...options, engine })
  try {
    const response = await fetch(`http://127.0.0.1:${running.port}/up`, { method: "POST", body })
    assert.equal(response.status, 200)
    const reply: unknown = await response.json()
    return typeof reply === "object" && reply !== null && "seen" in reply ? reply.seen : undefined
  } finally {
    await running.stop({ force: true })
  }
}

for (const streamRequestBodies of [false, true]) {
  test(`c.boundedBody reads the engine's bytes without copying them (streaming: ${streamRequestBodies})`, async () => {
    const seen = await uploadTo(
      "a".repeat(256 * 1024),
      async (read, request) => {
        const first = await read()
        const second = await read()
        // The web readers still hand out copies the caller owns.
        const own = await request().bytes()
        own.fill(0)
        return {
          shared: first.buffer === second.buffer,
          kind: first.constructor.name,
          length: first.byteLength,
          intact: first[0] === 97 && own.buffer !== first.buffer,
        }
      },
      { streamRequestBodies },
    )
    assert.deepEqual(seen, { shared: true, kind: "Uint8Array", length: 262144, intact: true })
  })
}

test("c.boundedBody never exposes a buffer larger than the body", async () => {
  for (const body of ["", "hi", "a".repeat(3000)]) {
    const seen = await uploadTo(body, async (read) => {
      const bytes = await read()
      const exact = bytes.buffer.byteLength === bytes.byteLength
      // Giving an empty result away must not disturb the next request's.
      if (bytes.byteLength === 0 && bytes.buffer instanceof ArrayBuffer) bytes.buffer.transfer()
      return { exact, text: new TextDecoder().decode(bytes) }
    })
    assert.deepEqual(seen, { exact: true, text: body })
  }
  assert.equal(await uploadTo("", async (read) => (await read()).byteLength), 0)
})
