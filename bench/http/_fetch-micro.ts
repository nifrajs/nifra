/** Scratch: per-request produce-side cost of app.fetch (no network). Median-of-7 sub-runs. */

import { benchmarkTarget } from "../target.ts"
import { benchmarkRoutes } from "./_nifra-routes.ts"

const target = benchmarkTarget(process.argv.slice(2))
async function setup() {
  if (target === "edge" || target === "edge2") {
    const { server }: typeof import("../../packages/edge/dist/index.js") = await import(
      `../../packages/${target}/dist/index.js`
    )
    const app = server()
      .get("/", () => ({ hello: "world" }))
      .get("/users/:id", (c) => ({ id: c.params.id }))
    return { app }
  }
  const { server }: typeof import("../../packages/core/dist/server.js") = await import(
    `../../packages/${target}/dist/server.js`
  )
  return { app: benchmarkRoutes(server), server }
}
const { app, server } = await setup()
const N = 400_000
const WARMUP = 50_000
const SUBRUNS = 7
// This is deliberately a generous budget for a same-process smoke gate, not a publication number.
// It catches an accidental request-plan/dispatcher layer (or an allocation regression) without
// turning normal machine-to-machine jitter into a failed release.
const MAX_NS_PER_OP = 10_000
const CHECK = process.argv.includes("--check")
const MAX_FAST_PATH_RATIO = 1.5

const cases: Array<{ name: string; make: () => Request }> = [
  { name: "GET /          ", make: () => new Request("http://x/") },
  { name: "GET /users/:id ", make: () => new Request("http://x/users/123") },
]

async function medianNsPerOp(
  app: { fetch(request: Request): Response | Promise<Response> },
  make: () => Request,
): Promise<{ readonly median: number; readonly min: number }> {
  for (let i = 0; i < WARMUP; i++) await app.fetch(make())
  const samples: number[] = []
  for (let run = 0; run < SUBRUNS; run++) {
    const t0 = Bun.nanoseconds()
    for (let i = 0; i < N; i++) await app.fetch(make())
    samples.push((Bun.nanoseconds() - t0) / N)
  }
  samples.sort((a, b) => a - b)
  return {
    median: samples[Math.floor(SUBRUNS / 2)] ?? 0,
    min: samples[0] ?? 0,
  }
}

const metrics: Record<string, number> = {}
for (const { name, make } of cases) {
  const { median, min } = await medianNsPerOp(app, make)
  metrics[name.trim()] = median
  console.log(`${name} median ${median.toFixed(0)} / min ${min.toFixed(0)} ns/op`)
  if (CHECK && median > MAX_NS_PER_OP) {
    throw new Error(
      `${target} hot-path performance gate failed: ${name.trim()} median ${median.toFixed(0)} ns/op > ${MAX_NS_PER_OP} ns/op`,
    )
  }
}

// The compact server has no lifecycle hooks for the fast/general comparison.
if (server) {
  const fast = server().get("/parity", () => ({ ok: true }))
  const general = server()
    .beforeHandle(() => undefined)
    .get("/parity", () => ({ ok: true }))
  const parityRequest = () => new Request("http://x/parity")
  const fastMedian = (await medianNsPerOp(fast, parityRequest)).median
  const generalMedian = (await medianNsPerOp(general, parityRequest)).median
  console.log(
    `GET /parity fast ${fastMedian.toFixed(0)} / general ${generalMedian.toFixed(0)} ns/op`,
  )
  Object.assign(metrics, { fastMedian, generalMedian, fastRatio: fastMedian / generalMedian })
  if (CHECK && fastMedian > generalMedian * MAX_FAST_PATH_RATIO) {
    throw new Error(
      `fast-path performance gate failed: fused ${fastMedian.toFixed(0)} ns/op > ${MAX_FAST_PATH_RATIO}× general ${generalMedian.toFixed(0)} ns/op`,
    )
  }
}
if (CHECK) console.log(`${target} hot-path performance gate passed (budget ${MAX_NS_PER_OP} ns/op)`)

if (process.argv.includes("--metrics")) console.log(JSON.stringify(metrics))
