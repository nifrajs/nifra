/**
 * Route source splitting and module merging for `nifra migrate layout`.
 */
import { BACKEND_ROUTE_EXPORTS } from "@nifrajs/web/route-manifest"
import type * as TS from "typescript"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { escapeRegExp } from "./internal/escape-regexp.ts"

const BACKEND_EXPORTS = BACKEND_ROUTE_EXPORTS
// ---------------------------------------------------------------------------------------------------
// Route splitting
// ---------------------------------------------------------------------------------------------------

interface StatementInfo {
  readonly node: TS.Statement
  /** Text including leading comments. */
  readonly text: string
  readonly declares: ReadonlySet<string>
  /** Names this statement exports, local name -> exported names. */
  readonly exports: ReadonlyMap<string, readonly string[]>
  readonly valueRefs: ReadonlySet<string>
  readonly typeRefs: ReadonlySet<string>
  /** A local `export { a, b as c }`: each entry, which the reachability of its own half follows. */
  readonly listed: ReadonlyArray<ListedExport>
}

interface ListedExport {
  readonly exported: string
  readonly local: string
  /** `export type { X }` or `export { type X }`: a read in a type position. */
  readonly type: boolean
}

/** The names one half reads, by position. */
interface Uses {
  readonly value: ReadonlySet<string>
  readonly type: ReadonlySet<string>
}

export interface SplitResult {
  readonly frontend: string
  /** `undefined` when the file exports nothing for the server. */
  readonly backend: string | undefined
  /** The module beside the route that holds constant data both halves import, when there is any. */
  readonly shared?: string
  readonly moved: readonly string[]
  readonly issues: readonly string[]
}

function bindingNames(ts: typeof TS, name: TS.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) into.add(name.text)
  else
    for (const element of name.elements)
      if (!ts.isOmittedExpression(element)) bindingNames(ts, element.name, into)
}

export const hasModifier = (ts: typeof TS, node: TS.Node, kind: TS.SyntaxKind): boolean =>
  (ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : []).some((m) => m.kind === kind)

/** Identifiers a statement reads, split into value and type positions. Over-approximates on purpose:
 * an extra name only keeps a declaration in a half that did not need it. */
interface JsxBindings {
  readonly element: readonly string[]
  readonly fragment: readonly string[]
}

/**
 * The bindings classic JSX compiles to calls of, which no identifier in the source names: the roots
 * of the `@jsx`/`@jsxFrag` pragmas, else TypeScript's default `React`. A file that names its own
 * `@jsxImportSource` imports the runtime itself.
 */
function jsxBindings(ts: typeof TS, source: string): JsxBindings {
  const comments = (ts.getLeadingCommentRanges(source, 0) ?? [])
    .map(({ pos, end }) => source.slice(pos, end))
    .join("\n")
  if (/@jsxImportSource\s/.test(comments)) return { element: [], fragment: [] }
  const root = (pragma: string): string | undefined =>
    new RegExp(`@${pragma}\\s+([A-Za-z_$][\\w$]*)`).exec(comments)?.[1]
  const element = root("jsx") ?? "React"
  return { element: [element], fragment: [root("jsxFrag") ?? element] }
}

function references(
  ts: typeof TS,
  node: TS.Node,
  jsx: JsxBindings,
): { value: Set<string>; type: Set<string> } {
  const value = new Set<string>()
  const type = new Set<string>()
  const visit = (current: TS.Node, inType: boolean): void => {
    if (ts.isJsxOpeningElement(current) || ts.isJsxSelfClosingElement(current))
      for (const name of jsx.element) value.add(name)
    else if (ts.isJsxFragment(current)) for (const name of jsx.fragment) value.add(name)
    const typed =
      inType ||
      ts.isTypeNode(current) ||
      // nifra-expect NF-S002: `token` is the heritage clause's syntax kind, not a credential.
      (ts.isHeritageClause(current) && current.token === ts.SyntaxKind.ImplementsKeyword)
    if (ts.isIdentifier(current)) {
      const parent = current.parent
      const isName =
        parent !== undefined &&
        ((ts.isPropertyAccessExpression(parent) && parent.name === current) ||
          (ts.isPropertyAssignment(parent) && parent.name === current) ||
          (ts.isPropertySignature(parent) && parent.name === current) ||
          (ts.isPropertyDeclaration(parent) && parent.name === current) ||
          (ts.isMethodDeclaration(parent) && parent.name === current) ||
          (ts.isMethodSignature(parent) && parent.name === current) ||
          (ts.isQualifiedName(parent) && parent.right === current) ||
          (ts.isJsxAttribute(parent) && parent.name === current) ||
          (ts.isBindingElement(parent) && parent.propertyName === current) ||
          ts.isImportSpecifier(parent) ||
          ts.isExportSpecifier(parent) ||
          ts.isImportClause(parent) ||
          ts.isNamespaceImport(parent))
      if (!isName) (typed ? type : value).add(current.text)
      return
    }
    if (ts.isShorthandPropertyAssignment(current)) value.add(current.name.text)
    ts.forEachChild(current, (child) => visit(child, typed))
  }
  visit(node, false)
  return { value, type }
}

