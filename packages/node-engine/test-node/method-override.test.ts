/**
 * The engine reports the absence of a method-override header so the server can skip looking one up.
 * A report that is wrong lets the header through, so every way a request reaches a handler is driven.
 */
import assert from "node:assert/strict"
import { connect } from "node:http2"
import { test } from "node:test"
import { server } from "@nifrajs/core"
import { serve } from "../src/index.ts"
import { parseHead, raw } from "./support.ts"

const NAMES = ["x-http-method-override", "x-method-override", "x-http-method"]
const SOURCE = Symbol.for("nifra.engine.source")

const app = () =>
  server().post("/items", (c) => {
    const source: unknown = Reflect.get(c.req, SOURCE)
    const flag: unknown =
      typeof source === "object" && source !== null
        ? Reflect.get(source, "lacksMethodOverride")
        : undefined
    return { lacks: flag }
  })

function overH2(port: number, fields: Record<string, string>): Promise<[number, string]> {
  return new Promise((resolve, reject) => {
    const session = connect(`http://127.0.0.1:${port}`)
    session.on("error", reject)
    const req = session.request({ ":method": "POST", ":path": "/items", ...fields })
    let status = 0
    let body = ""
    req.on("response", (headers) => {
      status = Number(headers[":status"])
    })
    req.on("data", (chunk) => {
      body += chunk
    })
    req.on("end", () => {
      session.close()
      resolve([status, body])
    })
    req.on("error", reject)
    req.end("x")
  })
}

async function overH1(port: number, fields: string, body: string): Promise<[number, string]> {
  const reply = parseHead(
    await raw(port, `POST /items HTTP/1.1\r\nHost: a\r\nConnection: close\r\n${fields}${body}`),
  )
  return [reply.status, reply.body]
}

for (const streamRequestBodies of [false, true]) {
  const bodies = streamRequestBodies ? "streamed" : "buffered"
  // A body that arrives whole with its head is buffered either way; only chunked framing streams it.
  const h1Body = streamRequestBodies
    ? "Transfer-Encoding: chunked\r\n\r\n1\r\nx\r\n0\r\n\r\n"
    : "Content-Length: 1\r\n\r\nx"
  const h1 = (port: number, fields: string) => overH1(port, fields, h1Body)

  test(`${bodies} bodies: an override header is refused and its absence is reported`, async () => {
    const running = await serve(app(), {
      port: 0,
      hostname: "127.0.0.1",
      http2: true,
      engine: { streamRequestBodies },
    })
    try {
      const { port } = running
      const clean: [number, string] = [200, '{"lacks":true}']
      assert.deepEqual(await h1(port, ""), clean)
      assert.deepEqual(await overH2(port, {}), clean)
      for (const name of NAMES) {
        assert.equal((await h1(port, `${name}: DELETE\r\n`))[0], 400, `h1 ${name}`)
        assert.equal((await overH2(port, { [name]: "DELETE" }))[0], 400, `h2 ${name}`)
        // An empty value names no method, so it is served, and reported as present.
        const present: [number, string] = [200, '{"lacks":false}']
        assert.deepEqual(await h1(port, `${name}:\r\n`), present, `h1 empty ${name}`)
        assert.deepEqual(await overH2(port, { [name]: "" }), present, `h2 empty ${name}`)
        // Repeated lines are joined with a comma, which is a value.
        assert.equal((await h1(port, `${name}:\r\n${name}:\r\n`))[0], 400, `twice ${name}`)
      }
    } finally {
      await running.stop({ drainMs: 0 })
    }
  })
}
