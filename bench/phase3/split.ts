import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import ts from "typescript"

const lanes: Record<string, string[]> = {
  registration: ["route", "prefixed", "prepareRoute"],
  binding: ["bindFusedRuntime"],
  dispatch: [
    "fetchSource",
    "fetchSourceInner",
    "fetchMatched",
    "fetchMatchedHooked",
    "fetchMatchedHookedInner",
    "fetchMatchedInner",
    "dispatch",
    "trustedPlatform",
    "deriveClientIp",
  ],
  admission: ["admitGated", "runAdmitted", "firstMountUnder"],
  routing: ["routeAndRun", "fetchMount", "runFetchMount", "callFetchMount"],
  "matched-runner": ["runMatched", "runMatchedLanes"],
  "bare-runner": ["runContextlessBare", "contextlessBareError", "runBare"],
  "fused-runners": ["buildFusedWeb", "respondFused", "buildFusedBodyWeb"],
  "fused-body": ["buildFusedBodyRunner", "buildFusedQueryWeb"],
  "fused-stages": ["fusedWebStages"],
  "fused-lifecycle": ["buildFusedLifecycleWebSingle", "buildFusedLifecycleWeb"],
  "node-stages": ["fusedNodeStages"],
  "node-runner": ["buildFusedLifecycleRunner"],
  "fused-errors": [
    "fusedWebFail",
    "fusedWebRouteFail",
    "fusedFail",
    "respondHooks",
    "bareError",
    "internalErrorResponse",
  ],
  native: ["compileBunNativeHandler"],
}

function prune(files: string[]) {
  const service = ts.createLanguageService({
    getCompilationSettings: () => ({
      target: ts.ScriptTarget.ESNext,
      module: ts.ModuleKind.ESNext,
      noLib: true,
      noResolve: true,
    }),
    getScriptFileNames: () => files,
    getScriptVersion: () => "1",
    getScriptSnapshot: (path) => ts.ScriptSnapshot.fromString(readFileSync(path, "utf8")),
    getCurrentDirectory: () => process.cwd(),
    getDefaultLibFileName: ts.getDefaultLibFilePath,
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
  })
  try {
    for (const fileName of files) {
      let text = readFileSync(fileName, "utf8")
      for (const edit of service.organizeImports(
        { type: "file", fileName, mode: ts.OrganizeImportsMode.RemoveUnused },
        {},
        {},
      )) {
        for (const { span, newText } of [...edit.textChanges].reverse())
          text = text.slice(0, span.start) + newText + text.slice(span.start + span.length)
      }
      writeFileSync(fileName, text)
    }
  } finally {
    service.dispose()
  }
}

function sourceOf(file: string) {
  return ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
}

function extract(method: ts.MethodDeclaration, source: ts.SourceFile) {
  const body = method.body
  if (!body || !method.type) throw Error(method.getText().slice(0, 100))
  const name = method.name.getText()
  const types = method.typeParameters?.map((t) => t.getText()) ?? []
  const params = method.parameters.map((p) => p.getText())
  const args = method.parameters.map((p) => p.name.getText())
  const begin = body.getStart()
  let code = body.getText()
  const edits: number[] = []
  function visit(node: ts.Node) {
    if (node.kind === ts.SyntaxKind.ThisKeyword) edits.push(node.getStart(source) - begin)
    ts.forEachChild(node, visit)
  }
  visit(body)
  for (const pos of edits.reverse()) code = `${code.slice(0, pos)}state${code.slice(pos + 4)}`
  const generics = ["R extends Registry", "Ctx", "HookOutput", ...types]
  const inputs = [`${edits.length ? "state" : "_state"}: Server<R,Ctx,HookOutput>`, ...params]
  const signature =
    "export function " +
    name +
    "<" +
    generics.join(",") +
    ">(" +
    inputs.join(",") +
    "):" +
    method.type.getText()
  return {
    fn: signature + code,
    delegate: `{ return ${name}(${["this", ...args].join(",")}) }`,
  }
}

