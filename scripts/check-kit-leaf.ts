import { readFileSync, realpathSync } from "node:fs"
import { dirname, relative, resolve, sep } from "node:path"
import ts from "typescript"

function dependencies(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
  const edges: string[] = []
  function add(node: ts.Node | undefined) {
    if (!node || !ts.isStringLiteralLike(node)) throw Error(`Dynamic dependency in ${file}`)
    edges.push(node.text)
  }
  function visit(node: ts.Node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) add(node.moduleSpecifier)
    } else if (ts.isExternalModuleReference(node)) add(node.expression)
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal)
    else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    )
      add(node.arguments[0])
    ts.forEachChild(node, visit)
  }
  visit(source)
  for (const ref of [...source.referencedFiles, ...source.typeReferenceDirectives])
    edges.push(ref.fileName)
  return edges
}

/** Check every source file including unreachable modules and erased TypeScript edges. */
export function checkKitLeaf(directory: string, allowKit = false): number {
  const root = realpathSync(directory)
  const completed = new Set<string>()
  const pending = new Set<string>()
  function walk(path: string) {
    const file = realpathSync(path)
    if (!file.startsWith(root + sep)) throw Error(`Outside kit: ${path}`)
    if (completed.has(file)) return
    if (pending.has(file))
      throw Error(`Kit cycle: ${[...pending, file].map((p) => relative(root, p)).join(" -> ")}`)
    pending.add(file)
    for (const spec of dependencies(file)) {
      if (allowKit && /^@nifrajs\/kit(?:\/[a-z0-9-]+)*$/.test(spec)) continue
      if (!/^\.{1,2}\//.test(spec))
        throw Error(`External import in ${relative(root, file)}: ${spec}`)
      walk(resolve(dirname(file), spec))
    }
    pending.delete(file)
    completed.add(file)
  }
  for (const path of new Bun.Glob("**/*.{ts,tsx,js,jsx,mts,cts,mjs,cjs}").scanSync({
    cwd: root,
    dot: true,
    absolute: true,
    followSymlinks: true,
  }))
    walk(path)
  if (!completed.size) throw Error("Empty kit source tree")
  return completed.size
}

if (import.meta.main) {
  console.log(
    `kit leaf: ${checkKitLeaf(resolve(import.meta.dir, "../packages/kit/src"))} modules, no external imports or cycles`,
  )
  const edgeDir = resolve(import.meta.dir, "../packages/edge/src")
  console.log(
    `edge: ${checkKitLeaf(edgeDir, true)} modules, imports restricted to kit and local files`,
  )
}
