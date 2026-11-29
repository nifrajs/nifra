/**
 * AST-based interpolated SQL scanner for `nifra check`.
 */
import { readFileSync, realpathSync } from "node:fs"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import type * as TSApi from "typescript"
import {
  bySite,
  IGNORED_DIR,
  isRelativeSpecifier,
  type SourceFinding,
  type SqlFinding,
  walkSource,
} from "./check-scan.ts"
import { realpathOrSelf } from "./internal/realpath-or-self.ts"
import { scriptKindOf } from "./internal/script-kind.ts"
import {
  loadProjectTypeScript,
  type TypeScriptApi,
  type TypeScriptSourceIndex,
} from "./internal/typescript-import.ts"
import { commentBlockExpectation } from "./rules/comment-markers.ts"

/**
 * SQL built by interpolating a value into the statement text. The value is not a parameter, it is
 * STATEMENT, so anything the caller controls can end the literal and continue as SQL.
 *
 * Two things this deliberately does not flag, because both are safe and flagging them would train
 * people to ignore the rule:
 *
 * - A TAGGED template - ``sql`... ${id} ...` `` in postgres.js, drizzle or kysely. The tag receives the
 *   substitutions separately and binds them; that is the parameterised form, not a bypass of it.
 * - A literal with no substitution at all. `db.query("SELECT … WHERE id = ?")` is the shape being
 *   argued for.
 *
 * A SQL keyword is required in the literal, so `cache.query(`user:${id}`)` stays quiet. The named
 * escape hatches (`$queryRawUnsafe`, `sql.unsafe`) are flagged on the call alone: their whole purpose
 * is to take a statement as text, and a substitution in one is the exact thing the name warns about.
 */
const SQL_METHODS = new Set([
  "query",
  "queryRaw",
  "prepare",
  "exec",
  "execute",
  "run",
  "unsafe",
  "$queryRawUnsafe",
  "$executeRawUnsafe",
  "raw",
])
const SQL_KEYWORD =
  /\b(select|insert\s+into|update|delete\s+from|drop\s+table|create\s+table|alter\s+table|truncate|from|where|values|set|join|union)\b/i
const ALWAYS_UNSAFE = new Set(["unsafe", "$queryRawUnsafe", "$executeRawUnsafe", "raw"])
/** Driver calls that take a statement under names that are everyday words elsewhere (`map.get`,
 * `client.get("/users/update")`): node-sqlite3's `all`/`get`/`each` and pg-promise's result-shaping
 * calls. One of these, and any bare call, is judged by whether its text starts like a statement. */
const DRIVER_READ_METHODS = new Set([
  "all",
  "get",
  "each",
  "any",
  "one",
  "none",
  "many",
  "oneOrNone",
  "manyOrNone",
  "result",
  "multi",
  "multiResult",
])
const STATEMENT_START =
  /^\s*\(?\s*(?:select|insert|update|delete|with|replace|merge|create|drop|alter|truncate|pragma)\s/i

interface SqlExpressionShape {
  readonly staticText: string
  readonly dynamic: boolean
  readonly concatenated: boolean
  readonly literal: boolean
  readonly parameterizedTag: boolean
}

/** Module-scope `const` initializers by name - the one binding form the SQL scanner resolves. */
type ModuleConsts = ReadonlyMap<string, TSApi.Expression>

/** A name some other module exports, named exactly as the edge that reaches it writes it. */
interface ExportEdge {
  readonly specifier: string
  readonly exported: string
}

/**
 * One module's provable module-scope bindings: its top-level `const` initializers plus the exact
 * import/export edges this scan is allowed to follow.
 *
 * Everything absent from these maps stays unresolved, and an unresolved interpolation keeps flagging.
 * That is the whole safety argument: resolution can only ever make this rule QUIETER, so a form the
 * scan cannot prove must fall out as "unknown" rather than be guessed at. Deliberately absent:
 * `export default`, `export let`/`var`, destructured or computed names, default and namespace imports,
 * `export * as ns`, `require`, and dynamic `import()`.
 */
interface SqlModuleScope {
  /** The module's identity - an absolute path from the loader, or the entry file's path as given. Keys
   * the parsed-scope cache and the cycle guard, and is the base its own specifiers resolve against. */
  readonly id: string
  readonly consts: ModuleConsts
  /** Local name bound by `import { X as local }` → the edge that provides it. */
  readonly imports: ReadonlyMap<string, ExportEdge>
  /** Exported name → the local name it reads (`export { a as b }` → `b` → `a`). */
  readonly localExports: ReadonlyMap<string, string>
  /** Exported name → another module's export (`export { a as b } from "./m"`). */
  readonly reExports: ReadonlyMap<string, ExportEdge>
  /** `export * from "./m"` specifiers, in source order. */
  readonly starExports: readonly string[]
}

/** Read one module's top-level `const` bindings and its import/export edges. Pure syntax - no checker,
 * no filesystem. Destructured names, `let`, `var`, and anything nested stay out on purpose: a
 * module-scope `const` is the only form that provably cannot carry request data. */
function sqlModuleScope(ts: TypeScriptApi, id: string, source: TSApi.SourceFile): SqlModuleScope {
  const consts = new Map<string, TSApi.Expression>()
  const imports = new Map<string, ExportEdge>()
  const localExports = new Map<string, string>()
  const reExports = new Map<string, ExportEdge>()
  const starExports: string[] = []
  for (const statement of source.statements) {
    if (ts.isVariableStatement(statement)) {
      if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue
      const exported =
        statement.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) continue
        consts.set(declaration.name.text, declaration.initializer)
        if (exported) localExports.set(declaration.name.text, declaration.name.text)
      }
      continue
    }
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause
      if (clause === undefined || clause.isTypeOnly) continue
      if (!ts.isStringLiteral(statement.moduleSpecifier)) continue
      const bindings = clause.namedBindings
      // Only `import { X }` / `import { X as local }`. A default or namespace import binds a value
      // whose contents this scan cannot prove, so it stays unbound and every use of it flags.
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue
      for (const element of bindings.elements) {
        if (element.isTypeOnly) continue
        imports.set(element.name.text, {
          specifier: statement.moduleSpecifier.text,
          exported: element.propertyName?.text ?? element.name.text,
        })
      }
      continue
    }
    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue
    const from = statement.moduleSpecifier
    if (from !== undefined && !ts.isStringLiteral(from)) continue
    const clause = statement.exportClause
    if (clause === undefined) {
      // No clause and a specifier is `export * from "./m"`. `export * as ns from "./m"` carries a
      // NamespaceExport clause instead and falls out below, unresolved, which is what we want.
      if (from !== undefined) starExports.push(from.text)
      continue
    }
    if (!ts.isNamedExports(clause)) continue
    for (const element of clause.elements) {
      if (element.isTypeOnly) continue
      const local = element.propertyName?.text ?? element.name.text
      if (from === undefined) localExports.set(element.name.text, local)
      else reExports.set(element.name.text, { specifier: from.text, exported: local })
    }
  }
  return { id, consts, imports, localExports, reExports, starExports }
}

/** A module's identity + source, as resolved from a specifier. `id` must be stable and absolute: it
 * keys the parsed-scope cache, seeds the cycle guard, and is what the module's own relative specifiers
 * resolve against. */
export interface SqlModuleSource {
  readonly id: string
  readonly content: string
}

/**
 * Resolves a specifier written in the module `fromModule` to the target's identity + source, or
 * `undefined` when it cannot be resolved, read, or proved to be in-project source.
 *
 * Injected rather than built in, for the same reason {@link ModuleResolver} is: it keeps
 * {@link scanInterpolatedSql} pure and filesystem-free, so the resolution rules can be unit-tested
 * against a virtual module graph. {@link createProjectSqlImports} is the on-disk implementation.
 */
export type SqlModuleLoader = (fromModule: string, specifier: string) => SqlModuleSource | undefined

/** Cross-module resolution state for one run: the loader plus a parsed-scope cache, so a fragments
 * module imported by fifty callers is read and parsed once. A cached `undefined` is a REFUSAL (the
 * module did not parse), cached so it is not re-attempted. Build with {@link createSqlImports}. */
export interface SqlImports {
  readonly load: SqlModuleLoader
  readonly scopes: Map<string, SqlModuleScope | undefined>
}

export const createSqlImports = (load: SqlModuleLoader): SqlImports => ({
  load,
  scopes: new Map(),
})

/** Where an expression's identifiers are read: the module the expression physically lives in, plus the
 * run's cross-module state. `imports === undefined` is same-file-only resolution - the behavior before
 * imported fragments were followed, and still what an unconfigured `scanInterpolatedSql` call does. */
interface SqlScope {
  readonly module: SqlModuleScope
  readonly imports: SqlImports | undefined
}

