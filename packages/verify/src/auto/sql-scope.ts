import { sha256Hex } from "@nifrajs/verify-core"
/**
 * Track 2B: Static SQL / Drizzle tenant-scope slicing (`checkSqlTenantScope`).
 *
 * Scans backend TypeScript modules for tenant-scoped table definitions (tables declaring
 * `tenantId`, `tenant_id`, or `orgId`) and verifies that every `select`/`update`/`delete`
 * query targeting those tables includes a `.where(...)` predicate referencing a tenant
 * column, failing closed with `NF-V106` when unguarded.
 */

import {
  type DischargedObligation,
  type VerifyDiagnostic,
  verifyDiagnostic,
} from "@nifrajs/verify-core"
import ts from "typescript"
import type { DiscoveredProject } from "./discover.ts"
import { moduleSlug } from "./discover.ts"

export interface SqlTenantScopeOptions {
  /** Optional relative paths or `"file:table"` tokens explicitly exempted (e.g. admin jobs). */
  readonly allowCrossTenantQueries?: readonly string[]
}

export interface SqlTenantScopeResult {
  readonly ok: boolean
  readonly obligations: readonly DischargedObligation[]
  readonly diagnostics: readonly VerifyDiagnostic[]
  readonly scopedTables: readonly string[]
  readonly queriesChecked: number
}

const TENANT_COL_RE = /\b(?:tenantId|tenant_id|orgId|org_id)\b/
const TENANT_COLUMN_NAMES = new Set(["tenantId", "tenant_id", "orgId", "org_id"])
const TABLE_DEF_CALL_RE = /^(?:pgTable|sqliteTable|mysqlTable|table)$/
const QUERY_START_RE = /^(?:select|update|delete)$/
const JOIN_RE = /^(?:inner|left|right|full|cross)Join$/
const RESTRICTING_JOIN_RE = /^(?:inner|left)Join$/

function collectTables(project: DiscoveredProject): {
  readonly all: ReadonlySet<string>
  readonly scoped: ReadonlySet<string>
} {
  const all = new Set<string>()
  const scoped = new Set<string>()
  for (const mod of project.modules) {
    if (mod.target !== "backend") continue
    const sf = ts.createSourceFile(
      mod.relPath,
      mod.content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    )
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        ts.isCallExpression(node.initializer)
      ) {
        const callee = node.initializer.expression
        const calleeName = ts.isIdentifier(callee)
          ? callee.text
          : ts.isPropertyAccessExpression(callee)
            ? callee.name.text
            : ""
        if (TABLE_DEF_CALL_RE.test(calleeName)) {
          all.add(node.name.text)
          if (TENANT_COL_RE.test(node.initializer.getText(sf))) scoped.add(node.name.text)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  return { all, scoped }
}

/** A value fixed before the query runs: a literal, or a path that does not start at a table. */
function isRowIndependent(wrapped: ts.Expression, tables: ReadonlySet<string>): boolean {
  const node = unwrapped(wrapped)
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return true
  let root: ts.Expression = node
  while (ts.isPropertyAccessExpression(root) || ts.isElementAccessExpression(root)) {
    if (tables.has(root.getText())) return false
    root = unwrapped(root.expression)
  }
  return ts.isIdentifier(root) && !tables.has(root.text)
}

function unwrapped(node: ts.Expression): ts.Expression {
  return ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node)
    ? unwrapped(node.expression)
    : node
}

/**
 * Whether a `where` condition restricts rows to one tenant: an `eq` on the queried table's tenant
 * column, alone or as a term of an `and`. The column name appearing elsewhere restricts nothing.
 */
function filtersByTenant(
  wrapped: ts.Expression,
  table: string,
  tables: ReadonlySet<string>,
): boolean {
  const node = unwrapped(wrapped)
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false
  if (node.expression.text === "and")
    return node.arguments.some((a) => filtersByTenant(a, table, tables))
  if (node.expression.text !== "eq" || node.arguments.length !== 2) return false
  const [left, right] = node.arguments.map(unwrapped)
  const isColumn = (side: ts.Expression): boolean =>
    ts.isPropertyAccessExpression(side) &&
    side.expression.getText() === table &&
    TENANT_COLUMN_NAMES.has(side.name.text)
  return (
    (isColumn(left!) && isRowIndependent(right!, tables)) ||
    (isColumn(right!) && isRowIndependent(left!, tables))
  )
}

/** The scoped tables by the names this module knows them under: `a`, `b` for `a as b`, `ns.a`. */
function localTableNames(source: ts.SourceFile, scoped: ReadonlySet<string>): Set<string> {
  const names = new Set(scoped)
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings === undefined) continue
    if (ts.isNamespaceImport(bindings)) {
      for (const table of scoped) names.add(`${bindings.name.text}.${table}`)
      continue
    }
    for (const element of bindings.elements)
      if (scoped.has((element.propertyName ?? element.name).text)) names.add(element.name.text)
  }
  return names
}

interface ChainQuery {
  readonly op: string
  readonly table: string
  readonly hasTenantWhere: boolean
  readonly line: number
}

