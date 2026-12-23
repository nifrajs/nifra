import { afterAll, describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { server } from "@nifrajs/core/server"
import { discoverVerifiableModules } from "../src/auto/discover.ts"
import { slicePureDecisionCore } from "../src/auto/slice.ts"
import {
  autoExtractProjectProofs,
  checkNifraRouteProofCoverage,
  checkVerifiedSubset,
  classifyTlaError,
  defineTlaModelProof,
  extractTlaProofs,
  nifraPreset,
  verifyContractProof,
  verifyPolicyProof,
  verifySaga,
  verifyTlaModel,
} from "../src/index.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nifra-adapter-"))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}

describe("preset and coverage", () => {
  const app = server().get("/a", () => ({ ok: true }))

  test("the preset discovers routes and reads the manifest hash only when present", async () => {
    const preset = nifraPreset({ source: app })
    expect(await preset.discoverRoutes?.(".")).toEqual([{ method: "GET", path: "/a" }])
    expect(await preset.resolveSubjectHash?.(await project({}))).toBeUndefined()
    const bad = await project({ "nifra.manifest.json": "{}" })
    await expect(Promise.resolve(preset.resolveSubjectHash?.(bad))).rejects.toThrow()
    expect(nifraPreset().discoverRoutes).toBeUndefined()
  })

  test("uncovered routes are reported, server packages refused", () => {
    expect(checkNifraRouteProofCoverage(app, [{ methods: ["GET"] }], new Set())).toHaveLength(1)
    expect(checkNifraRouteProofCoverage(app, [{ methods: ["GET"] }], new Set(["GET /a"]))).toEqual(
      [],
    )
    expect(checkNifraRouteProofCoverage(app, [{ methods: ["POST"] }], new Set())).toEqual([])
    const result = checkVerifiedSubset("frontend/a.ts", `import "@nifrajs/node"\n`, {
      extraServerOnlyPackages: ["x"],
    })
    expect(result.ok).toBe(false)
  })
})

describe("backend extraction", () => {
  // Forward slashes keep the path a valid import specifier on Windows too.
  const CORE = fileURLToPath(new URL("../../core/src/server.ts", import.meta.url)).replaceAll(
    "\\",
    "/",
  )
  const SCHEMA = fileURLToPath(new URL("../../schema/src/index.ts", import.meta.url)).replaceAll(
    "\\",
    "/",
  )
  const files = {
    "backend/policy.ts": `
export interface Actor { readonly tenantId: string; readonly role: "guest" | "member" | "admin"; readonly level: number }
export interface Doc { readonly tenantId: string }
export function canRead(actor: Actor, doc: Doc): boolean {
  return actor.role !== "guest" && actor.tenantId === doc.tenantId
}
export function spend(balance: number, amount: number) {
  return { remaining: balance >= amount && amount >= 0 ? balance - amount : 0 }
}
export interface Hold { readonly reserved: boolean; readonly charged: boolean; readonly count: number }
export function executeReserve(s: Hold): Hold { return { reserved: true, charged: s.charged, count: s.count + 1 } }
export function compensateReserve(s: Hold): Hold { return { reserved: false, charged: s.charged, count: s.count - 1 } }
export function executeCharge(s: Hold): Hold { return { reserved: s.reserved, charged: true, count: s.count } }
export function compensateCharge(s: Hold): Hold { return { reserved: s.reserved, charged: false, count: s.count } }
`,
    "backend/app.ts": `import { server } from "${CORE}"
import { t } from "${SCHEMA}"
import { spend } from "./policy.ts"
const amount = t.integer({ minimum: 0, maximum: 100 })
export const app = server().post(
  "/spend",
  { body: t.object({ balance: amount, amount }), response: t.object({ remaining: amount }) },
  (c) => spend(c.body.balance, c.body.amount),
)
`,
  }

  test("policy, route contract and saga proofs come from the code and hold", async () => {
    const cwd = await project(files)
    process.env.NIFRA_ROUTE_SITES = "1"
    const { app: source } = await import(join(cwd, "backend/app.ts")).finally(() => {
      delete process.env.NIFRA_ROUTE_SITES
    })
    const found = await autoExtractProjectProofs(cwd, { source })
    const kinds = found.proofs.map((p) => p.kind).sort()
    expect(kinds).toEqual(["contract-proof", "policy-proof", "saga-proof"])
    for (const proof of found.proofs) {
      if (proof.kind === "policy-proof") expect((await verifyPolicyProof(proof)).ok).toBe(true)
      if (proof.kind === "contract-proof") expect((await verifyContractProof(proof)).ok).toBe(true)
      if (proof.kind === "saga-proof")
        expect(verifySaga(proof).obligations.length).toBeGreaterThan(0)
    }
    // The predicates run as ordinary functions too.
    const policy = found.proofs.find((p) => p.kind === "policy-proof")
    if (policy?.kind !== "policy-proof") throw new Error("no policy proof")
    const actor = { role: "guest", tenantId: "a" }
    expect(policy.invariants.guestAlwaysDenied?.(actor, { tenantId: "a" }, true)).toBe(false)
    expect(policy.invariants.noCrossTenantAccess?.(actor, { tenantId: "b" }, true)).toBe(false)
  })

  test("excluded invariants are left out", async () => {
    const found = await autoExtractProjectProofs(await project(files), {
      excludeInvariants: [
        "noCrossTenantAccess",
        "guestAlwaysDenied",
        "roleMonotonicity",
        "allOrNothingCommit",
      ],
    })
    expect(found.proofs.map((p) => p.kind)).toEqual(["saga-proof"])
  })

  test("a module that cannot be imported is skipped, not proved", async () => {
    const cwd = await project({
      "backend/a.ts": `export function canAct(flag: boolean): boolean { return flag }\nthrow new Error("boom")\n`,
    })
    const found = await autoExtractProjectProofs(cwd)
    expect(found.proofs).toEqual([])
  })
})

