import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { extractBackendProofs } from "../src/auto/backend-extract.ts"
import { extractDiffEquivalenceProofs } from "../src/auto/diff-equivalence.ts"
import { discoverVerifiableModules, stringLiteralsOf } from "../src/auto/discover.ts"
import { createModuleImporter } from "../src/auto/import-cache.ts"
import {
  buildResponseBoundPostcondition,
  synthesizeRepresentativeInputs,
} from "../src/auto/schema-to-domain.ts"
import { slicePureDecisionCore } from "../src/auto/slice.ts"
import { checkSqlTenantScope } from "../src/auto/sql-scope.ts"
import { extractUiProofs } from "../src/auto/ui-extract.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function write(root: string, files: Readonly<Record<string, string>>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nifra-extract-"))
  roots.push(root)
  return write(root, files)
}

test("a string union is read as its decoded literals", () => {
  expect(stringLiteralsOf('"left|right" | "\\u0061" | ""')).toEqual(["left|right", "a", ""])
  expect(stringLiteralsOf('"a" | number')).toBeUndefined()
})

test("a module is not imported when it loads code at run time", async () => {
  const cwd = await project({
    "slow.ts": "export const n = 1\n",
    "dynamic.ts": `await import("./slow.ts")\nexport const n = 1\n`,
    "types.ts": `export { type T } from "not-installed"\nexport const n = 1\n`,
  })
  const load = createModuleImporter(await discoverVerifiableModules(cwd))
  expect(await load(join(cwd, "dynamic.ts"))).toBeUndefined()
  expect((await load(join(cwd, "types.ts")))?.n).toBe(1)
})

test("an excluded saga invariant is not generated", async () => {
  const cwd = await project({
    "backend/saga.ts": `export interface Wallet { readonly balance: number; readonly held: number }
export function executeHold(w: Wallet): Wallet { return { balance: w.balance - 1, held: w.held + 1 } }
export function compensateHold(w: Wallet): Wallet { return { balance: w.balance + 1, held: w.held - 1 } }
`,
  })
  const found = await discoverVerifiableModules(cwd)
  const [saga] = (await extractBackendProofs(found, { excludeInvariants: ["nonNegative_balance"] }))
    .proofs
  expect(saga?.kind === "saga-proof" && Object.keys(saga.terminalInvariants ?? {})).toEqual([
    "nonNegative_held",
  ])
})

test("predictors that differ only in case keep separate proofs", async () => {
  const triple = (
    stem: string,
  ) => `export function predict${stem}(c: Cart, a: Add): Cart { return { count: c.count + a.by } }
export function apply${stem}Server(c: Cart, a: Add) { return { state: predict${stem}(c, a), output: a.by } }
export function reconcile${stem}(x: { previous: Cart; input: Add; output: number }): Cart { return { count: x.previous.count + x.output } }
`
  const cwd = await project({
    "frontend/cart.ts": `export interface Cart { readonly count: number }
export interface Add { readonly by: number }
${triple("Cart")}${triple("CART")}`,
  })
  const report = await extractUiProofs(await discoverVerifiableModules(cwd))
  expect(new Set(report.proofs.map((proof) => proof.id)).size).toBe(2)
})

test("an async baseline is not compared as a synchronous function", async () => {
  const cwd = await project({
    "backend/a.ts": "export async function f(x: boolean) { return x }\n",
  })
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], { cwd })
  git("init", "-q")
  git("add", ".")
  git("commit", "-qm", "base")
  await write(cwd, { "backend/a.ts": "export function f(x: boolean) { return x }\n" })
  const found = extractDiffEquivalenceProofs(await discoverVerifiableModules(cwd), "HEAD")
  expect(found.proofs).toEqual([])
  expect(found.skipped.join("\n")).toContain("async or generator")
})

describe("representative inputs and response bounds", () => {
  test("samples satisfy the schema or there are none", () => {
    expect(synthesizeRepresentativeInputs({ type: "string", maxLength: 0 })).toEqual([""])
    expect(synthesizeRepresentativeInputs({ type: "string", pattern: "^[0-9]+$" })).toEqual([])
    expect(synthesizeRepresentativeInputs({ type: "number", exclusiveMinimum: 0 })).toEqual([])
  })

  const bounds = (field: Record<string, unknown>) =>
    buildResponseBoundPostcondition({ type: "object", properties: { left: field } }, ["amount"])

  test("both upper bounds are checked, the exclusive one strictly", () => {
    const inclusive = bounds({ type: "integer", maximum: 9 })
    expect([inclusive?.(0, { left: 9 }), inclusive?.(0, { left: 10 })]).toEqual([true, false])
    const exclusive = bounds({ type: "integer", exclusiveMaximum: 9 })
    expect([exclusive?.(0, { left: 8 }), exclusive?.(0, { left: 9 })]).toEqual([true, false])
  })

  test("an exclusive bound is checked, and an inexpressible one proves nothing", () => {
    const strict = bounds({ type: "integer", minimum: 0, exclusiveMinimum: 0 })
    expect([strict?.(0, { left: 0 }), strict?.(0, { left: 1 })]).toEqual([false, true])
    expect(bounds({ type: "integer", minimum: 0, multipleOf: 2 })).toBeUndefined()
  })
})

test("names destructured from a read are parameters of the sliced core", () => {
  const sliced = slicePureDecisionCore(`async (ctx) => {
    const { amount } = await db.load(ctx), [limit] = await db.limits(ctx)
    const allowed = amount < limit
    return allowed
  }`)
  expect([sliced.ok, sliced.params]).toEqual([true, ["ctx", "amount", "limit"]])
})

describe("SQL tenant scope covers what restricts the rows", () => {
  const check = async (query: string) => {
    const cwd = await project({
      "backend/schema.ts": `export const invoices = pgTable("invoices", { id: text(), tenantId: text() })
export const catalog = pgTable("catalog", { id: text(), owner: text() })
`,
      "backend/load.ts": `import { catalog, invoices } from "./schema.ts"\nexport const q = (t: string, u: string) => ${query}`,
    })
    return checkSqlTenantScope(await discoverVerifiableModules(cwd))
  }

  test.each([
    "db.select().from(invoices).where(eq(invoices.tenantId, invoices.tenantId))",
    "db.select().from(invoices).where(eq(invoices.tenantId, catalog.owner))",
    "db.select().from(invoices).where(eq(invoices.tenantId, t)).where(eq(invoices.id, u))",
    "db.select().from(catalog).innerJoin(invoices, eq(invoices.id, catalog.id))",
    "db.select().from(catalog).rightJoin(invoices, eq(invoices.tenantId, t))",
  ])("unscoped: %s", async (query) => {
    expect((await check(query)).ok).toBe(false)
  })

  test.each([
    "db.select().from(catalog).innerJoin(invoices, eq(invoices.tenantId, t))",
    "db.select().from(catalog).leftJoin(invoices, eq(invoices.id, catalog.id)).where(eq(invoices.tenantId, t))",
  ])("scoped: %s", async (query) => {
    const result = await check(query)
    expect([result.queriesChecked, result.ok]).toEqual([1, true])
  })
})