/** Parse a module for the SQL scan, or `undefined` when it does not parse. Malformed source is already
 * a typecheck failure; parser recovery nodes are not evidence of anything, so a file that fails to
 * parse contributes no findings and proves no constant. */
function parseSqlSource(
  ts: TypeScriptApi,
  file: string,
  content: string,
): TSApi.SourceFile | undefined {
  const kind = scriptKindOf(ts, file)
  let source: TSApi.SourceFile
  try {
    source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true, kind)
  } catch {
    // TypeScript 7 parses only the files its session preloaded; an imported module outside that set
    // proves no constant, like one that does not parse.
    return undefined
  }
  const parseDiagnostics =
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: TS internal parseDiagnostics property on SourceFile
    (source as TSApi.SourceFile & { readonly parseDiagnostics?: readonly TSApi.Diagnostic[] })
      .parseDiagnostics
  return parseDiagnostics !== undefined && parseDiagnostics.length > 0 ? undefined : source
}

/** Module-boundary hops one name may cross. Barrels are why it is not 1: `route → index → fragments`
 * already spends two, and the third leaves room for one more layer without letting the scan wander the
 * module graph. Past the cap the name is unresolved, so the interpolation flags. */
const SQL_IMPORT_HOPS = 3

/** Load + parse the module a specifier names, through the run's cache. */
function loadSqlModuleScope(
  ts: TypeScriptApi,
  imports: SqlImports,
  fromModule: string,
  specifier: string,
): SqlModuleScope | undefined {
  const loaded = imports.load(fromModule, specifier)
  if (loaded === undefined) return undefined
  if (imports.scopes.has(loaded.id)) return imports.scopes.get(loaded.id)
  const source = parseSqlSource(ts, loaded.id, loaded.content)
  const scope = source === undefined ? undefined : sqlModuleScope(ts, loaded.id, source)
  imports.scopes.set(loaded.id, scope)
  return scope
}

/** One exported name resolved to the `const` initializer behind it, together with the scope that
 * initializer's OWN identifiers must be read in. */
interface ResolvedExport {
  readonly expression: TSApi.Expression
  readonly scope: SqlModuleScope
}

/**
 * Follow an exported name to its `const` initializer, across re-export hops.
 *
 * Handles the three forms a fragments module actually uses: `export const NAME = …`, the two-statement
 * `const NAME = …; export { NAME }` (including the pass-through `import { A } …; export { A }`), and
 * barrels - `export { X } from "./m"` and `export * from "./m"`. Bounded by {@link SQL_IMPORT_HOPS} and
 * a per-chain visited set, so a cyclic barrel terminates instead of recursing.
 *
 * Two `export *` sources providing the same name is a conflict, and the scan refuses rather than
 * picking one: guessing here would silence a real finding.
 */
function resolveExportedConst(
  ts: TypeScriptApi,
  imports: SqlImports,
  scope: SqlModuleScope,
  name: string,
  hops: number,
  seen: ReadonlySet<string>,
): ResolvedExport | undefined {
  if (hops > SQL_IMPORT_HOPS) return undefined
  const key = `${scope.id}#${name}`
  if (seen.has(key)) return undefined
  const nextSeen = new Set(seen).add(key)
  const follow = (edge: ExportEdge): ResolvedExport | undefined => {
    const target = loadSqlModuleScope(ts, imports, scope.id, edge.specifier)
    return target === undefined
      ? undefined
      : resolveExportedConst(ts, imports, target, edge.exported, hops + 1, nextSeen)
  }
  const local = scope.localExports.get(name)
  if (local !== undefined) {
    const initializer = scope.consts.get(local)
    if (initializer !== undefined) return { expression: initializer, scope }
    // `import { A } from "./a"; export { A }` - the same pass-through as `export { A } from "./a"`,
    // written in two statements. Anything else the name could be (a `let`, a function, a class) has no
    // initializer in `consts` and no import edge, so it lands on `undefined` and flags.
    const via = scope.imports.get(local)
    return via === undefined ? undefined : follow(via)
  }
  const reExported = scope.reExports.get(name)
  if (reExported !== undefined) return follow(reExported)
  let found: ResolvedExport | undefined
  for (const specifier of scope.starExports) {
    const hit = follow({ specifier, exported: name })
    if (hit === undefined) continue
    if (found !== undefined) return undefined
    found = hit
  }
  return found
}

/** Whether `name`, read at `at`, might be re-declared by anything between the read and module scope.
 * Conservative on purpose: the OUTERMOST enclosing function/block subtree is scanned for ANY binding
 * of the name (parameter, `var`/`let`/`const`, catch, local function, destructuring element) - so a
 * hoisted `var` in a sibling block, or a binding in a branch that never runs, still refuses
 * resolution. Over-refusal flags a safe line (the pre-feature behavior); under-refusal would resolve
 * the wrong binding, which is why the cheap-and-broad scan wins over scope simulation. A use with no
 * enclosing function or block reads module scope directly and cannot be shadowed. */
function isShadowedAt(ts: TypeScriptApi, at: TSApi.Node, name: string): boolean {
  let scope: TSApi.Node | undefined
  for (let node: TSApi.Node | undefined = at.parent; node !== undefined; node = node.parent) {
    if (ts.isSourceFile(node)) break
    if (ts.isFunctionLike(node) || ts.isBlock(node)) scope = node
  }
  if (scope === undefined) return false
  const bindsName = (binding: TSApi.BindingName): boolean =>
    ts.isIdentifier(binding)
      ? binding.text === name
      : binding.elements.some(
          (element) =>
            !ts.isOmittedExpression(element) &&
            (ts.isIdentifier(element.name) ? element.name.text === name : bindsName(element.name)),
        )
  let found = false
  const scan = (node: TSApi.Node): void => {
    if (found) return
    if ((ts.isVariableDeclaration(node) || ts.isParameter(node)) && bindsName(node.name)) {
      found = true
      return
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) {
      found = true
      return
    }
    ts.forEachChild(node, scan)
  }
  scan(scope)
  return found
}

const CONST_RESOLUTION_DEPTH = 5

/**
 * Resolve an interpolated expression to compile-time text, or `undefined` when it can carry runtime
 * data. Pure syntax, no type checker - the same honest limit the rule already documents. What
 * resolves: string/number literals, no-substitution templates, templates whose every span resolves,
 * ternaries with both branches resolvable (BOTH branch texts are returned, so a hostile keyword in
 * either still feeds the keyword scan), `as`/`satisfies` wrappers, a `const` whose initializer
 * resolves (the nearest binding: function or block scope, then module scope; recursively,
 * depth-capped), `.join(sep?)` over an array {@link staticArrayItems} proves, and - when
 * `scope.imports` is configured - a module `const` imported by name from another in-project module.
 * Everything else - `let`, a parameter, any other call, a member access, a shadowed name, a
 * bare-specifier import - stays unresolved and the interpolation is flagged exactly as before.
 */
function resolveStaticSqlText(
  ts: TypeScriptApi,
  node: TSApi.Expression,
  scope: SqlScope,
  depth: number,
): string | undefined {
  if (depth > CONST_RESOLUTION_DEPTH) return undefined
  if (ts.isParenthesizedExpression(node)) {
    return resolveStaticSqlText(ts, node.expression, scope, depth)
  }
  if (ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) {
    return resolveStaticSqlText(ts, node.expression, scope, depth)
  }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isNumericLiteral(node)) return node.text
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text
    for (const span of node.templateSpans) {
      const part =
        placeholderNumber(ts, text, span.expression, depth) ??
        resolveStaticSqlText(ts, span.expression, scope, depth + 1)
      if (part === undefined) return undefined
      text += part + span.literal.text
    }
    return text
  }
  if (ts.isConditionalExpression(node)) {
    const whenTrue = resolveStaticSqlText(ts, node.whenTrue, scope, depth + 1)
    const whenFalse = resolveStaticSqlText(ts, node.whenFalse, scope, depth + 1)
    if (whenTrue === undefined || whenFalse === undefined) return undefined
    return `${whenTrue} ${whenFalse}`
  }
  if (ts.isCallExpression(node)) return resolveStaticJoin(ts, node, scope, depth)
  if (ts.isIdentifier(node)) {
    const local = localConstInitializer(ts, node)
    if (local === "shadow") return undefined
    if (local !== undefined) return resolveStaticSqlText(ts, local, scope, depth + 1)
    const initializer = scope.module.consts.get(node.text)
    const edge = initializer === undefined ? scope.module.imports.get(node.text) : undefined
    // Membership first: `isShadowedAt` walks a subtree, and most identifiers in a query are neither a
    // module const nor an import binding.
    if (initializer === undefined && edge === undefined) return undefined
    // Shadowing is a property of where the identifier is WRITTEN, so one check is right on both sides
    // of an import hop: an initializer in the imported module sits at module scope with nothing above
    // it to shadow it, while a use inside a function in this file is still refused.
    if (isShadowedAt(ts, node, node.text)) return undefined
    if (initializer !== undefined) return resolveStaticSqlText(ts, initializer, scope, depth + 1)
    if (edge === undefined || scope.imports === undefined) return undefined
    const target = loadSqlModuleScope(ts, scope.imports, scope.module.id, edge.specifier)
    if (target === undefined) return undefined
    const exported = resolveExportedConst(ts, scope.imports, target, edge.exported, 1, new Set())
    if (exported === undefined) return undefined
    // The imported initializer's own identifiers read THAT module's consts, never this file's. A
    // caller that happens to have its own `const DIR` must not silently supply the fragment's `DIR`,
    // which is the one way cross-module resolution could resolve to text nobody wrote.
    return resolveStaticSqlText(
      ts,
      exported.expression,
      { module: exported.scope, imports: scope.imports },
      depth + 1,
    )
  }
  return undefined
}

