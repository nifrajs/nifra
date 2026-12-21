import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { test } from "node:test"
import WebSocket from "ws"
import { LOCAL_SETTINGS, NATIVE_TEST_OPTS, serveEngine } from "./helpers/targets.mjs"

const PUBSUB = { subscribe() {}, unsubscribe() {}, unsubscribeAll() {} }

const echoApp = {
  fetch: () => new Response("no", { status: 404 }),
  resolveWebSocketUpgrade(req) {
    if (new URL(req.url).pathname !== "/ws") return { kind: "pass" }
    return {
      kind: "upgrade",
      data: null,
      pubsub: PUBSUB,
      handler: { message: (ws, data) => ws.send(data) },
    }
  },
}

// Compressed output outgrows the engine's initial scratch buffer and a match reaches back across it.
function longDistancePayload() {
  const block = randomBytes(3000).toString("base64")
  return block + "x".repeat(50) + randomBytes(2000).toString("base64") + block
}

async function echoOnce(engine, payload, clientOptions) {
  const srv = await serveEngine(echoApp, { ...LOCAL_SETTINGS, engine })
  try {
    return await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, clientOptions)
      ws.on("error", reject)
      ws.on("open", () => ws.send(payload))
      ws.on("message", (data, isBinary) => {
        ws.close()
        resolve(isBinary ? data : data.toString())
      })
    })
  } finally {
    await srv.stop({ force: true })
  }
}

const DEFLATE = { perMessageDeflate: { threshold: 0 } }

for (const [name, engine] of [
  ["default compressor", { wsDeflate: { enabled: true, threshold: 16 } }],
  ["unshared compressor", { wsDeflate: { enabled: true, threshold: 16, sharedCompressor: false } }],
]) {
  test(
    `round7: permessage-deflate echoes a long-distance-match text message intact (${name})`,
    NATIVE_TEST_OPTS,
    async () => {
      const payload = longDistancePayload()
      assert.equal(await echoOnce(engine, payload, DEFLATE), payload)
    },
  )

  test(
    `round7: permessage-deflate echoes repeated and binary payloads intact (${name})`,
    NATIVE_TEST_OPTS,
    async () => {
      const repeated = longDistancePayload().repeat(30)
      assert.equal(await echoOnce(engine, repeated, DEFLATE), repeated)
      const binary = Buffer.from(longDistancePayload().repeat(5))
      const back = await echoOnce(engine, binary, DEFLATE)
      assert.ok(Buffer.isBuffer(back) && back.equals(binary))
    },
  )
}
