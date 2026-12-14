import { deepStrictEqual, ok } from "node:assert"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { isRecord } from "@nifrajs/utils"
import ts from "typescript"
/** Check emitted declarations too, since a source export can disappear during emit. */
export function checkDeclarations(root: string) {
  function manifest(name: string) {
    const path = resolve(root, "packages", name, "package.json")
    const pkg: unknown = JSON.parse(readFileSync(path, "utf8"))
    ok(isRecord(pkg) && isRecord(pkg.exports), path)
    return pkg.exports
  }
  const core = manifest("core")
  deepStrictEqual(manifest("core2"), core)
  const entries = Object.values(core)
  ok(entries.length > 0)
  const files = (name: string) =>
    entries.map((entry) => {
      ok(isRecord(entry) && typeof entry.types === "string")
      return resolve(root, "packages", name, entry.types)
    })
  const original = files("core")
  const next = files("core2")
  const program = ts.createProgram([...original, ...next], {
    target: ts.ScriptTarget.Latest,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
  })
  const checker = program.getTypeChecker()
  function bindings(path: string) {
    const source = program.getSourceFile(path)
    ok(source, `Missing ${path}`)
    const module = checker.getSymbolAtLocation(source)
    ok(module, `Missing module declaration in ${path}`)
    return checker
      .getExportsOfModule(module)
      .map((symbol) => {
        const target =
          symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
        return [
          symbol.name,
          Boolean(target.flags & ts.SymbolFlags.Type),
          Boolean(target.flags & ts.SymbolFlags.Value),
        ]
      })
      .sort(([a], [b]) => String(a).localeCompare(String(b)))
  }
  for (const [i, file] of original.entries())
    deepStrictEqual(bindings(next[i]!), bindings(file), file)
  function serverMembers(name: string) {
    const file = resolve(root, "packages", name, "dist/server/server.d.ts")
    const source = program.getSourceFile(file)
    ok(source, file)
    const server = source.statements.find(
      (statement): statement is ts.ClassDeclaration =>
        ts.isClassDeclaration(statement) && statement.name?.text === "Server",
    )
    ok(server, file)
    return server.members
      .filter((member) => !(ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Private))
      .map((member) => member.name?.getText(source) ?? "constructor")
      .sort()
  }
  deepStrictEqual(serverMembers("core2"), serverMembers("core"))
  console.log(`Matched type and value exports across ${entries.length} package entries`)
}
if (import.meta.main) checkDeclarations(resolve(import.meta.dir, "../.."))
