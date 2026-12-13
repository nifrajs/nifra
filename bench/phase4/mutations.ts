import { execFileSync } from "node:child_process"
import { cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import {
  type BaselineEntry,
  generateMutants,
  loadBaseline,
  loadEquivalents,
  loadTargets,
  type Mutant,
  matchEntries,
} from "../../scripts/mutate.ts"

import { prepare } from "../phase3/prepare.ts"

const root = resolve(import.meta.dir, "../..")

// Spreading undefined omits the same fields. Leave the operator, expression and occurrence intact.
const omittedFields = new Map([
  ["executeCapability", "...(trace === undefined ? {} : { trace }),"],
  ["transition", "...(errorCode === undefined ? {} : { errorCode }),"],
  ["createSagaEngine", "...(observer === undefined ? {} : { observers: [observer] }),"],
  ["reconcileSagasPage", "...(options.cursor === undefined ? {} : { cursor: options.cursor }),"],
])

/** Move a known result only when the original mutation key identifies one split file. */
export function relocate<T extends BaselineEntry>(
  entries: readonly T[],
  parts: ReadonlyMap<string, readonly Mutant[]>,
) {
  const moved: Record<string, T[]> = {}
  for (const original of entries) {
    const entry =
      omittedFields.get(original.fn) === original.code
        ? { ...original, code: original.code.replace("? {} :", "? undefined :") }
        : original
    const matches = [...parts].filter(
      ([, mutants]) => matchEntries(mutants, [entry]).matched.size === 1,
    )
    const dest = matches[0]?.[0]
    if (!dest || matches.length !== 1)
      throw Error(
        `Expected one destination for ${entry.fn}: ${entry.code}, found ${matches.length}`,
      )
    moved[dest] ??= []
    moved[dest].push(entry)
  }
  return moved
}

function run(name: string) {
  const target = loadTargets(join(root, "mutation-targets.json"))[name]
  if (
    !target ||
    ![
      "core-ledger",
      "core-idempotency",
      "core-body-boundary",
      "core-capabilities",
      "core-durable-execution",
    ].includes(name)
  )
    throw Error("Expected a ported mutation target")
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim()
  if (git(root, "status", "--porcelain")) throw Error("Commit the port before mutation testing")
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "nifra-core2-mutation-")))
  const bun = (...args: string[]) =>
    execFileSync(process.execPath, args, { cwd: dir, stdio: "inherit" })
  try {
    git(root, "clone", "--quiet", "--no-hardlinks", "--single-branch", root, dir)
    bun("install", "--frozen-lockfile")
    if (name === "core-body-boundary") prepare(dir, "B")
    for (const tree of ["src", "test"]) {
      const from = join(dir, "packages/core2", tree)
      const into = join(dir, "packages/core", tree)
      cpSync(from, into, { recursive: true })
    }
    git(dir, "diff", "--exit-code", "HEAD", "--", "packages/core/test")
    const baseline = { ...loadBaseline(join(dir, "mutation-baseline.json")) }
    const equivalents = { ...loadEquivalents(join(dir, "mutation-equivalents.json")) }
    const files = [...target.files]
    for (const file of target.files) {
      const prefix = file.replace(/\.ts$/, "")
      const parts = new Map<string, Mutant[]>()
      for (const path of new Bun.Glob(`${prefix}/**/*.ts`).scanSync({ cwd: dir })) {
        const child = path.replaceAll("\\", "/")
        parts.set(child, generateMutants(child, readFileSync(join(dir, child), "utf8")))
      }
      if (file === "packages/core/src/server/body-lane.ts") {
        for (const source of [file, "packages/kit/src/server/form-origin.ts"]) {
          parts.set(source, generateMutants(source, readFileSync(join(dir, source), "utf8")))
        }
      }
      if (!parts.size) continue
      if (!parts.has(file))
        parts.set(file, generateMutants(file, readFileSync(join(dir, file), "utf8")))
      files.push(...[...parts.keys()].filter((path) => path !== file).sort())
      const moved = relocate(baseline[file] ?? [], parts)
      const matching = relocate(equivalents[file] ?? [], parts)
      delete baseline[file]
      delete equivalents[file]
      Object.assign(baseline, moved)
      Object.assign(equivalents, matching)
    }
    const save = (key: string, data: unknown) => {
      const path = join(dir, ".git", `${key}.json`)
      writeFileSync(path, JSON.stringify(data))
      return path
    }
    const shard = process.argv[3]
    if (shard && !/^\d+\/\d+$/.test(shard)) throw Error("Expected a shard i/n")
    bun(
      "scripts/mutate.ts",
      ...(shard ? ["--shard", shard] : []),
      "--target",
      name,
      "--gate",
      "--bail",
      "--targets",
      save("targets", { [name]: { ...target, files } }),
      "--baseline",
      save("baseline", baseline),
      "--equivalents",
      save("equivalents", equivalents),
      "--out",
      join(root, ".git", "phase4", shard ? `${name}-${shard.replace("/", "-")}` : name),
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
if (import.meta.main) run(process.argv[2] ?? "")
