import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { reflectRouteSites } from "@nifrajs/core/reflection"
import { extractBackendProofs } from "../src/auto/backend-extract.ts"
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
// Forward slashes keep the path a valid import specifier on Windows too.
const CORE = fileURLToPath(new URL("../../core/src/server.ts", import.meta.url)).replaceAll(
  "\\",
  "/",
)
const app = (handler: string, extra = "") => `import { server } from "${CORE}"
import { refund as pay } from "./policy.ts"
export const app = server().post("/refund", ${handler})
${extra}
`

async function bound(handler: string, extra?: string): Promise<boolean> {
  const cwd = await project({
    "backend/policy.ts": policy,
    "backend/app.ts": app(handler, extra),
  })
  const found = await discoverVerifiableModules(cwd)
  const helper = found.modules.find((m) => m.relPath === "backend/policy.ts")
  if (helper === undefined) throw new Error("helper not discovered")
  process.env.NIFRA_ROUTE_SITES = "1"
  const loaded = await import(join(cwd, "backend/app.ts")).finally(() => {
    delete process.env.NIFRA_ROUTE_SITES
  })
  const site = reflectRouteSites(loaded.app).get("POST /refund")
  if (site === undefined) throw new Error("no registration site")
  return routeAnswersWith(
    found,
    { method: "POST", path: "/refund", site, location: "body" },
    helper,
    "refund",
    ["balance", "amount"],
  )
}

const CALL = "pay(c.body.balance, c.body.amount)"

describe("a route proof needs a handler that answers with the helper", () => {
  test.each([
    `(c) => ${CALL}`,
    "({ body }) => pay(body.balance, body.amount)",
    `(c) => { const out = ${CALL}; return out }`,
    "(c) => { const { balance, amount } = c.body; return pay(balance, amount) }",
    "(c) => { const balance = c.body.balance; return pay(balance, c.body.amount) }",
    `(c) => { if (!c.body) return new Response("", { status: 400 }); return ${CALL} }`,
    `(c) => { if (c.body.amount > 0) { return ${CALL} } else { throw new Error("none") } }`,
  ])("bound: %s", async (handler) => {
    expect(await bound(handler)).toBe(true)
  })

  test.each([
    "(c) => c.body.balance",
    "(c) => pay(c.body.amount, c.body.balance)",
    `(c) => { ${CALL}; return 0 }`,
    `(c) => { if (c.body) return 0; return ${CALL} }`,
    `(c) => { const pay = () => 0; return ${CALL} }`,
    "(c) => { const local = { balance: 1, amount: -1 }; return pay(local.balance, local.amount) }",
    `(c) => { if (c.body.amount) return Response.json({ status: 400 }); return ${CALL} }`,
    `(c) => { const out = ${CALL}; out.left = -1; return out }`,
    `(c) => { c.body.amount = -1; return ${CALL} }`,
    `(c) => { if ((c.body.amount = -1)) {} return ${CALL} }`,
    `(c) => { if (c.body.amount > 0) return ${CALL} }`,
    "(c) => { if (c.body) { const amount = c.body.amount } return pay(c.body.balance, amount) }",
    `(c) => { const out = ${CALL}; { const out = c.body.amount; return out } }`,
  ])("not bound: %s", async (handler) => {
    expect(await bound(handler)).toBe(false)
  })

  test("a registration on another application binds nothing", async () => {
    const unused = `export const other = server().post("/refund", (c) => ${CALL})`
    expect(await bound("() => ({ remaining: -1 })", unused)).toBe(false)
  })
})

describe("route contract extraction", () => {
  const extract = async (chain: string) => {
    const cwd = await project({
      "backend/policy.ts": `export function other(balance: number, amount: number) { return { left: balance } }
export function refund(balance: number, amount: number) { return { left: balance - amount } }
`,
      "backend/app.ts": `import { server } from "${CORE}"
import { refund } from "./policy.ts"
const int = { type: "integer", minimum: 0, maximum: 9 }
const shape = (properties: object) => ({
  "~standard": { version: 1 as const, vendor: "t", validate: (value: unknown) => ({ value }) },
  jsonSchema: { type: "object", properties, required: Object.keys(properties) },
})
export const app = server()${chain}.post(
  "/refund",
  { body: shape({ balance: int, amount: int }), response: shape({ left: int }) },
  (c) => refund(c.body.balance, c.body.amount),
)
`,
    })
    process.env.NIFRA_ROUTE_SITES = "1"
    const loaded = await import(join(cwd, "backend/app.ts")).finally(() => {
      delete process.env.NIFRA_ROUTE_SITES
    })
    return extractBackendProofs(await discoverVerifiableModules(cwd), { source: loaded.app })
  }

  test("a helper declared after a same-shaped one still proves the route", async () => {
    expect((await extract("")).routesAutoProved).toBe(1)
  })

  test.each([
    ".onResponse(() => new Response('{}'))",
    ".afterHandle(() => ({ left: -1 }))",
    ".beforeHandle(() => undefined)",
  ])("a route behind %s is left unproved", async (hook) => {
    const report = await extract(hook)
    expect(report.routesAutoProved).toBe(0)
    expect(report.skipped.join("\n")).toContain("hook can replace")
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

  test("a namespace import is the same table", async () => {
    const cwd = await project({
      "backend/schema.ts": schema,
      "backend/load.ts": `import * as s from "./schema.ts"
export const bare = () => db.select().from(s.invoices)
export const scoped = (t: string) => db.select().from(s.invoices).where(eq(s.invoices.tenantId, t))
`,
    })
    const result = checkSqlTenantScope(await discoverVerifiableModules(cwd))
    expect([result.queriesChecked, result.diagnostics.length]).toEqual([2, 1])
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
  test("specifiers that differ only in punctuation are separate boundaries", async () => {
    const cwd = await project({
      "a.ts": `import "@a/b"\nimport "_a_b"\nexport const n = 1\n`,
    })
    const { inferredBoundaries } = await discoverVerifiableModules(cwd)
    expect(new Set(inferredBoundaries.map((b) => b.id)).size).toBe(2)
  })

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
