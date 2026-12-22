import { afterEach, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { buildExplainReport, minimizeCounterexampleTrace } from "../../cli/src/verify-tool.ts"
import {
  autoExtractProjectProofs,
  BoundaryAssumptionError,
  checkSqlTenantScope,
  classifyTlaError,
  computeProofCacheKey,
  defineEquivalenceProof,
  definePolicyProof,
  discoverVerifiableModules,
  guardBoundary,
  readCachedProof,
  slicePureDecisionCore,
  v,
  verifyEquivalenceProof,
  verifyPolicyProof,
  writeCachedProof,
} from "../src/index.ts"

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await rm(dir, { recursive: true, force: true })
  }
})

describe("Track 4A: content-addressed proof cache", () => {
  test("caches proved obligations by content key and rejects tampered cache files", async () => {
    const dir = await makeTempDir("nifra-cache-")
    const key = computeProofCacheKey({
      obligationId: "policy.canEdit#noCrossTenant",
      kind: "smt-authz",
      specHash: "def456",
      moduleSha256: "abc123",
      solverEngine: "z3",
      solverVersion: "Z3 5.5.0",
      solverOptions: { rlimit: 500_000, seed: 1 },
    })

    expect(await readCachedProof(dir, key)).toBeUndefined()

    const wrote = await writeCachedProof(dir, key, {
      id: "policy.canEdit#noCrossTenant",
      kind: "smt-authz",
      module: "src/authz.ts",
      specHash: "def456",
      status: "proved",
      solverMs: 12,
    })
    expect(wrote).toBe(true)

    const hit = await readCachedProof(dir, key)
    expect(hit?.status).toBe("proved")
    expect(hit?.id).toBe("policy.canEdit#noCrossTenant")

    // Tampering with the cache entry must fail SHA-256 entryHash verification
    const cachePath = join(dir, ".nifra", "proof-cache", `${key}.json`)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const raw = JSON.parse(await readFile(cachePath, "utf8")) as Record<string, unknown>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    raw.obligation = { ...(raw.obligation as Record<string, unknown>), id: "tampered" }
    await writeFile(cachePath, JSON.stringify(raw), "utf8")
    expect(await readCachedProof(dir, key)).toBeUndefined()
  })
})

