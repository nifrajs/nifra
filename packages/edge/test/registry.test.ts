import { expect, test } from "bun:test"
import { inProcessClient } from "@nifrajs/client"
import { server } from "../src/index.ts"

test("typed client calls the same edge route without a runtime registry", async () => {
  const app = server().get("/names/:id", ({ params }) => ({ id: params.id }))
  expect("~nifraEdgeRoutes" in app).toBe(false)
  const result = await inProcessClient(app).names({ id: "Ada Lovelace" }).get()
  expect(result.data).toEqual({ id: "Ada Lovelace" })
})

test("features receive the registered server and the parsed query excludes fragments", async () => {
  const app = server().use((host) => host.get("/search", (c) => c.query()))
  const response = await app.fetch(
    new Request("https://edge.test/search?tag=a+b&tag=c%2Fd#?tag=extra"),
  )
  expect(await response.json()).toEqual({ tag: ["a b", "c/d"] })
})