/**
 * The initializer of the `const` a function or block scope binds `node` to, `"shadow"` when the
 * nearest such binding is anything else (a parameter, `let`, `var`, destructuring), or `undefined`
 * when no scope below the module binds it - the module-scope lookup applies then.
 */
function localConstInitializer(
  ts: TypeScriptApi,
  node: TSApi.Identifier,
): TSApi.Expression | "shadow" | undefined {
  const source = node.getSourceFile()
  for (let scope: TSApi.Node | undefined = node.parent; scope !== undefined; scope = scope.parent) {
    if (ts.isSourceFile(scope)) return undefined
    const binding = directBinding(ts, source, scope, node.text)
    if (binding === "shadow") return "shadow"
    if (binding !== undefined) return binding.constant ? binding.initializer : "shadow"
  }
  return undefined
}

const unwrapExpression = (ts: TypeScriptApi, node: TSApi.Expression): TSApi.Expression => {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/** `Object.freeze([...])` with `Object` unshadowed: the one array form no later code can change. */
function frozenArrayLiteral(
  ts: TypeScriptApi,
  node: TSApi.Expression,
): TSApi.ArrayLiteralExpression | undefined {
  const call = unwrapExpression(ts, node)
  if (!ts.isCallExpression(call) || call.arguments.length !== 1) return undefined
  const callee = call.expression
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.name.text !== "freeze" ||
    !ts.isIdentifier(callee.expression) ||
    callee.expression.text !== "Object" ||
    isShadowedAt(ts, callee.expression, "Object")
  ) {
    return undefined
  }
  const array = unwrapExpression(ts, call.arguments[0]!)
  return ts.isArrayLiteralExpression(array) ? array : undefined
}

const ARRAY_READS: ReadonlySet<string> = new Set(["join", "includes", "indexOf"])

/**
 * Whether every use of `name` in `source` other than its declaration is a call of `.join(`,
 * `.includes(` or `.indexOf(`, or a `.length` read: then nothing pushes to, sorts, exports or hands
 * away the array, so it still holds its literal elements. With `pushed`, a `.push(...)` is accepted
 * too and its arguments collected, for the caller to prove (the `where.push(...)` builder). A
 * same-named binding elsewhere only adds uses, so the answer can only err toward refusing.
 */
function onlyReadsArray(
  ts: TypeScriptApi,
  source: TSApi.SourceFile,
  name: string,
  declaration: TSApi.Node,
  pushed?: TSApi.Expression[],
): boolean {
  let ok = true
  const visit = (node: TSApi.Node): void => {
    if (!ok) return
    if (ts.isIdentifier(node) && node.text === name && node !== declaration) {
      const access = node.parent
      const call =
        ts.isPropertyAccessExpression(access) &&
        access.expression === node &&
        ts.isCallExpression(access.parent) &&
        access.parent.expression === access
          ? access.parent
          : undefined
      if (
        pushed !== undefined &&
        call !== undefined &&
        ts.isPropertyAccessExpression(access) &&
        access.name.text === "push"
      ) {
        if (call.arguments.some((argument) => ts.isSpreadElement(argument))) ok = false
        else pushed.push(...call.arguments)
        // An argument can mention the array again; those uses are checked as well.
        for (const argument of call.arguments) visit(argument)
        return
      }
      const read =
        ts.isPropertyAccessExpression(access) &&
        access.expression === node &&
        (access.name.text === "length"
          ? !isWrittenTo(ts, access)
          : ARRAY_READS.has(access.name.text) && call !== undefined)
      if (!read) ok = false
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return ok
}

/** `node` as the target of an assignment, `++`/`--`, or `delete`. */
function isWrittenTo(ts: TypeScriptApi, node: TSApi.Node): boolean {
  const parent = node.parent
  if (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
  ) {
    return true
  }
  if (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) {
    return (
      parent.operator === ts.SyntaxKind.PlusPlusToken ||
      parent.operator === ts.SyntaxKind.MinusMinusToken
    )
  }
  return ts.isDeleteExpression(parent)
}

/**
 * The element texts of an array `receiver` names, when the array provably still holds them: an
 * inline literal, `Object.freeze([...])` anywhere it is bound or imported from, or a `const` array
 * literal bound in this file, not exported, and only ever read ({@link onlyReadsArray}). `as const`
 * is type-only and proves nothing.
 */
function staticArrayItems(
  ts: TypeScriptApi,
  receiver: TSApi.Expression,
  scope: SqlScope,
  depth: number,
): readonly string[] | undefined {
  const node = unwrapExpression(ts, receiver)
  let array = ts.isArrayLiteralExpression(node) ? node : frozenArrayLiteral(ts, node)
  let itemScope = scope
  const pushed: TSApi.Expression[] = []
  if (array === undefined && ts.isIdentifier(node)) {
    const local = localConstInitializer(ts, node)
    if (local === "shadow") return undefined
    let initializer = local
    let exported = false
    if (initializer === undefined && !isShadowedAt(ts, node, node.text)) {
      initializer = scope.module.consts.get(node.text)
      exported = [...scope.module.localExports.values()].includes(node.text)
      const edge = initializer === undefined ? scope.module.imports.get(node.text) : undefined
      if (edge !== undefined && scope.imports !== undefined) {
        const target = loadSqlModuleScope(ts, scope.imports, scope.module.id, edge.specifier)
        const found =
          target === undefined
            ? undefined
            : resolveExportedConst(ts, scope.imports, target, edge.exported, 1, new Set())
        if (found === undefined) return undefined
        // Another module's array is accepted only frozen: its own file may mutate it.
        array = frozenArrayLiteral(ts, found.expression)
        itemScope = { module: found.scope, imports: scope.imports }
      }
    }
    if (array === undefined && initializer !== undefined) {
      array = frozenArrayLiteral(ts, initializer)
      const literal = unwrapExpression(ts, initializer)
      if (
        array === undefined &&
        !exported &&
        ts.isArrayLiteralExpression(literal) &&
        ts.isVariableDeclaration(initializer.parent) &&
        onlyReadsArray(ts, node.getSourceFile(), node.text, initializer.parent.name, pushed)
      ) {
        array = literal
      }
    }
  }
  if (array === undefined) return undefined
  const items: string[] = []
  // What the array may hold: its literal elements, and anything pushed onto it in any order.
  for (const element of [...array.elements, ...pushed]) {
    if (ts.isSpreadElement(element) || ts.isOmittedExpression(element)) return undefined
    const text = resolveStaticSqlText(ts, element, itemScope, depth + 1)
    if (text === undefined) return undefined
    items.push(text)
  }
  return items
}

/** `items.join(sep?)` over a {@link staticArrayItems} array with a literal or absent separator. */
function resolveStaticJoin(
  ts: TypeScriptApi,
  call: TSApi.CallExpression,
  scope: SqlScope,
  depth: number,
): string | undefined {
  const callee = call.expression
  if (
    !ts.isPropertyAccessExpression(callee) ||
    callee.questionDotToken !== undefined ||
    callee.name.text !== "join" ||
    call.arguments.length > 1
  ) {
    return undefined
  }
  const separatorArg = call.arguments[0]
  const separator =
    separatorArg === undefined
      ? ","
      : ts.isStringLiteral(separatorArg) || ts.isNoSubstitutionTemplateLiteral(separatorArg)
        ? separatorArg.text
        : undefined
  if (separator === undefined) return undefined
  const items =
    staticArrayItems(ts, callee.expression, scope, depth + 1) ??
    mappedItem(ts, callee.expression, scope, depth + 1)
  return items?.join(separator)
}

/**
 * `xs.map(fn)`, `xs.flatMap(fn)` or `Array.from(src, fn)` whose callback returns text that resolves
 * for every element - `(_, i) => \`($${i * 2 + 1}, $${i * 2 + 2})\``, the batch `VALUES` idiom. How
 * many items there are is runtime data, what each one says is not, so one item stands for all.
 */
function mappedItem(
  ts: TypeScriptApi,
  receiver: TSApi.Expression,
  scope: SqlScope,
  depth: number,
): readonly string[] | undefined {
  const call = unwrapExpression(ts, receiver)
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression))
    return undefined
  // Only these return what the callback returns; `filter` and the rest hand back the elements.
  const method = call.expression.name.text
  const argument = indexCallbackArgument(ts, call)
  if (argument === undefined || !(method === "map" || method === "flatMap" || argument === 1))
    return undefined
  const fn = call.arguments[argument]
  if (fn === undefined || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return undefined
  const only =
    ts.isBlock(fn.body) && fn.body.statements.length === 1 ? fn.body.statements[0] : undefined
  const body = ts.isBlock(fn.body)
    ? only !== undefined && ts.isReturnStatement(only)
      ? only.expression
      : undefined
    : fn.body
  const text = body === undefined ? undefined : resolveStaticSqlText(ts, body, scope, depth + 1)
  return text === undefined ? undefined : [text]
}

/** Array methods whose callback receives the element's index, and where in the callback it is. */
const INDEX_PARAMETER: ReadonlyMap<string, number> = new Map([
  ["map", 1],
  ["flatMap", 1],
  ["forEach", 1],
  ["filter", 1],
  ["some", 1],
  ["every", 1],
  ["find", 1],
  ["findIndex", 1],
  ["reduce", 2],
  ["reduceRight", 2],
])

/** Which argument of `call` is a callback handed an array index: the first for `xs.map(fn)` and its
 * kin, the second for an unshadowed `Array.from(src, fn)`. */
function indexCallbackArgument(ts: TypeScriptApi, call: TSApi.CallExpression): number | undefined {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined)
    return undefined
  if (INDEX_PARAMETER.has(callee.name.text)) return 0
  return callee.name.text === "from" &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "Array" &&
    !isShadowedAt(ts, callee.expression, "Array")
    ? 1
    : undefined
}

