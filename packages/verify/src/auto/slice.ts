/**
 * Track 3A: Pure-core AST slicer for brownfield route handlers (`slicePureDecisionCore`).
 *
 * Partitions a handler's top-level statements into three ordered phases:
 *   1. Pre-I/O bindings (e.g. `const order = await db.find(...)`)
 *   2. Pure decision region (no `await`, no calls to external I/O, only local pure logic)
 *   3. Post-I/O effects (e.g. `await db.update(...)`, `return ...`)
 *
 * Hoists the pure decision region into a synthetic arrow function string parameterized by the
 * pre-I/O bindings so Z3 SMT can prove authorization/pricing logic inside real handlers without
 * ever executing the handler or its I/O. Stops cleanly with `reason: "interleaved-io" | "unsupported-parameter"` if I/O
 * is interleaved inside the decision logic.
 */

import ts from "typescript"

export interface PureSliceResult {
  readonly ok: boolean
  readonly reason?:
    | "no-function"
    | "no-body"
    | "no-pure-core"
    | "interleaved-io"
    | "unsupported-parameter"
  /** Parameter names hoisted from pre-I/O bindings + original handler params. */
  readonly params?: readonly string[]
  /** Synthetic pure arrow function source string suitable for `compileFunctionToSmt`. */
  readonly pureFunctionSource?: string
  readonly pureStatementCount?: number
}

const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

function containsAwaitOrIo(node: ts.Node, sf: ts.SourceFile): boolean {
  let found = false
  const visit = (n: ts.Node): void => {
    if (found) return
    if (ts.isAwaitExpression(n)) {
      found = true
      return
    }
    if (ts.isCallExpression(n)) {
      const text = n.expression.getText(sf)
      if (/\b(?:fetch|console|fs|process|db|prisma|redis|stripe)\b/.test(text)) {
        found = true
        return
      }
    }
    ts.forEachChild(n, visit)
  }
  visit(node)
  return found
}

function extractSimpleBindingName(stmt: ts.Statement): string | undefined {
  if (!ts.isVariableStatement(stmt)) return undefined
  if (stmt.declarationList.declarations.length !== 1) return undefined
  const decl = stmt.declarationList.declarations[0]!
  if (!ts.isIdentifier(decl.name) || !SAFE_IDENT_RE.test(decl.name.text)) return undefined
  return decl.name.text
}

/** Every name a variable statement binds, destructured ones included. */
function boundNames(stmt: ts.Statement): readonly string[] {
  if (!ts.isVariableStatement(stmt)) return []
  const names: string[] = []
  const collect = (name: ts.BindingName): void => {
    if (ts.isIdentifier(name)) names.push(name.text)
    else
      for (const element of name.elements) if (ts.isBindingElement(element)) collect(element.name)
  }
  for (const declaration of stmt.declarationList.declarations) collect(declaration.name)
  return names
}

/**
 * Extract the pure decision region from a TypeScript function source string.
 */
export function slicePureDecisionCore(fnSource: string): PureSliceResult {
  const sf = ts.createSourceFile(
    "handler-slice.ts",
    `const __h = (${fnSource});`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const first = sf.statements[0]
  if (first === undefined || !ts.isVariableStatement(first)) {
    return { ok: false, reason: "no-function" }
  }
  const init = first.declarationList.declarations[0]?.initializer
  const fnNode = init !== undefined && ts.isParenthesizedExpression(init) ? init.expression : init
  if (fnNode === undefined || (!ts.isArrowFunction(fnNode) && !ts.isFunctionExpression(fnNode))) {
    return { ok: false, reason: "no-function" }
  }
  if (!ts.isBlock(fnNode.body)) {
    return { ok: false, reason: "no-body" }
  }

  const params: string[] = []
  for (const p of fnNode.parameters) {
    // Dropping a destructured parameter would leave its names free in the extracted body.
    if (!ts.isIdentifier(p.name) || !SAFE_IDENT_RE.test(p.name.text)) {
      return { ok: false, reason: "unsupported-parameter" }
    }
    params.push(p.name.text)
  }

  const stmts = fnNode.body.statements
  let phase: "pre-io" | "pure" | "post-io" = "pre-io"
  const pureStmts: ts.Statement[] = []
  let returnExpr: string | undefined

  for (const stmt of stmts) {
    const hasIo = containsAwaitOrIo(stmt, sf)
    if (phase === "pre-io") {
      if (hasIo) {
        for (const name of boundNames(stmt)) {
          if (!SAFE_IDENT_RE.test(name)) return { ok: false, reason: "unsupported-parameter" }
          if (!params.includes(name)) params.push(name)
        }
        continue
      }
      phase = "pure"
      pureStmts.push(stmt)
      if (ts.isReturnStatement(stmt) && stmt.expression !== undefined) {
        returnExpr = stmt.expression.getText(sf)
        break
      }
    } else if (phase === "pure") {
      if (hasIo) {
        phase = "post-io"
        continue
      }
      pureStmts.push(stmt)
      if (ts.isReturnStatement(stmt) && stmt.expression !== undefined) {
        returnExpr = stmt.expression.getText(sf)
        break
      }
    } else {
      // If pure decision logic appears again after post-I/O effects, bail out as interleaved I/O
      if (!hasIo && !ts.isReturnStatement(stmt)) {
        return { ok: false, reason: "interleaved-io" }
      }
    }
  }

  if (pureStmts.length === 0) {
    return { ok: false, reason: "no-pure-core" }
  }

  // If the pure region ended on a local variable declaration rather than a return, return the last bound variable
  const bodyLines = pureStmts.map((s) => s.getText(sf))
  if (returnExpr === undefined) {
    const lastBinding = extractSimpleBindingName(pureStmts[pureStmts.length - 1]!)
    if (lastBinding === undefined) return { ok: false, reason: "no-pure-core" }
    bodyLines.push(`return ${lastBinding};`)
  }

  const pureFunctionSource = `(${params.join(", ")}) => {\n${bodyLines.join("\n")}\n}`
  return Object.freeze({
    ok: true,
    params: Object.freeze(params),
    pureFunctionSource,
    pureStatementCount: pureStmts.length,
  })
}
