// usage: <node|bun> server.mjs <target> <port>
// One route, POST /quote, with the same limits and reply on every target. `*-blood` targets price
// the order in `examples/blood-handlers` (WebAssembly); `*-blood-raw` also give it the request bytes,
// so Blood does the only parsing and validation; every other target prices it in TypeScript.
// Targets starting with `bun-` run under Bun. ROOT is the built nifra checkout.
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { price } from "./price.ts"

const ROOT = process.env.ROOT ?? process.cwd()
const [target, portArg] = process.argv.slice(2)
const port = Number(portArg)
const load = (path) => import(pathToFileURL(join(ROOT, path)).href)
const runtime = target.startsWith("bun-") ? "bun" : "node"
const name = target.replace(/^bun-/, "")

const cents = { minimum: 0, maximum: 100_000_000 }
const qty = { minimum: 1, maximum: 10_000 }

async function nifra(stack, handler) {
  const { server } = await load("packages/core/dist/index.js")
  const { t } = await load("packages/schema/dist/index.js")
  const body = t.object({
    lines: t.array(t.object({ cents: t.integer(cents), qty: t.integer(qty) }), { maxItems: 500 }),
  })
  let blood
  if (handler.startsWith("blood")) {
    const { loadBloodHandlers } = await load("packages/web-blood/dist/handlers.js")
    const wasm = await readFile(
      join(ROOT, "examples/blood-handlers/target/wasm32/release/nifra_blood_pricing.wasm"),
    )
    blood = await loadBloodHandlers(wasm)
  }
  let app
  if (handler === "blood-raw") {
    const quote = blood.bytes("quote")
    const decoder = new TextDecoder()
    const init = { headers: { "content-type": "application/json" } }
    app = server().post("/quote", { wire: "raw" }, async (c) =>
      c.text(decoder.decode(quote(await c.boundedBody())), init),
    )
  } else {
    const run = handler === "blood" ? blood.json("quote") : price
    app = server().post("/quote", { body }, (c) => run(c.body))
  }
  if (stack === "bun") return app.listen(port)
  const adapter = { engine: "node-engine", uws: "node-uws", node: "node" }[stack]
  if (adapter === undefined) throw new Error(`unknown target ${target}`)
  const { serve } = await load(`packages/${adapter}/dist/index.js`)
  await serve(app, { port })
}

async function fastify() {
  const { default: Fastify } = await import("fastify")
  const app = Fastify()
  const line = {
    type: "object",
    required: ["cents", "qty"],
    additionalProperties: false,
    properties: { cents: { type: "integer", ...cents }, qty: { type: "integer", ...qty } },
  }
  const body = {
    type: "object",
    required: ["lines"],
    additionalProperties: false,
    properties: { lines: { type: "array", items: line, maxItems: 500 } },
  }
  app.post("/quote", { schema: { body } }, (request) => price(request.body))
  await app.listen({ port, host: "127.0.0.1" })
}

async function hono() {
  const { Hono } = await import("hono")
  const { Type } = await import("@sinclair/typebox")
  const { TypeCompiler } = await import("@sinclair/typebox/compiler")
  const line = Type.Object({ cents: Type.Integer(cents), qty: Type.Integer(qty) })
  const check = TypeCompiler.Compile(Type.Object({ lines: Type.Array(line, { maxItems: 500 }) }))
  const app = new Hono().post("/quote", async (c) => {
    const body = await c.req.json()
    return check.Check(body) ? c.json(price(body)) : c.json({ ok: false }, 422)
  })
  if (runtime === "bun") return Bun.serve({ port, fetch: app.fetch })
  const { serve } = await import("@hono/node-server")
  serve({ fetch: app.fetch, port })
}

// Built ahead of time by `bun bench/elysia/build.ts quote <runtime>`; the bundle reads argv[2] as port.
async function elysia() {
  const { bundleDir } = await import("../elysia/paths.mjs")
  process.argv[2] = portArg
  await import(pathToFileURL(join(bundleDir("quote", runtime), "main.js")).href)
}

const [stack, ...rest] = name.split("-")
if (name === "fastify") await fastify()
else if (name === "hono") await hono()
else if (name === "elysia") await elysia()
else if (runtime === "bun") await nifra("bun", name)
else await nifra(stack, rest.join("-"))
console.error("ready", target, port)
