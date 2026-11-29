/**
 * Every WebSocket handler starts from the store around `serve()`, and `enterWith()` in one handler
 * reaches no later event, on the same socket or another.
 */
import assert from "node:assert/strict"
import { AsyncLocalStorage } from "node:async_hooks"
import { spawnSync } from "node:child_process"
import { once } from "node:events"
import { test } from "node:test"
import { server } from "../../core/dist/index.js"
import { websocket } from "../../core/dist/ws.js"
import { serve } from "../dist/index.js"

const LEGACY_FLAG = "--no-async-context-frame"

// Observed rather than read from flags, which NODE_OPTIONS and the Node version also set: only
// legacy hooks keep `enterWith()` on a resource until its next callback.
const legacy = await new Promise<boolean>((resolve) => {
  const probe = new AsyncLocalStorage<true>()
  let entered = false
  const timer = setInterval(() => {
    if (!entered) {
      entered = true
      probe.enterWith(true)
      return
    }
    clearInterval(timer)
    resolve(probe.getStore() === true)
    probe.disable()
  }, 1)
})

/** Sends two messages after `open`, then closes; resolves with what each handler reported. */
function exchange(url: string): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url)
    const seen: string[] = []
    socket.onerror = () => reject(new Error("websocket failed"))
    socket.onmessage = (event) => {
      seen.push(String(event.data))
      if (seen.length === 1) {
        socket.send("a")
        socket.send("b")
      } else if (seen.length === 3) {
        socket.close()
        resolve(seen)
      }
    }
  })
}

test(`engine WebSocket context is isolated (${legacy ? "legacy hooks" : "AsyncContextFrame"})`, async () => {
  const storage = new AsyncLocalStorage<string>()
  const closed: string[] = []
  const store = (): string => storage.getStore() ?? "empty"
  const app = server()
    .use(websocket())
    .ws("/ws", {
      open(ws) {
        ws.send(`open:${store()}`)
        storage.enterWith("leaked-open")
      },
      message(ws) {
        ws.send(`message:${store()}`)
        storage.enterWith("leaked-message")
      },
      close() {
        closed.push(store())
        storage.enterWith("leaked-close")
      },
    })
    .get("/read", () => ({ store: store() }))
  const running = await storage.run("outer", () => serve(app, { port: 0, hostname: "127.0.0.1" }))
  try {
    const url = `127.0.0.1:${running.port}`
    for (let socket = 0; socket < 2; socket++) {
      assert.deepEqual(await exchange(`ws://${url}/ws`), [
        "open:outer",
        "message:outer",
        "message:outer",
      ])
    }
    const response = await fetch(`http://${url}/read`)
    assert.deepEqual(await response.json(), { store: "outer" })
    while (closed.length < 2) await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(closed, ["outer", "outer"])
  } finally {
    await running.stop()
  }
})

test(`engine WebSocket error() starts from the serve() store`, async () => {
  const storage = new AsyncLocalStorage<string>()
  const app = server()
    .use(websocket())
    .ws("/ws", {
      message(_ws, message) {
        storage.enterWith("leaked-message")
        if (message === "throw") throw new Error("thrown")
        return Promise.reject(new Error("rejected"))
      },
      error(ws) {
        ws.send(`error:${storage.getStore() ?? "empty"}`)
        storage.enterWith("leaked-error")
      },
    })
  const running = await storage.run("outer", () => serve(app, { port: 0, hostname: "127.0.0.1" }))
  try {
    const socket = new WebSocket(`ws://127.0.0.1:${running.port}/ws`)
    await once(socket, "open")
    for (const kind of ["throw", "reject", "throw"]) {
      const reply = once(socket, "message")
      socket.send(kind)
      const [event] = await reply
      assert.equal(event.data, "error:outer", kind)
    }
    socket.close()
  } finally {
    await running.stop()
  }
})

test("WebSocket isolation holds under legacy async hooks too", {
  skip: legacy || !process.allowedNodeEnvironmentFlags.has(LEGACY_FLAG),
}, () => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  const child = spawnSync(process.execPath, [LEGACY_FLAG, import.meta.filename], {
    env,
    encoding: "utf8",
  })
  assert.equal(child.status, 0, child.stdout + child.stderr)
  assert.match(child.stdout, /legacy hooks/)
})
