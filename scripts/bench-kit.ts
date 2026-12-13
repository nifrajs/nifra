import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

async function measure(directory: string) {
  const bun = typeof Bun !== "undefined"
  const source = pathToFileURL(resolve(directory, bun ? "src" : "dist")).href
  const extension = bun ? "ts" : "js"
  const now = bun ? () => Bun.nanoseconds() : () => performance.now() * 1e6
  const { Router }: typeof import("@nifrajs/kit/router") = await import(
    `${source}/router/router.${extension}`
  )
  const { queryObjectOf, toResponse, readBodyFramed }: typeof import("@nifrajs/kit/edge-kit") =
    await import(`${source}/edge-kit.${extension}`)
  const { readBodyFramedNow }: typeof import("../packages/kit/src/server/body-lane.ts") =
    await import(`${source}/server/body-lane.${extension}`)
  const { guardParsedValue }: typeof import("../packages/kit/src/server/proto-guard.ts") =
    await import(`${source}/server/proto-guard.${extension}`)
  const tree = { list: [{ id: 1 }, { ok: true }], meta: { nested: { n: 2 } } }
  const router = new Router<number>()
  router.add("GET", "/teams/:team/users/:id", 1)
  router.add("GET", "/health", 2)
  const body = {
    method: "POST",
    url: "https://app/",
    headers: new Headers({ "content-type": "application/json", "content-length": "2" }),
    body: null,
    jsonNow: () => ({ value: { n: 42 }, byteLength: 2 }),
    arrayBuffer: async () => new ArrayBuffer(0),
    json: async () => ({}),
  }
  const parse = (v: unknown) => v
  const fail = () => {
    throw Error("Unexpected rejection")
  }
  await readBodyFramed(body, 2, "reject", parse, fail, fail)
  let sink: unknown
  const cases = [
    ["router", () => router.find("GET", "/teams/one/users/42"), 100000],
    ["guard", () => guardParsedValue(tree, "reject"), 50000],
    ["query", () => queryObjectOf("?q=kit&page=3"), 50000],
    ["json", () => readBodyFramedNow(body, 2, "reject", parse, fail, fail), 50000],
    ["respond", () => toResponse({ ok: true }, {}), 5000],
  ] as const
  const result: Record<string, number> = {}
  for (const [key, run, n] of cases) {
    const times = []
    for (let i = 0; i < 14; i++) {
      const start = now()
      for (let k = 0; k < n; k++) sink = run()
      if (i >= 6) times.push((now() - start) / n)
    }
    result[key] = median(times)
  }
  if (!sink) throw Error("Empty result")
  console.log(JSON.stringify(result))
}
function median(samples: number[]): number {
  const sorted = samples.toSorted((a, b) => a - b)
  return (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2
}
if (process.argv[2]) await measure(process.argv[2])
else {
  const samples: { core: Record<string, number>[]; kit: Record<string, number>[] } = {
    core: [],
    kit: [],
  }
  for (let i = 0; i < 8; i++) {
    const order: Array<keyof typeof samples> = i % 2 === 0 ? ["core", "kit"] : ["kit", "core"]
    for (const name of order)
      samples[name].push(
        JSON.parse(
          execFileSync(process.execPath, [fileURLToPath(import.meta.url), `packages/${name}`], {
            encoding: "utf8",
            env: { ...process.env, NODE_ENV: "production" },
          }),
        ),
      )
  }
  for (const key of Object.keys(samples.core[0]!)) {
    const values = (name: keyof typeof samples) => median(samples[name].map((row) => row[key]!))
    const before = values("core")
    const after = values("kit")
    console.log(
      `${key} ns/op: core ${before.toFixed(1)}, kit ${after.toFixed(1)}, ${((after / before - 1) * 100).toFixed(1)}%`,
    )
  }
}