describe("Track 1A & 1B: differential equivalence proofs & role monotonicity", () => {
  test("proves semantically identical refactor and refutes off-by-one bug with NF-V105", async () => {
    const equivalent = defineEquivalenceProof({
      id: "equiv.discount",
      module: "src/pricing.ts",
      domain: {
        amount: v.int({ min: 0, max: 10_000 }),
        isVip: v.bool(),
      },
      before: (amount: number, isVip: boolean) => (isVip && amount >= 100 ? amount - 10 : amount),
      after: (amount: number, isVip: boolean) => {
        if (!isVip) return amount
        if (amount < 100) return amount
        return amount - 10
      },
    })
    const okReport = await verifyEquivalenceProof(equivalent)
    expect(okReport.ok).toBe(true)
    expect(okReport.obligations[0]?.kind).toBe("smt-equivalence")

    const buggy = defineEquivalenceProof({
      id: "equiv.discount.buggy",
      module: "src/pricing.ts",
      domain: {
        amount: v.int({ min: 0, max: 10_000 }),
        isVip: v.bool(),
      },
      before: (amount: number, isVip: boolean) => (isVip && amount >= 100 ? amount - 10 : amount),
      after: (amount: number, isVip: boolean) => (isVip && amount > 100 ? amount - 10 : amount),
    })
    const failReport = await verifyEquivalenceProof(buggy)
    expect(failReport.ok).toBe(false)
    expect(failReport.diagnostics[0]?.code).toBe("NF-V105")
    expect(failReport.obligations[0]?.counterexample?.amount).toBe(100)
    expect(failReport.obligations[0]?.counterexample?.isVip).toBe(true)
  })

  test("verifies symbolic role monotonicity via Z3 and catches privilege inversion", async () => {
    const monotonic = definePolicyProof({
      id: "policy.monotonic",
      module: "src/authz.ts",
      domain: {
        actor: v.object({
          tenantId: v.string({ nonEmpty: true }),
          role: v.enum("guest", "member", "admin"),
        }),
        doc: v.object({ tenantId: v.string({ nonEmpty: true }) }),
      },
      guard: (actor: { tenantId: string; role: string }, doc: { tenantId: string }) =>
        actor.tenantId === doc.tenantId && (actor.role === "member" || actor.role === "admin"),
      invariants: {
        noCrossTenant: (
          actor: { tenantId: string; role: string },
          doc: { tenantId: string },
          allowed: boolean,
        ) => !allowed || actor.tenantId === doc.tenantId,
      },
      monotonicity: [{ param: "actor", field: "role", order: ["guest", "member", "admin"] }],
    })
    const okRes = await verifyPolicyProof(monotonic)
    expect(okRes.ok).toBe(true)

    const inverted = definePolicyProof({
      id: "policy.inverted",
      module: "src/authz.ts",
      domain: {
        actor: v.object({
          tenantId: v.string({ nonEmpty: true }),
          role: v.enum("guest", "member", "admin"),
        }),
        doc: v.object({ tenantId: v.string({ nonEmpty: true }) }),
      },
      // Bug: allows member but forgets admin!
      guard: (actor: { tenantId: string; role: string }, doc: { tenantId: string }) =>
        actor.tenantId === doc.tenantId && actor.role === "member",
      invariants: {
        noCrossTenant: (
          actor: { tenantId: string; role: string },
          doc: { tenantId: string },
          allowed: boolean,
        ) => !allowed || actor.tenantId === doc.tenantId,
      },
      monotonicity: [{ param: "actor", field: "role", order: ["guest", "member", "admin"] }],
    })
    const failRes = await verifyPolicyProof(inverted)
    expect(failRes.ok).toBe(false)
    expect(failRes.diagnostics[0]?.code).toBe("NF-V101")
    expect(
      failRes.obligations.some(
        (o) =>
          o.id === "policy.inverted#roleMonotonicity_member_to_admin" && o.status === "refuted",
      ),
    ).toBe(true)
  })

  test("extracts diff-equivalence proofs in monorepo subdirectories with inline string-literal unions", async () => {
    const repoDir = await makeTempDir("nifra-diff-subdir-")
    const appDir = join(repoDir, "examples", "demo-app")
    const backendDir = join(appDir, "backend")
    await mkdir(backendDir, { recursive: true })

    const policyFile = join(backendDir, "policy.ts")
    const baseSource = [
      "export interface OrderActor {",
      "  readonly tenantId: string",
      '  readonly role: "admin" | "member" | "guest"',
      "}",
      "export interface OrderResource {",
      "  readonly tenantId: string",
      "}",
      "export function canReadOrder(actor: OrderActor, resource: OrderResource): boolean {",
      '  return actor.role !== "guest" && actor.tenantId === resource.tenantId',
      "}",
      "",
    ].join("\n")
    await writeFile(policyFile, baseSource, "utf8")

    execFileSync("git", ["init", "-q"], { cwd: repoDir })
    execFileSync("git", ["config", "user.email", "test@nifra.dev"], { cwd: repoDir })
    execFileSync("git", ["config", "user.name", "Nifra Test"], { cwd: repoDir })
    execFileSync("git", ["add", "."], { cwd: repoDir })
    execFileSync("git", ["commit", "-q", "-m", "initial"], { cwd: repoDir })

    // Mutate guard so admin is accidentally denied
    const mutatedSource = baseSource.replace('actor.role !== "guest"', 'actor.role === "member"')
    await writeFile(policyFile, mutatedSource, "utf8")

    const extracted = await autoExtractProjectProofs(appDir, {
      roots: ["."],
      diffBaseRef: "HEAD",
    })
    const equivProof = extracted.proofs.find(
      (p) =>
        p.kind === "equivalence-proof" &&
        p.id === "auto.diff.equivalence.backend.policy.canReadOrder",
    )
    expect(equivProof).toBeDefined()
    if (equivProof?.kind === "equivalence-proof") {
      const report = await verifyEquivalenceProof(equivProof)
      expect(report.ok).toBe(false)
      expect(report.diagnostics[0]?.code).toBe("NF-V105")
    }
  })
})

