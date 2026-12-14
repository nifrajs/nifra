import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import ts from "typescript"

const root = resolve(import.meta.dir, "../../..")
const entries = [
  "effect-ledger",
  "idempotency-plugin",
  "mcp",
  "node-direct",
  "response-observer",
  "server/idempotency-lane",
  "server/install",
  "server/ledger-lane",
  "server/mcp-hook",
  "server/node-outcome-hook",
  "server/node-outcome",
  "server/not-found",
  "server/repeated-prefix",
  "server/response-contract-lane",
  "server/response-hooks",
  "server/response-observer-runtime",
  "server/sse-hook",
  "server/sse",
  "server/transport-lane",
  "server/websocket",
  "server/ws-adapter-view",
  "server/ws-bun",
  "server/ws-hook",
  "transport-plugin",
  "ws",
  "index",
  "internal/route-catalog",
  "internal/route-compiler",
  "internal/route-lanes",
  "router/overlap",
  "server",
  "server/answer-step",
  "server/auth",
  "server/base64-answers",
  "server/before-handler",
  "server/body-parser",
  "server/context",
  "server/cookies",
  "server/declarative-routes",
  "server/echo-param",
  "server/edge",
  "server/headers",
  "server/idle-timeout",
  "server/logger",
  "server/methods",
  "server/multipart",
  "server/platform-adapters",
  "server/plugin",
  "server/registry",
  "server/request-context",
  "server/request-lineage",
  "server/request-target",
  "server/route-template",
  "server/server-types",
  "server/static-response",
  "server/text-slots",
  "server/webhook",
  "internal/route-execution",
  "internal/route-program",
  "capabilities",
  "assurance",
  "diff",
  "manifest",
  "reflection",
  "evidence",
  "durable-adapters",
  "durable-execution",
  "durable-approval",
  "durable-effect",
  "durable-saga",
  "reconciliation-worker",
  "execution-policy",
  "tool-catalog",
  "tool-cli",
  "tool-contract",
  "channel",
  "binary",
  "guard-deny",
  "replay",
  "schema/standard",
  "server/contract",
  "security/baseline",
  "serve-static",
  "internal/secret",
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

function exportsOf(file: string, oracle = false): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true)
  const names: string[] = []
  for (const node of source.statements) {
    if (ts.isExportDeclaration(node)) {
      if (
        oracle &&
        !node.exportClause &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        names.push(...exportsOf(resolve(dirname(file), node.moduleSpecifier.text), true))
        continue
      }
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
    const original = exportsOf(resolve(root, "packages/core/src", `${name}.ts`), true)
    expect(original.length).toBeGreaterThan(0)
    expect(exportsOf(resolve(root, "packages/core2/src", `${name}.ts`))).toEqual(original)
  })
}

test("ported modules stay acyclic including type imports and re-exports", () => {
  const dir = resolve(root, "packages/core2/src")
  const files = new Set(
    Array.from(new Bun.Glob("**/*.ts").scanSync({ cwd: dir }), (file) => resolve(dir, file)),
  )
  const done = new Set<string>()
  const stack = new Set<string>()
  function visit(file: string) {
    if (done.has(file) || !files.has(file)) return
    if (stack.has(file)) throw Error([...stack, file].join(" -> "))
    stack.add(file)
    const { importedFiles } = ts.preProcessFile(readFileSync(file, "utf8"))
    for (const { fileName } of importedFiles) {
      if (fileName.startsWith(".")) visit(resolve(dirname(file), fileName))
    }
    stack.delete(file)
    done.add(file)
  }
  for (const file of files) visit(file)
  expect(done.size).toBeGreaterThan(0)
})

test("Server implements every method invoked by compiled route plans", async () => {
  const { Server } = await import("../../../packages/core2/src/server/server.ts")
  for (const [file, name] of [
    ["route-execution.ts", "RouteExecutionRuntime"],
    ["route-program/runtime.ts", "RouteProgramRuntime"],
  ] as const) {
    const path = resolve(root, "packages/core2/src/internal", file)
    const source = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    )
    const contract = source.statements.find(
      (node): node is ts.InterfaceDeclaration =>
        ts.isInterfaceDeclaration(node) && node.name.text === name,
    )
    if (!contract) throw new Error(`Missing ${name}`)
    const methods = contract.members.filter(ts.isMethodSignature)
    expect(methods.length).toBeGreaterThan(0)
    for (const method of methods) {
      const key = method.name.getText(source)
      expect(typeof Reflect.get(Server.prototype, key), key).toBe("function")
    }
  }
})
