import { expect, test } from "bun:test"
import { inProcessClient } from "@nifrajs/client"
import { server } from "../src/index.ts"

test("typed client calls the same edge route without a runtime registry", async () => {
  const app = server().get("/names/:id", ({ params }) => ({ id: params.id }))
  expect("~nifraEdgeRoutes" in app).toBe(false)
  const result = await inProcessClient(app).names({ id: "Ada Lovelace" }).get()
  expect(result.data).toEqual({ id: "Ada Lovelace" })
})
