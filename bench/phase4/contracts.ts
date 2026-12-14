import { deepStrictEqual, ok } from "node:assert"
import { resolve } from "node:path"
import ts from "typescript"
import core from "../../packages/core/package.json" with { type: "json" }
import candidate from "../../packages/core2/package.json" with { type: "json" }

/** Check emitted declarations too, since a source export can disappear during emit. */
export function checkDeclarations(root: string) {
  deepStrictEqual(candidate.exports, core.exports)
  const entries = Object.values(core.exports)
  const files = (name: string) =>
    entries.map((entry) => resolve(root, "packages", name, entry.types))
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
  console.log(`Matched type and value exports across ${entries.length} package entries`)
}
if (import.meta.main) checkDeclarations(resolve(import.meta.dir, "../.."))
