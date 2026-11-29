/**
 * Serves one app on the engine, drives it over raw sockets and prints what each request read from
 * storage before it ran. A process of its own, so Node flags can be varied.
 */
import { AsyncLocalStorage, createHook } from "node:async_hooks"
import { once } from "node:events"
import { connect, type Socket } from "node:net"
import { server } from "@nifrajs/core/server"
import { serve } from "../dist/index.js"

let requestScopes = 0
createHook({
  init(_id, type) {
    if (type === "nifra.node-engine.request") requestScopes += 1
  },
}).enable()

const store = new AsyncLocalStorage<string>()
const seen = (): { before: string } => ({ before: store.getStore() ?? "empty" })

const app = server()
  .get("/read", () => seen())
  .get("/set", () => {
    const answer = seen()
    store.enterWith("sync")
    return answer
  })
  .get("/late", async () => {
    const answer = seen()
    await new Promise((resolve) => setImmediate(resolve))
    store.enterWith("late")
    return answer
  })
  .post("/post", async (c) => {
    const answer = seen()
    await c.req.text()
    store.enterWith("post")
    return answer
  })

const running = await store.run("outer", () => serve(app, { port: 0, hostname: "127.0.0.1" }))

const get = (path: string): string => `GET ${path} HTTP/1.1\r\nHost: localhost\r\n\r\n`
const post = "POST /post HTTP/1.1\r\nHost: localhost\r\nContent-Length: 2\r\n\r\nhi"
let sent = 0

/** Writes each batch on one connection once the batch before it is fully answered. */
async function exchange(...batches: string[][]): Promise<string[]> {
  const socket: Socket = connect(running.port, "127.0.0.1")
  await once(socket, "connect")
  let received = ""
  let expected = 0
  const values = (): string[] =>
    [...received.matchAll(/"before":"([^"]*)"/g)].map((match) => match[1] ?? "")
  for (const batch of batches) {
    expected += batch.length
    sent += batch.length
    socket.write(batch.join(""))
    while (values().length < expected) {
      const [chunk] = await once(socket, "data")
      received += String(chunk)
    }
  }
  socket.destroy()
  return values()
}

const http = {
  sequential: await exchange([get("/set")], [get("/read")]),
  afterAwait: await exchange([get("/late")], [get("/read")]),
  pipelined: await exchange([get("/set"), get("/read")]),
  pipelinedAfterAwait: await exchange([get("/late"), get("/read")]),
  pipelinedAfterBody: await exchange([post, get("/read")]),
  otherConnection: [...(await exchange([get("/set")])), ...(await exchange([get("/read")]))],
}

console.log(JSON.stringify({ http, sent, requestScopes }))
await running.stop()
