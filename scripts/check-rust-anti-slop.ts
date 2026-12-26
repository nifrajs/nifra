/**
 * Rust anti-slop ratchet.
 *
 * Scans tracked production Rust source files across the workspace and examples
 * (skipping `target/`, `tests/`, `benches/`, and `#[cfg(test)]` / `#[test]`
 * items) for high-signal anti-slop patterns:
 *
 *   - `undocumentedUnsafe`      : `unsafe { ... }` or `unsafe impl` without a `// SAFETY:` comment
 *   - `unjustifiedAllow`        : `#[allow(...)]` / `#![allow(...)]` without an explanatory comment
 *   - `noBlanketAllow`          : blanket `#[allow(warnings)]`, `#[allow(clippy::all)]`, `#[allow(clippy::perf)]`
 *   - `noUnwrapOrExpectInProd`  : `.unwrap()` or `.expect(...)` in production code
 *   - `noPanicInProd`           : `panic!(...)` or `unreachable!(...)` in production code
 *   - `noTodoOrDebugMacro`      : `todo!(...)`, `unimplemented!(...)`, or `dbg!(...)` in production code
 *
 * Any finding can be explicitly justified with an inline or preceding-line
 * `// nifra-allow(<rule>): <reason>` comment (except `undocumentedUnsafe`,
 * which requires `// SAFETY: <reason>`).
 *
 * Ratchet semantics mirror `scripts/check-anti-slop.ts`:
 *   - default                     : fail if any `<file>#<rule>` count exceeds `rust-anti-slop-baseline.json`
 *   - `--update`                  : lower baseline counts (never raises existing entries)
 *   - `--update --accept-increase`: raise baseline entries explicitly
 */

import { spawnSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { codeUnitOrder } from "./code-unit-order.ts"
import {
  findMatchingClose,
  markTestCodeTokens,
  type RustToken,
  tokenizeRust,
} from "./rust-lexer.ts"

export type RustAntiSlopRule =
  | "undocumentedUnsafe"
  | "unjustifiedAllow"
  | "noBlanketAllow"
  | "noUnwrapOrExpectInProd"
  | "noPanicInProd"
  | "noTodoOrDebugMacro"

export interface RustAntiSlopFinding {
  readonly file: string
  readonly line: number
  readonly col: number
  readonly rule: RustAntiSlopRule
  readonly snippet: string
}

export interface RustAntiSlopPaths {
  readonly root: string
  readonly baseline: string
  readonly scanRoots: readonly string[]
}

export interface RustAntiSlopResult {
  readonly code: 0 | 1 | 2
  readonly report: readonly string[]
}

export const DEFAULT_SCAN_ROOTS = ["native", "examples"] as const

const BLANKET_ALLOW_TARGETS = new Set([
  "warnings",
  "clippy::all",
  "clippy::perf",
  "clippy::correctness",
  "clippy::suspicious",
])

// `vendor` holds third-party source kept close to upstream.
const SKIP_PATH_SEGMENTS = new Set([
  "target",
  "node_modules",
  "dist",
  ".git",
  "tests",
  "benches",
  "vendor",
])

function isExcludedRustPath(relPath: string): boolean {
  const parts = relPath.split("/")
  for (const part of parts) {
    if (SKIP_PATH_SEGMENTS.has(part)) {
      return true
    }
  }
  const base = parts[parts.length - 1] ?? ""
  return base.endsWith("_test.rs") || base === "tests.rs"
}

/**
 * Collect git-tracked production `.rs` files under `scanRoots`.
 */
export function collectRustFiles(root: string, scanRoots: readonly string[]): readonly string[] {
  const args = ["ls-files", "-z", "--", ...scanRoots]
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  })
  if (result.error !== undefined) {
    throw result.error
  }
  if (result.status !== 0) {
    throw new Error(`git ls-files failed:\n${result.stderr}`)
  }
  const out = result.stdout
    .split("\0")
    .filter((p) => p.endsWith(".rs") && !isExcludedRustPath(p) && existsSync(join(root, p)))
    .sort(codeUnitOrder)
  return out
}

