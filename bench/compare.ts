import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { benchmarkTarget } from "./target.ts"

const root = resolve(import.meta.dir, "..")
const candidate = benchmarkTarget(process.argv.slice(2))
if (candidate !== "core2" && candidate !== "edge2")
  throw new Error("Choose --target core2 or --target edge2")
const baseline = candidate === "core2" ? "core" : "edge"
for (const bench of ["bench/http/_fetch-micro.ts", "bench/size/run.ts"]) {
  for (const order of [
    [baseline, candidate],
    [candidate, baseline],
  ]) {
    for (const target of order) {
      console.log(`Running ${bench} for ${target}`)
      execFileSync(process.execPath, [bench, "--target", target, "--check"], {
        cwd: root,
        stdio: "inherit",
      })
    }
  }
}
