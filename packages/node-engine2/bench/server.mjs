import { server } from "@nifrajs/core/server"
import { t } from "@nifrajs/schema"

const mode = process.env.BENCH_ENGINE ?? "v2"
const mod =
  mode === "node"
    ? await import("@nifrajs/node")
    : mode === "v1"
      ? await import("@nifrajs/node-engine")
      : await import("../dist/index.js")

const app = server()
  .get("/json", () => ({ ok: true, id: 1 }))
  .get("/users/:id", (c) => ({ id: c.params.id, q: c.query.q ?? null }))
  .post("/echo", { body: t.object({ name: t.string(), count: t.number() }) }, (c) => ({
    ok: true,
    name: c.body.name,
    count: c.body.count,
  }))
  .get("/async", async () => {
    await Promise.resolve()
    return { ok: true, async: true }
  })

const running = await mod.serve(app, { port: 0, hostname: "127.0.0.1" })
console.log(`READY:${running.port}`)

process.on("SIGTERM", async () => {
  await running.stop({ force: true })
  process.exit(0)
})