describe("decision core slicing", () => {
  test.each([
    ["1", "no-function"],
    ["({ a }: { a: number }) => { return a }", "unsupported-parameter"],
  ])("%s", (source, reason) => {
    const result = slicePureDecisionCore(source)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    expect([result.ok, result.reason]).toEqual([false, reason as never])
  })
})

/** A module with the two functions the adapter needs from `tla`, behaving as `check` says. */
async function fakeTla(check: string): Promise<string> {
  const cwd = await project({
    "tla.mjs": `export const compile = async (i) => ({ source: i.source, config: {}, loadModule: () => "", preparedModules: {} })
export const formatValue = (v) => JSON.stringify(v)
export const check = async () => { ${check} }
`,
  })
  return join(cwd, "tla.mjs")
}

describe("tla adapter verdicts", () => {
  const proof = defineTlaModelProof({
    id: "m",
    module: "m.tla.ts",
    fileName: "m.tla.ts",
    source: "let a = 0",
    files: { "b.ts": "", "a.ts": "" },
  })
  const run = async (check: string, timeoutMs?: number) =>
    verifyTlaModel(proof, {
      tlaModuleSpecifier: await fakeTla(check),
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
    })

  test("success is a proof", async () => {
    const report = await run(`return { status: "success", distinctStates: 3 }`)
    expect([report.ok, report.obligations[0]?.status]).toEqual([true, "proved"])
  })

  test("a violation carries its trace", async () => {
    const report = await run(`return { status: "invariant-violation", distinctStates: 2,
      violation: { name: "Inv", trace: [{ state: {} }, { action: "Go", state: { n: 1, o: { x: 1 } } }, { label: "L", state: {} }, { state: { s: "x", o: [1] } }] } }`)
    expect(report.diagnostics[0]?.code).toBe("NF-V201")
    expect(report.obligations[0]?.counterexample?.actions).toBe("Go -> L -> <step>")
    const liveness = await run(
      `return { status: "liveness-violation", distinctStates: 1, failure: { message: "stuck", trace: [] } }`,
    )
    expect(liveness.diagnostics[0]?.code).toBe("NF-V202")
  })

  test("a throw or a timeout is an error, and the queue outlives it", async () => {
    const thrown = await run(`class SyntaxProblem extends Error {}; throw new SyntaxProblem("bad")`)
    expect(thrown.obligations[0]?.status).toBe("error")
    const slow = await run(
      `await new Promise((r) => setTimeout(r, 120)); return { status: "success" }`,
      20,
    )
    expect(slow.obligations[0]?.error).toContain("timed out")
    expect((await run(`return { status: "success", distinctStates: 1 }`)).ok).toBe(true)
  })

  test("a module without the two functions counts as absent", async () => {
    const cwd = await project({ "x.mjs": "export default 1\n" })
    const report = await verifyTlaModel(proof, { tlaModuleSpecifier: join(cwd, "x.mjs") })
    expect(report.diagnostics[0]?.evidence).toContain("missing:tla-package")
  })

  test("errors are classified by name", () => {
    class UnsupportedX extends Error {}
    class TypeScriptX extends Error {}
    expect(
      [new UnsupportedX(), new TypeScriptX(), new SyntaxError(), "x"].map(classifyTlaError),
    ).toEqual(["unsupported", "typescript", "syntax", "other"])
  })

  test("specs and stateful frontend modules are extracted", async () => {
    const cwd = await project({
      "spec.tla.ts": "export const x = 1\n",
      "frontend/store.ts":
        "let n = 0\nexport function inc() { n++ }\nexport function get() { while (n > 9) n--; return n }\n",
    })
    const found = extractTlaProofs(await discoverVerifiableModules(cwd))
    expect(found.includedModules).toEqual(["frontend/store.ts", "spec.tla.ts"])
  })
})
