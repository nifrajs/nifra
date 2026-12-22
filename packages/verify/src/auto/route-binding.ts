/**
 * Whether a route's handler really answers with a given helper. Matching parameter names does not
 * show that: a proof about an unrelated function says nothing about the route.
 */
import { dirname, resolve } from "node:path"
import ts from "typescript"
import type { DiscoveredModule, DiscoveredProject } from "./discover.ts"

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
    if (target !== helper.absPath && `${target}.ts` !== helper.absPath) continue
    const bindings = statement.importClause?.namedBindings
    if (bindings === undefined || !ts.isNamedImports(bindings)) continue
    for (const element of bindings.elements)
      if ((element.propertyName ?? element.name).text === exportName) names.add(element.name.text)
  }
  return names
}

/** A call of the helper whose arguments are the request values its parameters name. */
function isHelperCall(
  node: ts.Expression,
  names: ReadonlySet<string>,
  params: readonly string[],
): boolean {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return false
  if (!names.has(node.expression.text) || node.arguments.length !== params.length) return false
  return node.arguments.every((argument, index) => {
    if (ts.isIdentifier(argument)) return argument.text === params[index]
    return ts.isPropertyAccessExpression(argument) && argument.name.text === params[index]
  })
}

/** A response that states an error status is not the helper's to answer for. */
function isErrorResponse(node: ts.Expression): boolean {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return false
  return (node.arguments ?? []).some((argument) =>
    /\bstatus\s*:\s*[45]\d\d\b|^[45]\d\d$/.test(argument.getText()),
  )
}

function answersWithHelper(
  handler: ts.ArrowFunction | ts.FunctionExpression,
  names: ReadonlySet<string>,
  params: readonly string[],
): boolean {
  if (!ts.isBlock(handler.body)) return isHelperCall(handler.body, names, params)
  const results = new Set<string>()
  let helperReturns = 0
  let otherReturns = 0
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node)) return
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined &&
      (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const) !== 0 &&
      isHelperCall(node.initializer, names, params)
    )
      results.add(node.name.text)
    if (ts.isReturnStatement(node)) {
      const value = node.expression
      if (value === undefined) otherReturns++
      else if (
        isHelperCall(value, names, params) ||
        (ts.isIdentifier(value) && results.has(value.text))
      )
        helperReturns++
      else if (!isErrorResponse(value)) otherReturns++
    }
    ts.forEachChild(node, visit)
  }
  ts.forEachChild(handler.body, visit)
  return helperReturns > 0 && otherReturns === 0
}

/**
 * Whether some backend module registers `method path` with a handler whose every successful answer
 * is `helper.exportName(...)` applied to the request values of the same names.
 */
export function routeAnswersWith(
  project: DiscoveredProject,
  route: { readonly method: string; readonly path: string },
  helper: DiscoveredModule,
  exportName: string,
  params: readonly string[],
): boolean {
  const method = route.method.toLowerCase()
  return project.modules.some((module) => {
    if (module.target !== "backend" || !module.content.includes(route.path)) return false
    const source = ts.createSourceFile(
      module.relPath,
      module.content,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    )
    const names = localNames(source, module.absPath, helper, exportName)
    if (names.size === 0) return false
    let bound = false
    const visit = (node: ts.Node): void => {
      if (bound) return
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === method
      ) {
        const path = node.arguments[0]
        const handler = node.arguments.at(-1)
        if (
          path !== undefined &&
          ts.isStringLiteral(path) &&
          path.text === route.path &&
          handler !== undefined &&
          (ts.isArrowFunction(handler) || ts.isFunctionExpression(handler)) &&
          answersWithHelper(handler, names, params)
        )
          bound = true
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
    return bound
  })
}