function describeStatements(ts: typeof TS, sf: TS.SourceFile): StatementInfo[] {
  const jsx = jsxBindings(ts, sf.text)
  return sf.statements.map((node) => {
    const declares = new Set<string>()
    const exports = new Map<string, string[]>()
    const listed: ListedExport[] = []
    const exported = hasModifier(ts, node, ts.SyntaxKind.ExportKeyword)
    const isDefault = hasModifier(ts, node, ts.SyntaxKind.DefaultKeyword)
    const addExport = (local: string, as: string): void => {
      exports.set(local, [...(exports.get(local) ?? []), as])
    }
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause
      if (clause?.name) declares.add(clause.name.text)
      const bindings = clause?.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) declares.add(bindings.name.text)
      if (bindings && ts.isNamedImports(bindings))
        for (const el of bindings.elements) declares.add(el.name.text)
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        const names = new Set<string>()
        bindingNames(ts, decl.name, names)
        for (const name of names) {
          declares.add(name)
          if (exported) addExport(name, name)
        }
      }
    } else if (
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isInterfaceDeclaration(node) ||
      ts.isTypeAliasDeclaration(node) ||
      ts.isEnumDeclaration(node)
    ) {
      const name = node.name?.text
      if (name !== undefined) declares.add(name)
      if (exported) addExport(name ?? "default", isDefault ? "default" : (name ?? "default"))
    } else if (ts.isExportAssignment(node)) {
      addExport("default", "default")
    } else if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause)
    ) {
      for (const el of node.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text
        addExport(node.moduleSpecifier ? `\0${el.name.text}` : local, el.name.text)
        if (node.moduleSpecifier === undefined)
          listed.push({ exported: el.name.text, local, type: node.isTypeOnly || el.isTypeOnly })
      }
    }
    const refs = ts.isImportDeclaration(node)
      ? { value: new Set<string>(), type: new Set<string>() }
      : references(ts, node, jsx)
    for (const name of declares) {
      refs.value.delete(name)
      refs.type.delete(name)
    }
    return {
      node,
      text: node.getFullText(sf),
      declares,
      exports,
      valueRefs: refs.value,
      typeRefs: refs.type,
      listed,
    }
  })
}

/**
 * Rebuild an import keeping only the bindings `uses` names; `undefined` when none remain. Bindings
 * read only in types become `import type`, so no bundler loads the module for them: always in a
 * `fresh` module, and in the page only where the split narrowed the import.
 */
function filterImport(
  ts: typeof TS,
  sf: TS.SourceFile,
  node: TS.ImportDeclaration,
  uses: Uses,
  fresh: boolean,
): string | undefined {
  const clause = node.importClause
  const spec = node.moduleSpecifier.getText(sf)
  const attributes = node.attributes ? ` ${node.attributes.getText(sf)}` : ""
  if (clause === undefined) return node.getFullText(sf)
  interface Part {
    readonly text: string
    /** Without an inline `type`, for an `import type`. */
    readonly bare: string
    readonly typeOnly: boolean
  }
  const heads: Part[] = []
  const named: Part[] = []
  let total = 0
  const add = (into: Part[], name: string, text: string, bare: string): void => {
    total++
    if (uses.value.has(name) || uses.type.has(name))
      into.push({ text, bare, typeOnly: !uses.value.has(name) })
  }
  if (clause.name) add(heads, clause.name.text, clause.name.text, clause.name.text)
  const bindings = clause.namedBindings
  if (bindings && ts.isNamespaceImport(bindings)) {
    const text = `* as ${bindings.name.text}`
    add(heads, bindings.name.text, text, text)
  }
  if (bindings && ts.isNamedImports(bindings)) {
    for (const el of bindings.elements) {
      const renamed = el.propertyName ? `${el.propertyName.getText(sf)} as ` : ""
      add(named, el.name.text, el.getText(sf), `${renamed}${el.name.text}`)
    }
  }
  const kept = [...heads, ...named]
  if (kept.length === 0) return undefined
  const leading = node.getFullText(sf).slice(0, node.getStart(sf) - node.getFullStart())
  const statement = (typeOnly: boolean, body: string): string =>
    `import ${typeOnly ? "type " : ""}${body} from ${spec}${attributes}${terminatorOf(sf, node)}`
  const list = (parts: readonly Part[], text: (part: Part) => string): string[] =>
    parts.length === 0 ? [] : [`{ ${parts.map(text).join(", ")} }`]
  if (
    !clause.isTypeOnly &&
    node.attributes === undefined &&
    (fresh || kept.length < total) &&
    kept.every((part) => part.typeOnly)
  ) {
    // `import type` takes one default, namespace or list, so each goes in its own statement.
    const bodies = [...heads.map((part) => part.bare), ...list(named, (part) => part.bare)]
    return `${leading}${bodies.map((body) => statement(true, body)).join("\n")}`
  }
  const body = [...heads.map((part) => part.text), ...list(named, (part) => part.text)]
  return `${leading}${statement(clause.isTypeOnly, body.join(", "))}`
}

