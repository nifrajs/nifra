import { describe, expect, test } from "bun:test"
import { CHECK_GROUPS, planCi } from "./ci-plan.ts"

const ALWAYS = ["static", "coverage", "tests", "docs", "packages"]

describe("planCi", () => {
  test("runs everything outside a pull request", () => {
    expect(planCi()).toEqual({ groups: [...CHECK_GROUPS], pipeline: true })
  })

  test("leaves path-gated work out of an unrelated pull request", () => {
    expect(planCi(["packages/core/src/server.ts", "packages/webmcp/src/index.ts"])).toEqual({
      groups: ALWAYS,
      pipeline: false,
    })
  })

  test("adds a gate when its files change", () => {
    expect(planCi(["packages/mcp-db/src/postgres.ts"]).groups).toContain("postgres")
    expect(planCi(["packages/cli/src/db-tool.ts"]).groups).toEqual(
      expect.arrayContaining(["postgres", "cli-isolation"]),
    )
    expect(planCi(["packages/cli/src/upgrade.ts"]).groups).not.toContain("postgres")
    for (const file of ["packages/web/src/router.ts", "packages/web-vue/src/index.ts", "bun.lock"])
      expect(planCi([file]).pipeline).toBe(true)
  })

  test("runs every path-gated job when the planner or its workflow changes", () => {
    for (const file of [".github/workflows/ci.yml", "scripts/ci-plan.ts"])
      expect(planCi([file])).toEqual({
        groups: CHECK_GROUPS.filter((group) => group !== "consumers"),
        pipeline: true,
      })
  })
})