function hasRuleSuppression(
  lines: readonly string[],
  line1: number,
  rule: RustAntiSlopRule,
): boolean {
  const marker = `nifra-allow(${rule}):`
  const start = Math.max(0, line1 - 2)
  const end = Math.min(lines.length - 1, line1 - 1)
  for (let i = start; i <= end; i++) {
    const text = lines[i] ?? ""
    const idx = text.indexOf(marker)
    if (idx !== -1 && text.slice(idx + marker.length).trim().length >= 4) {
      return true
    }
  }
  return false
}

function hasSafetyComment(
  lines: readonly string[],
  line1: number,
  openBraceLine1: number,
): boolean {
  const safetyRe = /\/\/\s*SAFETY:\s*\S+/i
  // Walk backwards through contiguous comment/attribute lines (supports multi-line SAFETY comments)
  for (let idx = line1 - 2; idx >= Math.max(0, line1 - 12); idx--) {
    const raw = (lines[idx] ?? "").trim()
    if (raw === "") {
      break
    }
    if (safetyRe.test(raw)) {
      return true
    }
    if (raw.startsWith("//") || raw.startsWith("#[") || raw.startsWith("#![")) {
      continue
    }
    break
  }
  // Also allow same-line or first-line-inside-block `// SAFETY: ...`
  if (safetyRe.test(lines[line1 - 1] ?? "")) {
    return true
  }
  if (openBraceLine1 >= line1 && safetyRe.test(lines[openBraceLine1] ?? "")) {
    return true
  }
  return false
}

function hasAllowJustification(lines: readonly string[], line1: number): boolean {
  const commentRe = /\/\/[!/]?\s*(.+)$/
  const sameLine = lines[line1 - 1] ?? ""
  const sameMatch = commentRe.exec(sameLine)
  if (sameMatch !== null && (sameMatch[1] ?? "").trim().length >= 8) {
    return true
  }
  for (let idx = line1 - 2; idx >= Math.max(0, line1 - 6); idx--) {
    const trimmed = (lines[idx] ?? "").trim()
    if (trimmed === "") {
      break
    }
    if (trimmed.startsWith("//")) {
      const m = commentRe.exec(trimmed)
      if (m !== null && (m[1] ?? "").trim().length >= 8) {
        return true
      }
      continue
    }
    if (trimmed.startsWith("#[") || trimmed.startsWith("#![")) {
      continue
    }
    break
  }
  return false
}

function parseAllowTargets(body: readonly RustToken[]): readonly string[] {
  const targets: string[] = []
  let current = ""
  let depth = 0
  for (const tok of body) {
    if (tok.kind === "punct" && tok.text === "(") {
      depth += 1
      current += tok.text
      continue
    }
    if (tok.kind === "punct" && tok.text === ")") {
      depth = Math.max(0, depth - 1)
      current += tok.text
      continue
    }
    if (depth === 0 && tok.kind === "punct" && tok.text === ",") {
      if (current.length > 0) {
        targets.push(current)
        current = ""
      }
      continue
    }
    current += tok.text
  }
  if (current.length > 0) {
    targets.push(current)
  }
  return targets
}

/**
 * Scan a single Rust source string and return all anti-slop findings.
 */
