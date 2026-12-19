import assert from "node:assert/strict"
import net from "node:net"
import { test } from "node:test"
import { server as createApp } from "@nifrajs/core/server"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

test(
  "CONNECT tunnel relays bidirectional bytes and supports Response rejection",
  NATIVE_TEST_OPTS,
  async () => {
    const app = createApp().get("/health", () => "ok")
    const running = await serveEngine(app, {
      ...LOCAL_SETTINGS,
      onConnect(request, socket) {
        if (request.url.includes("blocked.example")) {
          return new Response("Denied", { status: 403 })
        }
        socket.on("data", (chunk) => {
          socket.write(Buffer.concat([Buffer.from("echo:"), chunk]))
        })
        return undefined
      },
    })

    try {
      // 1. Accepted CONNECT tunnel
      const sock = net.connect(running.port, "127.0.0.1")
      await new Promise((res, rej) => {
        sock.once("connect", res)
        sock.once("error", rej)
      })
      sock.write("CONNECT target.example:443 HTTP/1.1\r\nHost: target.example:443\r\n\r\n")

      const established = await new Promise((res, rej) => {
        let buf = ""
        const onData = (d) => {
          buf += d.toString("latin1")
          if (buf.includes("\r\n\r\n")) {
            sock.off("data", onData)
            res(buf)
          }
        }
        sock.on("data", onData)
        sock.once("error", rej)
      })
      assert.ok(established.startsWith("HTTP/1.1 200 "))

      sock.write("hello-tunnel")
      const echoed = await new Promise((res, rej) => {
        sock.once("data", (d) => res(d.toString("utf8")))
        sock.once("error", rej)
      })
      assert.equal(echoed, "echo:hello-tunnel")
      sock.destroy()

      // 2. Rejected CONNECT returning 403 Response
      const sock2 = net.connect(running.port, "127.0.0.1")
      await new Promise((res, rej) => {
        sock2.once("connect", res)
        sock2.once("error", rej)
      })
      sock2.end(
        "CONNECT blocked.example:443 HTTP/1.1\r\nHost: blocked.example:443\r\nConnection: close\r\n\r\n",
      )
      const rejected = await new Promise((res, rej) => {
        const chunks = []
        sock2.on("data", (d) => chunks.push(d))
        sock2.once("end", () => res(Buffer.concat(chunks).toString("latin1")))
        sock2.once("error", rej)
      })
      assert.ok(rejected.startsWith("HTTP/1.1 403 "))
      assert.ok(rejected.endsWith("Denied"))
    } finally {
      await running.stop({ force: true })
    }
  },
)
