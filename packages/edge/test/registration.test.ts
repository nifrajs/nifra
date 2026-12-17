import { expect, test } from "bun:test"
import { server } from "../src/index.ts"

test("an incomplete schema route fails at registration and leaves the path available", async () => {
  const app = server()
  for (const method of ["post", "put", "patch", "delete"] as const) {
    expect(() => Reflect.apply(app[method], app, ["/incomplete", { body: {} }])).toThrow(
      "route handler is required",
    )
    Reflect.apply(app[method], app, ["/incomplete", () => "ok"])
    const response = await app.fetch(
      new Request("https://example.test/incomplete", { method: method.toUpperCase() }),
    )
    expect(await response.json()).toBe("ok")
  }
})
