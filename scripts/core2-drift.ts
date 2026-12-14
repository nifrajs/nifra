import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"

const root = resolve(import.meta.dir, "..")
const scope = ["packages/core", "packages/edge", "packages/middleware"]

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
}

function changes(patch: string) {
  const entries: { id: string; file: string }[] = []
  for (const part of patch.split(/^(?=diff --git )/m)) {
    if (!part) continue
    const [header, ...hunks] = part.split(/^(?=@@ )/m)
    const file = header?.split("\n", 1)[0]
    if (!file?.startsWith("diff --git ")) throw new Error("Malformed Git patch")
    // Include metadata and binary-only changes. Bind each approval to the exact file delta.
    for (const hunk of hunks.length ? hunks : [""]) {
      const id = createHash("sha256")
        .update(header ?? "")
        .update(hunk)
        .digest("hex")
      entries.push({ id, file })
    }
  }
  return entries
}

/** Check every upstream hunk against a recorded port reachable from this branch. */
export function checkDrift(cwd: string): void {
  const log = readFileSync(join(cwd, "docs/core2-port-log.md"), "utf8")
  const fork = log.match(/^Fork commit `([0-9a-f]{40})`$/m)?.[1]
  if (!fork) throw new Error("Missing fork SHA in port log")
  const upstream = git(cwd, "rev-parse", "--verify", "origin/main^{commit}").trim()
  for (const ref of [upstream, "HEAD"]) git(cwd, "merge-base", "--is-ancestor", fork, ref)
  const oracle = ["packages/core", "packages/edge"]
  const merged = git(cwd, "merge-base", "HEAD", upstream).trim()
  git(cwd, "diff", "--exit-code", merged, "--", ...oracle)
  if (git(cwd, "ls-files", "--others", "--exclude-standard", "--", ...oracle))
    throw new Error("Untracked files in the frozen oracle")
  const patch = git(
    cwd,
    "diff",
    "--binary",
    "--full-index",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    fork,
    upstream,
    "--",
    ...scope,
  )
  const ports = new Map<string, string>()
  for (const match of log.matchAll(/^ported ([0-9a-f]{64}) ([0-9a-f]{40}) (\S[^\n]*)$/gm)) {
    const [, id, commit] = match
    if (!id || !commit || ports.has(id)) throw new Error("Ambiguous port record")
    ports.set(id, commit)
  }
  const missing: string[] = []
  const entries = changes(patch)
  for (const { id, file } of entries) {
    const commit = ports.get(id)
    if (!commit) {
      missing.push(`${id} ${file}`)
      continue
    }
    git(cwd, "merge-base", "--is-ancestor", fork, commit)
    git(cwd, "merge-base", "--is-ancestor", commit, "HEAD")
    if (
      commit === fork ||
      !git(
        cwd,
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        commit,
        "--",
        "packages/core2",
        "packages/edge2",
        "packages/kit",
        "packages/middleware",
      ).trim()
    ) {
      throw new Error(`No port changes in ${commit} for ${id}`)
    }
  }
  if (missing.length) throw new Error(`Unported upstream changes:\n${missing.join("\n")}`)
  console.log(`Drift against ${upstream}: ${entries.length} hunks, zero unported`)
}

if (import.meta.main) {
  git(root, "fetch", "--no-tags", "origin", "refs/heads/main:refs/remotes/origin/main")
  checkDrift(root)
}
