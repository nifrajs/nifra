import { describe, expect, test } from "bun:test"
import { canonicalizeReviewReport, digestReviewReport } from "../src/canonical.ts"
import type { ReviewReport } from "../src/types.ts"

const HASH_A = "a".repeat(64)
const HASH_B = "b".repeat(64)

function report(duration: "fast" | "slow"): ReviewReport {
  return {
    version: 1,
    strict: false,
    scope: {
      kind: "project",
      state: "valid",
      changedPaths: ["src/index.ts", "src/app.ts"],
      pathDigest: HASH_A,
      outOfScopeCount: 0,
    },
    checks: [
      {
        id: "typecheck",
        required: true,
        status: "pass",
        duration,
        counts: { findings: 0, errors: 0, warnings: 0, info: 0, outOfScope: 0 },
        findingIds: [],
        evidence: [{ source: "check", token: "typescript", digest: HASH_B }],
      },
    ],
    findings: [],
    blocking: 0,
    ok: true,
    status: "pass",
    digest: HASH_A,
  }
}

describe("review report canonicalization", () => {
  test("excludes display duration and produces the same digest for the same structure", async () => {
    const fast = report("fast")
    const slow = report("slow")
    expect(canonicalizeReviewReport(fast)).toBe(canonicalizeReviewReport(slow))
    expect(canonicalizeReviewReport(fast)).not.toContain("duration")
    await expect(digestReviewReport(fast)).resolves.toBe(await digestReviewReport(slow))
  })

  test("sorts paths and rejects non-finite or negative-zero canonical values", () => {
    const value = canonicalizeReviewReport(report("fast"))
    expect(value.indexOf("src/app.ts")).toBeLessThan(value.indexOf("src/index.ts"))
    expect(() => canonicalizeReviewReport({ ...report("fast"), blocking: -0 })).toThrow(TypeError)
    expect(() =>
      // @ts-expect-error testing non-number value rejection
      canonicalizeReviewReport({ ...report("fast"), blocking: new Date() }),
    ).toThrow(TypeError)
  })

  test("sorts findings, evidence with optional paths, and fixes with changedPaths", () => {
    const rich: ReviewReport = {
      ...report("fast"),
      checks: [
        {
          id: "security",
          required: false,
          status: "error",
          duration: "fast",
          counts: { findings: 2, errors: 0, warnings: 2, info: 0, outOfScope: 0 },
          findingIds: ["f-b", "f-a"],
          evidence: [
            { source: "check", token: "lint", digest: HASH_B, path: "src/b.ts" },
            { source: "check", token: "lint", digest: HASH_B, path: "src/a.ts" },
          ],
          reasonCode: "config-invalid",
        },
        ...report("fast").checks,
      ],
      findings: [
        {
          id: "f-b",
          check: "security",
          code: "W002",
          severity: "warning",
          category: "security",
          location: { path: "src/b.ts", line: 10, column: 2 },
          evidence: [{ source: "check", token: "lint", digest: HASH_A }],
          fix: { recipe: "manifest.sync" },
        },
        {
          id: "f-a",
          check: "security",
          code: "W001",
          severity: "warning",
          category: "security",
          evidence: [{ source: "check", token: "lint", digest: HASH_B, path: "src/a.ts" }],
        },
      ],
      fixes: [
        {
          recipe: "workspace-dist.rebuild",
          status: "failed",
          changedPaths: ["b.ts", "a.ts"],
          reasonCode: "fix-failed",
        },
        { recipe: "manifest.sync", status: "planned" },
      ],
    }
    const out = canonicalizeReviewReport(rich)
    expect(out.indexOf('"id":"f-a"')).toBeLessThan(out.indexOf('"id":"f-b"'))
    expect(out.indexOf('"status":"planned"')).toBeLessThan(out.indexOf('"status":"failed"'))
    const ordered: Pick<ReviewReport, "checks" | "fixes"> = JSON.parse(out)
    expect(
      ordered.checks.find((check) => check.id === "security")?.evidence.map((item) => item.path),
    ).toEqual(["src/a.ts", "src/b.ts"])
    expect(ordered.fixes?.find((fix) => fix.status === "failed")?.changedPaths).toEqual([
      "a.ts",
      "b.ts",
    ])
  })
})
