import { digestReviewReport, sortedEvidence } from "./canonical.ts"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { deriveReportOutcome, parseReviewReport } from "./parser.ts"
import {
  REVIEW_REPORT_VERSION,
  type ReviewCheckResult,
  type ReviewFinding,
  type ReviewFixResult,
  type ReviewReport,
  type ReviewReportDraft,
  type ReviewScope,
} from "./types.ts"

function copyScope(value: ReviewScope): ReviewScope {
  const out: { -readonly [K in keyof ReviewScope]: ReviewScope[K] } = {
    kind: value.kind,
    state: value.state,
    changedPaths: [...value.changedPaths].sort(codeUnitOrder),
    pathDigest: value.pathDigest,
    outOfScopeCount: value.outOfScopeCount,
  }
  if (value.gitRef !== undefined) out.gitRef = value.gitRef
  if (value.reasonCode !== undefined) out.reasonCode = value.reasonCode
  return out
}

function copyFinding(value: ReviewFinding): ReviewFinding {
  const out: { -readonly [K in keyof ReviewFinding]: ReviewFinding[K] } = {
    id: value.id,
    check: value.check,
    code: value.code,
    severity: value.severity,
    category: value.category,
    evidence: sortedEvidence(value.evidence),
  }
  if (value.location !== undefined) {
    const loc: { path: string; line?: number; column?: number } = { path: value.location.path }
    if (value.location.line !== undefined) loc.line = value.location.line
    if (value.location.column !== undefined) loc.column = value.location.column
    out.location = loc
  }
  if (value.fix !== undefined) out.fix = { recipe: value.fix.recipe }
  return out
}

function copyCheck(value: ReviewCheckResult): ReviewCheckResult {
  const out: { -readonly [K in keyof ReviewCheckResult]: ReviewCheckResult[K] } = {
    id: value.id,
    required: value.required,
    status: value.status,
    duration: value.duration,
    counts: {
      findings: value.counts.findings,
      errors: value.counts.errors,
      warnings: value.counts.warnings,
      info: value.counts.info,
      outOfScope: value.counts.outOfScope,
    },
    findingIds: [...value.findingIds].sort(codeUnitOrder),
    evidence: sortedEvidence(value.evidence),
  }
  if (value.reasonCode !== undefined) out.reasonCode = value.reasonCode
  return out
}

function copyFix(value: ReviewFixResult): ReviewFixResult {
  const out: { -readonly [K in keyof ReviewFixResult]: ReviewFixResult[K] } = {
    recipe: value.recipe,
    status: value.status,
  }
  if (value.changedPaths !== undefined)
    out.changedPaths = [...value.changedPaths].sort(codeUnitOrder)
  if (value.reasonCode !== undefined) out.reasonCode = value.reasonCode
  return out
}

/**
 * Compose a report from already-sanitized structural values. This function has no repository,
 * collector, CLI, filesystem, provider, or persistence access. The parser is run once more over
 * the assembled value so the returned report has the same boundary guarantees as external input.
 */
export async function composeReviewReport(input: ReviewReportDraft): Promise<ReviewReport> {
  const scope = copyScope(input.scope)
  const checks = [...input.checks]
    .map(copyCheck)
    .sort((left, right) => codeUnitOrder(left.id, right.id))
  const findings = [...input.findings]
    .map(copyFinding)
    .sort((left, right) => codeUnitOrder(left.id, right.id))
  const fixes =
    input.fixes === undefined
      ? undefined
      : [...input.fixes].map(copyFix).sort((left, right) => {
          const leftKey = `${left.recipe}\u0000${left.status}\u0000${left.changedPaths?.join("\u0000") ?? ""}`
          const rightKey = `${right.recipe}\u0000${right.status}\u0000${right.changedPaths?.join("\u0000") ?? ""}`
          return codeUnitOrder(leftKey, rightKey)
        })
  const outcome = deriveReportOutcome(input.strict, scope, checks, findings, fixes)
  const unsigned: { -readonly [K in keyof ReviewReport]: ReviewReport[K] } = {
    version: REVIEW_REPORT_VERSION,
    strict: input.strict,
    scope,
    checks,
    findings,
    ...outcome,
    digest: "0".repeat(64),
  }
  if (fixes !== undefined) unsigned.fixes = fixes
  const digest = await digestReviewReport(unsigned)
  return parseReviewReport({ ...unsigned, digest })
}