/**
 * `"1"` for a span written right after a `$` whose expression provably evaluates to a number: a
 * Postgres placeholder index (`$${i + 1}`), which binds a parameter and can carry no SQL. Any string
 * there could, so anything not proved numeric stays unresolved.
 */
function placeholderNumber(
  ts: TypeScriptApi,
  before: string,
  node: TSApi.Expression,
  depth: number,
): string | undefined {
  return before.endsWith("$") && isNumericExpression(ts, node, depth) ? "1" : undefined
}

const NUMERIC_OPERATORS = (ts: TypeScriptApi): ReadonlySet<TSApi.SyntaxKind> =>
  new Set([
    ts.SyntaxKind.MinusToken,
    ts.SyntaxKind.AsteriskToken,
    ts.SyntaxKind.AsteriskAsteriskToken,
    ts.SyntaxKind.SlashToken,
    ts.SyntaxKind.PercentToken,
    ts.SyntaxKind.AmpersandToken,
    ts.SyntaxKind.BarToken,
    ts.SyntaxKind.CaretToken,
    ts.SyntaxKind.LessThanLessThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
  ])
const NUMBER_FUNCTIONS: ReadonlySet<string> = new Set(["Number", "parseInt", "parseFloat"])

/**
 * Whether an expression evaluates to a number whatever its inputs hold. Every arithmetic operator but
 * `+` converts its operands, so `i * 2` is a number even if `i` were a string; `+` is one only when
 * both sides are. A name proves it when it is a callback's array index, or a `const`, never-reassigned
 * `let` or `for` counter bound to a number and only ever updated by arithmetic. Also `xs.push(...)`
 * (the new length), `Number`/`parseInt`/`parseFloat`/`Math.*` calls, and `.length` of an array a
 * nearby binding builds from a literal. A type annotation proves nothing: it does not run.
 */
function isNumericExpression(ts: TypeScriptApi, node: TSApi.Expression, depth: number): boolean {
  if (depth > CONST_RESOLUTION_DEPTH) return false
  const expression = unwrapExpression(ts, node)
  if (ts.isNumericLiteral(expression)) return true
  if (ts.isPrefixUnaryExpression(expression))
    return expression.operator !== ts.SyntaxKind.ExclamationToken
  if (ts.isPostfixUnaryExpression(expression)) return true
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind
    if (operator === ts.SyntaxKind.PlusToken) {
      return (
        isNumericExpression(ts, expression.left, depth + 1) &&
        isNumericExpression(ts, expression.right, depth + 1)
      )
    }
    return NUMERIC_OPERATORS(ts).has(operator)
  }
  if (ts.isIdentifier(expression)) return isNumericName(ts, expression, depth)
  if (ts.isCallExpression(expression)) {
    const callee = expression.expression
    if (ts.isIdentifier(callee))
      return NUMBER_FUNCTIONS.has(callee.text) && !isShadowedAt(ts, callee, callee.text)
    if (!ts.isPropertyAccessExpression(callee) || callee.questionDotToken !== undefined)
      return false
    if (callee.name.text === "push") return true
    return (
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "Math" &&
      !isShadowedAt(ts, callee.expression, "Math")
    )
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    expression.name.text === "length" &&
    ts.isIdentifier(expression.expression)
  ) {
    const binding = nameBinding(ts, expression.expression)
    return (
      binding.kind === "value" &&
      ts.isArrayLiteralExpression(unwrapExpression(ts, binding.initializer))
    )
  }
  return false
}

/** How the nearest scope binds a name: a readable value ({@link directBinding}), a parameter, a `let`
 * counter a `for` statement declares and updates, or nothing this walk can read. */
type NameBinding =
  | { readonly kind: "value"; readonly initializer: TSApi.Expression }
  | {
      readonly kind: "parameter"
      readonly fn: TSApi.SignatureDeclaration
      readonly position: number
    }
  | { readonly kind: "counter"; readonly initializer: TSApi.Expression }
  | { readonly kind: "unknown" }

function nameBinding(ts: TypeScriptApi, node: TSApi.Identifier): NameBinding {
  const source = node.getSourceFile()
  for (let scope: TSApi.Node | undefined = node.parent; scope !== undefined; scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      const position = scope.parameters.findIndex((p) => bindingNameCovers(ts, p.name, node.text))
      if (position !== -1) {
        return ts.isIdentifier(scope.parameters[position]?.name ?? node)
          ? { kind: "parameter", fn: scope, position }
          : { kind: "unknown" }
      }
    }
    const binding = directBinding(ts, source, scope, node.text)
    if (binding === "shadow") {
      // `for (let i = 0; ...; i++)`: the one reassigned `let` worth reading, checked by the caller.
      const list = ts.isForStatement(scope) ? scope.initializer : undefined
      const declaration =
        list !== undefined && ts.isVariableDeclarationList(list)
          ? list.declarations.find((d) => ts.isIdentifier(d.name) && d.name.text === node.text)
          : undefined
      return declaration?.initializer === undefined
        ? { kind: "unknown" }
        : { kind: "counter", initializer: declaration.initializer }
    }
    if (binding !== undefined) return { kind: "value", initializer: binding.initializer }
    if (ts.isSourceFile(scope)) break
  }
  return { kind: "unknown" }
}

function isNumericName(ts: TypeScriptApi, node: TSApi.Identifier, depth: number): boolean {
  const source = node.getSourceFile()
  const binding = nameBinding(ts, node)
  if (binding.kind === "value") return isNumericExpression(ts, binding.initializer, depth + 1)
  if (binding.kind === "counter") {
    return (
      isNumericExpression(ts, binding.initializer, depth + 1) &&
      onlyNumericWrites(ts, source, node.text, depth)
    )
  }
  if (binding.kind !== "parameter") return false
  // An array callback's index parameter, never reassigned.
  const call = binding.fn.parent
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression)) return false
  const argument = indexCallbackArgument(ts, call)
  const position = argument === 1 ? 1 : INDEX_PARAMETER.get(call.expression.name.text)
  return (
    argument !== undefined &&
    call.arguments[argument] === binding.fn &&
    binding.position === position &&
    !isReassignedInFile(ts, source, node.text)
  )
}

/** Compound assignments that always store a number. */
const NUMERIC_ASSIGNMENTS = (ts: TypeScriptApi): ReadonlySet<TSApi.SyntaxKind> =>
  new Set([
    ts.SyntaxKind.MinusEqualsToken,
    ts.SyntaxKind.AsteriskEqualsToken,
    ts.SyntaxKind.AsteriskAsteriskEqualsToken,
    ts.SyntaxKind.SlashEqualsToken,
    ts.SyntaxKind.PercentEqualsToken,
    ts.SyntaxKind.AmpersandEqualsToken,
    ts.SyntaxKind.BarEqualsToken,
    ts.SyntaxKind.CaretEqualsToken,
    ts.SyntaxKind.LessThanLessThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanEqualsToken,
    ts.SyntaxKind.GreaterThanGreaterThanGreaterThanEqualsToken,
  ])

