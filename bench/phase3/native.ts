import { strict as assert } from "node:assert"
import { benchmarkRoutes } from "../http/_nifra-routes.ts"
import { benchmarkTarget } from "../target.ts"

const target = benchmarkTarget(process.argv.slice(2))
if (target !== "core" && target !== "core2") throw Error("Expected a Server target")
const { server }: typeof import("../../packages/core/dist/server.js") = await import(
  `../../packages/${target}/dist/server.js`
)
const app = benchmarkRoutes(server)
const fallback = () => {
  throw Error("Native row fell back to fetch")
}
const build = Reflect.get(app, "buildBunNativeRoutes")
if (typeof build !== "function") throw Error("Missing Bun table")
const routes = build.call(app, fallback, {}, () => ({}))
const get = routes["/users/:id"]?.GET
const post = routes["/users"]?.POST
const makeUser = () =>
  new Request("http://localhost/users", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: '{"name":"Ada","age":36}',
  })
const request = Object.assign(new Request("http://localhost/users/42"), { params: { id: "42" } })
const read = () => get(request, {})
const create = () => post(makeUser(), {})
const expected = { id: "1", name: "Ada" }
assert.deepEqual(await (await read()).json(), { id: "42" })
assert.deepEqual(await (await create()).json(), expected)
assert.deepEqual(await (await app.fetch(makeUser())).json(), expected)
const listener = app.listen(0, { hostname: "127.0.0.1" })
try {
  const base = `http://127.0.0.1:${listener.port}`
  assert.deepEqual(await (await fetch(`${base}/users/42`)).json(), { id: "42" })
  assert.deepEqual(
    await (
      await fetch(`${base}/users`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"name":"Ada","age":36}',
      })
    ).json(),
    expected,
  )
} finally {
  await listener.stop(true)
}

async function median(run: () => Response | Promise<Response>, n: number) {
  const samples = []
  for (let round = 0; round < 9; round++) {
    const start = Bun.nanoseconds()
    for (let i = 0; i < n; i++) await run()
    if (round >= 2) samples.push((Bun.nanoseconds() - start) / n)
  }
  return samples.sort((a, b) => a - b)[3]
}
const many = server()
for (let i = 0; i < 3; i++)
  many
    .derive(() => ({ tag: i }))
    .beforeHandle(() => undefined)
    .afterHandle((v) => v)
many.get("/users/:id", (c) => ({ id: c.params.id }))
assert.deepEqual(await (await many.fetch(request)).json(), { id: "42" })
console.log(
  JSON.stringify({
    nativeGet: await median(read, 100000),
    nativeJson: await median(create, 12000),
    fetchJson: await median(() => app.fetch(makeUser()), 12000),
    manyHooks: await median(() => many.fetch(request), 50000),
  }),
)
