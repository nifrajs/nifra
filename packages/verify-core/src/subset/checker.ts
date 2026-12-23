/**
 * AST subset gate for `"use nifra-verified"` TypeScript modules.
 *
 * Enforces a deterministic, side-effect-free TypeScript subset so SMT and model-checking proofs
 * are sound and cannot be bypassed via `any`, type casts, ambient I/O, or inline suppressions.
 */

import ts from "typescript"
import { type VerifyDiagnostic, verifyDiagnostic } from "../diagnostics.ts"

export interface SubsetCheckResult {
  readonly ok: boolean
  readonly file: string
  readonly hasDirective: boolean
  readonly diagnostics: readonly VerifyDiagnostic[]
}

export interface SubsetCheckOptions {
  /** Require the verified-module directive as the first statement. Default: false. */
  readonly requireDirective?: boolean
  /** Directive string required when `requireDirective` is true. Default: `"use nifra-verified"`. */
  readonly directive?: string
  /** Names of declared `defineBoundaryAxiom` bindings allowed as external calls. */
  readonly allowedBoundaries?: ReadonlySet<string>
  /** Additional framework-specific server-only package names forbidden in verified frontend modules. */
  readonly extraServerOnlyPackages?: Iterable<string>
  /** Explicitly classify module boundary; defaults to `"frontend"` for `frontend/`, `routes/`, or `client/` paths. */
  readonly target?: "backend" | "frontend"
}

const FORBIDDEN_GLOBALS = new Set([
  "eval",
  "Function",
  "fetch",
  "setTimeout",
  "setInterval",
  "setImmediate",
  "Proxy",
  "Reflect",
])

const FORBIDDEN_MEMBER_CALLS = new Set([
  "Date.now",
  "Math.random",
  "crypto.randomUUID",
  "crypto.getRandomValues",
  "Object.assign",
  "Object.defineProperty",
  "Object.setPrototypeOf",
  "document.write",
  "document.writeln",
])

const SERVER_ONLY_SCHEME_PREFIXES = ["node:", "bun:"] as const

const SERVER_ONLY_PACKAGES = new Set([
  "drizzle-orm",
  "prisma",
  "@prisma/client",
  "pg",
  "postgres",
  "mysql2",
  "better-sqlite3",
  "ioredis",
  "fs",
  "path",
  "crypto",
  "child_process",
  "net",
  "tls",
  "http",
  "https",
  "os",
  "worker_threads",
])

const UNSAFE_HTML_SINKS = new Set([
  "innerHTML",
  "outerHTML",
  "dangerouslySetInnerHTML",
  "insertAdjacentHTML",
])

const GLOBAL_RECEIVERS = new Set(["globalThis", "window", "self", "global"])

const FRONTEND_PATH_PATTERN = /(^|\/)(?:frontend|routes|client)\//

function isServerOnlySpecifier(specifier: string, extraPackages?: ReadonlySet<string>): boolean {
  if (SERVER_ONLY_SCHEME_PREFIXES.some((prefix) => specifier.startsWith(prefix))) return true
  if (SERVER_ONLY_PACKAGES.has(specifier) || extraPackages?.has(specifier) === true) return true
  for (const pkg of SERVER_ONLY_PACKAGES) {
    if (specifier.startsWith(`${pkg}/`)) return true
  }
  if (extraPackages !== undefined) {
    for (const pkg of extraPackages) {
      if (specifier.startsWith(`${pkg}/`)) return true
    }
  }
  return false
}

const SUPPRESSION_PATTERN =
  /(?:\/\/|\/\*)\s*(?:@ts-ignore|@ts-expect-error|@ts-nocheck|nifra-expect\s+NF-V\d{3}|biome-ignore)/i

function lineOf(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1
}

function hasVerifiedDirective(sourceFile: ts.SourceFile, directive: string): boolean {
  const first = sourceFile.statements[0]
  if (first === undefined || !ts.isExpressionStatement(first)) return false
  return ts.isStringLiteral(first.expression) && first.expression.text === directive
}

function memberChain(expr: ts.Expression): string | undefined {
  if (ts.isIdentifier(expr)) return expr.text
  if (ts.isPropertyAccessExpression(expr)) {
    const left = memberChain(expr.expression)
    return left === undefined ? undefined : `${left}.${expr.name.text}`
  }
  // `Math["random"]` names the same member as `Math.random`.
  if (ts.isElementAccessExpression(expr) && ts.isStringLiteralLike(expr.argumentExpression)) {
    const left = memberChain(expr.expression)
    return left === undefined ? undefined : `${left}.${expr.argumentExpression.text}`
  }
  return undefined
}