export function scanRustSource(file: string, src: string): readonly RustAntiSlopFinding[] {
  const allTokens = tokenizeRust(src)
  const codeTokens = allTokens.filter((t) => t.kind !== "comment")
  const isTest = markTestCodeTokens(codeTokens)
  const lines = src.split("\n")
  const findings: RustAntiSlopFinding[] = []

  const pushFinding = (tok: RustToken, rule: RustAntiSlopRule, snippet: string): void => {
    if (rule !== "undocumentedUnsafe" && hasRuleSuppression(lines, tok.line, rule)) {
      return
    }
    findings.push({
      file,
      line: tok.line,
      col: tok.col,
      rule,
      snippet,
    })
  }

  for (let i = 0; i < codeTokens.length; i++) {
    if (isTest[i] === 1) {
      continue
    }
    const tok = codeTokens[i]
    if (tok === undefined) {
      continue
    }

    // 1. Attributes: #[allow(...)] / #![allow(...)]
    if (tok.kind === "punct" && tok.text === "#") {
      const inner = codeTokens[i + 1]?.kind === "punct" && codeTokens[i + 1]?.text === "!"
      const bracketIdx = inner ? i + 2 : i + 1
      if (codeTokens[bracketIdx]?.kind === "punct" && codeTokens[bracketIdx]?.text === "[") {
        const closeBracket = findMatchingClose(codeTokens, bracketIdx, "[", "]")
        const attrName = codeTokens[bracketIdx + 1]
        if (
          attrName !== undefined &&
          attrName.kind === "ident" &&
          attrName.text === "allow" &&
          codeTokens[bracketIdx + 2]?.kind === "punct" &&
          codeTokens[bracketIdx + 2]?.text === "("
        ) {
          const closeParen = findMatchingClose(codeTokens, bracketIdx + 2, "(", ")")
          const innerBody = codeTokens.slice(bracketIdx + 3, closeParen)
          const targets = parseAllowTargets(innerBody)
          const blanket = targets.find((t) => BLANKET_ALLOW_TARGETS.has(t))
          if (blanket !== undefined) {
            pushFinding(tok, "noBlanketAllow", `allow(${blanket})`)
          } else if (!hasAllowJustification(lines, tok.line)) {
            pushFinding(tok, "unjustifiedAllow", `allow(${targets.join(", ")})`)
          }
        }
        i = closeBracket
        continue
      }
    }

    // 2. Undocumented `unsafe { ... }` or `unsafe impl`
    if (tok.kind === "ident" && tok.text === "unsafe") {
      const next = codeTokens[i + 1]
      if (next !== undefined && next.kind === "punct" && next.text === "{") {
        if (!hasSafetyComment(lines, tok.line, next.line)) {
          pushFinding(tok, "undocumentedUnsafe", "unsafe { ... }")
        }
        continue
      }
      if (next !== undefined && next.kind === "ident" && next.text === "impl") {
        if (!hasSafetyComment(lines, tok.line, next.line)) {
          pushFinding(tok, "undocumentedUnsafe", "unsafe impl")
        }
        continue
      }
    }

    // 3. `.unwrap()` or `.expect(...)` in production code
    if (
      tok.kind === "ident" &&
      (tok.text === "unwrap" || tok.text === "expect") &&
      codeTokens[i - 1]?.kind === "punct" &&
      codeTokens[i - 1]?.text === "." &&
      codeTokens[i + 1]?.kind === "punct" &&
      codeTokens[i + 1]?.text === "("
    ) {
      pushFinding(tok, "noUnwrapOrExpectInProd", `.${tok.text}(...)`)
      continue
    }

    // 4. `panic!(...)`, `unreachable!(...)`, `todo!(...)`, `unimplemented!(...)`, `dbg!(...)`
    if (
      tok.kind === "ident" &&
      codeTokens[i + 1]?.kind === "punct" &&
      codeTokens[i + 1]?.text === "!" &&
      codeTokens[i + 2]?.kind === "punct" &&
      (codeTokens[i + 2]?.text === "(" ||
        codeTokens[i + 2]?.text === "[" ||
        codeTokens[i + 2]?.text === "{")
    ) {
      if (tok.text === "panic" || tok.text === "unreachable") {
        pushFinding(tok, "noPanicInProd", `${tok.text}!(...)`)
        continue
      }
      if (tok.text === "todo" || tok.text === "unimplemented" || tok.text === "dbg") {
        pushFinding(tok, "noTodoOrDebugMacro", `${tok.text}!(...)`)
      }
    }
  }

  return findings
}

function readBaseline(path: string): Record<string, number> {
  if (!existsSync(path)) {
    return {}
  }
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"))
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error(`Invalid baseline JSON at ${path}`)
  }
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number" && Number.isInteger(v) && v >= 0) {
      out[k] = v
    }
  }
  return out
}

