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
  // The route execution compiler calls runBare and runContextlessBare on the instance.
  "bare-runner": ["contextlessBareError"],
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

const moved = new Set(Object.values(lanes).flat())

function binding(name: string) {
  return `kernel${name.charAt(0).toUpperCase()}${name.slice(1)}`
}

// A direct call preserves the receiver without a second method frame or a bound closure.
function rewrite(node: ts.Node, receiver: "state" | "this") {
  const edits: { start: number; end: number; text: string }[] = []
  const base = node.getStart()
  let usesState = false
  function visit(child: ts.Node) {
    if (child.kind === ts.SyntaxKind.ThisKeyword) {
      usesState = true
      const access = child.parent
      if (ts.isPropertyAccessExpression(access) && moved.has(access.name.text)) {
        const call = access.parent
        if (
          !ts.isCallExpression(call) ||
          call.expression !== access ||
          call.questionDotToken ||
          access.questionDotToken
        )
          throw Error(`Expected direct private call: ${access.getText()}`)
        const types = call.typeArguments?.map((type) => type.getText())
        const generics = types ? `<R,Ctx,HookOutput,${types.join(",")}>` : ""
        edits.push({
          start: child.getStart() - base,
          end: call.arguments.pos - base,
          text: `${binding(access.name.text)}${generics}(${receiver}${call.arguments.length ? "," : ""}`,
        })
      } else if (receiver === "state")
        edits.push({ start: child.getStart() - base, end: child.end - base, text: receiver })
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  let code = node.getText()
  for (const { start, end, text } of edits.reverse())
    code = code.slice(0, start) + text + code.slice(end)
  return { code, usesState }
}

// A terminal first path slash leaves no bytes to scan for a query or fragment.
function specializeRootPath(body: string) {
  const branch = "if (start === -1) {"
  const pathStart =
    'const start = schemeEnd === -1 ? rawUrl.indexOf("/") : rawUrl.indexOf("/", schemeEnd + 3)'
  if (!body.includes(pathStart) || body.split(branch).length !== 2)
    throw Error("Review the routeAndRun URL split before specializing the root path")
  return body.replace(branch, "if (start === -1 || start === rawUrl.length - 1) {")
}

// Keep ctx out of the synchronous runner's closure environment. Each promise still
// captures its own request when the asynchronous branch is actually taken.
function liftContinuations(body: string) {
  const prefix = "function build()"
  const file = ts.createSourceFile("lifecycle.ts", prefix + body, ts.ScriptTarget.Latest, true)
  const factory = file.statements[0]
  const result = factory && ts.isFunctionDeclaration(factory) && factory.body?.statements.at(-1)
  const runner = result && ts.isReturnStatement(result) && result.expression
  if (!runner || !ts.isArrowFunction(runner) || !ts.isBlock(runner.body))
    throw Error("Expected a single-hook runner")
  const pending = new Set(["derived", "early", "handlerPromise", "transformed"])
  const helpers: string[] = []
  const edits: { start: number; end: number; text: string }[] = []
  for (const branch of runner.body.statements) {
    if (!ts.isIfStatement(branch) || !ts.isBlock(branch.thenStatement)) continue
    const [statement] = branch.thenStatement.statements
    if (!statement || !ts.isReturnStatement(statement)) continue
    const call = statement.expression
    if (
      !call ||
      !ts.isCallExpression(call) ||
      !ts.isPropertyAccessExpression(call.expression) ||
      call.expression.name.text !== "then"
    )
      continue
    const name = call.expression.expression.getText()
    if (!pending.delete(name)) throw Error("Unexpected single-hook continuation: " + name)
    const resume = "resume" + name.charAt(0).toUpperCase() + name.slice(1)
    helpers.push(
      `const ${resume} = (${name}: Promise<unknown>, ctx: RawContext): Promise<Response> => ${call.getText()}`,
    )
    edits.push({ start: call.getStart(), end: call.end, text: `${resume}(${name}, ctx)` })
  }
  if (pending.size) throw Error("Missing single-hook continuations: " + [...pending].join(", "))
  let code = file.text
  for (const { start, end, text } of edits.reverse())
    code = code.slice(0, start) + text + code.slice(end)
  const early = `if (early instanceof Promise) {
        return resumeEarly(early, ctx)
      }
      if (early !== undefined) return kernelRespondFused(state,early, ctx)`
  if (!code.includes(early)) throw Error("Review the single-hook early return")
  code = code.replace(
    early,
    `if (early !== undefined) {
        if (early instanceof Promise) return resumeEarly(early, ctx)
        return kernelRespondFused(state,early, ctx)
      }`,
  )
  const at = result.getStart()
  return code.slice(prefix.length, at) + helpers.join("\n") + "\n" + code.slice(at)
}

function extract(method: ts.MethodDeclaration) {
  if (!method.body || !method.type) throw Error(method.getText().slice(0, 100))
  const { code, usesState } = rewrite(method.body, "state")
  const name = method.name.getText()
  let body = code
  if (name === "routeAndRun") body = specializeRootPath(code)
  if (name === "buildFusedLifecycleWebSingle") body = liftContinuations(code)
  const types = method.typeParameters?.map((t) => t.getText()) ?? []
  const params = method.parameters.map((p) => p.getText())
  const generics = ["R extends Registry", "Ctx", "HookOutput", ...types]
  const inputs = [`${usesState ? "state" : "_state"}: Server<R,Ctx,HookOutput>`, ...params]
  return `export function ${binding(method.name.getText())}<${generics.join(",")}>(${inputs.join(",")}):${method.type.getText()}${body}`
}

function importsExcept(current?: string) {
  return Object.entries(lanes)
    .filter(([lane]) => lane !== current)
    .map(([lane, names]) => `import {${names.map(binding).join(",")}} from "./${lane}.ts"`)
    .join("\n")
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
  const imports = [header, importsExcept()]
  for (const [lane, names] of Object.entries(lanes)) {
    const parts = [header, importsExcept(lane), 'import type { Server } from "./server.ts"']
    for (const name of names) {
      const method = facade.members.find(
        (m): m is ts.MethodDeclaration => ts.isMethodDeclaration(m) && m.name.getText() === name,
      )
      if (!method) throw Error(`Missing method ${name}`)
      if (!method.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword))
        throw Error(`Cannot remove public method ${name}`)
      parts.push(extract(method))
    }
    const file = join(dirname(path), `${lane}.ts`)
    files.push(file)
    writeFileSync(file, parts.join("\n"))
  }
  const members = ["declare private readonly serverIdentity: void"]
  for (const member of facade.members) {
    if (ts.isMethodDeclaration(member) && moved.has(member.name.getText())) continue
    const { code } = rewrite(member, "this")
    members.push(code.replace(/^(declare )?private /, "/** @internal */\n$1"))
  }
  const intro = facade.getText().slice(0, facade.members.pos - facade.getStart())
  writeFileSync(
    path,
    [...imports, keep, intro, ...members, "}", source.text.slice(facade.end)].join("\n"),
  )
  prune(files)
}