describe("Track 2A & 2B: runtime boundary guards & Drizzle SQL tenant-scope slicing", () => {
  test("guardBoundary enforces predicate and Standard Schema postconditions at runtime", async () => {
    const isValidInvoice = (val: unknown): val is { amount: number } =>
      typeof val === "object" &&
      val !== null &&
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
      typeof (val as { amount?: unknown }).amount === "number" &&
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
      (val as { amount: number }).amount >= 0

    expect(
      await guardBoundary("db.getInvoice", isValidInvoice, async () => ({ amount: 42 })),
    ).toEqual({
      amount: 42,
    })
    await expect(
      guardBoundary("db.getInvoice", isValidInvoice, async () => ({ amount: -5 })),
    ).rejects.toBeInstanceOf(BoundaryAssumptionError)

    const standardSchema = {
      "~standard": {
        version: 1 as const,
        validate: (value: unknown) =>
          typeof value === "string" && value.length > 0
            ? { value }
            : { issues: [{ message: "expected non-empty string" }] },
      },
    }
    expect(await guardBoundary("auth.token", standardSchema, () => "tok_1")).toBe("tok_1")
    await expect(guardBoundary("auth.token", standardSchema, () => "")).rejects.toBeInstanceOf(
      BoundaryAssumptionError,
    )
  })

  test("checkSqlTenantScope flags unscoped Drizzle queries with NF-V106 and honors exemptions", async () => {
    const dir = await makeTempDir("nifra-sql-scope-")
    await writeFile(
      join(dir, "schema.ts"),
      `import { pgTable, text } from "drizzle-orm/pg-core"
export const invoices = pgTable("invoices", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
})
`,
      "utf8",
    )
    await writeFile(
      join(dir, "repo-good.ts"),
      `import { eq } from "drizzle-orm"
import { invoices } from "./schema.ts"
export function listInvoices(db: any, tenantId: string) {
  return db.select().from(invoices).where(eq(invoices.tenantId, tenantId))
}
`,
      "utf8",
    )
    await writeFile(
      join(dir, "repo-bad.ts"),
      `import { invoices } from "./schema.ts"
export function leakAllInvoices(db: any) {
  return db.select().from(invoices)
}
`,
      "utf8",
    )

    const project = await discoverVerifiableModules(dir, { roots: ["."] })
    const res = checkSqlTenantScope(project)
    expect(res.ok).toBe(false)
    expect(res.diagnostics.some((d) => d.code === "NF-V106" && d.file === "repo-bad.ts")).toBe(true)

    const exempted = checkSqlTenantScope(project, { allowCrossTenantQueries: ["repo-bad.ts"] })
    expect(exempted.ok).toBe(true)
  })
})

describe("Track 3A & 3B: pure-core AST slicer & TLA error classification", () => {
  test("slices pure decision core cleanly and bails out on interleaved I/O", () => {
    const cleanHandler = `async function handleRefund(ctx: any) {
  const order = await db.findOrder(ctx.orderId)
  const canRefund = order.total >= ctx.amount && ctx.amount > 0
  const remaining = canRefund ? order.total - ctx.amount : order.total
  await db.saveOrder(order.id, remaining)
  return { remaining }
}`
    const sliced = slicePureDecisionCore(cleanHandler)
    expect(sliced.ok).toBe(true)
    expect(sliced.params).toContain("order")
    expect(sliced.pureStatementCount).toBeGreaterThanOrEqual(2)
    expect(sliced.pureFunctionSource).toContain("canRefund")

    const interleaved = `async function messy(ctx: any) {
  const a = await db.getA()
  const x = a + 1
  const b = await db.getB(x)
  const y = b + 1
  return y
}`
    const failed = slicePureDecisionCore(interleaved)
    expect(failed.ok).toBe(false)
    expect(failed.reason).toBe("interleaved-io")
  })

  test("classifies TLA-ts compiler error kinds cleanly", () => {
    class TlaUnsupportedError extends Error {}
    class TlaTypeScriptError extends Error {}
    class TlaSyntaxError extends Error {}
    expect(classifyTlaError(new TlaUnsupportedError("no regex"))).toBe("unsupported")
    expect(classifyTlaError(new TlaTypeScriptError("type error"))).toBe("typescript")
    expect(classifyTlaError(new TlaSyntaxError("bad token"))).toBe("syntax")
    expect(classifyTlaError(new Error("generic"))).toBe("other")
  })
})

describe("Track 5A: explain report & trace minimization", () => {
  test("minimizes redundant trace steps and builds structured repair payload with readOnlySpecFiles", () => {
    expect(minimizeCounterexampleTrace(["init", "noop", "noop", "submit", "submit"])).toEqual([
      "init",
      "noop",
      "submit",
    ])

    const explain = buildExplainReport({
      ok: false,
      obligations: [
        {
          id: "ui.checkout#noUnauthSubmit",
          kind: "state-machine-safety",
          module: "src/checkout.ts",
          specHash: "abc",
          status: "refuted",
          solverMs: 3,
          counterexample: { actions: "open -> open -> submit" },
        },
      ],
      diagnostics: [
        {
          code: "NF-V201",
          severity: "error",
          file: "src/checkout.ts",
          message: "State machine ui.checkout#noUnauthSubmit violated",
          fix: { recipe: "Guard submit on authenticated === true." },
        },
      ],
      replays: [".nifra/replays/verify-1234567890abcdef.json"],
    })

    expect(explain.ok).toBe(false)
    expect(explain.readOnlySpecFiles).toContain("nifra.assurance.ts")
    expect(explain.failingObligations[0]?.minimizedTrace).toEqual(["open", "submit"])
    expect(explain.repairCommand).toBe(
      "bunx nifra verify --replay .nifra/replays/verify-1234567890abcdef.json",
    )
  })
})
