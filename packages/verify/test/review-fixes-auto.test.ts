import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { extractDiffEquivalenceProofs } from "../src/auto/diff-equivalence.ts"
import { discoverVerifiableModules } from "../src/auto/discover.ts"
import { createModuleImporter } from "../src/auto/import-cache.ts"
import { routeAnswersWith } from "../src/auto/route-binding.ts"
import { checkSqlTenantScope } from "../src/auto/sql-scope.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})

async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nifra-review-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

const policy = `export function refund(balance: number, amount: number) { return balance - amount }`
const app = (handler: string) => `import { server } from "@nifrajs/core/server"
import { refund as pay } from "./policy.ts"
export const app = server().post("/refund", ${handler})
`

async function bound(handler: string): Promise<boolean> {
  const cwd = await project({ "backend/policy.ts": policy, "backend/app.ts": app(handler) })
  const found = await discoverVerifiableModules(cwd)
  const helper = found.modules.find((m) => m.relPath === "backend/policy.ts")
  if (helper === undefined) throw new Error("helper not discovered")
  return routeAnswersWith(found, { method: "POST", path: "/refund" }, helper, "refund", [
    "balance",
    "amount",
  ])
}

describe("a route proof needs a handler that answers with the helper", () => {
  test.each([
    "(c) => pay(c.body.balance, c.body.amount)",
    "(c) => { const out = pay(c.body.balance, c.body.amount); return out }",
    `(c) => { if (!c.body) return new Response("", { status: 400 }); return pay(c.body.balance, c.body.amount) }`,
  ])("bound: %s", async (handler) => {
    expect(await bound(handler)).toBe(true)
  })

  test.each([
    "(c) => c.body.balance",
    "(c) => pay(c.body.amount, c.body.balance)",
    "(c) => { pay(c.body.balance, c.body.amount); return 0 }",
    "(c) => { if (c.body) return 0; return pay(c.body.balance, c.body.amount) }",
  ])("not bound: %s", async (handler) => {
    expect(await bound(handler)).toBe(false)
  })
})

describe("SQL tenant scope", () => {
  const schema = `export const invoices = pgTable("invoices", { id: text(), tenantId: text() })`
  const check = async (query: string) => {
    const cwd = await project({
      "backend/schema.ts": schema,
      "backend/load.ts": `import { invoices as bills } from "./schema.ts"\nexport const q = (t: string, id: string) => ${query}`,
    })
    return checkSqlTenantScope(await discoverVerifiableModules(cwd))
  }

  test("a tenant equality under and() scopes an aliased table", async () => {
    const result = await check(
      "db.select().from(bills).where(and(eq(bills.tenantId, t), eq(bills.id, id)))",
    )
    expect([result.queriesChecked, result.ok]).toEqual([1, true])
  })

  test.each([
    "db.select().from(bills)",
    "db.select().from(bills).where(eq(bills.id, t))",
    "db.select().from(bills).where(or(eq(bills.tenantId, t), eq(bills.id, id)))",
  ])("unscoped: %s", async (query) => {
    expect((await check(query)).ok).toBe(false)
  })
})

describe("extraction inputs", () => {
  test("an optional member is recorded as possibly undefined", async () => {
    const cwd = await project({
      "backend/m.ts": `export interface A { id?: string }\nexport function f(a: A, b?: string) { return b }`,
    })
    const [module] = (await discoverVerifiableModules(cwd)).pureModules
    expect(JSON.stringify(module?.interfaces)).toContain("undefined")
  })

  test("a second import sees the edited file, and an impure closure is not imported", async () => {
    const cwd = await project({
      "a.ts": "export const n = 1\n",
      "b.ts": `import "node:fs"\nexport const n = 1\n`,
      "c.ts": `export * from "./b.ts"\n`,
    })
    const load = async (name: string) =>
      createModuleImporter(await discoverVerifiableModules(cwd))(join(cwd, name))
    expect((await load("a.ts"))?.n).toBe(1)
    await writeFile(join(cwd, "a.ts"), "export const n = 2\n")
    expect((await load("a.ts"))?.n).toBe(2)
    expect(await load("c.ts")).toBeUndefined()
  })

  test("a baseline git cannot read is an error", async () => {
    const cwd = await project({ "a.ts": "export function f(x: number) { return x }\n" })
    execFileSync("git", ["init", "-q"], { cwd })
    const found = await discoverVerifiableModules(cwd)
    for (const ref of ["origin/missing", "--output=x"])
      expect(() => extractDiffEquivalenceProofs(found, ref)).toThrow("is not available")
  })
})