/** The `;` a statement was written with, so a rebuilt one keeps the file's style. */
export const terminatorOf = (sf: TS.SourceFile, node: TS.Node): string =>
  node.getText(sf).endsWith(";") ? ";" : ""

/** Rebuild `export { a, b as c }` keeping only the exported names `keep` accepts. */
function filterExportList(
  ts: typeof TS,
  sf: TS.SourceFile,
  node: TS.ExportDeclaration,
  keep: (exported: string) => boolean,
): string | undefined {
  const clause = node.exportClause
  if (!clause || !ts.isNamedExports(clause)) return node.getFullText(sf)
  const kept = clause.elements.filter((el) => keep(el.name.text)).map((el) => el.getText(sf))
  if (kept.length === 0) return undefined
  const from = node.moduleSpecifier ? ` from ${node.moduleSpecifier.getText(sf)}` : ""
  const leading = node.getFullText(sf).slice(0, node.getStart(sf) - node.getFullStart())
  return `${leading}export ${node.isTypeOnly ? "type " : ""}{ ${kept.join(", ")} }${from}${terminatorOf(sf, node)}`
}

const joinStatements = (texts: readonly string[]): string => {
  const body = texts.join("").replace(/^\s*\n/, "")
  return body.endsWith("\n") ? body : `${body}\n`
}

/** Options for {@link splitRouteSource}. */
export interface SplitOptions {
  /**
   * The file name of a module beside the route (`index.shared.ts`) to hold constant data both halves
   * read, which each half then imports. Without it, that data is copied into each half.
   */
  readonly sharedFile?: string
}

const PURE_OBJECT_CALLS = new Set(["keys", "values", "entries", "freeze", "fromEntries"])

/**
 * Whether `node` builds constant data: literals, arrays and objects of it, operators over it,
 * `Object.keys`-style reads, and the file's own top-level names, which go into `reads`. `undefined`
 * when it is data; else the import it reads, or `""` for anything else (a call, a function, a global).
 */