/** Every write to `name` in the file is `++`/`--`, or an assignment that stores a number. */
function onlyNumericWrites(
  ts: TypeScriptApi,
  source: TSApi.SourceFile,
  name: string,
  depth: number,
): boolean {
  let ok = true
  const visit = (node: TSApi.Node): void => {
    if (!ok) return
    if (ts.isIdentifier(node) && node.text === name && isWrittenTo(ts, node)) {
      const parent = node.parent
      if (ts.isBinaryExpression(parent)) {
        const operator = parent.operatorToken.kind
        ok =
          operator === ts.SyntaxKind.EqualsToken || operator === ts.SyntaxKind.PlusEqualsToken
            ? isNumericExpression(ts, parent.right, depth + 1)
            : NUMERIC_ASSIGNMENTS(ts).has(operator)
      } else ok = !ts.isDeleteExpression(parent)
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return ok
}

/** A template's contribution to the shape: resolved span texts fold into `staticText` (so the
 * keyword scan still sees what a `const` carries); any unresolvable span keeps it `dynamic`. */
function templateShape(
  ts: TypeScriptApi,
  template: TSApi.TemplateExpression,
  scope: SqlScope | undefined,
): { staticText: string; dynamic: boolean } {
  let staticText = template.head.text
  let dynamic = false
  for (const span of template.templateSpans) {
    const resolved =
      scope === undefined
        ? undefined
        : (placeholderNumber(ts, staticText, span.expression, 0) ??
          resolveStaticSqlText(ts, span.expression, scope, 0))
    if (resolved === undefined) dynamic = true
    else staticText += resolved
    staticText += span.literal.text
  }
  return { staticText, dynamic }
}

/** A same-file binding the argument resolver proved holds one expression: a `const`, or a `let` the
 * whole file never reassigns. `"shadow"` marks a nearer binding of the name we can NOT read through (a
 * parameter, `var`, destructured, uninitialized, reassigned `let`) - it stops the outward walk so a
 * farther, resolvable const of the same name is never read in its place. */
type ResolvableBinding =
  | { readonly initializer: TSApi.Expression; readonly constant: boolean }
  | "shadow"

/** Whether `name` is written to anywhere in the file - a plain, compound, or `++`/`--` assignment to a
 * bare identifier of that name. A `let` that is is over-cautiously refused (it might be reassigned from
 * request data); a `const` never needs this. Over-refusal only ever leaves an interpolation flagged as
 * before, never the reverse. */
function isReassignedInFile(ts: TypeScriptApi, source: TSApi.SourceFile, name: string): boolean {
  let found = false
  const visit = (node: TSApi.Node): void => {
    if (found) return
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
      ts.isIdentifier(node.left) &&
      node.left.text === name
    ) {
      found = true
      return
    }
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken) &&
      ts.isIdentifier(node.operand) &&
      node.operand.text === name
    ) {
      found = true
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return found
}

/** Does `binding` bind `name` (as a plain identifier or nested inside a destructuring pattern)? Mirrors
 * the pattern walk in {@link isShadowedAt}. */
function bindingNameCovers(ts: TypeScriptApi, binding: TSApi.BindingName, name: string): boolean {
  return ts.isIdentifier(binding)
    ? binding.text === name
    : binding.elements.some(
        (element) =>
          !ts.isOmittedExpression(element) &&
          (ts.isIdentifier(element.name)
            ? element.name.text === name
            : bindingNameCovers(ts, element.name, name)),
      )
}

/** Inspect the bindings a single scope node introduces DIRECTLY (not nested) for `name`: parameters and
 * catch variables of a function/catch, `var`/`let`/`const` and function/class declarations of a
 * statement list. Returns the readable initializer, `"shadow"` for a form we cannot read through, or
 * `undefined` when this scope does not bind the name at all. */
function directBinding(
  ts: TypeScriptApi,
  source: TSApi.SourceFile,
  scope: TSApi.Node,
  name: string,
): ResolvableBinding | undefined {
  if (ts.isFunctionLike(scope)) {
    for (const parameter of scope.parameters) {
      if (bindingNameCovers(ts, parameter.name, name)) return "shadow"
    }
  }
  if (ts.isCatchClause(scope)) {
    const declared = scope.variableDeclaration
    if (declared !== undefined && bindingNameCovers(ts, declared.name, name)) return "shadow"
  }
  for (const statement of scopeStatements(ts, scope) ?? []) {
    if (
      (ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) &&
      statement.name?.text === name
    ) {
      return "shadow"
    }
  }
  for (const list of scopeDeclarationLists(ts, scope)) {
    for (const declaration of list.declarations) {
      if (!bindingNameCovers(ts, declaration.name, name)) continue
      // A destructured or uninitialized binding, or a `var` (hoisting + reassignment risk), is not a
      // value we can read one expression out of.
      if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined)
        return "shadow"
      const isConst = (list.flags & ts.NodeFlags.Const) !== 0
      const isLet = (list.flags & ts.NodeFlags.Let) !== 0
      if (isConst) return { initializer: declaration.initializer, constant: true }
      if (isLet && !isReassignedInFile(ts, source, name))
        return { initializer: declaration.initializer, constant: false }
      return "shadow"
    }
  }
  return undefined
}

function scopeStatements(
  ts: TypeScriptApi,
  scope: TSApi.Node,
): readonly TSApi.Statement[] | undefined {
  return ts.isSourceFile(scope) ||
    ts.isBlock(scope) ||
    ts.isModuleBlock(scope) ||
    ts.isCaseClause(scope) ||
    ts.isDefaultClause(scope)
    ? scope.statements
    : undefined
}

/** The `var`/`let`/`const` lists a scope node declares directly: its statements' and a `for` head's. */
function scopeDeclarationLists(
  ts: TypeScriptApi,
  scope: TSApi.Node,
): TSApi.VariableDeclarationList[] {
  const lists: TSApi.VariableDeclarationList[] = []
  for (const statement of scopeStatements(ts, scope) ?? []) {
    if (ts.isVariableStatement(statement)) lists.push(statement.declarationList)
  }
  if (
    (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) &&
    scope.initializer !== undefined &&
    ts.isVariableDeclarationList(scope.initializer)
  ) {
    lists.push(scope.initializer)
  }
  return lists
}

/** The `var` or `let` a scope declares `name` with by a plain identifier, if any. */
function mutableDeclaration(
  ts: TypeScriptApi,
  scope: TSApi.Node,
  name: string,
): TSApi.VariableDeclaration | undefined {
  for (const list of scopeDeclarationLists(ts, scope)) {
    if ((list.flags & ts.NodeFlags.Const) !== 0) continue
    for (const declaration of list.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.name.text === name) return declaration
    }
  }
  return undefined
}

interface SqlWrite {
  readonly value: TSApi.Expression
  /** `+=`: the value is glued onto what the variable already holds. */
  readonly appends: boolean
}

/**
 * Every value a statement variable may hold where the query reads it, so a statement parked in a
 * variable is scanned as if it had been written inline at the call. This is the counterpart to
 * {@link resolveStaticSqlText}: that folds a const's text INTO a template's shape; this unfolds the
 * statement back out of the variable it was lifted into. Without it, ANY interpolated-SQL finding
 * could be silenced, invisibly, by hoisting the statement to `const q = …` first, or by building it
 * in steps (`let q = "SELECT …"; q += …`).
 *
 * Same-file only. Nearest enclosing declaration wins, so a shadowing local is read and never a
 * same-named module const. A `const`, or a `let` the file never reassigns, holds its initializer. A
 * `var` or reassigned `let` holds its initializer and every value assigned to the name anywhere in
 * the function (or module) that declares it: over-collected rather than scope-simulated, which only
 * ever adds a value to check. `key` names the binding, so a value that reads the variable it is
 * assigned to is recognised. A parameter, an imported or destructured binding, or a name with no
 * same-file declaration returns `undefined` - which leaves the argument scanned as itself.
 */
