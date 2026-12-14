import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { writeFileSync } from "node:fs"

const median = (values) => {
  const sorted = values.toSorted((a, b) => a - b)
  return (sorted[Math.floor(sorted.length / 2)] + sorted[Math.ceil(sorted.length / 2) - 1]) / 2
}
const quick = process.env.SMOKE === "1"
async function run(target) {
  const only = process.argv[3]
  const edge = target.startsWith("edge")
  const start = performance.now()
  const entry = edge ? "index" : "server"
  const { server } = await import(
    only === "dist"
      ? `../../packages/${target}/dist/${entry}.js`
      : `../../packages/${target}/src/${entry}.ts`
  )
  const rows = { import: { ns: (performance.now() - start) * 1e6 } }
  if (only === "dist" || only === "import") return rows.import
  const schema = {
    "~standard": {
      version: 1,
      vendor: "bench",
      validate(v) {
        return typeof v?.name === "string" ? { value: v } : { issues: [{ message: "name" }] }
      },
    },
  }
  const base = "http://localhost"
  const app = server()
    .get("/", () => ({ ok: true }))
    .get("/users/:id", (c) => c.params.id)
    .get("/async", async () => ({ ok: true }))
    .get("/empty", () => undefined)
    .get("/response", () => new Response("ok"))
    .post("/json", { body: schema }, (c) => c.body.name.length)
  const batch = async (name, host, path, status, init) => {
    if (only && only !== name) return
    const request = () => new Request(base + path, init)
    const req = request()
    const check = await host.fetch(req)
    assert.equal(check.status, status, name)
    const wire = [status, [...check.headers], await check.text()]
    const count = quick ? 10 : init ? 1200 : 4000
    const samples = []
    for (let r = 0; r < (quick ? 2 : 21); r++) {
      const before = Bun.nanoseconds()
      let total = 0
      for (let i = 0; i < count; i++) total += (await host.fetch(init ? request() : req)).status
      const elapsed = Bun.nanoseconds() - before
      assert.equal(total, count * status)
      if (r >= (quick ? 1 : 10)) samples.push(elapsed / count)
    }
    rows[name] = { ns: median(samples), wire }
  }
  for (const [name, path, status = 200] of [
    ["static", "/"],
    ["dynamic", "/users/42"],
    ["escaped", "/users/a%20b"],
    ["async", "/async"],
    ["empty", "/empty", 204],
    ["response", "/response"],
    ["missing", "/missing", 404],
    ["malformed", "/users/%ZZ", 400],
    ["wrongMethod", "/json", 405],
  ])
    await batch(name, app, path, status)
  for (const [name, body, status] of [
    ["small", '{"name":"Ada"}', 200],
    ["16KiB", JSON.stringify({ name: "a".repeat(16384) }), 200],
    ["invalid", "{}", 422],
    ["broken", "{", 400],
  ])
    await batch(name, app, "/json", status, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    })
  if (!only || only === "large" || only === "register1000") {
    const large = server()
    const t = Bun.nanoseconds()
    for (let i = 0; i < 1000; i++) large.get("/group" + i + "/:id", (c) => c.params.id)
    rows.register1000 = { ns: Bun.nanoseconds() - t }
    await batch("large", large, "/group999/42", 200)
  }
  if (!edge) {
    await batch(
      "query",
      server().get("/q", { query: schema }, (c) => c.query.name),
      "/q?name=alice",
      200,
    )
    await batch(
      "queryReject",
      server().get("/q", { query: schema }, (c) => c.query.name),
      "/q",
      422,
    )
    const handler = (c) => c.params.id
    for (const [name, host, status = 200] of [
      ["derive", server().derive((c) => ({ tag: c.req.headers.get("x-id") }))],
      ["before", server().beforeHandle(() => undefined)],
      ["after", server().afterHandle((v) => v)],
      ["asyncHook", server().beforeHandle(async () => undefined)],
      ["denied", server().beforeHandle(() => new Response(null, { status: 401 })), 401],
      [
        "stack",
        server()
          .derive(() => ({ tag: 1 }))
          .beforeHandle(() => undefined)
          .afterHandle((v) => v),
      ],
    ])
      await batch(name, host.get("/users/:id", handler), "/users/42", status)
  }
  return only ? rows[only] : rows
}
if (process.argv[2]) console.log(JSON.stringify(await run(process.argv[2])))
else {
  const result = {}
  for (const lane of ["core", "edge"]) {
    const single = (target, key) =>
      JSON.parse(
        execFileSync(process.execPath, [import.meta.path, target, key], { encoding: "utf8" }),
      )
    const keys = Object.keys(
      JSON.parse(
        execFileSync(process.execPath, [import.meta.path, lane], {
          env: { ...process.env, SMOKE: "1" },
          encoding: "utf8",
        }),
      ),
    ).concat("dist")
    const pairs = []
    for (let i = 0; i < (quick ? 1 : 10); i++) {
      const pair = [{}, {}]
      for (const key of keys) {
        for (const index of i % 2 ? [1, 0] : [0, 1]) {
          pair[index][key] = single(index ? lane + "2" : lane, key)
        }
      }
      for (const key of Object.keys(pair[0]))
        assert.deepEqual(pair[0][key].wire, pair[1][key].wire, key)
      pairs.push(pair)
      console.log(lane, i + 1)
    }
    result[lane] = pairs
    for (const key of Object.keys(pairs[0][0])) {
      const ratios = pairs.map(([a, b]) => b[key].ns / a[key].ns)
      console.log(lane, key, median(ratios), ratios.filter((n) => n > 1).length)
    }
  }
  writeFileSync(process.env.SCENARIOS, JSON.stringify(result))
}