function dataBlocker(
  ts: typeof TS,
  node: TS.Node,
  isLocal: (name: string) => boolean,
  reads: Set<string>,
): string | undefined {
  const data = (n: TS.Node): string | undefined => {
    if (
      ts.isStringLiteral(n) ||
      ts.isNumericLiteral(n) ||
      ts.isBigIntLiteral(n) ||
      ts.isNoSubstitutionTemplateLiteral(n) ||
      n.kind === ts.SyntaxKind.TrueKeyword ||
      n.kind === ts.SyntaxKind.FalseKeyword ||
      n.kind === ts.SyntaxKind.NullKeyword
    )
      return undefined
    if (ts.isIdentifier(n)) {
      if (isLocal(n.text)) {
        reads.add(n.text)
        return undefined
      }
      return n.text === "undefined" ? undefined : n.text
    }
    const every = (nodes: readonly TS.Node[]): string | undefined => {
      for (const child of nodes) {
        const blocker = data(child)
        if (blocker !== undefined) return blocker
      }
      return undefined
    }
    if (ts.isTemplateExpression(n)) return every(n.templateSpans.map((span) => span.expression))
    if (ts.isPrefixUnaryExpression(n))
      return n.operator === ts.SyntaxKind.PlusPlusToken ||
        n.operator === ts.SyntaxKind.MinusMinusToken
        ? ""
        : data(n.operand)
    if (ts.isBinaryExpression(n)) {
      const operator = n.operatorToken.kind
      const assigns =
        operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment
      if (
        assigns ||
        operator === ts.SyntaxKind.CommaToken ||
        operator === ts.SyntaxKind.InKeyword ||
        operator === ts.SyntaxKind.InstanceOfKeyword
      )
        return ""
      return every([n.left, n.right])
    }
    if (ts.isConditionalExpression(n)) return every([n.condition, n.whenTrue, n.whenFalse])
    if (ts.isArrayLiteralExpression(n))
      return every(
        n.elements.flatMap((element) =>
          ts.isOmittedExpression(element)
            ? []
            : [ts.isSpreadElement(element) ? element.expression : element],
        ),
      )
    if (ts.isObjectLiteralExpression(n)) {
      for (const property of n.properties) {
        const blocker = ts.isPropertyAssignment(property)
          ? ((ts.isComputedPropertyName(property.name)
              ? data(property.name.expression)
              : undefined) ?? data(property.initializer))
          : ts.isShorthandPropertyAssignment(property)
            ? property.objectAssignmentInitializer === undefined
              ? data(property.name)
              : ""
            : ts.isSpreadAssignment(property)
              ? data(property.expression)
              : ""
        if (blocker !== undefined) return blocker
      }
      return undefined
    }
    if (
      ts.isParenthesizedExpression(n) ||
      ts.isAsExpression(n) ||
      ts.isSatisfiesExpression(n) ||
      ts.isNonNullExpression(n) ||
      ts.isTypeAssertionExpression(n)
    )
      return data(n.expression)
    if (ts.isPropertyAccessExpression(n))
      return ts.isPrivateIdentifier(n.name) ? "" : data(n.expression)
    if (ts.isElementAccessExpression(n)) return every([n.expression, n.argumentExpression])
    if (ts.isCallExpression(n)) {
      const callee = n.expression
      const objectRead =
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        callee.expression.text === "Object" &&
        !isLocal("Object") &&
        PURE_OBJECT_CALLS.has(callee.name.text) &&
        n.questionDotToken === undefined &&
        n.typeArguments === undefined
      return objectRead ? every(n.arguments) : ""
    }
    return ""
  }
  return data(node)
}

/**
 * Split one route module's source into its frontend and backend halves. `backendSpecifier` is how the
 * frontend refers to the backend half in an `import type` (`./index.backend.ts`).
 */
