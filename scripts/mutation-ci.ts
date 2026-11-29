import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs"
import { join } from "node:path"
import {
  buildImportGraph,
  discoverTests,
  generateMutants,
  loadBaseline,
  loadEquivalents,
  loadTargets,
  matchEntries,
  targetTests,
} from "./mutate.ts"

const CONFIG = "mutation-targets.json"
const BASELINE = "mutation-baseline.json"
const EQUIVALENTS = "mutation-equivalents.json"
const SHARED_INPUTS = new Set([
  CONFIG,
  BASELINE,
  EQUIVALENTS,
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "scripts/test-preload.ts",
  "scripts/mutate.ts",
  "scripts/mutation-ci.ts",
  ".github/workflows/mutation-nightly.yml",
])

export function planMutationJobs(root: string, changed?: readonly string[]) {
  const targets = loadTargets(join(root, CONFIG))
  const baseline = loadBaseline(join(root, BASELINE))
  const equivalents = loadEquivalents(join(root, EQUIVALENTS))
  const failures: string[] = []
  const files = new Set(Object.values(targets).flatMap((target) => target.files))
  for (const file of files) {
    const path = join(root, file)
    if (!existsSync(path)) {
      failures.push(`${file}: target file is missing`)
      continue
    }
    const mutants = generateMutants(file, readFileSync(path, "utf8"))
    for (const [kind, entries] of [
      ["baseline", baseline[file] ?? []],
      ["equivalent", equivalents[file] ?? []],
    ] as const) {
      for (const item of matchEntries(mutants, entries).unused)
        failures.push(
          `${file}: ${kind} ${item.op} \`${item.from}\` in ${item.fn} matches no mutant`,
        )
    }
  }

  const runAll = changed === undefined || changed.some((file) => SHARED_INPUTS.has(file))
  const tests = runAll ? new Set<string>() : new Set(discoverTests(root))
  const graph = buildImportGraph(root, [...tests])
  const jobs = Object.entries(targets).flatMap(([name, target]) => {
    for (const file of [...target.tests, ...target.exclude])
      if (!existsSync(join(root, file)))
        failures.push(`${name}: target test path ${file} is missing`)

    const selected = runAll ? [] : targetTests(root, target, graph, tests)
    const affected = changed?.some(
      (file) =>
        target.files.includes(file) ||
        selected.some((test) => file === test || file.startsWith(`${test}/`)),
    )
    if (!runAll && !affected) return []
    return Array.from({ length: target.shards }, (_, shard) => ({
      target: name,
      shard,
      shards: target.shards,
      postgres: target.env.includes("NIFRA_TEST_POSTGRES_URL"),
    }))
  })
  return { jobs, failures }
}

if (import.meta.main) {
  const root = realpathSync(join(import.meta.dir, ".."))
  const base = process.argv[2]
  const changed = base === undefined ? undefined : changedFiles(root, base)
  const { jobs, failures } = planMutationJobs(root, changed)
  for (const failure of failures) console.error(failure)
  if (failures.length > 0 && process.env.MUTATION_GATE !== "false") {
    process.exitCode = 1
  } else {
    const matrix = JSON.stringify({ include: jobs })
    const output = process.env.GITHUB_OUTPUT
    if (output === undefined) console.log(matrix)
    else appendFileSync(output, `matrix=${matrix}\nhas_jobs=${jobs.length > 0}\n`)
  }
}

function changedFiles(root: string, base: string): string[] {
  const result = spawnSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", `${base}...HEAD`, "--"],
    {
      cwd: root,
      encoding: "utf8",
    },
  )
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`git diff failed: ${result.stderr.trim()}`)
  return result.stdout.split("\0").filter(Boolean)
}
