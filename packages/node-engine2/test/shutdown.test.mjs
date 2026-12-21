import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

test(
  "graceful stop drains in-flight request while refusing new connections",
  NATIVE_TEST_OPTS,
  async () => {
    let startedResolve
    const started = new Promise((resolve) => {
      startedResolve = resolve
    })

    const server = await serveEngine(
      {
        async fetch() {
          startedResolve()
          await new Promise((r) => setTimeout(r, 80))
          return Response.json({ drained: true })
        },
      },
      LOCAL_SETTINGS,
    )

    const port = server.port
    const inflightFetch = fetch(`http://127.0.0.1:${port}/drain`).then((r) => r.json())
    await started

    const stopping = server.stop({ drainMs: 2000 })
    await new Promise((r) => setTimeout(r, 15))

    // New TCP connections should be refused once stopListening() ran.
    const refused = await new Promise((resolve) => {
      const socket = net.connect({ host: "127.0.0.1", port })
      socket.on("error", (err) => resolve(err.code === "ECONNREFUSED" || err.code === "ECONNRESET"))
      socket.on("connect", () => {
        socket.destroy()
        resolve(false)
      })
    })
    assert.equal(refused, true)

    const body = await inflightFetch
    assert.deepEqual(body, { drained: true })
    await stopping
  },
)
