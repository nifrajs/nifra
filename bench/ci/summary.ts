/**
 * Combine every CI benchmark job's report into one summary: the headline table, then each job's
 * section, then the jobs that left no report.
 *
 *   bun run bench/ci/summary.ts bench-ci >> "$GITHUB_STEP_SUMMARY"
 *   bun run bench/ci/summary.ts bench-ci --suites http,realworld   # the suites the workflow ran
 *   bun run bench/ci/summary.ts bench-ci --runtimes bun            # and the runtimes
 */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { renderFootnote, renderHeadline, renderSection } from "./render.ts"
import {
  type CiReport,
  parseCiReport,
  RUNTIMES,
  SUITE_RUNTIMES,
  SUITES,
  type Suite,
} from "./report.ts"

const [dir, ...flags] = process.argv.slice(2)
const USAGE =
  "usage: bun run bench/ci/summary.ts <reports-dir> [--suites http,realworld,ssr] [--runtimes node,bun,deno]"
if (dir === undefined) throw new Error(USAGE)

const lists = new Map<string, string>()
for (let i = 0; i < flags.length; i += 2) {
  const [flag, list] = flags.slice(i, i + 2)
  if ((flag !== "--suites" && flag !== "--runtimes") || list === undefined) throw new Error(USAGE)
  lists.set(flag, list)
}

/** What the workflow ran, so a suite or runtime it skipped is not reported as failed. */
function picked<T extends string>(flag: string, all: readonly T[]): readonly T[] {
  return (
    lists
      .get(flag)
      ?.split(",")
      .map((name) => {
        const known = all.find((entry) => entry === name)
        if (known === undefined) throw new Error(`${flag} takes ${all.join(", ")}`)
        return known
      }) ?? all
  )
}
const expected: readonly Suite[] = picked("--suites", SUITES)
const ran = picked("--runtimes", RUNTIMES)

const reports: CiReport[] = readdirSync(dir)
  .filter((file) => file.endsWith(".json"))
  .map((file) => {
    const json: unknown = JSON.parse(readFileSync(join(dir, file), "utf8"))
    return parseCiReport(json)
  })
if (reports.length === 0) throw new Error(`no benchmark reports in ${dir}`)

const position = (r: CiReport): number =>
  SUITES.indexOf(r.suite) * RUNTIMES.length + RUNTIMES.indexOf(r.runtime)
reports.sort((a, b) => position(a) - position(b))

const missing = expected.flatMap((suite) =>
  SUITE_RUNTIMES[suite]
    .filter((runtime) => ran.includes(runtime))
    .filter((runtime) => !reports.some((r) => r.suite === suite && r.runtime === runtime))
    .map((runtime) => `${suite}-${runtime}`),
)
const widths = new Set(reports.map((r) => r.settings.maxCiWidthPts))

const parts = ["## Benchmarks (report-only)", "", renderHeadline(reports), ""]
for (const width of widths) parts.push(renderFootnote(width), "")
if (missing.length > 0)
  parts.push(`No report from: ${missing.join(", ")} (the job failed or was cancelled).`, "")
for (const report of reports) parts.push(renderSection(report))
console.log(parts.join("\n"))
