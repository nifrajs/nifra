/** Replies leave in request order when the read loop calls into JS part-way through a read. */

import assert from "node:assert/strict"
import { connect } from "node:net"
import { type TestContext, test } from "node:test"
import { server } from "@nifrajs/core"
import type { RustUvServer } from "../src/abi.ts"
import { loadRustAddon } from "../src/addon.ts"
import { serve } from "../src/index.ts"

const post = (extra = ""): string =>
  `POST / HTTP/1.1\r\nhost: a\r\ntransfer-encoding: chunked\r\n${extra}\r\n`
const LAST_CHUNK = "0\r\n\r\n"
const LATE = "GET /late HTTP/1.1\r\nhost: a\r\n\r\n"
const EXPECTING = post("expect: 100-continue\r\n")
const BOUND = { timeout: 10_000 }

const answer = (server: RustUvServer, id: number, body: string): boolean =>
  server.respond(id, 200, [], Buffer.from(body))

const lateRoute = (server: RustUvServer): void =>
  server.setStaticRoute("/late", 200, [], Buffer.from("native"))

function start(
  t: TestContext,
  onBatch: (ids: number[], batch: number) => void,
  register = lateRoute,
) {
  let batches = 0
  const server = loadRustAddon().createUvServer(
    "127.0.0.1",
    0,
    (count) => {
      const { inMeta, inSlotU32s } = server.getBatchBuffers()
      batches += 1
      onBatch(
        Array.from({ length: count }, (_, i) => inMeta[i * inSlotU32s] ?? 0),
        batches,
      )
    },
    { streamRequestBodies: true },
  )
  register(server)
  t.after(() => server.close())
  return server
}

/** The status lines and reply bodies of `text`, in the order they arrived. */
const replies = (text: string): string[] => text.match(/HTTP\/1\.1 \d{3}|js-\d|native/g) ?? []

/** A connection that resolves `read(n)` once `n` status lines and bodies have arrived. */
function client(t: TestContext, port: number) {
  const socket = connect(port, "127.0.0.1")
  t.after(() => socket.destroy())
  let received = ""
  let wake = (): void => undefined
  socket.on("data", (chunk) => {
    received += chunk.toString("latin1")
    wake()
  })
  return {
    write: (text: string) => socket.write(text),
    read: (count: number): Promise<string[]> =>
      new Promise((resolve) => {
        wake = () => {
          if (replies(received).length >= count) resolve(replies(received))
        }
        wake()
      }),
  }
}

const OK = "HTTP/1.1 200"

/** The first reply, then `/late`: answered by JS, or natively when TCP delivers it in a later read. */
function assertOrdered(got: string[]): void {
  assert.deepEqual(got.slice(0, 3), [OK, "js-1", OK])
  assert.match(got[3] ?? "", /^(js-2|native)$/)
}

test("a native route does not overtake the reply JS queued mid-read", BOUND, async (t) => {
  const server = start(t, (ids, batch) => {
    for (const id of ids) answer(server, id, `js-${batch}`)
  })
  const socket = client(t, server.port)
  socket.write(`${post()}${LAST_CHUNK}${LATE}`)
  assertOrdered(await socket.read(4))
})

test("a native route parks behind a request JS has not answered", BOUND, async (t) => {
  const server = start(t, (ids, batch) => {
    setImmediate(() => {
      for (const id of ids) answer(server, id, `js-${batch}`)
    })
  })
  const socket = client(t, server.port)
  socket.write(`${post()}${LAST_CHUNK}${LATE}`)
  assert.deepEqual(await socket.read(4), [OK, "js-1", OK, "native"])
})

test("a refusal does not overtake the reply JS queued mid-read", BOUND, async (t) => {
  const server = start(t, (ids, batch) => {
    for (const id of ids) answer(server, id, `js-${batch}`)
  })
  const socket = client(t, server.port)
  socket.write(`${post()}${LAST_CHUNK}not a request\r\n\r\n`)
  assert.deepEqual(await socket.read(3), [OK, "js-1", "HTTP/1.1 400"])
})

/** Answers the first request when its body ends, so the next head is parsed behind that call. */
async function behindBodyEnd(t: TestContext, second: (server: RustUvServer, id: number) => void) {
  const dispatched = Promise.withResolvers<void>()
  let first: number | undefined
  const server = start(t, (ids, batch) => {
    if (batch === 1) {
      first = ids[0]
      dispatched.resolve()
    } else for (const id of ids) second(server, id)
  })
  server.setReqBodyCallback((id, _chunk, isLast) => {
    if (isLast && id === first) answer(server, id, "js-1")
  })
  const socket = client(t, server.port)
  socket.write(post())
  await dispatched.promise
  return socket
}

test("a native route does not overtake a reply sent when the body completes", BOUND, async (t) => {
  const socket = await behindBodyEnd(t, (server, id) => answer(server, id, "js-2"))
  socket.write(`${LAST_CHUNK}${LATE}`)
  assertOrdered(await socket.read(4))
})

const CONTINUE = "HTTP/1.1 100"

test("100 Continue precedes the final reply of its own request", BOUND, async (t) => {
  const socket = await behindBodyEnd(t, (server, id) => answer(server, id, "js-2"))
  socket.write(`${LAST_CHUNK}${EXPECTING}`)
  assert.deepEqual(await socket.read(5), [OK, "js-1", CONTINUE, OK, "js-2"])
})

test("100 Continue precedes a response that streams", BOUND, async (t) => {
  const socket = await behindBodyEnd(t, (server, id) => {
    server.writeHead(id, 200, [])
    server.end(id, Buffer.from("js-2"))
  })
  socket.write(`${LAST_CHUNK}${EXPECTING}`)
  assert.deepEqual(await socket.read(5), [OK, "js-1", CONTINUE, OK, "js-2"])
})

test("100 Continue keeps its place through serve()", BOUND, async (t) => {
  const running = await serve(
    server().post("/", () => new Response("js-1")),
    { port: 0, hostname: "127.0.0.1", engine: { streamRequestBodies: true } },
  )
  t.after(() => running.stop())
  const socket = client(t, running.port)
  socket.write(`${post()}${LAST_CHUNK}${EXPECTING}`)
  assert.deepEqual(await socket.read(5), [OK, "js-1", CONTINUE, OK, "js-1"])
})

test("100 Continue follows the earlier reply while its request is unanswered", BOUND, async (t) => {
  const socket = await behindBodyEnd(t, () => undefined)
  socket.write(`${LAST_CHUNK}${EXPECTING}`)
  assert.deepEqual(await socket.read(3), [OK, "js-1", "HTTP/1.1 100"])
})

test("a route registered mid-read parks behind a request JS has not answered", BOUND, async (t) => {
  const server = start(
    t,
    (ids, batch) => {
      lateRoute(server)
      setImmediate(() => {
        for (const id of ids) answer(server, id, `js-${batch}`)
      })
    },
    () => undefined,
  )
  const socket = client(t, server.port)
  socket.write(`${post()}${LAST_CHUNK}${LATE}`)
  assert.deepEqual(await socket.read(4), [OK, "js-1", OK, "native"])
})

test("a body that ends without a call into JS leaves native routes native", BOUND, async (t) => {
  const server = start(t, (ids, batch) => {
    for (const id of ids) answer(server, id, `js-${batch}`)
  })
  const socket = client(t, server.port)
  socket.write(post())
  assert.deepEqual(await socket.read(2), [OK, "js-1"])
  // The request is answered already, so the end of its body is read and dropped.
  socket.write(`${LAST_CHUNK}${LATE}`)
  assert.deepEqual((await socket.read(4)).slice(2), [OK, "native"])
})