function writeBaseline(path: string, counts: Readonly<Record<string, number>>): void {
  const sorted: Record<string, number> = {}
  for (const k of Object.keys(counts).sort(codeUnitOrder)) {
    const v = counts[k]
    if (v !== undefined && v > 0) {
      sorted[k] = v
    }
  }
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`)
}

export function run(argv: readonly string[], paths: RustAntiSlopPaths): RustAntiSlopResult {
  const update = argv.includes("--update")
  const acceptIncrease = argv.includes("--accept-increase")
  if (acceptIncrease && !update) {
    return {
      code: 2,
      report: ["[rust-anti-slop] --accept-increase requires --update"],
    }
  }

  let files: readonly string[]
  try {
    files = collectRustFiles(paths.root, paths.scanRoots)
  } catch (error) {
    return {
      code: 2,
      report: [
        `[rust-anti-slop] could not list tracked files: ${error instanceof Error ? error.message : String(error)}`,
      ],
    }
  }

  const allFindings: RustAntiSlopFinding[] = []
  for (const rel of files) {
    const src = readFileSync(join(paths.root, rel), "utf8")
    allFindings.push(...scanRustSource(rel, src))
  }

  const current: Record<string, number> = {}
  const byKey = new Map<string, RustAntiSlopFinding[]>()
  for (const f of allFindings) {
    const key = `${f.file}#${f.rule}`
    current[key] = (current[key] ?? 0) + 1
    const list = byKey.get(key) ?? []
    list.push(f)
    byKey.set(key, list)
  }

  const baselineExists = existsSync(paths.baseline)
  if (!baselineExists && !update) {
    return {
      code: 2,
      report: [
        `[rust-anti-slop] missing baseline ${paths.baseline}. Run with --update to initialize.`,
      ],
    }
  }

  const baseline = readBaseline(paths.baseline)

  if (update) {
    const next: Record<string, number> = {}
    const refused: string[] = []
    const keys = new Set([...Object.keys(baseline), ...Object.keys(current)])
    for (const key of [...keys].sort(codeUnitOrder)) {
      const cur = current[key] ?? 0
      const base = baseline[key] ?? 0
      if (baselineExists && cur > base && !acceptIncrease) {
        refused.push(`  ${key}: ${base} -> ${cur}`)
        next[key] = base
      } else if (cur > 0) {
        next[key] = cur
      }
    }
    if (refused.length > 0) {
      return {
        code: 1,
        report: [
          "[rust-anti-slop] --update refuses to raise baseline entries (pass --update --accept-increase to allow):",
          ...refused,
        ],
      }
    }
    writeBaseline(paths.baseline, next)
    const total = Object.values(next).reduce((a, b) => a + b, 0)
    return {
      code: 0,
      report: [
        `[rust-anti-slop] updated baseline (${files.length} files, ${total} findings across ${Object.keys(next).length} entries)`,
      ],
    }
  }

  const regressions: string[] = []
  const improvements: string[] = []
  const keys = new Set([...Object.keys(baseline), ...Object.keys(current)])
  for (const key of [...keys].sort(codeUnitOrder)) {
    const cur = current[key] ?? 0
    const base = baseline[key] ?? 0
    if (cur > base) {
      regressions.push(`  ${key}: ${cur} (baseline ${base}, +${cur - base})`)
      const sample = (byKey.get(key) ?? []).slice(0, 5)
      for (const s of sample) {
        regressions.push(`    ${s.file}:${s.line}:${s.col} ${s.snippet}`)
      }
    } else if (cur < base) {
      improvements.push(`  ${key}: ${base} -> ${cur}`)
    }
  }

  if (regressions.length > 0) {
    return {
      code: 1,
      report: [
        "[rust-anti-slop] FAIL — new findings above baseline:",
        ...regressions,
        "Fix the findings, justify with // SAFETY: or // nifra-allow(<rule>): <reason>, or run `bun run check:rust-anti-slop -- --update --accept-increase` only if explicitly justified.",
      ],
    }
  }

  const total = allFindings.length
  const report = [
    `[rust-anti-slop] ok (${files.length} files, ${total} findings, baseline ${Object.values(baseline).reduce((a, b) => a + b, 0)})`,
  ]
  if (improvements.length > 0) {
    report.push(
      `[rust-anti-slop] ${improvements.length} entries improved — run \`bun run check:rust-anti-slop -- --update\` to tighten the baseline.`,
    )
  }
  return { code: 0, report }
}

const isMain =
  typeof process !== "undefined" &&
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(import.meta.filename)

if (isMain) {
  const root = resolve(import.meta.dirname, "..")
  const res = run(process.argv.slice(2), {
    root,
    baseline: join(root, "rust-anti-slop-baseline.json"),
    scanRoots: DEFAULT_SCAN_ROOTS,
  })
  for (const line of res.report) {
    if (res.code === 0) {
      console.log(line)
    } else {
      console.error(line)
    }
  }
  process.exit(res.code)
}