/** The sink a property name spells, when it can be read without running anything. */
function sinkKey(name: ts.PropertyName | ts.Expression | ts.JsxAttributeName): string | undefined {
  const key = ts.isComputedPropertyName(name) ? name.expression : name
  if (ts.isComputedPropertyName(name) && !ts.isStringLiteralLike(key)) return undefined
  if (!ts.isIdentifier(key) && !ts.isStringLiteralLike(key)) return undefined
  return UNSAFE_HTML_SINKS.has(key.text) ? key.text : undefined
}

/** Check a single TypeScript source string against the `"use nifra-verified"` subset. */
export function checkVerifiedSubset(
  file: string,
  sourceText: string,
  options: SubsetCheckOptions = {},
): SubsetCheckResult {
  const directive = options.directive ?? "use nifra-verified"
  const extraPackages =
    options.extraServerOnlyPackages === undefined
      ? undefined
      : new Set(options.extraServerOnlyPackages)
  const scriptKind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true, scriptKind)
  const diagnostics: VerifyDiagnostic[] = []
  const hasDirective = hasVerifiedDirective(sourceFile, directive)

  if (options.requireDirective === true && !hasDirective) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V001",
        severity: "error",
        file,
        line: 1,
        message: `Verified module ${file} must start with the "${directive}" directive.`,
        evidence: [`missing:${directive.replaceAll(" ", "-")}`, "subset:nvir-1"],
        fix: { recipe: `Add \`"${directive}"\` as the first statement of the module.` },
      }),
    )
  }

  // A module that does not parse has a tree with holes in it, so nothing below can be trusted on it.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the parser sets this field on every source file; the type omits it.
  const parsed = sourceFile as ts.SourceFile & {
    readonly parseDiagnostics: readonly ts.Diagnostic[]
  }
  for (const problem of parsed.parseDiagnostics) {
    const line = lineOf(sourceFile, problem.start ?? 0)
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V001",
        severity: "error",
        file,
        line,
        message: `Verified module does not parse: ${ts.flattenDiagnosticMessageText(problem.messageText, " ")}`,
        evidence: ["syntax:ParseError", `line:${line}`],
      }),
    )
  }

  // Reject inline suppressions anywhere in the module: formal verification cannot be silenced.
  const lines = sourceText.split(/\r?\n/)
  for (let idx = 0; idx < lines.length; idx++) {
    const lineText = lines[idx] ?? ""
    const match = SUPPRESSION_PATTERN.exec(lineText)
    if (match !== null) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V002",
          severity: "error",
          file,
          line: idx + 1,
          message: `Forbidden suppression comment in verified module: ${match[0].trim()}`,
          evidence: [`suppression:${match[0].trim()}`, `line:${idx + 1}`],
          fix: {
            recipe: "Remove the suppression comment and satisfy the formal proof obligation.",
          },
        }),
      )
    }
  }

  const isFrontend =
    options.target === "frontend" ||
    (options.target === undefined && FRONTEND_PATH_PATTERN.test(file))

  const reportServerImport = (specifier: string, line: number): void => {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V003",
        severity: "error",
        file,
        line,
        message: `Server-only import \`${specifier}\` is forbidden in verified frontend module ${file}.`,
        evidence: [`server-import:${specifier}`, `line:${line}`],
        fix: {
          recipe:
            "Move server/database code to a backend module and expose a typed route or boundary axiom.",
        },
      }),
    )
  }

  const visit = (node: ts.Node): void => {
    const line = lineOf(sourceFile, node.getStart(sourceFile))

    // NF-V003 (Frontend closed-world boundary): reject static imports, re-exports, dynamic import(), and require() of server-only modules
    if (
      isFrontend &&
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const specifier = node.moduleSpecifier.text
      if (isServerOnlySpecifier(specifier, extraPackages)) reportServerImport(specifier, line)
    }

    if (
      isFrontend &&
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference) &&
      ts.isStringLiteralLike(node.moduleReference.expression)
    ) {
      const specifier = node.moduleReference.expression.text
      if (isServerOnlySpecifier(specifier, extraPackages)) reportServerImport(specifier, line)
    }

    if (isFrontend && ts.isCallExpression(node)) {
      const firstArg = node.arguments[0]
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require"
      if ((isDynImport || isRequire) && firstArg !== undefined) {
        if (!ts.isStringLiteralLike(firstArg)) {
          // What is computed cannot be checked against the boundary.
          reportServerImport(firstArg.getText(sourceFile), line)
        } else if (isServerOnlySpecifier(firstArg.text, extraPackages)) {
          reportServerImport(firstArg.text, line)
        }
      }
    }

    // NF-V003 (Frontend XSS sink): reject raw HTML sinks (dot access, bracket access, object keys, JSX attrs)
    if (isFrontend) {
      let sinkName: string | undefined
      if (ts.isPropertyAccessExpression(node)) {
        sinkName = UNSAFE_HTML_SINKS.has(node.name.text) ? node.name.text : undefined
      } else if (ts.isElementAccessExpression(node)) {
        // A bare identifier in brackets is a variable, not the member's name.
        if (ts.isStringLiteralLike(node.argumentExpression))
          sinkName = sinkKey(node.argumentExpression)
      } else if (
        ts.isPropertyAssignment(node) ||
        ts.isShorthandPropertyAssignment(node) ||
        ts.isJsxAttribute(node)
      ) {
        sinkName = sinkKey(node.name)
      }
      if (sinkName !== undefined) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V003",
            severity: "error",
            file,
            line,
            message: `Unsafe HTML sink \`${sinkName}\` is forbidden in verified frontend module ${file}.`,
            evidence: [`unsafe-sink:${sinkName}`, `line:${line}`],
            fix: {
              recipe:
                "Use escaped rendering or `@nifrajs/web`'s `trusted-html` helper instead of raw HTML sinks.",
            },
          }),
        )
      }
    }

    // NF-V002: Forbidden type escape hatches
    if (node.kind === ts.SyntaxKind.AnyKeyword) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V002",
          severity: "error",
          file,
          line,
          message: "Forbidden `any` type in verified module.",
          evidence: ["escape:AnyKeyword", `line:${line}`],
          fix: { recipe: "Replace `any` with an explicit closed type from the verified subset." },
        }),
      )
    } else if (
      ts.isAsExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node)
    ) {
      const kindName = ts.SyntaxKind[node.kind]
      // Allow `as const` since it narrows literals without unsound widening.
      const isAsConst =
        ts.isAsExpression(node) &&
        ts.isTypeReferenceNode(node.type) &&
        ts.isIdentifier(node.type.typeName) &&
        node.type.typeName.text === "const"
      if (!isAsConst) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V002",
            severity: "error",
            file,
            line,
            message: `Forbidden type assertion (${kindName}) in verified module.`,
            evidence: [`escape:${kindName}`, `line:${line}`],
            fix: { recipe: "Remove the cast/assertion and narrow the value explicitly." },
          }),
        )
      }
    }

    // NF-V001: Unsupported control-flow & dynamic constructs
    if (
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isWithStatement(node) ||
      ts.isTryStatement(node)
    ) {
      const kindName = ts.SyntaxKind[node.kind]
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file,
          line,
          message: `Unsupported control-flow construct (${kindName}) in verified module.`,
          evidence: [`syntax:${kindName}`, "subset:nvir-1"],
          fix: {
            recipe:
              "Replace unbounded loops or try/catch with pure bounded logic and typed results.",
          },
        }),
      )
    }

    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsToken)
    ) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file,
          line,
          message:
            "Loose equality (`==` / `!=`) is forbidden in verified modules; use `===` or `!==`.",
          evidence: ["syntax:LooseEquality", `line:${line}`],
          fix: { recipe: "Replace `==` / `!=` with strict `===` / `!==`." },
        }),
      )
    }

    // NF-V003: Undeclared ambient/external calls & non-determinism
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const chain = memberChain(node.expression)
      if (chain !== undefined && !options.allowedBoundaries?.has(chain)) {
        const parts = chain.split(".")
        const root = parts[0] ?? ""
        const second = parts[1] ?? ""
        const normalizedChain = GLOBAL_RECEIVERS.has(root) ? parts.slice(1).join(".") : chain
        if (
          FORBIDDEN_GLOBALS.has(root) ||
          (GLOBAL_RECEIVERS.has(root) && FORBIDDEN_GLOBALS.has(second)) ||
          FORBIDDEN_MEMBER_CALLS.has(chain) ||
          FORBIDDEN_MEMBER_CALLS.has(normalizedChain)
        ) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V003",
              severity: "error",
              file,
              line,
              message: `Undeclared external or non-deterministic call \`${chain}\` in verified module.`,
              evidence: [`callee:${chain}`, `line:${line}`],
              fix: {
                recipe:
                  "Move external I/O or non-determinism behind `defineBoundaryAxiom(...)` or pass values as pure inputs.",
              },
            }),
          )
        }
      }
    }

    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const chain = memberChain(node)
      if (chain === "process.env" || chain?.startsWith("process.env.")) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V003",
            severity: "error",
            file,
            line,
            message: "Direct `process.env` access is forbidden in verified modules.",
            evidence: ["ambient:process.env", `line:${line}`],
            fix: { recipe: "Pass validated configuration values as explicit function parameters." },
          }),
        )
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)

  return Object.freeze({
    ok: diagnostics.length === 0,
    file,
    hasDirective,
    diagnostics: Object.freeze(diagnostics),
  })
}
