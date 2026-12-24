/** Replies leave in request order when the read loop calls into JS part-way through a read. */

import assert from "node:assert/strict"
import { connect } from "node:net"
import { type TestContext, test } from "node:test"
import { loadRustAddon } from "../src/addon.ts"
import { raw } from "./support.ts"

const HEAD = "POST /first HTTP/1.1\r\nhost: a\r\ntransfer-encoding: chunked\r\n\r\n"
const LATE = "GET /late HTTP/1.1\r\nhost: a\r\n\r\n"

function start(t: TestContext, onBatch: (ids: number[]) => void) {
  const server = loadRustAddon().createUvServer(
    "127.0.0.1",
    0,
    (count) => {
      const { inMeta, inSlotU32s } = server.getBatchBuffers()
      onBatch(Array.from({ length: count }, (_, i) => inMeta[i * inSlotU32s] ?? 0))
    },
    { streamRequestBodies: true },
  )
  server.setStaticRoute("/late", 200, [], Buffer.from("native"))
  t.after(() => server.close())
  return server
}

const replies = (text: string): string[] => text.match(/from-js|native|Bad Request$/g) ?? []

test("a native route does not overtake the reply JS queued mid-read", async (t) => {
  const server = start(t, (ids) => {
    for (const id of ids) server.respond(id, 200, [], Buffer.from("from-js"))
  })
  const received = await raw(
    server.port,
    `${HEAD}0\r\n\r\n${LATE}`,
    (text) => replies(text).length === 2,
  )
  assert.equal(replies(received)[0], "from-js")
})

test("a refusal does not overtake the reply JS queued mid-read", async (t) => {
  const server = start(t, (ids) => {
    for (const id of ids) server.respond(id, 200, [], Buffer.from("from-js"))
  })
  const received = await raw(server.port, `${HEAD}0\r\n\r\nnot a request\r\n\r\n`)
  assert.match(received, /^HTTP\/1\.1 200[\s\S]*from-js[\s\S]*HTTP\/1\.1 400/)
})

const BOUND = { timeout: 10_000 }

test("a native route does not overtake a reply sent when the body completes", BOUND, async (t) => {
  const dispatched = Promise.withResolvers<void>()
  let posted = false
  const server = start(t, (ids) => {
    // The first batch is the POST, answered when its body ends; `/late` arrives in the second.
    if (posted) for (const id of ids) server.respond(id, 200, [], Buffer.from("from-js"))
    posted = true
    dispatched.resolve()
  })
  server.setReqBodyCallback((id, _chunk, isLast) => {
    if (isLast) server.respond(id, 200, [], Buffer.from("from-js"))
  })
  const socket = connect(server.port, "127.0.0.1")
  t.after(() => socket.destroy())
  let received = ""
  const done = Promise.withResolvers<void>()
  socket.on("data", (chunk) => {
    received += chunk.toString("latin1")
    if (replies(received).length === 2) done.resolve()
  })
  socket.write(HEAD)
  await dispatched.promise
  socket.write(`0\r\n\r\n${LATE}`)
  await done.promise
  assert.equal(replies(received)[0], "from-js")
})
