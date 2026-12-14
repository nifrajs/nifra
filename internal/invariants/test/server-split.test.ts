import { expect, test } from "bun:test"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import ts from "typescript"
import { splitServer } from "../../../bench/phase3/split.ts"

const original = readFileSync(
  resolve(import.meta.dir, "../../../packages/core/src/server/server.ts"),
  "utf8",
)

function fixture(input: string, check: (path: string, dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), "nifra-server-split-"))
  try {
    const file = join(dir, "server.ts")
    writeFileSync(file, input)
    check(file, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test("the split emits direct calls, retains execution protocol methods and has no runtime cycle", () => {
  fixture(original, (file, dir) => {
    splitServer(file)
    const read = (name: string) => readFileSync(join(dir, name), "utf8")
    const facade = read("server.ts")
    expect(facade).toContain("kernelFetchSource(this,")
    expect(facade).not.toContain("this.fetchSource(")
    expect(facade).not.toMatch(/\bfetchSource\s*\(/)
    expect(facade).toContain("runContextlessBare<T>")
    expect(facade).toContain("runBare<T>")
    expect(read("dispatch.ts")).toContain("kernelDispatch<R,Ctx,HookOutput,Response>(state,")
    expect(read("routing.ts")).toContain("kernelRunMatched(state,")
    expect(read("routing.ts")).toContain("start === rawUrl.length - 1")

    const single = read("fused-lifecycle.ts").split(
      "export function kernelBuildFusedLifecycleWeb<",
    )[0]!
    const start = single.indexOf("return (source, params")
    expect(start).toBeGreaterThan(0)
    const runner = single.slice(start)
    expect(runner).not.toContain(".then(")
    expect(runner).toMatch(/if \(early !== undefined\) \{\s+if \(early instanceof Promise\)/)
    for (const name of ["Derived", "Early", "HandlerPromise", "Transformed"]) {
      expect(single.slice(0, start)).toContain(`const resume${name} =`)
      expect(runner).toContain(`return resume${name}(`)
    }

    const files = new Set(readdirSync(dir))
    const visited = new Set<string>()
    const pending = new Set<string>()
    function visit(name: string) {
      if (!files.has(name) || visited.has(name)) return
      if (pending.has(name)) throw Error(`Runtime cycle: ${[...pending, name].join(" -> ")}`)
      pending.add(name)
      const source = ts.createSourceFile(name, read(name), ts.ScriptTarget.Latest)
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || statement.importClause?.isTypeOnly) continue
        const spec = statement.moduleSpecifier
        if (ts.isStringLiteral(spec) && spec.text.startsWith("./")) visit(spec.text.slice(2))
      }
      pending.delete(name)
      visited.add(name)
    }
    visit("server.ts")
    expect(visited).toEqual(files)
  })
})

test("a new first-class reference to a moved method stops the split", () => {
  const input = original.replace(
    "return this.fetchSource(",
    "const detached = this.fetchSource; return this.fetchSource(",
  )
  fixture(input, (file) => expect(() => splitServer(file)).toThrow("Expected direct private call"))
})

test("the split never removes a method promoted to the public API", () => {
  const input = original.replace("private prepareRoute(", "public prepareRoute(")
  fixture(input, (file) => expect(() => splitServer(file)).toThrow("Cannot remove public method"))
})

test("a different pathname scan requires review before applying the root shortcut", () => {
  const input = original.replace(
    'rawUrl.indexOf("/", schemeEnd + 3)',
    'rawUrl.indexOf("/", schemeEnd + 4)',
  )
  fixture(input, (file) =>
    expect(() => splitServer(file)).toThrow("Review the routeAndRun URL split"),
  )
})

test("a changed single-hook continuation must be reviewed before lifting it", () => {
  const input = original.replace(
    "return handlerPromise.then(",
    "return Promise.resolve(handlerPromise).then(",
  )
  fixture(input, (file) => expect(() => splitServer(file)).toThrow("single-hook continuation"))
})
