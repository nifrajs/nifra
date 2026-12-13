import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import ts from "typescript"

const root = resolve(import.meta.dir, "../../..")
const entries = [
  "capabilities",
  "assurance",
  "diff",
  "manifest",
  "reflection",
  "evidence",
  "durable-adapters",
  "channel",
  "classification",
  "effect-scope",
  "data",
  "file-type",
  "open-resolved",
  "range",
  "seo",
  "transport-codec",
  "transport-codec-rich",
  "wire",
  "single-copy",
  "static-file",
  "causality",
  "ledger",
  "idempotency",
  "canonical-json",
  "effect-lifecycle",
]

function exportsOf(file: string) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
  const names: string[] = []
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node)) {
      if (!node.exportClause || !ts.isNamedExports(node.exportClause))
        throw Error(`Expected named exports in ${file}`)
      for (const item of node.exportClause.elements)
        names.push((item.isTypeOnly || node.isTypeOnly ? "type " : "") + item.name.text)
    } else if (
      ts.canHaveModifiers(node) &&
      ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
    ) {
      if (ts.isVariableStatement(node)) {
        for (const item of node.declarationList.declarations) names.push(item.name.getText())
      } else if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node))
        names.push(`type ${node.name.text}`)
      else if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) && node.name)
        names.push(node.name.text)
      else throw Error(`Unclassified export in ${file}: ${node.getText()}`)
    }
  }
  return names.sort()
}

for (const name of entries) {
  test(`core2 preserves ${name} value and type exports`, () => {
    const original = exportsOf(resolve(root, "packages/core/src", `${name}.ts`))
    expect(original.length).toBeGreaterThan(0)
    expect(exportsOf(resolve(root, "packages/core2/src", `${name}.ts`))).toEqual(original)
  })
}
