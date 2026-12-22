/**
 * Whether a route's handler really answers with a given helper. Matching parameter names does not
 * show that: a proof about an unrelated function says nothing about the route.
 *
 * The handler is read against a small grammar with no calls, assignments or other writes besides
 * the helper call itself, so nothing can change what reaches the helper or what it returned. A
 * handler outside the grammar leaves its route unproved.
 */
import { existsSync, realpathSync } from "node:fs"
import { dirname, resolve } from "node:path"
import ts from "typescript"
import type { DiscoveredModule, DiscoveredProject } from "./discover.ts"

export interface BoundRoute {
  readonly method: string
  readonly path: string
  /** `file:line:col` of the registration, as the running app reports it. */
  readonly site: string
  /** The request property the route's input schema validates. */
  readonly location: "body" | "query" | "params"
}

/** The names under which `source` can call `exportName` of `helper`. */
function localNames(
  source: ts.SourceFile,
  sourcePath: string,
  helper: DiscoveredModule,
  exportName: string,
): ReadonlySet<string> {
  const names = new Set<string>()
  if (sourcePath === helper.absPath) names.add(exportName)
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier))
      continue
    const specifier = statement.moduleSpecifier.text
    if (!specifier.startsWith(".")) continue
    const target = resolve(dirname(sourcePath), specifier)
    const stem = target.replace(/\.js$/, "")
    if (target !== helper.absPath && `${stem}.ts` !== helper.absPath) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements)
      if ((element.propertyName ?? element.name).text === exportName) names.add(element.name.text)
  }
  return names
}

/** Declarations of `names` other than imports: any of them could stand in for the helper. */
function declarationCount(source: ts.SourceFile, names: ReadonlySet<string>): number {
  let count = 0
  const visit = (node: ts.Node): void => {
    if (
      (ts.isVariableDeclaration(node) ||
        ts.isParameter(node) ||
        ts.isBindingElement(node) ||
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isClassDeclaration(node)) &&
      node.name !== undefined &&
      ts.isIdentifier(node.name) &&
      names.has(node.name.text)
    )
      count++
    ts.forEachChild(node, visit)
  }
  visit(source)
  return count
}

/** Evaluating `node` can change nothing: no call, no write. */
function isPure(node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) ||
    ts.isNewExpression(node) ||
    ts.isTaggedTemplateExpression(node) ||
    ts.isAwaitExpression(node) ||
    ts.isDeleteExpression(node) ||
    ts.isPostfixUnaryExpression(node) ||
    ts.isFunctionLike(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken ||
        node.operator === ts.SyntaxKind.MinusMinusToken)) ||
    (ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment)
  )
    return false
  return ts.forEachChild(node, (child) => (isPure(child) ? undefined : true)) !== true
}

/** A response constructed with a 4xx or 5xx status is not the helper's to answer for. */
function isErrorResponse(node: ts.Expression): boolean {
  let init: ts.Expression | undefined
  if (ts.isNewExpression(node) && node.expression.getText() === "Response")
    init = node.arguments?.[1]
  else if (ts.isCallExpression(node) && node.expression.getText() === "Response.json")
    init = node.arguments[1]
  if (init === undefined || !ts.isObjectLiteralExpression(init)) return false
  if (init.properties.some(ts.isSpreadAssignment)) return false
  return init.properties.some(
    (property) =>
      ts.isPropertyAssignment(property) &&
      property.name.getText() === "status" &&
      ts.isNumericLiteral(property.initializer) &&
      /^[45]\d\d$/.test(property.initializer.text),
  )
}

/** What the handler's names stand for. */
interface Scope {
  readonly context: string | undefined
  /** Names for the validated request object. */
  readonly inputs: Set<string>
  /** Names for one of its fields, mapped to that field. */
  readonly fields: Map<string, string>
  /** Names holding the helper's result. */
  readonly results: Set<string>
  helperReturns: number
}

function isInput(node: ts.Expression, scope: Scope, location: string): boolean {
  if (ts.isIdentifier(node)) return scope.inputs.has(node.text)
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === scope.context &&
    node.name.text === location
  )
}

function fieldOf(node: ts.Expression, scope: Scope, location: string): string | undefined {
  if (ts.isIdentifier(node)) return scope.fields.get(node.text)
  return ts.isPropertyAccessExpression(node) && isInput(node.expression, scope, location)
    ? node.name.text
    : undefined
}

interface Target {
  readonly names: ReadonlySet<string>
  readonly params: readonly string[]
  readonly location: string
}

/** A call of the helper whose arguments are the request values its parameters name. */
function isHelperCall(node: ts.Expression, scope: Scope, target: Target): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false
  if (!target.names.has(node.expression.text)) return false
  if (node.arguments.length !== target.params.length) return false
  return node.arguments.every(
    (argument, index) => fieldOf(argument, scope, target.location) === target.params[index],
  )
}

/** A declared name stops meaning what an outer scope gave it. The context cannot be redeclared. */
function declare(name: string, scope: Scope): boolean {
  if (name === scope.context) return false
  scope.inputs.delete(name)
  scope.fields.delete(name)
  scope.results.delete(name)
  return true
}

/** Record `const` bindings of the request or of the helper's result; refuse anything else. */
function bind(statement: ts.VariableStatement, scope: Scope, target: Target): boolean {
  if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) return false
  return statement.declarationList.declarations.every(({ name, initializer }) => {
    if (initializer === undefined) return false
    if (ts.isObjectBindingPattern(name)) {
      if (!isInput(initializer, scope, target.location)) return false
      return name.elements.every((element) => {
        const key = element.propertyName ?? element.name
        if (element.dotDotDotToken !== undefined || element.initializer !== undefined) return false
        if (!ts.isIdentifier(element.name) || !ts.isIdentifier(key)) return false
        if (!declare(element.name.text, scope)) return false
        scope.fields.set(element.name.text, key.text)
        return true
      })
    }
    if (!ts.isIdentifier(name)) return false
    if (isHelperCall(initializer, scope, target)) {
      if (!declare(name.text, scope)) return false
      scope.results.add(name.text)
      return true
    }
    const field = fieldOf(initializer, scope, target.location)
    if (field === undefined || !declare(name.text, scope)) return false
    scope.fields.set(name.text, field)
    return true
  })
}