// Only share lexical bindings. Moving mutable bindings across an assignment changes ESM semantics.
function bindings(source: ts.SourceFile, facade: ts.ClassDeclaration) {
  const kernel = ['import type { Server } from "./server.ts"']
  const keep: string[] = []
  const imports: string[] = []
  const exposed: string[] = []
  for (const statement of source.statements) {
    if (statement === facade) break
    let text = statement.getText()
    // The original stack probe knew only server.ts. Route registration now spans three modules.
    if (text.startsWith("const captureCallerSite =")) {
      text = text.replace(
        /frame\.startsWith\(`\$\{SERVER_MODULE_PATH\}:`\)/,
        '[SERVER_MODULE_PATH, SERVER_MODULE_PATH.replace(/kernel([.][tj]s)$/, "server$1"), SERVER_MODULE_PATH.replace(/kernel([.][tj]s)$/, "registration$1")].some(path => frame.startsWith(path + ":"))',
      )
    }
    if (
      ts.isExportDeclaration(statement) ||
      /^(let wsChanges|let resolvedTargets|function mountLeadsBack)\b/.test(text)
    ) {
      keep.push(text)
      continue
    }
    if (ts.isImportDeclaration(statement)) {
      kernel.push(text)
      const clause = statement.importClause
      const named = clause?.namedBindings
      if (!named || !ts.isNamedImports(named)) throw Error(text)
      const names = named.elements.map(
        (e) => (clause?.isTypeOnly || e.isTypeOnly ? "type " : "") + e.name.text,
      )
      imports.push(...names)
      kernel.push(`export {${names.join(",")}}`)
      continue
    }
    if (ts.isExpressionStatement(statement)) {
      kernel.push(text)
      continue
    }
    const key = ts.isVariableStatement(statement)
      ? statement.declarationList.declarations[0]?.name.getText()
      : ts.isTypeAliasDeclaration(statement) ||
          ts.isInterfaceDeclaration(statement) ||
          ts.isFunctionDeclaration(statement) ||
          ts.isClassDeclaration(statement)
        ? statement.name?.getText()
        : undefined
    if (!key) throw Error(text.slice(0, 90))
    const binding =
      (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)
        ? "type "
        : "") + key
    imports.push(binding)
    if (text.startsWith("export ")) exposed.push(binding)
    kernel.push((text.startsWith("export ") ? "" : "export ") + text)
  }
  keep.push(`export {${exposed.join(",")}} from "./kernel.ts"`)
  return {
    kernel: kernel.join("\n"),
    keep: keep.join("\n"),
    header: `import { ${imports.join(", ")} } from "./kernel.ts"\n`,
  }
}

/** Split the measured methods without changing the class instance or adding a state wrapper. */
export function splitServer(path: string) {
  const source = sourceOf(path)
  const facade = source.statements.find(
    (s): s is ts.ClassDeclaration => ts.isClassDeclaration(s) && s.name?.text === "Server",
  )
  if (!facade) throw Error("Missing Server")
  const { kernel, keep, header } = bindings(source, facade)
  const files = [path]
  writeFileSync(join(dirname(path), "kernel.ts"), kernel)
  const imports = [header]
  const replacements = new Map<string, string>()
  for (const [lane, names] of Object.entries(lanes)) {
    const parts = [header, 'import type { Server } from "./server.ts"']
    for (const name of names) {
      const method = facade.members.find(
        (m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && m.name.getText() === name,
      )
      if (!method) throw Error(`Missing method ${name}`)
      const { fn, delegate } = extract(method, source)
      parts.push(fn)
      replacements.set(name, delegate)
    }
    imports.push(`import {${names.join(",")}} from "./${lane}.ts"`)
    const file = join(dirname(path), `${lane}.ts`)
    files.push(file)
    writeFileSync(file, parts.join("\n"))
  }
  const members = ["declare private readonly serverIdentity: void"]
  for (const member of facade.members) {
    let code = member.getText()
    const replacement = replacements.get(member.name?.getText() ?? "")
    if (replacement && ts.isMethodDeclaration(member) && member.body)
      code = code.slice(0, member.body.getStart() - member.getStart()) + replacement
    members.push(code.replace(/^(declare )?private /, "/** @internal */\n$1"))
  }
  const intro = facade.getText().slice(0, facade.members.pos - facade.getStart())
  writeFileSync(
    path,
    [...imports, keep, intro, ...members, "}", source.text.slice(facade.end)].join("\n"),
  )
  prune(files)
}