export function splitRouteSource(
  ts: typeof TS,
  source: string,
  fileName: string,
  backendSpecifier: string,
  options: SplitOptions = {},
): SplitResult {
  const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, kind)
  const statements = describeStatements(ts, sf)
  const issues: string[] = []
  const exportsOf = (info: StatementInfo): string[] => [...info.exports.values()].flat()
  const isBackendStatement = (info: StatementInfo): boolean =>
    exportsOf(info).some((name) => BACKEND_EXPORTS.has(name))
  const moved = statements.flatMap(exportsOf).filter((name) => BACKEND_EXPORTS.has(name))
  if (moved.length === 0) return { frontend: source, backend: undefined, moved: [], issues: [] }

  const declaredBy = new Map<string, StatementInfo>()
  const importedBy = new Map<string, StatementInfo>()
  for (const info of statements) {
    const into = ts.isImportDeclaration(info.node) ? importedBy : declaredBy
    for (const name of info.declares) into.set(name, info)
  }
  const isTypeDeclaration = (info: StatementInfo): boolean =>
    ts.isInterfaceDeclaration(info.node) || ts.isTypeAliasDeclaration(info.node)
  /** What `info` reads for one half: an export list reads only the locals it exports there. */
  const readsFor = (info: StatementInfo, backend: boolean): Uses => {
    if (info.listed.length === 0) return { value: info.valueRefs, type: info.typeRefs }
    const mine = info.listed.filter((entry) => BACKEND_EXPORTS.has(entry.exported) === backend)
    return {
      value: new Set(mine.filter((entry) => !entry.type).map((entry) => entry.local)),
      type: new Set(mine.filter((entry) => entry.type).map((entry) => entry.local)),
    }
  }
  const movedLocals = new Set<string>()
  for (const info of statements) {
    for (const [local, names] of info.exports)
      if (names.some((name) => BACKEND_EXPORTS.has(name))) movedLocals.add(local)
  }

  /** Each half's statements. What `shared` holds, both import, so neither half keeps a copy. */
  const partition = (
    shared: ReadonlySet<StatementInfo>,
  ): { backendSet: Set<StatementInfo>; frontendKeep: Set<StatementInfo> } => {
    const local = (name: string): StatementInfo | undefined => {
      const target = declaredBy.get(name)
      return target === undefined || shared.has(target) ? undefined : target
    }
    // The backend half: its export statements plus every top-level declaration they reach.
    const backendSet = new Set<StatementInfo>()
    const queue: StatementInfo[] = statements.filter(isBackendStatement)
    for (const info of queue) backendSet.add(info)
    while (queue.length > 0) {
      const info = queue.pop()
      if (info === undefined) continue
      const reads = readsFor(info, true)
      for (const name of [...reads.value, ...reads.type]) {
        const target = local(name)
        if (target !== undefined && !backendSet.has(target)) {
          backendSet.add(target)
          queue.push(target)
        }
      }
    }

    // The frontend half: everything that is not a backend export statement, minus declarations that
    // only the backend half needs. An export list that also names backend exports keeps the rest.
    const frontendKeep = new Set<StatementInfo>()
    const seed = statements.filter(
      (info) =>
        !ts.isImportDeclaration(info.node) &&
        !shared.has(info) &&
        (!backendSet.has(info) ||
          exportsOf(info).some((name) => !BACKEND_EXPORTS.has(name)) ||
          // a statement with no declaration (a side effect) stays where it ran
          (info.declares.size === 0 && info.exports.size === 0)),
    )
    const fqueue = [...seed]
    for (const info of fqueue) frontendKeep.add(info)
    while (fqueue.length > 0) {
      const info = fqueue.pop()
      if (info === undefined) continue
      const reads = readsFor(info, false)
      for (const name of reads.value) {
        if (movedLocals.has(name) && !info.declares.has(name)) continue
        const target = local(name)
        if (target !== undefined && !frontendKeep.has(target) && !isBackendStatement(target)) {
          frontendKeep.add(target)
          fqueue.push(target)
        }
      }
      for (const name of reads.type) {
        if (movedLocals.has(name)) continue
        const target = local(name)
        if (target !== undefined && !frontendKeep.has(target) && !isBackendStatement(target)) {
          frontendKeep.add(target)
          fqueue.push(target)
        }
      }
    }
    return { backendSet, frontendKeep }
  }
  let { backendSet, frontendKeep } = partition(new Set())
  const copies = (): StatementInfo[] =>
    [...frontendKeep].filter(
      (info) =>
        backendSet.has(info) &&
        !isBackendStatement(info) &&
        info.declares.size > 0 &&
        !isTypeDeclaration(info),
    )

  // Constant data both halves read moves to a module beside the route, with the declarations it
  // needs: one definition, which neither half's bundle can drift from.
  const shared = new Set<StatementInfo>()
  const sharedTypes = new Set<StatementInfo>()
  const sharedImports = new Set<string>()
  const unshared = new Map<StatementInfo, string>()
  if (options.sharedFile !== undefined) {
    interface Closure {
      readonly values: Set<StatementInfo>
      readonly types: Set<StatementInfo>
      readonly imports: Set<string>
    }
    /** Why `info` cannot move to the shared module, or `undefined` once it and what it needs are in `closure`. */
    const gather = (info: StatementInfo, closure: Closure): string | undefined => {
      if (closure.values.has(info) || shared.has(info)) return undefined
      const node = info.node
      const reads = new Set<string>()
      let blocker: string | undefined = ""
      if (
        !isBackendStatement(info) &&
        ts.isVariableStatement(node) &&
        (node.declarationList.flags & ts.NodeFlags.Const) !== 0 &&
        !hasModifier(ts, node, ts.SyntaxKind.DeclareKeyword)
      ) {
        blocker = undefined
        for (const declaration of node.declarationList.declarations) {
          blocker =
            ts.isIdentifier(declaration.name) && declaration.initializer !== undefined
              ? dataBlocker(ts, declaration.initializer, (name) => declaredBy.has(name), reads)
              : ""
          if (blocker !== undefined) break
        }
      }
      if (blocker !== undefined)
        return blocker !== "" && importedBy.has(blocker)
          ? `it reads the import "${blocker}"`
          : "it is not constant data"
      closure.values.add(info)
      for (const name of reads) {
        const target = declaredBy.get(name)
        const why = target === undefined ? undefined : gather(target, closure)
        if (why !== undefined) return `it reads "${name}", which ${why.slice(3)}`
      }
      for (const name of info.typeRefs) {
        const why = gatherType(name, closure)
        if (why !== undefined) return why
      }
      return undefined
    }
    const gatherType = (name: string, closure: Closure): string | undefined => {
      const local = declaredBy.get(name)
      if (local === undefined) {
        if (importedBy.has(name)) closure.imports.add(name)
        return undefined
      }
      if (!isTypeDeclaration(local)) {
        const why = gather(local, closure)
        return why === undefined ? undefined : `its type reads "${name}", which ${why.slice(3)}`
      }
      if (closure.types.has(local) || sharedTypes.has(local)) return undefined
      closure.types.add(local)
      for (const ref of [...local.typeRefs, ...local.valueRefs]) {
        const why = gatherType(ref, closure)
        if (why !== undefined) return why
      }
      return undefined
    }
    for (const info of copies()) {
      const closure: Closure = { values: new Set(), types: new Set(), imports: new Set() }
      const why = gather(info, closure)
      if (why !== undefined) {
        unshared.set(info, why)
        continue
      }
      for (const value of closure.values) shared.add(value)
      for (const type of closure.types) sharedTypes.add(type)
      for (const name of closure.imports) sharedImports.add(name)
    }
    if (shared.size > 0) ({ backendSet, frontendKeep } = partition(shared))
  }

  // A moved name the frontend still mentions: in a type it becomes `import type`; at runtime it is an
  // error the author has to resolve.
  const typeImports = new Set<string>()
  for (const info of frontendKeep) {
    if (isBackendStatement(info)) continue
    const reads = readsFor(info, false)
    for (const name of movedLocals) {
      if (info.declares.has(name)) continue
      if (reads.value.has(name))
        issues.push(`the frontend uses "${name}" at runtime, but it runs on the server only`)
      if (reads.type.has(name) || reads.value.has(name)) typeImports.add(name)
    }
  }
  for (const info of copies()) {
    const why = unshared.get(info)
    issues.push(
      `"${[...info.declares].join(", ")}" is needed by both halves and was copied into each${why === undefined ? "" : `, since ${why}`}; consider moving it to shared/`,
    )
  }

  const uses = (infos: Iterable<StatementInfo>, backend: boolean): Uses => {
    const value = new Set<string>()
    const type = new Set<string>()
    for (const info of infos) {
      const reads = readsFor(info, backend)
      for (const name of reads.value) value.add(name)
      for (const name of reads.type) type.add(name)
    }
    return { value, type }
  }
  const backendUses = uses(backendSet, true)
  const frontendUses = uses(frontendKeep, false)

  const semi = statements.some((info) => terminatorOf(sf, info.node) !== "") ? ";" : ""
  // The imports the split writes quote the way the file's own imports do.
  const firstImport = statements.find((info) => ts.isImportDeclaration(info.node))?.node
  const quote =
    firstImport !== undefined && ts.isImportDeclaration(firstImport)
      ? (firstImport.moduleSpecifier.getText(sf)[0] ?? '"')
      : '"'
  const sharedNames = [...shared].flatMap((info) => [...info.declares])
  const sharedSpecifier = (() => {
    const file = options.sharedFile ?? ""
    // The halves name the module the way the route names its other relative imports.
    const relative = statements.flatMap((info) =>
      ts.isImportDeclaration(info.node) &&
      ts.isStringLiteral(info.node.moduleSpecifier) &&
      info.node.moduleSpecifier.text.startsWith(".")
        ? [info.node.moduleSpecifier.text]
        : [],
    )
    const extension = relative
      .map((specifier) => /\.(ts|tsx|js|jsx)$/.exec(specifier)?.[1])
      .find((found) => found !== undefined)
    const suffix = extension === undefined ? "" : extension.startsWith("t") ? ".ts" : ".js"
    return `./${file.replace(/\.ts$/, "")}${suffix}`
  })()
  const sharedImport = (half: Uses): string[] => {
    const names = sharedNames
      .filter((name) => half.value.has(name) || half.type.has(name))
      .sort(codeUnitOrder)
    if (names.length === 0) return []
    const typeOnly = names.every((name) => !half.value.has(name))
    return [
      `\nimport ${typeOnly ? "type " : ""}{ ${names.join(", ")} } from ${quote}${sharedSpecifier}${quote}${semi}`,
    ]
  }
  // The page still exports what it exported, now from the shared module.
  const reexported = [...shared].flatMap((info) =>
    [...info.exports].flatMap(([local, names]) =>
      names.map((name) => (name === local ? local : `${local} as ${name}`)),
    ),
  )

  const backendTexts: string[] = []
  const frontendTexts: string[] = []
  let afterImports = 0
  let backendAfterImports = 0
  for (const info of statements) {
    const node = info.node
    if (ts.isImportDeclaration(node)) {
      const back = filterImport(ts, sf, node, backendUses, true)
      if (back !== undefined) backendTexts.push(node.importClause ? back : "")
      const front = filterImport(ts, sf, node, frontendUses, false)
      if (front !== undefined) frontendTexts.push(front)
      afterImports = frontendTexts.length
      backendAfterImports = backendTexts.length
      continue
    }
    if (isBackendStatement(info)) {
      if (
        ts.isExportDeclaration(node) &&
        exportsOf(info).some((name) => !BACKEND_EXPORTS.has(name))
      ) {
        backendTexts.push(filterExportList(ts, sf, node, (name) => BACKEND_EXPORTS.has(name)) ?? "")
        frontendTexts.push(
          filterExportList(ts, sf, node, (name) => !BACKEND_EXPORTS.has(name)) ?? "",
        )
        continue
      }
      if (exportsOf(info).some((name) => !BACKEND_EXPORTS.has(name))) {
        issues.push(
          `one statement exports both "${exportsOf(info).join('", "')}"; split it by hand`,
        )
      }
      backendTexts.push(info.text)
      continue
    }
    if (backendSet.has(info)) backendTexts.push(stripExport(ts, sf, info))
    if (frontendKeep.has(info)) frontendTexts.push(info.text)
  }
  // After the other imports: the nearest relative path sorts last.
  const frontendImports = sharedImport(frontendUses)
  if (reexported.length > 0)
    frontendImports.push(
      `\nexport { ${reexported.join(", ")} } from ${quote}${sharedSpecifier}${quote}${semi}`,
    )
  if (typeImports.size > 0)
    frontendImports.push(
      `\nimport type { ${[...typeImports].sort().join(", ")} } from ${quote}${backendSpecifier}${quote}${semi}`,
    )
  frontendTexts.splice(afterImports, 0, ...frontendImports)
  backendTexts.splice(backendAfterImports, 0, ...sharedImport(backendUses))
  // A JSX pragma counts only in the file's leading comments, and the backend half has no JSX.
  const pragmas = (ts.getLeadingCommentRanges(source, 0) ?? [])
    .map((range) => source.slice(range.pos, range.end))
    .filter((comment) => /@jsx/.test(comment))
  const lift = (text: string): string =>
    pragmas.reduce(
      (out, pragma) => out.replace(new RegExp(`${escapeRegExp(pragma)}[ \\t]*\\n?`), ""),
      text,
    )
  const frontend = lift(joinStatements(frontendTexts))
  let sharedText: string | undefined
  if (shared.size > 0) {
    const texts: string[] = []
    const typeUses: Uses = { value: new Set(), type: sharedImports }
    for (const info of statements) {
      if (ts.isImportDeclaration(info.node)) {
        const kept = filterImport(ts, sf, info.node, typeUses, true)
        if (kept !== undefined && info.node.importClause !== undefined) texts.push(kept)
      } else if (shared.has(info) || sharedTypes.has(info)) {
        texts.push(withExport(ts, sf, info))
      }
    }
    sharedText = lift(joinStatements(texts))
  }
  const result: SplitResult = {
    frontend: pragmas.length > 0 ? `${pragmas.join("\n")}\n${frontend}` : frontend,
    backend: lift(joinStatements(backendTexts)),
    moved: [...new Set(moved)].sort(),
    issues,
  }
  return sharedText === undefined ? result : { ...result, shared: sharedText }
}