/** Whether `statement` is in the grammar, and whether control never continues past it. */
function read(
  statement: ts.Statement,
  scope: Scope,
  target: Target,
): { readonly ok: boolean; readonly ends: boolean } {
  const refused = { ok: false, ends: false }
  if (ts.isEmptyStatement(statement)) return { ok: true, ends: false }
  if (ts.isThrowStatement(statement)) return { ok: true, ends: true }
  if (ts.isReturnStatement(statement)) {
    const value = statement.expression
    if (value === undefined) return refused
    if (
      isHelperCall(value, scope, target) ||
      (ts.isIdentifier(value) && scope.results.has(value.text))
    ) {
      scope.helperReturns++
      return { ok: true, ends: true }
    }
    return { ok: isErrorResponse(value), ends: true }
  }
  if (ts.isVariableStatement(statement)) return { ok: bind(statement, scope, target), ends: false }
  if (ts.isBlock(statement)) {
    // What a block declares ends with it.
    const own: Scope = {
      context: scope.context,
      inputs: new Set(scope.inputs),
      fields: new Map(scope.fields),
      results: new Set(scope.results),
      helperReturns: 0,
    }
    let ends = false
    for (const inner of statement.statements) {
      const outcome = read(inner, own, target)
      if (!outcome.ok) return refused
      ends ||= outcome.ends
    }
    scope.helperReturns += own.helperReturns
    return { ok: true, ends }
  }
  if (ts.isIfStatement(statement)) {
    if (!isPure(statement.expression)) return refused
    const then = read(statement.thenStatement, scope, target)
    const other =
      statement.elseStatement === undefined
        ? { ok: true, ends: false }
        : read(statement.elseStatement, scope, target)
    return { ok: then.ok && other.ok, ends: then.ends && other.ends }
  }
  return refused
}

/** The handler's scope from its parameter: `c`, or `{ body }`. */
function scopeOf(
  handler: ts.ArrowFunction | ts.FunctionExpression,
  location: string,
): Scope | undefined {
  const inputs = new Set<string>()
  let context: string | undefined
  const [parameter, ...rest] = handler.parameters
  if (rest.length > 0) return undefined
  if (parameter !== undefined) {
    if (ts.isIdentifier(parameter.name)) context = parameter.name.text
    else if (ts.isObjectBindingPattern(parameter.name)) {
      for (const element of parameter.name.elements) {
        const key = element.propertyName ?? element.name
        if (ts.isIdentifier(key) && key.text === location && ts.isIdentifier(element.name))
          inputs.add(element.name.text)
      }
    } else return undefined
  }
  return { context, inputs, fields: new Map(), results: new Set(), helperReturns: 0 }
}

function answersWithHelper(
  handler: ts.ArrowFunction | ts.FunctionExpression,
  target: Target,
): boolean {
  const scope = scopeOf(handler, target.location)
  if (scope === undefined) return false
  if (!ts.isBlock(handler.body)) return isHelperCall(handler.body, scope, target)
  const outcome = read(handler.body, scope, target)
  // Falling off the end would answer with `undefined`.
  return outcome.ok && outcome.ends && scope.helperReturns > 0
}

/** The module and line a `file:line:col` site names. */
function locate(
  project: DiscoveredProject,
  site: string,
): { readonly module: DiscoveredModule; readonly line: number } | undefined {
  const match = /^(.*):(\d+):\d+$/.exec(site)
  if (match === null) return undefined
  const file = match[1]!.replace(/^file:\/\//, "")
  if (!existsSync(file)) return undefined
  const real = realpathSync(file)
  const module = project.modules.find(
    (candidate) => existsSync(candidate.absPath) && realpathSync(candidate.absPath) === real,
  )
  return module === undefined ? undefined : { module, line: Number(match[2]) - 1 }
}

/**
 * Whether the registration at `route.site` has a handler whose every successful answer is
 * `helper.exportName(...)` applied to the request values of the same names.
 */
export function routeAnswersWith(
  project: DiscoveredProject,
  route: BoundRoute,
  helper: DiscoveredModule,
  exportName: string,
  params: readonly string[],
): boolean {
  const found = locate(project, route.site)
  if (found === undefined) return false
  const { module, line } = found
  const source = ts.createSourceFile(
    module.relPath,
    module.content,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  )
  const names = localNames(source, module.absPath, helper, exportName)
  if (names.size === 0) return false
  if (declarationCount(source, names) !== (module.absPath === helper.absPath ? 1 : 0)) return false
  const method = route.method.toLowerCase()
  const target: Target = { names, params, location: route.location }
  const lineOf = (node: ts.Node) => source.getLineAndCharacterOfPosition(node.getStart()).line
  let handler: ts.Expression | undefined
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === method &&
      lineOf(node.expression.name) <= line &&
      line <= source.getLineAndCharacterOfPosition(node.getEnd()).line
    ) {
      const path = node.arguments[0]
      // A group prefixes the written path, so the reported one ends with it.
      if (path !== undefined && ts.isStringLiteral(path) && route.path.endsWith(path.text))
        handler = node.arguments.at(-1)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return (
    handler !== undefined &&
    (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) &&
    answersWithHelper(handler, target)
  )
}
