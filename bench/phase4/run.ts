import { execFileSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { standaloneVerdict } from "../phase3/decision.ts"
import { declarations, measure } from "../phase3/run.ts"
import { checkDeclarations } from "./contracts.ts"

const root = resolve(import.meta.dir, "../..")
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
if (git("status", "--porcelain")) throw Error("Commit the comparison inputs first")
const dir = realpathSync(mkdtempSync(join(tmpdir(), "nifra-standalone-")))
const run = (...args: string[]) =>
  execFileSync(process.execPath, args, { cwd: dir, stdio: "inherit" })
try {
  git("clone", "--quiet", "--single-branch", "--no-hardlinks", root, dir)
  const commit = execFileSync("git", ["rev-parse", "HEAD"], { cwd: dir, encoding: "utf8" }).trim()
  run("install", "--frozen-lockfile")
  for (const pkg of ["kit", "core", "core2"]) run("run", "--cwd", `packages/${pkg}`, "build")
  checkDeclarations(dir)
  declarations(dir, "B")
  run("test", "internal/invariants/test/core2-parity.test.ts")
  const failures: string[] = []
  const rounds = Array.from({ length: 6 }, (_, index) => {
    const read = (slot: string, target: "core" | "core2") =>
      measure(dir, target, failures, `round ${index + 1} ${slot}`)
    return {
      first: read("first", "core"),
      candidate: read("candidate", "core2"),
      last: read("last", "core"),
    }
  })
  const result = standaloneVerdict(rounds, failures)
  const report = {
    commit,
    bun: Bun.version,
    platform: process.platform,
    arch: process.arch,
    rounds,
    ...result,
  }
  writeFileSync(
    process.env.NIFRA_LAYOUT_REPORT ?? join(root, ".git", "phase4-results.json"),
    `${JSON.stringify(report, null, 2)}\n`,
  )
  console.log(JSON.stringify(result))
  if (!result.pass) process.exitCode = 1
} finally {
  rmSync(dir, { recursive: true, force: true })
}