function variableWrites(
  ts: TypeScriptApi,
  node: TSApi.Identifier,
): { readonly key: TSApi.Node; readonly writes: readonly SqlWrite[] } | undefined {
  const source = node.getSourceFile()
  const name = node.text
  for (let scope: TSApi.Node | undefined = node.parent; scope !== undefined; scope = scope.parent) {
    const binding = directBinding(ts, source, scope, name)
    if (binding === "shadow") {
      const declaration = mutableDeclaration(ts, scope, name)
      if (declaration === undefined) return undefined
      let owner: TSApi.Node = declaration
      while (!ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent
      const writes = writesTo(ts, owner, name)
      return {
        key: declaration,
        writes:
          declaration.initializer === undefined
            ? writes
            : [{ value: declaration.initializer, appends: false }, ...writes],
      }
    }
    if (binding !== undefined) {
      return { key: binding.initializer, writes: [{ value: binding.initializer, appends: false }] }
    }
    if (ts.isSourceFile(scope)) break
  }
  return undefined
}

/** The values assigned to `name` under `root`. A numeric compound assignment stores no text. */
function writesTo(ts: TypeScriptApi, root: TSApi.Node, name: string): SqlWrite[] {
  const writes: SqlWrite[] = []
  const visit = (node: TSApi.Node): void => {
    if (ts.isIdentifier(node) && node.text === name) {
      const parent = node.parent
      if (ts.isBinaryExpression(parent) && parent.left === node) {
        const operator = parent.operatorToken.kind
        if (operator === ts.SyntaxKind.PlusEqualsToken) {
          writes.push({ value: parent.right, appends: true })
        } else if (
          operator === ts.SyntaxKind.EqualsToken ||
          operator === ts.SyntaxKind.QuestionQuestionEqualsToken ||
          operator === ts.SyntaxKind.BarBarEqualsToken ||
          operator === ts.SyntaxKind.AmpersandAmpersandEqualsToken
        ) {
          writes.push({ value: parent.right, appends: false })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return writes
}

function mentionsName(ts: TypeScriptApi, node: TSApi.Node, name: string): boolean {
  // A member/key named like the variable does not read that variable (`record = client.record()`).
  if (ts.isPropertyAccessExpression(node)) return mentionsName(ts, node.expression, name)
  if (ts.isPropertyAssignment(node)) {
    return (
      mentionsName(ts, node.initializer, name) ||
      (ts.isComputedPropertyName(node.name) && mentionsName(ts, node.name.expression, name))
    )
  }
  if (ts.isIdentifier(node)) return node.text === name
  return ts.forEachChild(node, (child) => mentionsName(ts, child, name) || undefined) === true
}

const UNKNOWN_SQL: SqlExpressionShape = {
  staticText: "",
  dynamic: true,
  concatenated: false,
  literal: false,
  parameterizedTag: false,
}

function textShape(text: string): SqlExpressionShape {
  return {
    staticText: text,
    dynamic: false,
    concatenated: false,
    literal: true,
    parameterizedTag: false,
  }
}

function joinShapes(shapes: readonly SqlExpressionShape[]): SqlExpressionShape {
  return {
    staticText: shapes.map((shape) => shape.staticText).join(""),
    // As with `+`: text glued onto a binding tag's output un-parameterizes it.
    dynamic: shapes.some((shape) => shape.dynamic || shape.parameterizedTag),
    concatenated: true,
    literal: false,
    parameterizedTag: false,
  }
}

/** Orders a variable's candidate statements by how surely {@link scanInterpolatedSql} would flag
 * them: dynamic SQL text, then dynamic glued text, then any dynamic text; outside a binding tag
 * before inside one. */
function sqlRisk(shape: SqlExpressionShape): number {
  const dynamic = !shape.dynamic
    ? 0
    : SQL_KEYWORD.test(shape.staticText) || STATEMENT_START.test(shape.staticText)
      ? 3
      : shape.concatenated
        ? 2
        : 1
  return dynamic * 2 + (shape.parameterizedTag ? 0 : 1)
}

/**
 * The riskiest statement a variable may hold. Each value that replaces the text is one candidate.
 * The values that build on it (`+=`, or `q = q + more`) are glued onto every replacing value at
 * once, as a builder that takes each branch would, so a static `SELECT … WHERE 1=1` followed by an
 * interpolated `AND …` reads as the one statement it becomes.
 */
function writtenShape(
  ts: TypeScriptApi,
  name: string,
  writes: readonly SqlWrite[],
  scope: SqlScope | undefined,
  trail: readonly TSApi.Node[],
): SqlExpressionShape {
  const replacing: SqlExpressionShape[] = []
  const building: SqlExpressionShape[] = []
  for (const write of writes) {
    const shape = sqlExpressionShape(ts, write.value, scope, trail)
    if (write.appends || mentionsName(ts, write.value, name)) building.push(shape)
    else replacing.push(shape)
  }
  const candidates =
    building.length === 0 ? replacing : [...replacing, joinShapes([...replacing, ...building])]
  let worst: SqlExpressionShape | undefined
  for (const candidate of candidates) {
    if (worst === undefined || sqlRisk(candidate) > sqlRisk(worst)) worst = candidate
  }
  return worst ?? UNKNOWN_SQL
}

const TEXT_METHODS = new Set([
  "toString",
  "valueOf",
  "trim",
  "trimStart",
  "trimEnd",
  "toLowerCase",
  "toUpperCase",
])

/** The value a text-preserving call returns: `String(x)`, `x.toString()`, `x.trim()`. */
function passedThrough(
  ts: TypeScriptApi,
  call: TSApi.CallExpression,
): TSApi.Expression | undefined {
  const callee = call.expression
  if (ts.isIdentifier(callee) && callee.text === "String" && call.arguments.length === 1) {
    return call.arguments[0]
  }
  if (
    ts.isPropertyAccessExpression(callee) &&
    TEXT_METHODS.has(callee.name.text) &&
    call.arguments.length === 0
  ) {
    return callee.expression
  }
  return undefined
}

/** The parts `[a, b].join(sep)` and `a.concat(b)` glue together, a separator as its text. */
function joinedParts(
  ts: TypeScriptApi,
  call: TSApi.CallExpression,
): readonly (TSApi.Expression | string)[] | undefined {
  const callee = call.expression
  if (!ts.isPropertyAccessExpression(callee)) return undefined
  if (callee.name.text === "concat") return [callee.expression, ...call.arguments]
  const items = unwrapExpression(ts, callee.expression)
  if (callee.name.text !== "join" || !ts.isArrayLiteralExpression(items)) return undefined
  const separator = call.arguments[0]
  const glue: TSApi.Expression | string =
    separator === undefined ? "," : ts.isStringLiteralLike(separator) ? separator.text : separator
  const parts: (TSApi.Expression | string)[] = []
  items.elements.forEach((element, index) => {
    if (index > 0) parts.push(glue)
    if (ts.isSpreadElement(element)) parts.push(element.expression)
    else if (!ts.isOmittedExpression(element)) parts.push(element)
  })
  return parts
}

/** Whether the `sql` a tag names is a function this file defines (`const sql = (s, ...v) => …`),
 * which is plain interpolation whatever its name. A parameter, an import, or a driver instance
 * (`const sql = postgres(url)`) keeps the name's trust. */
function definesSqlFunction(ts: TypeScriptApi, tag: TSApi.Identifier): boolean {
  for (let scope: TSApi.Node | undefined = tag.parent; scope !== undefined; scope = scope.parent) {
    if (
      ts.isFunctionLike(scope) &&
      scope.parameters.some((parameter) => bindingNameCovers(ts, parameter.name, tag.text))
    ) {
      return false
    }
    for (const statement of scopeStatements(ts, scope) ?? []) {
      if (ts.isFunctionDeclaration(statement) && statement.name?.text === tag.text) return true
    }
    for (const list of scopeDeclarationLists(ts, scope)) {
      for (const declaration of list.declarations) {
        if (!ts.isIdentifier(declaration.name) || declaration.name.text !== tag.text) continue
        const value =
          declaration.initializer === undefined
            ? undefined
            : unwrapExpression(ts, declaration.initializer)
        return value !== undefined && (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
      }
    }
  }
  return false
}

/** Describe only the statement's syntax; comments/strings elsewhere cannot influence the result.
 * `trail` holds the variables being read through, innermost last. */
function sqlExpressionShape(
  ts: TypeScriptApi,
  expression: TSApi.Expression,
  scope?: SqlScope,
  trail: readonly TSApi.Node[] = [],
): SqlExpressionShape {
  let node = unwrapExpression(ts, expression)
  while (ts.isNonNullExpression(node)) node = unwrapExpression(ts, node.expression)
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return {
      staticText: node.text,
      dynamic: false,
      concatenated: false,
      literal: true,
      parameterizedTag: false,
    }
  }
  if (ts.isTaggedTemplateExpression(node)) {
    const tag = node.tag
    const parameterizedTag =
      (ts.isIdentifier(tag) && tag.text === "sql" && !definesSqlFunction(ts, tag)) ||
      (ts.isPropertyAccessExpression(tag) && tag.getText() === "Prisma.sql")
    const template = node.template
    const templated = ts.isTemplateExpression(template)
      ? templateShape(ts, template, parameterizedTag ? undefined : scope)
      : { staticText: template.text, dynamic: false }
    const staticText = templated.staticText
    // Only the ecosystem's binding tags are trusted, by NAME - which is the honest limit of a scanner
    // that reads syntax and runs no type checker. `sql` is what postgres.js, drizzle, slonik and Bun's
    // own driver all call theirs, and `Prisma.sql` is Prisma's; taking those at their word is a
    // deliberate trade, and it is worth stating what it costs: a `sql` this file defines as a
    // function is read as the interpolation it is, but one imported from anywhere is trusted, so
    // this rule finds mistakes, not an adversary who reads it first.
    //
    // Trusting anything else widens that for no gain. This list briefly also held `sqlIdentifiers`,
    // a name invented for Nifra's own adapters - a second forgeable name that no user has a
    // convention for, added so Nifra's source would pass its own rule. Names earn their place here by
    // being what drivers already call the thing, not by being convenient for the framework.
    //
    // Everything else - `String.raw`, an identity tag, a member access that merely ends in `.sql` -
    // is treated as plain interpolation.
    return {
      staticText,
      dynamic: templated.dynamic && !parameterizedTag,
      concatenated: false,
      literal: !ts.isTemplateExpression(template),
      parameterizedTag,
    }
  }
  if (ts.isTemplateExpression(node)) {
    const templated = templateShape(ts, node, scope)
    return {
      staticText: templated.staticText,
      dynamic: templated.dynamic,
      // `${a} ${b}` writes no text of its own; it only glues values together.
      concatenated: [node.head, ...node.templateSpans.map((span) => span.literal)].every(
        (part) => part.text.trim() === "",
      ),
      literal: false,
      parameterizedTag: false,
    }
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = sqlExpressionShape(ts, node.left, scope, trail)
    const right = sqlExpressionShape(ts, node.right, scope, trail)
    return {
      staticText: left.staticText + right.staticText,
      // A resolved const operand is static text, not a dynamic part - so the old `!literal` test
      // narrows to what it always actually meant: an operand that carries runtime data (dynamic) or
      // a binding tag being concatenated into plain text (which un-parameterizes it).
      dynamic: left.dynamic || right.dynamic || left.parameterizedTag || right.parameterizedTag,
      concatenated: true,
      literal: left.literal && right.literal,
      parameterizedTag: false,
    }
  }
  // A resolvable expression (a module-`const` name, a literal ternary) contributes its compile-time
  // text and stays non-dynamic - this is what lets `"SELECT " + COLS + " FROM t"` and
  // `db.query(`${COLS} FROM t WHERE id = $1`)` pass while a mutable or unprovable name still flags.
  // `literal` stays false: the named escape hatches (`unsafe`, `$queryRawUnsafe`) keep flagging a
  // resolved const, because taking statement text from ANY variable is what their rule warns about.
  if (scope !== undefined) {
    const resolved = resolveStaticSqlText(ts, node, scope, 0)
    if (resolved !== undefined) {
      return {
        staticText: resolved,
        dynamic: false,
        concatenated: false,
        literal: false,
        parameterizedTag: false,
      }
    }
  }
  if (ts.isCallExpression(node)) {
    const inner = passedThrough(ts, node)
    if (inner !== undefined)
      return { ...sqlExpressionShape(ts, inner, scope, trail), literal: false }
    const parts = joinedParts(ts, node)
    if (parts !== undefined) {
      return joinShapes(
        parts.map((part) =>
          typeof part === "string" ? textShape(part) : sqlExpressionShape(ts, part, scope, trail),
        ),
      )
    }
  }
  // A bare name that did not resolve to compile-time text. If it is a same-file binding, scan the
  // shapes of what it may hold - so a statement hoisted into `const q = …` or built up in a `let` is
  // read exactly as if it were written inline at the call, closing the "extract a variable to launder
  // the finding" hole. `literal` is forced false: the value arrived through a variable, which is the
  // property the `unsafe`/`$queryRawUnsafe` hatch rule keys on.
  if (ts.isIdentifier(node)) {
    const read = variableWrites(ts, node)
    // Read inside one of its own writes (`q = q + more`), the variable is the text the other writes
    // already account for.
    if (read !== undefined && trail.includes(read.key)) return { ...textShape(""), literal: false }
    if (read !== undefined && trail.length <= CONST_RESOLUTION_DEPTH) {
      const written = writtenShape(ts, node.text, read.writes, scope, [...trail, read.key])
      return { ...written, literal: false }
    }
  }
  return UNKNOWN_SQL
}

interface SqlSink {
  readonly method: string
  /** `undefined` for a bare call: `const { query } = db` and then `query(…)`. */
  readonly receiver: string | undefined
}

function sqlMethod(ts: TypeScriptApi, call: TSApi.CallExpression): SqlSink | undefined {
  const sink = (method: string, receiver: TSApi.Expression | undefined): SqlSink | undefined =>
    SQL_METHODS.has(method) || DRIVER_READ_METHODS.has(method)
      ? { method, receiver: receiver?.getText() }
      : undefined
  const callee = call.expression
  // Svelte compiles this unbound rune; it is not a driver's raw-statement escape hatch.
  if (
    ts.isPropertyAccessExpression(callee) &&
    callee.name.text === "raw" &&
    ts.isIdentifier(callee.expression) &&
    callee.expression.text === "$state"
  ) {
    const source = callee.getSourceFile()
    const imported = source.statements.some((statement) => {
      if (ts.isImportEqualsDeclaration(statement)) return statement.name.text === "$state"
      if (!ts.isImportDeclaration(statement)) return false
      const clause = statement.importClause
      const bindings = clause?.namedBindings
      return (
        clause?.name?.text === "$state" ||
        (bindings !== undefined &&
          (ts.isNamespaceImport(bindings)
            ? bindings.name.text === "$state"
            : bindings.elements.some((binding) => binding.name.text === "$state")))
      )
    })
    let bound = imported || isShadowedAt(ts, callee.expression, "$state")
    for (
      let scope: TSApi.Node | undefined = callee.parent;
      scope !== undefined && !bound;
      scope = scope.parent
    ) {
      bound = directBinding(ts, source, scope, "$state") !== undefined
    }
    if (/\.svelte(?:\.[jt]s)?$/.test(source.fileName) && !bound) return undefined
  }
  if (ts.isIdentifier(callee)) return sink(callee.text, undefined)
  if (ts.isPropertyAccessExpression(callee)) return sink(callee.name.text, callee.expression)
  if (ts.isElementAccessExpression(callee) && ts.isStringLiteralLike(callee.argumentExpression)) {
    return sink(callee.argumentExpression.text, callee.expression)
  }
  return undefined
}

const SQL_RECEIVER = /(?:^|\.)(?:db|sql|prisma|drizzle|database|conn|connection|client|tx)$/i

/** Whether a statement is SQL assembled from runtime values, judged by where it is sent. */
function isAssembledSql(sink: SqlSink, shape: SqlExpressionShape): boolean {
  if (!shape.dynamic) return false
  if (sink.receiver === undefined || DRIVER_READ_METHODS.has(sink.method)) {
    return STATEMENT_START.test(shape.staticText)
  }
  return (
    SQL_KEYWORD.test(shape.staticText) || (shape.concatenated && SQL_RECEIVER.test(sink.receiver))
  )
}

/** The statement a call passes: the argument itself, or the `text`/`sql` of a config object
 * (`{ text, values }` in pg, `{ sql, values }` in mysql2). */
function statementArgument(
  ts: TypeScriptApi,
  argument: TSApi.Expression,
): TSApi.Expression | undefined {
  const node = unwrapExpression(ts, argument)
  if (!ts.isObjectLiteralExpression(node)) return argument
  for (const property of node.properties) {
    if (ts.isShorthandPropertyAssignment(property) && STATEMENT_KEYS.has(property.name.text)) {
      return property.name
    }
    if (
      ts.isPropertyAssignment(property) &&
      (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) &&
      STATEMENT_KEYS.has(property.name.text)
    ) {
      return property.initializer
    }
  }
  return undefined
}

const STATEMENT_KEYS = new Set(["text", "sql"])

interface StatementHelper {
  readonly position: number
  readonly sink: SqlSink
}

/** Same-file functions that send one of their parameters as a statement - `run(db, q)` calling
 * `db.query(q)` - by name, with the parameter's position and the sink it reaches. A call to one is
 * scanned as a call to that sink. One level deep. */
function statementHelpers(
  ts: TypeScriptApi,
  source: TSApi.SourceFile,
): ReadonlyMap<string, StatementHelper> {
  const helpers = new Map<string, StatementHelper>()
  const visit = (node: TSApi.Node): void => {
    const sink = ts.isCallExpression(node) ? sqlMethod(ts, node) : undefined
    const passed = sink !== undefined && ts.isCallExpression(node) ? node.arguments[0] : undefined
    const argument = passed === undefined ? undefined : statementArgument(ts, passed)
    const statement = argument === undefined ? undefined : unwrapExpression(ts, argument)
    if (sink !== undefined && statement !== undefined && ts.isIdentifier(statement)) {
      const binding = nameBinding(ts, statement)
      const name = binding.kind === "parameter" ? functionName(ts, binding.fn) : undefined
      if (binding.kind === "parameter" && name !== undefined && !helpers.has(name)) {
        helpers.set(name, { position: binding.position, sink })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return helpers
}

function functionName(ts: TypeScriptApi, fn: TSApi.SignatureDeclaration): string | undefined {
  if (ts.isFunctionDeclaration(fn)) return fn.name?.text
  if (
    (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) &&
    ts.isVariableDeclaration(fn.parent) &&
    ts.isIdentifier(fn.parent.name)
  ) {
    return fn.parent.name.text
  }
  return undefined
}

/** `content` with every string, template and regex literal blanked, line breaks kept. */
function literalsBlanked(ts: TypeScriptApi, source: TSApi.SourceFile, content: string): string {
  const out = content.split("")
  const visit = (node: TSApi.Node): void => {
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isRegularExpressionLiteral(node) ||
      ts.isJsxText(node)
    ) {
      for (let i = node.getStart(source); i < node.end; i++) if (out[i] !== "\n") out[i] = " "
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out.join("")
}

/** What silences one interpolated-SQL finding: `// nifra-expect NF-C006: <reason>` (or the
 * `sql-dynamic` slug) on the flagged line or in the comment block directly above it. The reason after
 * the colon is mandatory (see {@link commentBlockExpectation}). Scoped to the single statement it sits on. */
const SQL_DYNAMIC_EXPECTATION = ["NF-C006", "sql-dynamic"]

/**
 * Scan one file's text for SQL assembled by interpolation. Pure + line-accurate.
 *
 * `imports` opts into following a fragment `const` into another module. Without it the scan is
 * same-file only, which is what the unit tests exercise and what any caller that has no module graph
 * to offer gets. With it, only what {@link createProjectSqlImports} will hand back is followed.
 */
export function scanInterpolatedSql(
  file: string,
  content: string,
  ts: TypeScriptApi,
  imports?: SqlImports,
): SourceFinding[] {
  return scanSqlSites(file, content, ts, imports).filter((site) => site.expected === undefined)
}

/** {@link scanInterpolatedSql}, keeping the sites an expectation comment silences, with its reason. */
export function scanSqlSites(
  file: string,
  content: string,
  ts: TypeScriptApi,
  imports?: SqlImports,
  parse = (path: string, text: string) => parseSqlSource(ts, path, text),
): SqlFinding[] {
  const out: SqlFinding[] = []
  const lines = content.split("\n")
  // Malformed source is already a typecheck failure. Do not turn parser recovery nodes into a second,
  // misleading SQL diagnostic (notably an unterminated template recovered as an interpolation).
  const source = parse(file, content)
  if (source === undefined) return out
  // Module-scope bindings, read once per file: an interpolated `const` that resolves to compile-time
  // text cannot carry request data, so the shared-projection idiom (`const COLS = "id, name"` …
  // `${COLS}`) stays quiet while mutable, parameter, shadowed, and unprovable names flag as before.
  const scope: SqlScope = { module: sqlModuleScope(ts, file, source), imports }
  const helpers = statementHelpers(ts, source)
  // A marker counts only in a comment: one inside a string the call passes is data, not a reason.
  let markerLines: readonly string[] | undefined
  const visit = (node: TSApi.Node): void => {
    if (ts.isCallExpression(node)) {
      const helper = ts.isIdentifier(node.expression)
        ? helpers.get(node.expression.text)
        : undefined
      const sink = helper?.sink ?? sqlMethod(ts, node)
      const passed = node.arguments[helper?.position ?? 0]
      const argument = passed === undefined ? undefined : statementArgument(ts, passed)
      if (sink !== undefined && argument !== undefined) {
        const shape = sqlExpressionShape(ts, argument, scope)
        // A helper's own hatch call already answers for passing it a variable.
        const unsafeEscape =
          helper === undefined &&
          sink.receiver !== undefined &&
          ALWAYS_UNSAFE.has(sink.method) &&
          !shape.literal &&
          !shape.parameterizedTag
        if (unsafeEscape || isAssembledSql(sink, shape)) {
          const index = node.getStart(source)
          const line = source.getLineAndCharacterOfPosition(index).line + 1
          // Sanctioned escape hatch for genuinely-dynamic-but-bound SQL (an allowlisted identifier,
          // placeholders numbered from data the scan cannot prove numeric). The reason is mandatory: a bare `// nifra-expect
          // NF-C006` with no reason after the colon does NOT silence, so the hatch always leaves a
          // greppable audit trail instead of becoming a second laundering trick.
          markerLines ??= literalsBlanked(ts, source, content).split("\n")
          const reason = commentBlockExpectation(markerLines, line, SQL_DYNAMIC_EXPECTATION)?.reason
          const site = { file, line, snippet: (lines[line - 1] ?? "").trim() }
          out.push(reason === undefined ? site : { ...site, expected: reason })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return out
}

/**
 * Collect interpolated-SQL findings across the project.
 *
 * Returns `undefined` - not an empty array - when TypeScript is not installed. The rule parses source
 * with the compiler, so without it there is nothing to report and, more to the point, no basis for
 * reporting nothing. An empty result would read as "no interpolated SQL found", which is the one
 * answer a security rule must never give when it did not run.
 */
export async function scanProjectSql(cwd: string): Promise<SourceFinding[] | undefined> {
  const sourceFiles: Array<{ readonly file: string; readonly content: string }> = []
  await walkSource(cwd, (file, content) => sourceFiles.push({ file, content }))
  const contents = new Map(sourceFiles.map(({ file, content }) => [file, content]))
  const sourceIndex: TypeScriptSourceIndex = {
    files: sourceFiles.map(({ file }) => file),
    read: (file) => contents.get(file),
  }
  const loaded = await loadProjectTypeScript(cwd, undefined, sourceIndex)
  if (loaded.compiler === undefined) return undefined
  const out: SourceFinding[] = []
  const imports = createProjectSqlImports(cwd)
  try {
    for (const { file, content } of sourceFiles) {
      out.push(...scanInterpolatedSql(file, content, loaded.compiler, imports))
    }
    return out.sort(bySite)
  } finally {
    await loaded.session?.close()
  }
}

/** A declaration file. Excluded from cross-module resolution: `declare const X: string` has no
 * initializer to read, so following one could only ever produce a "proved" the source never wrote. */
const SQL_DECLARATION_FILE = /\.d\.[cm]?ts$/
/** The extensions the SQL scan will parse - the same set {@link walkSource} globs. */
const SQL_SOURCE_FILE = /\.[cm]?tsx?$/

/**
 * The on-disk loader for cross-module `const` resolution, scoped to one project.
 *
 * Deliberately narrow, because every widening here is a way for a real finding to go quiet:
 *
 * - **Relative specifiers only.** A bare specifier names a dependency whose exports can change without
 *   this project changing, so "provably a `const` string" is not a property the project owns.
 * - **Inside `cwd`, outside the ignored trees.** The resolved path is realpath'd and must still sit
 *   under the project root: a symlink pointing out of the tree is not source this scan reads. The
 *   `node_modules` / `dist` / build exclusions are the same ones the walk applies.
 * - **Real source only.** A `.d.ts` carries no initializer, and a non-TS file is not parsed.
 *
 * A miss on any of those returns `undefined`, which leaves the name unresolved and the interpolation
 * flagged - the pre-feature answer.
 */
export function createProjectSqlImports(cwd: string): SqlImports {
  const root = realpathOrSelf(resolve(cwd))
  return createSqlImports((fromModule, specifier) => {
    if (!isRelativeSpecifier(specifier)) return undefined
    try {
      // `fromModule` is the cwd-RELATIVE path the walk supplies for an entry file, and ABSOLUTE for
      // every module reached through a hop (their ids are the resolved paths).
      const fromAbs = isAbsolute(fromModule) ? fromModule : join(root, fromModule)
      const resolved = realpathSync(Bun.resolveSync(specifier, dirname(fromAbs)))
      if (!resolved.startsWith(root + sep)) return undefined
      const rel = resolved.slice(root.length + 1)
      if (IGNORED_DIR.test(rel)) return undefined
      if (SQL_DECLARATION_FILE.test(resolved) || !SQL_SOURCE_FILE.test(resolved)) return undefined
      return { id: resolved, content: readFileSync(resolved, "utf8") }
    } catch {
      return undefined // unresolvable, unreadable, or outside the project
    }
  })
}
