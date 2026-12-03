/**
 * Memory under sustained load - the leak check. A real server process is hammered with the mixed
 * workload while it samples its own RSS; flat-after-warmup is the pass, monotonic growth is the
 * red flag.
 *
 *   bun run bench:soak           (env: SOAK_S=60 CONCURRENCY=16)
 */
import { spawnServer } from "./_spawn.ts"
import { measureRequest } from "./_workload.ts"

if (Bun.env.OPS_RUNTIME === "workers") {
  throw new Error("Run bench:p99 for Workers. Wrangler is not the process serving its requests.")
}

const SOAK_S = Number(Bun.env.SOAK_S ?? 60)
const CONCURRENCY = Number(Bun.env.CONCURRENCY ?? 16)

const { port, kill, lines } = await spawnServer({ RSS_EVERY_MS: "2000" })
const base = `http://127.0.0.1:${port}`

let requests = 0
let errors = 0
const deadline = Bun.nanoseconds() + SOAK_S * 1e9
async function worker(seed: number): Promise<void> {
  let i = seed
  while (Bun.nanoseconds() < deadline) {
    try {
      if (await measureRequest(base, i++)) requests++
      else errors++
    } catch {
      errors++
    }
  }
}
console.log(`soaking ${SOAK_S}s at concurrency ${CONCURRENCY}…`)
await Promise.all(Array.from({ length: CONCURRENCY }, (_, i) => worker(i)))
// Let one final RSS sample land before reading them.
await Bun.sleep(2200)
kill()

const samples = lines
  .filter((l) => l.startsWith("rss "))
  .map((l) => Number(l.slice(4)) / (1024 * 1024))
if (samples.length < 3) {
  console.error("not enough RSS samples - soak too short?")
  process.exit(1)
}
const mb = (n: number): string => `${n.toFixed(1)} MB`
const first = samples[0] as number
const last = samples[samples.length - 1] as number
// Steady-state growth: compare the post-warmup sample (1/3 in) to the end - startup allocation
// (JIT, route compile, first-GC high-water) isn't leak signal.
const steady = samples[Math.floor(samples.length / 3)] as number
const drift = last - steady
console.log(
  `\nMemory soak - ${Bun.env.OPS_RUNTIME ?? "bun"}, ${requests.toLocaleString()} good responses (${errors} errors) over ${SOAK_S}s`,
)
console.log(`  rss first sample   ${mb(first)}`)
console.log(`  rss post-warmup    ${mb(steady)}`)
console.log(`  rss last sample    ${mb(last)}`)
console.log(`  rss max            ${mb(Math.max(...samples))}`)
console.log(`  steady-state drift ${mb(drift)} over the final two-thirds`)
console.log(
  samples.length >= 5 ? `  samples: ${samples.map((s) => s.toFixed(0)).join(" → ")} MB` : "",
)

if (Bun.env.NIFRA_PERF_GATE === "1") {
  if (errors > 0) throw new Error(`performance standard failed: ${errors} request errors`)
  const limit = steady * 0.05
  if (drift > limit) {
    throw new Error(
      `performance standard failed:\n  RSS drift ${mb(drift)} > 5% of post-warmup ${mb(steady)}`,
    )
  }
  console.log("  standard  PASS (NIFRA_PERF_GATE=1)")
}