/** A declaration the shared module holds is exported, so either half can import it. */
function withExport(ts: typeof TS, sf: TS.SourceFile, info: StatementInfo): string {
  if (hasModifier(ts, info.node, ts.SyntaxKind.ExportKeyword)) return info.text
  const at = info.node.getStart(sf) - info.node.getFullStart()
  return `${info.text.slice(0, at)}export ${info.text.slice(at)}`
}

/** A helper the backend half copies keeps its declaration; an `export` on it would add a backend export. */
function stripExport(ts: typeof TS, sf: TS.SourceFile, info: StatementInfo): string {
  if (info.exports.size === 0) return info.text
  const node = info.node
  const exportKeyword = (ts.canHaveModifiers(node) ? (ts.getModifiers(node) ?? []) : []).find(
    (m) => m.kind === ts.SyntaxKind.ExportKeyword,
  )
  if (exportKeyword === undefined) return info.text
  const start = exportKeyword.getStart(sf) - node.getFullStart()
  const end = exportKeyword.getEnd() - node.getFullStart()
  return info.text.slice(0, start) + info.text.slice(end).replace(/^\s+/, "")
}

/** `_middleware.ts`'s default export, as the `middleware` export of a `_layout.backend.ts`. */
export function middlewareSource(ts: typeof TS, source: string, fileName: string): string {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  let out = source
  // Edit from the end so earlier offsets stay valid.
  for (const node of [...sf.statements].reverse()) {
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      out = `${out.slice(0, node.getStart(sf))}export const middleware = ${node.expression.getText(sf)}${terminatorOf(sf, node)}${out.slice(node.getEnd())}`
    } else if (
      ts.isFunctionDeclaration(node) &&
      hasModifier(ts, node, ts.SyntaxKind.DefaultKeyword)
    ) {
      const modifiers = (ts.getModifiers(node) ?? []).filter(
        (m) => m.kind === ts.SyntaxKind.ExportKeyword || m.kind === ts.SyntaxKind.DefaultKeyword,
      )
      const first = modifiers[0]
      const last = modifiers[modifiers.length - 1]
      if (first === undefined || last === undefined) continue
      if (node.name === undefined) {
        const text = out
          .slice(last.getEnd(), node.getEnd())
          .replace(/^(\s*(?:async\s+)?function\s*\*?)\s*/, "$1 middleware")
        out = `${out.slice(0, first.getStart(sf))}export${text}${out.slice(node.getEnd())}`
      } else {
        out = `${out.slice(0, first.getStart(sf))}${out.slice(last.getEnd()).replace(/^\s+/, "")}`
        const semi = sf.statements.some((s) => terminatorOf(sf, s) !== "") ? ";" : ""
        out = `${out.trimEnd()}\nexport { ${node.name.text} as middleware }${semi}\n`
      }
    }
  }
  return out
}