function inspectDrizzleQueries(
  relPath: string,
  content: string,
  scopedTables: ReadonlySet<string>,
  allTables: ReadonlySet<string>,
): readonly ChainQuery[] {
  const results: ChainQuery[] = []
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const tables = localTableNames(sf, scopedTables)
  const known = localTableNames(sf, allTables)

  // Visit outermost CallExpressions representing a query chain (parent is not PropertyAccessExpression)
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && !ts.isPropertyAccessExpression(node.parent)) {
      const chainText = node.getText(sf)
      // Quick pre-filter: must mention select/update/delete and at least one scoped table
      if (/\.(?:select|update|delete)\s*\(/.test(chainText)) {
        let op: string | undefined
        let table: string | undefined
        const conditions: ts.Expression[] = []
        const joins: { readonly table: string; readonly on: ts.Expression | undefined }[] = []

        // Walk down the fluent call chain
        let cur: ts.Expression = node
        while (ts.isCallExpression(cur)) {
          if (ts.isPropertyAccessExpression(cur.expression)) {
            const method = cur.expression.name.text
            const first = cur.arguments[0]
            const named = first?.getText(sf).trim() ?? ""
            if (method === "where") {
              if (first !== undefined) conditions.push(first)
            } else if (method === "from") {
              if (tables.has(named)) table = named
            } else if (JOIN_RE.test(method)) {
              // Only an inner or left join's condition restricts the rows of the table it joins.
              const on = RESTRICTING_JOIN_RE.test(method) ? cur.arguments[1] : undefined
              if (tables.has(named)) joins.push({ table: named, on })
            } else if (QUERY_START_RE.test(method)) {
              op = method
              if ((method === "update" || method === "delete") && tables.has(named)) table = named
            }
            cur = cur.expression.expression
          } else {
            break
          }
        }

        if (op !== undefined) {
          const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
          // A later `where` replaces an earlier one, so only a sole `where` can be relied on.
          const where = conditions.length === 1 ? conditions[0] : undefined
          const touched = table === undefined ? joins : [{ table, on: undefined }, ...joins]
          for (const each of touched) {
            const hasTenantWhere = [where, each.on].some(
              (c) => c !== undefined && filtersByTenant(c, each.table, known),
            )
            results.push({ op, table: each.table, hasTenantWhere, line })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return results
}

/**
 * Statically check that Drizzle fluent `select`, `update` and `delete` chains on tenant-scoped tables
 * include a tenant filter, joined tables included. Raw SQL and other query forms are not inspected, so `ok: true` with
 * `queriesChecked: 0` says nothing about them.
 */
export function checkSqlTenantScope(
  project: DiscoveredProject,
  options: SqlTenantScopeOptions = {},
): SqlTenantScopeResult {
  const started = Date.now()
  const { all: allTables, scoped: scopedTables } = collectTables(project)
  if (scopedTables.size === 0) {
    return Object.freeze({
      ok: true,
      obligations: Object.freeze([]),
      diagnostics: Object.freeze([]),
      scopedTables: Object.freeze([]),
      queriesChecked: 0,
    })
  }

  const exemptions = new Set(options.allowCrossTenantQueries ?? [])
  const diagnostics: VerifyDiagnostic[] = []
  const obligations: DischargedObligation[] = []
  let queriesChecked = 0

  for (const mod of project.modules) {
    if (mod.target !== "backend") continue
    if (exemptions.has(mod.relPath)) continue
    const queries = inspectDrizzleQueries(mod.relPath, mod.content, scopedTables, allTables)
    if (queries.length === 0) continue

    queriesChecked += queries.length
    const unguarded = queries.filter(
      (q) => !q.hasTenantWhere && !exemptions.has(`${mod.relPath}:${q.table}`),
    )
    const specHash = sha256Hex(
      `${mod.relPath}\n${[...scopedTables].sort().join(",")}\n${mod.content}`,
    )
    const id = `auto.sql.tenant-scope.${moduleSlug(mod.relPath)}`

    if (unguarded.length === 0) {
      obligations.push(
        Object.freeze({
          id,
          kind: "sql-tenant-scope",
          module: mod.relPath,
          specHash,
          status: "proved",
          solverMs: Date.now() - started,
        }),
      )
    } else {
      for (const bad of unguarded) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V106",
            severity: "error",
            file: mod.relPath,
            line: bad.line,
            message: `SQL ${bad.op.toUpperCase()} on tenant-scoped table "${bad.table}" is missing a tenantId/orgId .where(...) predicate.`,
            evidence: [`sql-op:${bad.op}`, `table:${bad.table}`, `line:${bad.line}`],
            fix: {
              recipe: `Add a tenant equality predicate (e.g. \`.where(eq(${bad.table}.tenantId, actor.tenantId))\`) or explicitly exempt "${mod.relPath}:${bad.table}" in \`verification.allowCrossTenantQueries\`.`,
            },
          }),
        )
      }
      obligations.push(
        Object.freeze({
          id,
          kind: "sql-tenant-scope",
          module: mod.relPath,
          specHash,
          status: "refuted",
          solverMs: Date.now() - started,
          counterexample: Object.freeze({
            table: unguarded[0]!.table,
            op: unguarded[0]!.op,
            line: unguarded[0]!.line,
          }),
        }),
      )
    }
  }

  return Object.freeze({
    ok: diagnostics.length === 0,
    obligations: Object.freeze(obligations),
    diagnostics: Object.freeze(diagnostics),
    scopedTables: Object.freeze([...scopedTables].sort()),
    queriesChecked,
  })
}
