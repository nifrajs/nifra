import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { serverFnStubPlugin } from "../src/build.ts"
import {
  generateServerFnStub,
  scanServerFnExports,
  serverFnNamespace,
} from "../src/internal/server-boundary.ts"

/**
 * The client half of server functions. The guarantee that matters is negative: the function bodies,
 * and everything they import, must not be in the browser bundle. Everything else here supports that.
 */

const SOURCE = `import { serverFn } from "@nifrajs/web/fn"
import { SECRET_TOKEN } from "./secrets.server.ts"

export const addTodo = serverFn({ input: undefined }, async (input) => {
  return { token: SECRET_TOKEN, input }
})

export const removeTodo = serverFn({}, async () => ({ ok: true }))

export type Todo = { id: string }
export const helper = (n: number): number => n + 1
`

describe("serverFnNamespace", () => {
  test("is the filename without the .fn suffix, not the path", () => {
    expect(serverFnNamespace("/deep/nested/app/actions/todos.fn.ts")).toBe("todos")
    expect(serverFnNamespace("todos.fn.tsx")).toBe("todos")
    expect(serverFnNamespace("billing.fn.js")).toBe("billing")
    // A path-derived namespace would put the build machine's layout into a public URL.
    expect(serverFnNamespace("/home/runner/work/app/src/todos.fn.ts")).not.toContain("runner")
  })

  test("a file whose name serverFunctions() would refuse fails the build, naming the file", () => {
    expect(serverFnNamespace("todo-items.fn.ts")).toBe("todo-items")
    for (const file of ["/app/todoItems.fn.ts", "todo_items.fn.ts"]) {
      expect(() => serverFnNamespace(file)).toThrow(/\.fn\.ts names the server-function namespace/)
    }
  })
})

describe("scanServerFnExports", () => {
  test("finds the declared functions and ignores everything else", () => {
    expect(scanServerFnExports(SOURCE)).toEqual(["addTodo", "removeTodo"])
  })

  test("refuses a declaration form it cannot read, rather than silently dropping it", () => {
    // Silently skipping would ship a client missing that export, failing as "not a function" far from
    // the cause - so an unreadable form is a build error instead.
    const odd = `const inner = serverFn({}, () => ({}))\nexport { inner as addTodo }\n`
    expect(() => scanServerFnExports(odd)).toThrow(/cannot read/)
  })

  test("a commented-out declaration is not mistaken for a real one", () => {
    const commented = `// export const ghost = serverFn({}, () => ({}))\nexport const real = serverFn({}, () => ({}))\n`
    expect(scanServerFnExports(commented)).toEqual(["real"])
  })

  test("a declaration inside a block comment is not mistaken for a real one", () => {
    const blocked = `/* export const ghost = serverFn({}, () => ({})) */\nexport const real = serverFn({}, () => ({}))\n`
    expect(scanServerFnExports(blocked)).toEqual(["real"])
    // An unterminated block comment hides the rest of the source, as it would from a parser.
    expect(
      scanServerFnExports(
        `export const a = serverFn({}, () => ({}))\n/* export const b = serverFn(`,
      ),
    ).toEqual(["a"])
    expect(
      scanServerFnExports("export const a = serverFn({}, () => ({}))\nconst open = `left open"),
    ).toEqual(["a"])
  })

  test("comment markers inside a string do not hide a declaration", () => {
    const source = [
      `export const upload = serverFn({ accept: "image/*" }, async (input) => input)`,
      `export const remove = serverFn({ path: '//x', note: \`a /* b\` }, async (input) => input)`,
      "/** Rename one. */",
      `export const rename = serverFn({ quote: "say \\"/*\\"" }, async (input) => input)`,
      "// it's a comment, its apostrophe opens no string",
      "export const last = serverFn({}, async (input) => input)",
      "const apostrophe = /'/ // a stray quote outside a string misreads this line only",
      "export const after = serverFn({}, async (input) => input)",
      "// export const ghost = serverFn({}, async (input) => input)",
    ].join("\n")
    expect(scanServerFnExports(source)).toEqual(["upload", "remove", "rename", "last", "after"])

    // Each quote kind skips `/*` when closed later, unterminated `/*/` does not match itself as closed,
    // empty `/**/` advances past `*/`, `https://` is not treated as a `//` comment, and an unclosed
    // template at EOF reaches `source.length`.
    const quotesAndEdges = [
      `const sq = '/*'`,
      `export const q1 = serverFn({}, () => 1)`,
      `const dq = "/*"`,
      `export const q2 = serverFn({}, () => 2)`,
      "const tq = `/*`",
      `export const q3 = serverFn({}, () => 3)`,
      `/* close any unskipped block comment */`,
      `/**/ export const afterEmpty = serverFn({}, () => 4)`,
    ].join("\n")
    expect(scanServerFnExports(quotesAndEdges)).toEqual(["q1", "q2", "q3", "afterEmpty"])

    expect(scanServerFnExports("/*/\nexport const inside = serverFn({}, () => 1)")).toEqual([])
    expect(() =>
      scanServerFnExports("const url = https://example.com/serverFn(() => 1)\n"),
    ).toThrow(/cannot read/)
  })

  test("explicit type arguments are part of the declaration form", () => {
    // `serverFn<Input, Output>(...)` is idiomatic TypeScript; the scanner used to see neither a
    // declaration NOR a call in it, emitting an exportless stub that failed the build with a
    // missing-export link error far from the cause.
    const typed = [
      `export const greet = serverFn<{ name: string }, string>({}, async ({ name }) => name)`,
      `export const count = serverFn<void, number>({}, async () => 1)`,
    ].join("\n")
    expect(scanServerFnExports(typed)).toEqual(["greet", "count"])
  })

  test("a type argument the scanner cannot read fails loudly, never an exportless stub", () => {
    // Function types carry parentheses, which a scan cannot bracket-match. That shape must trip the
    // calls>names refusal (it still LOOKS like a call), not silently drop the export.
    const exotic = `export const run = serverFn<(x: number) => void, string>({}, async () => "" )\n`
    expect(() => scanServerFnExports(exotic)).toThrow(/cannot read/)
  })
})

