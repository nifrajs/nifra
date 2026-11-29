import { spawnSync } from "node:child_process"
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs"
import { join, relative, sep } from "node:path"
import {
  buildImportGraph,
  discoverTests,
  generateMutants,
  loadBaseline,
  loadEquivalents,
  loadTargets,
  matchEntries,
  resolveRuntimeImports,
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

export function planMutationJobs(root: string, changed?: readonly string[], base?: string) {
  const targets = loadTargets(join(root, CONFIG))
  const baseline = loadBaseline(join(root, BASELINE))
  const equivalents = loadEquivalents(join(root, EQUIVALENTS))
  const failures: string[] = []
  const files = new Set(Object.values(targets).flatMap((target) => target.files))
  const sourceRoots: string[] = []
  for (const file of files) {
    const path = join(root, file)
    if (!existsSync(path)) {
      failures.push(`${file}: target file is missing`)
      continue
    }
    const mutants = generateMutants(file, readFileSync(path, "utf8"))
    sourceRoots.push(path)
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

  const sharedChange = changed === undefined || changed.some((file) => SHARED_INPUTS.has(file))
  const missing = sharedChange
    ? []
    : (changed ?? []).filter((file) => !existsSync(join(root, file)))
  const missingPaths = new Set(missing.map((file) => join(root, file)))
  const discovered = sharedChange ? [] : discoverTests(root, missing)
  const deleted = new Set(discovered.filter((file) => missingPaths.has(file)))
  const tests = new Set(discovered)
  // Without the old test source, a deleted suite could have guarded any target.
  const runAll = sharedChange || (base === undefined && deleted.size > 0)
  const graph = runAll
    ? new Map<string, string[]>()
    : buildImportGraph(root, [...sourceRoots, ...discovered.filter((file) => !deleted.has(file))])
  if (!runAll && base !== undefined) {
    for (const file of deleted) {
      const repoPath = relative(root, file).split(sep).join("/")
      graph.set(file, resolveRuntimeImports(root, file, git(root, ["show", `${base}:${repoPath}`])))
    }
  }
  const changedPaths = new Set(changed?.map((file) => join(root, file)))
  const jobs = Object.entries(targets).flatMap(([name, target]) => {
    for (const file of [...target.tests, ...target.exclude])
      if (!existsSync(join(root, file)))
        failures.push(`${name}: target test path ${file} is missing`)

    if (
      !runAll &&
      !reachesChangedPath(
        graph,
        target.files.map((file) => join(root, file)),
        changedPaths,
      )
    ) {
      const selected = targetTests(root, target, graph, tests)
      const affected = changed?.some((file) =>
        selected.some((test) => file === test || file.startsWith(`${test}/`)),
      )
      if (!affected) return []
    }
    return Array.from({ length: target.shards }, (_, shard) => ({
      target: name,
      shard,
      shards: target.shards,
      postgres: target.env.includes("NIFRA_TEST_POSTGRES_URL"),
    }))
  })
  return { jobs, failures }
}

function reachesChangedPath(
  graph: ReadonlyMap<string, readonly string[]>,
  roots: readonly string[],
  changed: ReadonlySet<string>,
): boolean {
  const queue = [...roots]
  const seen = new Set(queue)
  for (const file of queue) {
    if (changed.has(file)) return true
    for (const dependency of graph.get(file) ?? []) {
      if (seen.has(dependency)) continue
      seen.add(dependency)
      queue.push(dependency)
    }
  }
  return false
}

if (import.meta.main) {
  const root = realpathSync(join(import.meta.dir, ".."))
  const ref = process.argv[2]
  const base = ref === undefined ? undefined : git(root, ["merge-base", ref, "HEAD"]).trim()
  const changed = base === undefined ? undefined : changedFiles(root, base)
  const { jobs, failures } = planMutationJobs(root, changed, base)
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
  return git(root, ["diff", "--name-only", "--no-renames", "-z", base, "HEAD", "--"])
    .split("\0")
    .filter(Boolean)
}

function git(root: string, args: readonly string[]): string {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) throw new Error(`git ${args[0]} failed: ${result.stderr.trim()}`)
  return result.stdout
}
