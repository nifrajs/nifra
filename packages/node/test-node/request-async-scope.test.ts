/**
 * `enterWith()` in one request must not reach the next, the store around `serve()` must reach every
 * handler, and AsyncContextFrame must pay no per-request resource for either.
 */
import assert from "node:assert/strict"
import { AsyncLocalStorage, createHook } from "node:async_hooks"
import { spawnSync } from "node:child_process"
import { connect } from "node:net"
import { test } from "node:test"
import { serve } from "@nifrajs/node"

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

const request = (path: string, extra = ""): string =>
  `GET ${path} HTTP/1.1\r\nHost: localhost\r\n${extra}\r\n`

/** Writes every request in one batch and returns the store each handler started with. */
function pipeline(port: number, paths: readonly string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const last = paths.length - 1
    const batch = paths.map((p, i) => request(p, i === last ? "Connection: close\r\n" : ""))
    const socket = connect(port, "127.0.0.1", () => socket.write(batch.join("")))
    let out = ""
    socket.setEncoding("utf8")
    socket.on("data", (chunk) => {
      out += chunk
    })
    socket.on("error", reject)
    socket.on("end", () => resolve([...out.matchAll(/"before":"([^"]*)"/g)].map((m) => m[1] ?? "")))
  })
}

test(`request context is isolated (${legacy ? "legacy hooks" : "AsyncContextFrame"})`, async () => {
  const storage = new AsyncLocalStorage<string>()
  const app = {
    fetch(req: Request): Response {
      const before = storage.getStore() ?? "empty"
      if (req.url.endsWith("/set")) storage.enterWith("leaked")
      return Response.json({ before })
    },
  }
  let scopes = 0
  const hook = createHook({
    init(_id, type) {
      if (type === "nifra.node.request") scopes += 1
    },
  }).enable()
  const running = await storage.run("outer", () => serve(app, { port: 0, hostname: "127.0.0.1" }))
  try {
    assert.deepEqual(await pipeline(running.port, ["/set", "/read"]), ["outer", "outer"])
    // A second write on a kept-alive socket, and a fresh connection.
    for (const path of ["/set", "/read", "/read"]) {
      const body: unknown = await (await fetch(`http://127.0.0.1:${running.port}${path}`)).json()
      assert.deepEqual(body, { before: "outer" })
    }
    assert.equal(scopes, legacy ? 5 : 0)
  } finally {
    hook.disable()
    await running.stop()
  }
})

test("isolation holds under legacy async hooks too", {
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
