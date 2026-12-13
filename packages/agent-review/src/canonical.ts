import { codeUnitOrder } from "./internal/code-unit-order.ts"
import type {
  ReviewCheckResult,
  ReviewEvidenceRef,
  ReviewFinding,
  ReviewFixResult,
  ReviewReport,
} from "./types.ts"

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function optionalText(value: string | undefined): string {
  return value ?? ""
}

function compareEvidence(left: ReviewEvidenceRef, right: ReviewEvidenceRef): number {
  return (
    codeUnitOrder(left.source, right.source) ||
    codeUnitOrder(left.token, right.token) ||
    codeUnitOrder(left.digest, right.digest) ||
    codeUnitOrder(optionalText(left.path), optionalText(right.path))
  )
}

function compareFinding(left: ReviewFinding, right: ReviewFinding): number {
  return codeUnitOrder(left.id, right.id)
}

function compareCheck(
  left: Pick<ReviewCheckResult, "id">,
  right: Pick<ReviewCheckResult, "id">,
): number {
  return codeUnitOrder(left.id, right.id)
}

function compareFix(left: ReviewFixResult, right: ReviewFixResult): number {
  const leftPaths = left.changedPaths?.join("\u0000") ?? ""
  const rightPaths = right.changedPaths?.join("\u0000") ?? ""
  return (
    codeUnitOrder(left.recipe, right.recipe) ||
    codeUnitOrder(left.status, right.status) ||
    codeUnitOrder(leftPaths, rightPaths) ||
    codeUnitOrder(optionalText(left.reasonCode), optionalText(right.reasonCode))
  )
}

function canonicalValue(value: unknown): string {
  if (value === null) return "null"
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value)
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0))
      throw new TypeError("review canonical value must contain finite numbers other than -0")
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return `[${value.map((item) => canonicalValue(item)).join(",")}]`
  if (!isPlainRecord(value))
    throw new TypeError("review canonical value must contain plain objects")

  const keys = Object.keys(value).sort(codeUnitOrder)
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalValue(value[key])}`).join(",")}}`
}

export function sortedEvidence(value: readonly ReviewEvidenceRef[]): readonly ReviewEvidenceRef[] {
  return [...value]
    .map((entry) => {
      const out: { -readonly [K in keyof ReviewEvidenceRef]: ReviewEvidenceRef[K] } = {
        source: entry.source,
        token: entry.token,
        digest: entry.digest,
      }
      if (entry.path !== undefined) out.path = entry.path
      return out
    })
    .sort(compareEvidence)
}

function sortedFindings(value: readonly ReviewFinding[]): readonly ReviewFinding[] {
  return [...value]
    .map((entry) => {
      const out: { -readonly [K in keyof ReviewFinding]: ReviewFinding[K] } = {
        id: entry.id,
        check: entry.check,
        code: entry.code,
        severity: entry.severity,
        category: entry.category,
        evidence: sortedEvidence(entry.evidence),
      }
      if (entry.location !== undefined) {
        const loc: { path: string; line?: number; column?: number } = { path: entry.location.path }
        if (entry.location.line !== undefined) loc.line = entry.location.line
        if (entry.location.column !== undefined) loc.column = entry.location.column
        out.location = loc
      }
      if (entry.fix !== undefined) out.fix = { recipe: entry.fix.recipe }
      return out
    })
    .sort(compareFinding)
}

function sortedChecks(
  value: readonly ReviewCheckResult[],
): readonly Omit<ReviewCheckResult, "duration">[] {
  return [...value]
    .map((entry) => {
      const out: {
        -readonly [K in keyof Omit<ReviewCheckResult, "duration">]: Omit<
          ReviewCheckResult,
          "duration"
        >[K]
      } = {
        id: entry.id,
        required: entry.required,
        status: entry.status,
        // Duration is intentionally display-only and must not enter the digest.
        counts: {
          findings: entry.counts.findings,
          errors: entry.counts.errors,
          warnings: entry.counts.warnings,
          info: entry.counts.info,
          outOfScope: entry.counts.outOfScope,
        },
        findingIds: [...entry.findingIds].sort(codeUnitOrder),
        evidence: sortedEvidence(entry.evidence),
      }
      if (entry.reasonCode !== undefined) out.reasonCode = entry.reasonCode
      return out
    })
    .sort(compareCheck)
}

function sortedFixes(value: readonly ReviewFixResult[]): readonly ReviewFixResult[] {
  return [...value]
    .map((entry) => {
      const out: { -readonly [K in keyof ReviewFixResult]: ReviewFixResult[K] } = {
        recipe: entry.recipe,
        status: entry.status,
      }
      if (entry.changedPaths !== undefined)
        out.changedPaths = [...entry.changedPaths].sort(codeUnitOrder)
      if (entry.reasonCode !== undefined) out.reasonCode = entry.reasonCode
      return out
    })
    .sort(compareFix)
}

/**
 * Return the stable UTF-8 text that identifies a review report's structural result.
 *
 * The report digest and check duration are omitted. Arrays are copied into their contract-defined
 * order, while object keys are sorted recursively. No caller-owned object is mutated.
 */
export function canonicalizeReviewReport(report: ReviewReport): string {
  const scope: { -readonly [K in keyof ReviewReport["scope"]]: ReviewReport["scope"][K] } = {
    kind: report.scope.kind,
    state: report.scope.state,
    changedPaths: [...report.scope.changedPaths].sort(codeUnitOrder),
    pathDigest: report.scope.pathDigest,
    outOfScopeCount: report.scope.outOfScopeCount,
  }
  if (report.scope.gitRef !== undefined) scope.gitRef = report.scope.gitRef
  if (report.scope.reasonCode !== undefined) scope.reasonCode = report.scope.reasonCode
  const value: {
    version: ReviewReport["version"]
    strict: boolean
    scope: ReviewReport["scope"]
    checks: readonly Omit<ReviewCheckResult, "duration">[]
    findings: readonly ReviewFinding[]
    blocking: number
    ok: boolean
    status: ReviewReport["status"]
    fixes?: readonly ReviewFixResult[]
  } = {
    version: report.version,
    strict: report.strict,
    scope,
    checks: sortedChecks(report.checks),
    findings: sortedFindings(report.findings),
    blocking: report.blocking,
    ok: report.ok,
    status: report.status,
  }
  if (report.fixes !== undefined) value.fixes = sortedFixes(report.fixes)
  return canonicalValue(value)
}

/** Compute a lowercase Web Crypto SHA-256 digest of the canonical report representation. */
export async function digestReviewReport(report: ReviewReport): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalizeReviewReport(report))
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes)
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("")
}
