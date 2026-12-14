import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { checkDrift } from "./core2-drift.ts"

test("each upstream hunk needs a separate record and a reachable port", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-drift-"))
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
      { cwd: dir, encoding: "utf8" },
    ).trim()
  const commit = (file: string, value: string) => {
    writeFileSync(join(dir, file), value)
    git("add", "--", file)
    git("commit", "-qm", "fixture")
    return git("rev-parse", "HEAD")
  }
  try {
    git("init", "-q", "-b", "main")
    for (const path of ["packages/core", "packages/core2", "docs"])
      mkdirSync(join(dir, path), { recursive: true })
    const middle = "middle\n".repeat(12)
    const fork = commit("packages/core/file", `first\n${middle}last\n`)
    const header = `Fork commit \`${fork}\`\n`
    const log = join(dir, "docs/core2-port-log.md")
    writeFileSync(log, header)
    git("update-ref", "refs/remotes/origin/main", fork)
    expect(() => checkDrift(dir)).not.toThrow()
    const extra = join(dir, "packages/core/untracked.ts")
    writeFileSync(extra, "export {}")
    expect(() => checkDrift(dir)).toThrow("Untracked files")
    unlinkSync(extra)
    const upstream = commit("packages/core/file", `new first\n${middle}new last\n`)
    git("update-ref", "refs/remotes/origin/main", upstream)
    git("switch", "--quiet", "-c", "candidate", fork)
    let failure = ""
    try {
      checkDrift(dir)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      failure = error.message
    }
    const ids = [...failure.matchAll(/^([a-f0-9]{64}) diff/gm)].map((match) => match[1])
    expect(ids).toHaveLength(2)
    const port = commit("packages/core2/file", "ported\n")
    const records = ids.map((id) => `ported ${id} ${port} candidate fix\n`)
    writeFileSync(log, header + records[0])
    expect(() => checkDrift(dir)).toThrow(ids[1])
    writeFileSync(log, header + records.join(""))
    expect(() => checkDrift(dir)).not.toThrow()
    git("merge", "--no-edit", upstream)
    expect(() => checkDrift(dir)).not.toThrow()
    writeFileSync(join(dir, "packages/core/file"), "local edit")
    expect(() => checkDrift(dir)).toThrow()
    git("restore", "packages/core/file")
    writeFileSync(log, header + records.join("").replaceAll(port, fork))
    expect(() => checkDrift(dir)).toThrow("No port changes")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
