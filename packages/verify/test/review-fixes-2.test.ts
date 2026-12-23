import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import {
  defineEquivalenceProof,
  definePredictiveProof,
  defineSagaProof,
  defineStateMachine,
  v,
  verifyEquivalenceProof,
  verifyPredictiveCapability,
  verifySaga,
  verifyStateMachine,
} from "@nifrajs/verify-core"
import { discoverVerifiableModules, moduleSlug } from "../src/auto/discover.ts"
import { createModuleImporter } from "../src/auto/import-cache.ts"
import { schemaToDomainRecord } from "../src/auto/schema-to-domain.ts"
import { checkSqlTenantScope } from "../src/auto/sql-scope.ts"
import { defineTlaModelProof, verifyTlaModel } from "../src/index.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nifra-review2-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

const equivalent = async (before: string, after: string, domain = { x: v.int() }) =>
  (
    await verifyEquivalenceProof(
      defineEquivalenceProof({ id: "e", module: "m.ts", domain, before, after }),
    )
  ).obligations[0]?.status

describe("arithmetic is only required to be exact where it runs", () => {
  const MAX = Number.MAX_SAFE_INTEGER
  test.each([
    `x => x < ${MAX} ? x + 1 : x`,
    `x => x === ${MAX} || x + 1 > x`,
    `x => x < ${MAX} && x + 1 > x`,
    `x => { if (x === ${MAX}) return x; return x + 1 }`,
    `x => { if (x < ${MAX}) { if (x > 0) { return x + 1 } } return x }`,
    `x => { if (x < ${MAX}) { const y = x + 1; return y } else { return x } }`,
  ])("proved: %s", async (fn) => {
    expect(await equivalent(fn, fn)).toBe("proved")
  })

  test.each([
    "x => x > 0 ? x + 1 : x",
    "x => x + 1 > x || x > 0",
    "x => { if (x === 0) return x; return x + 1 }",
    "x => { const y = x + 1; return x }",
  ])("not proved, the overflow is reachable: %s", async (fn) => {
    expect(await equivalent(fn, fn)).toBe("refuted")
  })

  test("an input cannot capture a shared continuation", async () => {
    const domain = { next0: v.bool(), flag: v.bool() }
    const fn = "(a, f) => { if (f) return a; return false }"
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the domain's keys differ from the helper's default.
    expect(await equivalent(fn, "(a, f) => false", domain as never)).toBe("refuted")
  })
})

test("a value canonical JSON cannot carry is that proof's error", () => {
  const date = () => new Date(0)
  const reports = [
    verifyPredictiveCapability(
      definePredictiveProof({
        id: "p",
        initialState: 0,
        actions: [1],
        predict: (s: number) => s,
        applyServer: (s: number) => ({ state: s, output: date() }),
        reconcile: ({ previous }) => previous,
      }),
    ),
    verifyStateMachine(
      defineStateMachine({
        id: "m",
        module: "m.ts",
        initial: { at: date() },
        events: ["A"],
        transition: (s) => s,
        invariants: { any: () => true },
      }),
    ),
    verifySaga(
      defineSagaProof({
        id: "s",
        initialState: { at: date() },
        steps: [{ name: "a", execute: (s) => s, compensate: (s) => s }],
        invariants: { any: () => true },
      }),
    ),
  ]
  expect(reports.map((r) => [r.ok, r.obligations[0]?.status])).toEqual([
    [false, "error"],
    [false, "error"],
    [false, "error"],
  ])
})

describe("extraction inputs", () => {
  test("type-only bindings and .js spellings do not make a module unimportable", async () => {
    const cwd = await project({
      "a.ts": `import { type T } from "not-installed"\nimport { n } from "./b.js"\nexport const m = n\n`,
      "b.ts": "export const n = 1\n",
    })
    const load = createModuleImporter(await discoverVerifiableModules(cwd))
    expect((await load(join(cwd, "a.ts")))?.m).toBe(1)
  })

  test("module ids stay apart", () => {
    const slugs = ["a/b.ts", "a.b.ts", "a/b.tsx"].map(moduleSlug)
    expect(new Set(slugs).size).toBe(3)
  })

  test("an optional schema property is not modelled as present", () => {
    const schema = { type: "object", properties: { a: { type: "boolean" } } } as const
    expect(schemaToDomainRecord(schema)).toBeUndefined()
    expect(schemaToDomainRecord({ ...schema, required: ["a"] })).toBeDefined()
  })

  test("a parenthesised tenant predicate still scopes", async () => {
    const cwd = await project({
      "backend/s.ts": `export const invoices = pgTable("invoices", { tenantId: text() })
export const q = (t: string) => db.select().from(invoices).where((eq((invoices.tenantId), t)))
`,
    })
    expect(checkSqlTenantScope(await discoverVerifiableModules(cwd)).ok).toBe(true)
  })
})

test("a TLA check waiting behind a hung one times out on its own", async () => {
  const cwd = await project({
    "tla.mjs": `export const compile = async (i) => ({ source: i.source, config: {} })
export const check = async () => { await new Promise((r) => setTimeout(r, 150)); return { status: "success", distinctStates: 1 } }
`,
  })
  const run = (id: string, timeoutMs: number) =>
    verifyTlaModel(
      defineTlaModelProof({ id, module: "m.tla.ts", fileName: "m.tla.ts", source: "" }),
      { tlaModuleSpecifier: join(cwd, "tla.mjs"), timeoutMs },
    )
  await run("warm", 1_000) // Loads the module, so the next two queue in call order.
  const [first, waiting] = await Promise.all([run("a", 1_000), run("b", 20)])
  expect([first.ok, waiting.ok]).toEqual([true, false])
  expect(waiting.obligations[0]?.error).toContain("waiting for an earlier check")
})