describe("generateServerFnStub", () => {
  const stub = generateServerFnStub(SOURCE, "todos")

  test("exports a stub for each server function", () => {
    expect(stub).toContain("export const addTodo =")
    expect(stub).toContain("export const removeTodo =")
  })

  test("carries none of the module's own code or imports", () => {
    // The whole point: the body, and the secret it closed over, stay on the server.
    expect(stub).not.toContain("SECRET_TOKEN")
    expect(stub).not.toContain("secrets.server")
    expect(stub).not.toContain("@nifrajs/web/fn")
    expect(stub).not.toContain("helper")
  })

  test("posts JSON to the namespaced route", () => {
    expect(stub).toContain('"/_nifra/fn/todos"')
    expect(stub).toContain('method: "POST"')
    // The content type is what stops a cross-origin form forging one of these; the stub and the
    // server's guard have to agree on it.
    expect(stub).toContain('"content-type": "application/json"')
    expect(stub).toContain('credentials: "same-origin"')
  })

  test("names namespace drift on a 404 instead of reporting a bare status", () => {
    expect(stub).toContain("is not mounted at")
    expect(stub).toContain("serverFunctions")
  })

  test("is valid JavaScript", () => {
    expect(() => new Function(stub.replaceAll(/^export /gm, ""))).not.toThrow()
  })
})

describe("the Bun client build", () => {
  test("bundles the stub, and no part of the server module", async () => {
    const root = mkdtempSync(join(tmpdir(), "nifra-fn-stub-"))
    try {
      mkdirSync(root, { recursive: true })
      writeFileSync(
        join(root, "secrets.server.ts"),
        'export const SECRET_TOKEN = "hunter2-DO-NOT-SHIP"\n',
      )
      writeFileSync(join(root, "todos.fn.ts"), SOURCE)
      writeFileSync(
        join(root, "entry.ts"),
        'import { addTodo } from "./todos.fn.ts"\nglobalThis.__addTodo = addTodo\n',
      )

      const built = await Bun.build({
        entrypoints: [join(root, "entry.ts")],
        target: "browser",
        plugins: [serverFnStubPlugin()],
      })
      expect(built.success).toBe(true)
      const code = await built.outputs[0]!.text()

      // The negative that the feature exists for.
      expect(code).not.toContain("hunter2-DO-NOT-SHIP")
      expect(code).not.toContain("SECRET_TOKEN")
      // And the positive: the call survives, aimed at the mounted route.
      expect(code).toContain("/_nifra/fn/todos")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 60_000)
})
