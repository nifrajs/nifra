import { expect, test } from "bun:test"
import { server } from "../src/index.ts"

test("a callable route schema still uses the supplied handler", async () => {
  const schema = Object.assign(() => "schema", { maxBodyBytes: 128 })
  const app = server().get("/callable", schema, () => "handler")
  const response = await app.fetch(new Request("http://localhost/callable"))
  expect(await response.json()).toBe("handler")
})
