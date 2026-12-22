/** Which `ci.yml` check groups and path-gated jobs a run needs. A pull request runs only what its files can break. */
import { spawnSync } from "node:child_process"
import { appendFileSync } from "node:fs"

export const CHECK_GROUPS = [
  "static",
  "coverage",
  "tests",
  "postgres",
  "cli-isolation",
  "docs",
  "packages",
  "consumers",
] as const

/** A change here can alter any gate, so it runs every path-gated one. */
const PLANNER = /^(\.github\/workflows\/ci\.yml|scripts\/ci-plan\.ts)$/

const ONLY_WHEN_CHANGED: Readonly<Record<string, RegExp>> = {
  postgres: /^packages\/(mcp-db\/|cli\/(src|test)\/db-)/,
  "cli-isolation": /^packages\/cli\//,
}

/** Left to main pushes and release verification. */
const NOT_ON_PULL_REQUESTS: ReadonlySet<string> = new Set(["consumers"])

const PIPELINE =
  /^(packages\/web(-[^/]+)?\/|scripts\/check-(pipeline-parity|leak-matrix)\.ts$|bun\.lock$)/

/** `changed` is a pull request's files; every other event passes none and runs everything. */
export function planCi(changed?: readonly string[]): { groups: string[]; pipeline: boolean } {
  if (changed === undefined) return { groups: [...CHECK_GROUPS], pipeline: true }
  const planner = changed.some((file) => PLANNER.test(file))
  const touches = (paths: RegExp) => planner || changed.some((file) => paths.test(file))
  return {
    groups: CHECK_GROUPS.filter((group) => {
      const paths = ONLY_WHEN_CHANGED[group]
      return !NOT_ON_PULL_REQUESTS.has(group) && (paths === undefined || touches(paths))
    }),
    pipeline: touches(PIPELINE),
  }
}

/** A pull request is checked out as its merge commit, whose first parent is the base branch. */
function pullRequestFiles(): string[] {
  const diff = spawnSync("git", ["diff", "--name-only", "--no-renames", "-z", "HEAD^1", "HEAD"], {
    encoding: "utf8",
  })
  if (diff.status !== 0) throw new Error(`git diff failed: ${diff.stderr}`)
  return diff.stdout.split("\0").filter(Boolean)
}

if (import.meta.main) {
  const plan = planCi(
    process.env.GITHUB_EVENT_NAME === "pull_request" ? pullRequestFiles() : undefined,
  )
  const lines = `groups=${JSON.stringify(plan.groups)}\npipeline=${plan.pipeline}\n`
  const output = process.env.GITHUB_OUTPUT
  if (output === undefined) process.stdout.write(lines)
  else appendFileSync(output, lines)
}