/** Merge two backend modules: imports first (identical ones once), then the rest of each in order. */
export function mergeModules(ts: typeof TS, first: string, second: string): string {
  if (first.trim() === "") return second
  const split = (text: string): { imports: string[]; body: string[] } => {
    const sf = ts.createSourceFile("merge.ts", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
    const imports: string[] = []
    const body: string[] = []
    for (const node of sf.statements) {
      ;(ts.isImportDeclaration(node) ? imports : body).push(
        node.getFullText(sf).replace(/^\s*\n/, ""),
      )
    }
    return { imports, body }
  }
  const a = split(first)
  const b = split(second)
  const imports = [...new Set([...a.imports, ...b.imports].map((text) => text.trim()))]
  const body = [...a.body, ...b.body].map((text) => text.trim()).join("\n\n")
  return `${imports.join("\n")}${imports.length > 0 ? "\n\n" : ""}${body}\n`
}

// ---------------------------------------------------------------------------------------------------
// SFC script blocks
// ---------------------------------------------------------------------------------------------------

/** The `<script>` blocks of a Svelte/Vue file: their content range and whether it is the module script. */
export function scriptBlocks(
  source: string,
): Array<{ start: number; end: number; module: boolean; setup: boolean }> {
  const blocks: Array<{ start: number; end: number; module: boolean; setup: boolean }> = []
  // A closing tag ends at any space, slash or `>` after its name, as the compilers read it.
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script(?=[\s/>])[^>]*>/gi
  // A `<script>` written inside an HTML comment is prose, not a block; blank comments out, keeping offsets.
  const visible = source.replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "))
  for (const match of visible.matchAll(pattern)) {
    const attrs = match[1] ?? ""
    const start = (match.index ?? 0) + match[0].indexOf(">") + 1
    blocks.push({
      start,
      end: start + (match[2] ?? "").length,
      module: /\bmodule\b|context=["']module["']/.test(attrs),
      setup: /\bsetup\b/.test(attrs),
    })
  }
  return blocks
}

/** A replacement of the source between `start` and `end`. */
export interface TextEdit {
  start: number
  end: number
  text: string
}

/** `text` with every edit made, last offset first so the ones before it still point where they did. */
export function applyEdits(text: string, edits: TextEdit[]): string {
  let out = text
  for (const edit of edits.sort((a, b) => b.start - a.start))
    out = out.slice(0, edit.start) + edit.text + out.slice(edit.end)
  return out
}
