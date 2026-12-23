import { existsSync, realpathSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, resolve, sep } from "node:path"
import { pathToFileURL } from "node:url"
import ts from "typescript"
import type { DiscoveredProject } from "./discover.ts"

const require = createRequire(import.meta.url)

/** Whether nothing of the import is left at run time: `import type`, or every binding `type`. */
function erasedImport(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return false
  if (clause.isTypeOnly) return true
  const bindings = clause.namedBindings
  if (clause.name !== undefined || bindings === undefined || !ts.isNamedImports(bindings))
    return false
  return bindings.elements.length > 0 && bindings.elements.every((element) => element.isTypeOnly)
}

/** `export { type A, type B } from "x"` leaves nothing at run time either. */
function erasedExport(statement: ts.ExportDeclaration): boolean {
  if (statement.isTypeOnly) return true
  const clause = statement.exportClause
  if (clause === undefined || !ts.isNamedExports(clause)) return false
  return clause.elements.length > 0 && clause.elements.every((element) => element.isTypeOnly)
}

/** `import()` and `require()` load modules the static closure never sees. */
function loadsAtRunTime(node: ts.Node): boolean {
  if (
    ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))
  )
    return true
  return ts.forEachChild(node, (child) => (loadsAtRunTime(child) ? true : undefined)) === true
}

/**
 * Whether importing `absPath` runs only code from modules inside the pure subset. Importing runs a
 * module's whole import closure, so the module's own check says nothing about that.
 */
function closureIsPure(absPath: string, project: DiscoveredProject, seen: Set<string>): boolean {
  if (seen.has(absPath)) return true
  seen.add(absPath)
  const module = project.pureModules.find((candidate) => candidate.absPath === absPath)
  if (module === undefined) return false
  const source = ts.createSourceFile(module.relPath, module.content, ts.ScriptTarget.Latest, true)
  if (loadsAtRunTime(source)) return false
  return source.statements.every((statement) => {
    if (ts.isImportDeclaration(statement)) {
      if (erasedImport(statement.importClause)) return true
    } else if (ts.isExportDeclaration(statement)) {
      if (erasedExport(statement) || statement.moduleSpecifier === undefined) return true
    } else return true
    const specifier = statement.moduleSpecifier
    if (specifier === undefined || !ts.isStringLiteral(specifier)) return false
    if (specifier.text.startsWith("@nifrajs/")) return true
    if (!specifier.text.startsWith(".")) return false
    const base = resolve(dirname(absPath), specifier.text)
    // TypeScript sources are imported under `.js` names; a real file of that name wins, as in Bun.
    const stem = existsSync(base) ? base : base.replace(/\.[mc]?jsx?$/, "")
    const target = [base, `${stem}.ts`, `${stem}.tsx`, resolve(base, "index.ts")].find((path) =>
      project.pureModules.some((candidate) => candidate.absPath === path),
    )
    return target !== undefined && closureIsPure(target, project, seen)
  })
}

/** Imports the project's pure modules as they are on disk now. */
export function createModuleImporter(
  project: DiscoveredProject,
): (absPath: string) => Promise<Record<string, unknown> | undefined> {
  // The runtime keeps a module after its first import; a second run must see the edited file.
  // Which spelling keys the cache depends on the loaders installed: match the given and real paths.
  const roots = [project.cwd, realpathSync(project.cwd)].map((root) => `${root}${sep}`)
  for (const key of Object.keys(require.cache))
    if (roots.some((root) => key.startsWith(root)) && !key.includes(`${sep}node_modules${sep}`))
      delete require.cache[key]

  const cache = new Map<string, Record<string, unknown> | undefined>()
  return async (absPath: string) => {
    if (cache.has(absPath)) return cache.get(absPath)
    let loaded: Record<string, unknown> | undefined
    if (closureIsPure(absPath, project, new Set())) {
      try {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: ES module namespace objects are always plain records of string export names.
        loaded = (await import(pathToFileURL(absPath).href)) as Record<string, unknown>
      } catch {
        loaded = undefined
      }
    }
    cache.set(absPath, loaded)
    return loaded
  }
}
