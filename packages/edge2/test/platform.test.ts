import { expect, test } from "bun:test"
import { server, toFetchHandler } from "../src/index.ts"

test("overlapping requests keep their own bindings, lifetime and trusted peer", async () => {
  const app = server<{ name: string }>().get("/bindings", async (c) => {
    await Promise.resolve()
    c.waitUntil(Promise.resolve(c.env?.name))
    return [c.env?.name, c.clientIp]
  })
  const request = () =>
    new Request("https://test/bindings", { headers: { "x-forwarded-for": "forged" } })
  const work: Promise<unknown>[] = []
  const [one, two, none] = await Promise.all([
    toFetchHandler(app).fetch(
      request(),
      { name: "a" },
      {
        waitUntil(task) {
          work.push(task)
        },
      },
    ),
    app.fetch(request(), {
      env: { name: "b" },
      clientIp: "peer",
      waitUntil(task) {
        work.push(task)
      },
    }),
    app.fetch(request()),
  ])
  expect(await one.json()).toEqual(["a", null])
  expect(await two.json()).toEqual(["b", "peer"])
  expect(await none.json()).toEqual([null, null])
  expect(await Promise.all(work)).toEqual(["a", "b"])
})
