import assert from "node:assert/strict"
import { test } from "node:test"
import { server } from "@nifrajs/core"
import { serve as serveNode } from "@nifrajs/node"
import { serve as serveUws } from "../src/index.ts"
import { parseHead, raw } from "./support.ts"

test("an override header is judged the same way as on @nifrajs/node", async () => {
  const app = () => server().post("/items", () => ({ ok: true }))
  for (const serve of [serveNode, serveUws]) {
    const running = await serve(app(), { port: 0 })
    try {
      for (const [value, expected] of [
        ["", 200],
        ["DELETE", 400],
      ] as const) {
        const reply = await raw(
          running.port,
          `POST /items HTTP/1.1\r\nHost: t\r\nx-method-override: ${value}\r\ncontent-length: 0\r\n\r\n`,
          (received) => received.includes("\r\n\r\n"),
        )
        assert.equal(parseHead(reply).status, expected, `value ${JSON.stringify(value)}`)
      }
    } finally {
      await running.stop()
    }
  }
})
