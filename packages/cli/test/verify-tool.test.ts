import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { mkdir, readFile, symlink, unlink, writeFile } from "node:fs/promises"
import { join, resolve } from "node:path"
import { server } from "@nifrajs/core/server"
import { bindCommandArgv, commandMcpName, findCommandSpec } from "../src/command-catalog.ts"
import { collectVerificationLevels } from "../src/levels-tool.ts"
import { runManifestEmit } from "../src/manifest-tool.ts"
import { projectTools } from "../src/mcp-exec.ts"
import { isolateTools } from "../src/mcp-isolate.ts"
import { collectFormalVerification, runVerify, runVerifyReplay } from "../src/verify-tool.ts"
import { planProofs } from "../src/work-graph.ts"
import {
  createFixtureProject,
  createFixtureRoot,
  FIXTURE_TSCONFIG,
  removeFixtureRoot,
} from "./fixture-root.ts"

const FIXTURES = createFixtureRoot("nifra-verify-fixtures-")

afterAll(() => {
  removeFixtureRoot(FIXTURES)
})

async function createVerifiedProject(
  name: string,
  options: { buggyGuard?: boolean; badSubset?: boolean } = {},
): Promise<string> {
  const cwd = createFixtureProject(FIXTURES, `${name}-`)
  await mkdir(join(cwd, "backend"), { recursive: true })
  await writeFile(join(cwd, "tsconfig.json"), FIXTURE_TSCONFIG)

  await writeFile(
    join(cwd, "backend/policy.ts"),
    [
      `"use nifra-verified"`,
      ...(options.badSubset === true
        ? [`export function leak(x: any) { return x as number }`]
        : []),
      `export function canReadOrder(actor: { tenantId: string; role: string }, resource: { tenantId: string }): boolean {`,
      options.buggyGuard === true
        ? `  return actor.role === "admin" || actor.tenantId === resource.tenantId`
        : `  return actor.role !== "guest" && actor.tenantId === resource.tenantId`,
      `}`,
      "",
    ].join("\n"),
  )

  await writeFile(
    join(cwd, "backend/app.ts"),
    [
      `import { server } from "@nifrajs/core"`,
      `const body = {`,
      `  "~standard": { version: 1 as const, vendor: "verify-test", validate: (value: any) => (typeof value?.amount === "number" ? { value } : { issues: [{ message: "amount" }] }) },`,
      `  jsonSchema: { type: "object", properties: { amount: { type: "number", minimum: 1, maximum: 9 } }, required: ["amount"] },`,
      `}`,
      `export const backend = server().post("/orders", { body }, () => ({ ok: true }))`,
      "",
    ].join("\n"),
  )

  await writeFile(
    join(cwd, "nifra.assurance.ts"),
    [
      `import { defineAssuranceConfig } from "@nifrajs/core/assurance"`,
      `import { definePolicyProof, v } from "@nifrajs/verify"`,
      `import { backend } from "./backend/app.ts"`,
      `import { canReadOrder } from "./backend/policy.ts"`,
      `const orderAuthzProof = definePolicyProof({`,
      `  id: "orders.read.tenant-isolation",`,
      `  module: "backend/policy.ts",`,
      `  domain: {`,
      `    actor: v.object({ tenantId: v.string({ nonEmpty: true }), role: v.enum("admin", "member", "guest") }),`,
      `    resource: v.object({ tenantId: v.string({ nonEmpty: true }) }),`,
      `  },`,
      `  guard: canReadOrder,`,
      `  invariants: {`,
      `    noCrossTenantAccess: (actor, resource, allowed) => !allowed || actor.tenantId === resource.tenantId,`,
      `  },`,
      `})`,
      `export default defineAssuranceConfig({`,
      `  source: backend,`,
      `  policy: { rules: [{ name: "all", match: {}, require: [] }] },`,
      `  invariants: { executor: (request) => backend.fetch(request) },`,
      `  verification: {`,
      `    include: ["backend/policy.ts"],`,
      `    proofs: [orderAuthzProof],`,
      `  },`,
      `})`,
      "",
    ].join("\n"),
  )

  return cwd
}

describe("nifra verify and L5 gate", () => {
  test("passes Z3 proof, emits Proof Certificate bound to L3 manifest, and satisfies L5", async () => {
    const cwd = await createVerifiedProject("passing")
    expect(await runManifestEmit(cwd)).toBe(true)

    const emitted = await collectFormalVerification(cwd, { emitCert: true })
    expect(emitted.ok).toBe(true)
    expect(emitted.obligations.length).toBe(1)
    expect(emitted.obligations[0]?.status).toBe("proved")
    expect(emitted.certificate?.proofCertificateVersion).toBe(1)

    // Verify certificate passes and L5 holds in nifra levels
    expect(await runVerify(cwd, { verifyCert: true, json: true })).toBe(true)
    const levels = await collectVerificationLevels(cwd)
    expect(levels.levels[5]?.ok).toBe(true)
    expect(levels.levels[5]?.name).toBe("formally verified")
  })

  test("refutes buggy authz guard with NF-V101 counterexample and fails L5", async () => {
    const cwd = await createVerifiedProject("buggy", { buggyGuard: true })
    expect(await runManifestEmit(cwd)).toBe(true)

    const result = await collectFormalVerification(cwd, { emitCert: true })
    expect(result.ok).toBe(false)
    expect(result.diagnostics[0]?.code).toBe("NF-V101")
    expect(result.certificate).toBeUndefined()
  })

  test("fails a replay whose saved obligation no longer exists", async () => {
    const cwd = await createVerifiedProject("replay-absent")
    expect(await runManifestEmit(cwd)).toBe(true)
    await writeFile(
      join(cwd, "replay.json"),
      JSON.stringify({ gate: "verify", case: "orders.removed" }),
    )

    const replay = await runVerifyReplay(cwd, "replay.json")
    expect(replay.ok).toBe(false)
    expect(replay.verification.ok).toBe(false)
    expect(replay.verification.diagnostics.map((d) => d.code)).toContain("NF-V301")
  })

  test("refuses a replay path that leaves the project through a symlink", async () => {
    const cwd = await createVerifiedProject("replay-link")
    const outside = createFixtureProject(FIXTURES, "replay-outside-")
    await writeFile(join(outside, "replay.json"), JSON.stringify({ gate: "verify", case: "x" }))
    await symlink(join(outside, "replay.json"), join(cwd, "replay.json"))

    expect(runVerifyReplay(cwd, "replay.json")).rejects.toThrow("escapes project root")
  })

  test("rejects forbidden subset escape hatches (any / as) with NF-V002", async () => {
    const cwd = await createVerifiedProject("bad-subset", { badSubset: true })
    const result = await collectFormalVerification(cwd)
    expect(result.ok).toBe(false)
    expect(result.diagnostics.some((d) => d.code === "NF-V002")).toBe(true)
  })

  test("discharges combined backend Z3 + frontend state-machine + predictive UI proofs in one L5 certificate", async () => {
    const cwd = createFixtureProject(FIXTURES, "fullstack-l5-")
    await mkdir(join(cwd, "backend"), { recursive: true })
    await mkdir(join(cwd, "frontend"), { recursive: true })
    await writeFile(join(cwd, "tsconfig.json"), FIXTURE_TSCONFIG)
    await writeFile(
      join(cwd, "backend/policy.ts"),
      [
        `"use nifra-verified"`,
        `export function canRead(actor: { tenantId: string }, resource: { tenantId: string }): boolean {`,
        `  return actor.tenantId === resource.tenantId`,
        `}`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "frontend/machine.ts"),
      [
        `"use nifra-verified"`,
        `export function nextStep(s: { auth: boolean; submitting: boolean }, ev: "IN" | "OUT" | "GO") {`,
        `  if (ev === "IN") return { auth: true, submitting: false }`,
        `  if (ev === "OUT") return { auth: false, submitting: false }`,
        `  return s.auth ? { auth: true, submitting: true } : s`,
        `}`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "backend/app.ts"),
      [
        `import { server } from "@nifrajs/core"`,
        `export const backend = server().get("/health", () => ({ ok: true }))`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "nifra.assurance.ts"),
      [
        `import { defineAssuranceConfig } from "@nifrajs/core/assurance"`,
        `import { definePolicyProof, definePredictiveProof, defineStateMachine, v } from "@nifrajs/verify"`,
        `import { backend } from "./backend/app.ts"`,
        `import { canRead } from "./backend/policy.ts"`,
        `import { nextStep } from "./frontend/machine.ts"`,
        `export default defineAssuranceConfig({`,
        `  source: backend,`,
        `  policy: { rules: [{ name: "all", match: {}, require: [] }] },`,
        `  invariants: { executor: (request) => backend.fetch(request) },`,
        `  verification: {`,
        `    include: ["backend/policy.ts", "frontend/machine.ts"],`,
        `    proofs: [`,
        `      definePolicyProof({`,
        `        id: "backend.tenant",`,
        `        module: "backend/policy.ts",`,
        `        domain: { actor: v.object({ tenantId: v.string() }), resource: v.object({ tenantId: v.string() }) },`,
        `        guard: canRead,`,
        `        invariants: { isolated: (actor, resource, ok) => !ok || actor.tenantId === resource.tenantId },`,
        `      }),`,
        `      defineStateMachine({`,
        `        id: "frontend.checkout",`,
        `        module: "frontend/machine.ts",`,
        `        initial: { auth: false, submitting: false },`,
        `        events: ["IN", "OUT", "GO"] as const,`,
        `        transition: nextStep,`,
        `        invariants: { noUnauthSubmit: (s) => !(s.submitting && !s.auth) },`,
        `      }),`,
        `      definePredictiveProof({`,
        `        id: "frontend.cart",`,
        `        module: "frontend/machine.ts",`,
        `        initialState: { count: 0 },`,
        `        actions: [{ delta: 1 }],`,
        `        predict: (s, i) => ({ count: s.count + i.delta }),`,
        `        applyServer: (s, i) => ({ state: { count: s.count + i.delta }, output: { delta: i.delta } }),`,
        `        reconcile: ({ previous, output }) => ({ count: previous.count + output.delta }),`,
        `        invariants: { nonNegative: (s) => s.count >= 0 },`,
        `      }),`,
        `    ],`,
        `  },`,
        `})`,
        "",
      ].join("\n"),
    )

    expect(await runManifestEmit(cwd)).toBe(true)
    const result = await collectFormalVerification(cwd, { emitCert: true })
    expect(result.ok).toBe(true)
    expect(result.obligations.length).toBe(4) // 1 Z3 + 1 state-machine + 2 predictive-ui
    expect(result.certificate?.solvers.smt?.engine).toBe("z3")
    expect(result.certificate?.solvers.modelChecker?.engine).toBe("nifra-bmc")

    const levels = await collectVerificationLevels(cwd)
    expect(levels.levels[5]?.ok).toBe(true)
  })

  test("wires nifra verify into command-catalog, CLI subprocess, and MCP nifra_verify CEGIS loop", async () => {
    const spec = findCommandSpec("verify")
    expect(spec).toBeDefined()
    expect(spec?.transports).toEqual(["cli", "mcp"])
    expect(commandMcpName("verify")).toBe("nifra_verify")
    expect(bindCommandArgv(spec!, ["--emit-cert", "--json"])).toMatchObject({
      emitCert: true,
      json: true,
    })

    // 1. Start with a buggy guard; MCP nifra_verify returns NF-V101 counterexample
    const cwd = await createVerifiedProject("mcp-cegis", { buggyGuard: true })
    expect(await runManifestEmit(cwd)).toBe(true)

    const verifyTool = isolateTools(cwd, projectTools(cwd)).find((t) => t.name === "nifra_verify")
    expect(verifyTool).toBeDefined()
    const ctx = { signal: new AbortController().signal, requestId: 1, reportProgress: () => {} }

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const first = JSON.parse(String(await verifyTool!.handler({ emitCert: true }, ctx))) as {
      ok: boolean
      diagnostics: Array<{ code: string }>
    }
    expect(first.ok).toBe(false)
    expect(first.diagnostics[0]?.code).toBe("NF-V101")

    // 2. Agent fixes the guard; CLI `nifra verify --emit-cert --json` proves & emits Proof Certificate
    await writeFile(
      join(cwd, "backend/policy.ts"),
      [
        `"use nifra-verified"`,
        `export function canReadOrder(actor: { tenantId: string; role: string }, resource: { tenantId: string }): boolean {`,
        `  return actor.role !== "guest" && actor.tenantId === resource.tenantId`,
        `}`,
        "",
      ].join("\n"),
    )

    const cli = resolve(import.meta.dir, "../src/cli.ts")
    const proc = Bun.spawnSync(
      [process.execPath, "--no-env-file", cli, "verify", "--emit-cert", "--json"],
      { cwd, timeout: 15_000 },
    )
    expect(proc.exitCode).toBe(0)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const cliResult = JSON.parse(proc.stdout.toString()) as {
      ok: boolean
      certificate?: { proofCertificateVersion: number }
    }
    expect(cliResult.ok).toBe(true)
    expect(cliResult.certificate?.proofCertificateVersion).toBe(1)

    // 3. MCP nifra_verify with verifyCert: true confirms the emitted certificate
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const verified = JSON.parse(String(await verifyTool!.handler({ verifyCert: true }, ctx))) as {
      ok: boolean
    }
    expect(verified.ok).toBe(true)
  })

  test("signs and verifies nifra.proof.json.sig with Ed25519, fails closed on tamper/missing, and blocks MCP sign", async () => {
    const cwd = createFixtureProject(FIXTURES, "signed-l5-")
    await mkdir(join(cwd, "backend"), { recursive: true })
    await writeFile(join(cwd, "tsconfig.json"), FIXTURE_TSCONFIG)

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const pair = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair
    const privJwk = await crypto.subtle.exportKey("jwk", pair.privateKey)
    const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey)
    await writeFile(join(cwd, "keypair.json"), JSON.stringify({ privJwk, pubJwk }))

    await writeFile(
      join(cwd, "backend/policy.ts"),
      [
        `"use nifra-verified"`,
        `export function canAccess(actor: { tenantId: string }, resource: { tenantId: string }): boolean {`,
        `  return actor.tenantId === resource.tenantId`,
        `}`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "backend/app.ts"),
      [
        `import { server } from "@nifrajs/core"`,
        `export const backend = server().get("/health", () => ({ ok: true }))`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "nifra.assurance.ts"),
      [
        `import { readFileSync } from "node:fs"`,
        `import { join } from "node:path"`,
        `import { defineAssuranceConfig } from "@nifrajs/core/assurance"`,
        `import { definePolicyProof, v } from "@nifrajs/verify"`,
        `import { backend } from "./backend/app.ts"`,
        `import { canAccess } from "./backend/policy.ts"`,
        `const { privJwk, pubJwk } = JSON.parse(readFileSync(join(import.meta.dir, "keypair.json"), "utf8"))`,
        `export default defineAssuranceConfig({`,
        `  source: backend,`,
        `  policy: { rules: [{ name: "all", match: {}, require: [] }] },`,
        `  invariants: { executor: (request) => backend.fetch(request) },`,
        `  verification: {`,
        `    include: ["backend/policy.ts"],`,
        `    requireSignature: true,`,
        `    signer: async (keyRef) => {`,
        `      const privateKey = await crypto.subtle.importKey("jwk", privJwk, "Ed25519", false, ["sign"])`,
        `      return {`,
        `        keyId: keyRef,`,
        `        sign: async (payload) => new Uint8Array(await crypto.subtle.sign("Ed25519", privateKey, payload)),`,
        `      }`,
        `    },`,
        `    publicKey: async () => crypto.subtle.importKey("jwk", pubJwk, "Ed25519", false, ["verify"]),`,
        `    proofs: [`,
        `      definePolicyProof({`,
        `        id: "signed.tenant",`,
        `        module: "backend/policy.ts",`,
        `        domain: { actor: v.object({ tenantId: v.string() }), resource: v.object({ tenantId: v.string() }) },`,
        `        guard: canAccess,`,
        `        invariants: { isolated: (a, r, ok) => !ok || a.tenantId === r.tenantId },`,
        `      }),`,
        `    ],`,
        `  },`,
        `})`,
        "",
      ].join("\n"),
    )

    expect(await runManifestEmit(cwd)).toBe(true)

    // 1. CLI --emit-cert --sign writes nifra.proof.json + nifra.proof.json.sig
    const cli = resolve(import.meta.dir, "../src/cli.ts")
    const signedProc = Bun.spawnSync(
      [
        process.execPath,
        "--no-env-file",
        cli,
        "verify",
        "--emit-cert",
        "--sign",
        "release-key",
        "--json",
      ],
      { cwd, timeout: 15_000 },
    )
    expect(signedProc.exitCode).toBe(0)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const signedJson = JSON.parse(signedProc.stdout.toString()) as {
      ok: boolean
      signaturePath?: string
    }
    expect(signedJson.ok).toBe(true)
    expect(signedJson.signaturePath).toBe(join(cwd, "nifra.proof.json.sig"))
    expect(existsSync(join(cwd, "nifra.proof.json.sig"))).toBe(true)

    // 2. verifyCert: true verifies Ed25519 signature and L5 passes in nifra levels
    const verified = await collectFormalVerification(cwd, { verifyCert: true })
    expect(verified.ok).toBe(true)
    expect(verified.signatureVerified).toBe(true)
    const levels = await collectVerificationLevels(cwd)
    expect(levels.levels[5]?.ok).toBe(true)

    // 3. Tampered .sig fails closed with NF-V301
    const sigFile = join(cwd, "nifra.proof.json.sig")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const sigObj = JSON.parse(await readFile(sigFile, "utf8")) as { signature: string }
    const tamperedSig = (sigObj.signature[0] === "A" ? "B" : "A") + sigObj.signature.slice(1)
    await writeFile(sigFile, JSON.stringify({ ...sigObj, signature: tamperedSig }))
    const tampered = await collectFormalVerification(cwd, { verifyCert: true })
    expect(tampered.ok).toBe(false)
    expect(tampered.diagnostics.some((d) => d.code === "NF-V301")).toBe(true)

    // 4. Missing .sig under requireSignature: true fails closed with NF-V301
    await unlink(sigFile)
    const missingSig = await collectFormalVerification(cwd, { verifyCert: true })
    expect(missingSig.ok).toBe(false)
    expect(missingSig.diagnostics.some((d) => d.code === "NF-V301")).toBe(true)

    // 5. MCP nifra_verify neither advertises nor accepts `sign`
    const verifyTool = projectTools(cwd).find((t) => t.name === "nifra_verify")
    expect(verifyTool).toBeDefined()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const props = (verifyTool!.inputSchema as { properties?: Record<string, unknown> }).properties
    expect(props?.sign).toBeUndefined()
    const ctx = { signal: new AbortController().signal, requestId: 2, reportProgress: () => {} }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const denied = JSON.parse(String(await verifyTool!.handler({ sign: "release-key" }, ctx))) as {
      ok: boolean
      error?: string
    }
    expect(denied.ok).toBe(false)
    expect(denied.error).toBe("sign is available only from the nifra CLI")
  })

  test("planProofs supports L5 formal verification gate", () => {
    const plan = planProofs(
      { version: 1, digest: "d", nodes: [], edges: [], freshness: { ok: true } },
      { changedFiles: [], impactedNodes: [], impactedRoutes: [] },
      5,
    )
    expect(plan.targetLevel).toBe(5)
    expect(plan.steps.map((s) => s.level)).toEqual([0, 1, 2, 3, 4, 5])
    expect(plan.steps[5]?.id).toBe("proof:formal")
    expect(plan.steps[5]?.kind).toBe("formal")
  })

  test("enforces verification.requireRouteProofs and discharges saga proofs in L5 certificate", async () => {
    const cwd = createFixtureProject(FIXTURES, "route-proofs-saga-")
    await mkdir(join(cwd, "backend"), { recursive: true })
    await writeFile(join(cwd, "tsconfig.json"), FIXTURE_TSCONFIG)
    await writeFile(
      join(cwd, "backend/policy.ts"),
      [
        `"use nifra-verified"`,
        `export function canWrite(actor: { tenantId: string }, resource: { tenantId: string }): boolean {`,
        `  return actor.tenantId === resource.tenantId`,
        `}`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "backend/app.ts"),
      [
        `import { server } from "@nifrajs/core"`,
        `export const backend = server()`,
        `  .get("/health", () => ({ ok: true }))`,
        `  .post("/orders", () => ({ ok: true }))`,
        "",
      ].join("\n"),
    )
    // First: requireRouteProofs selects POST /orders, but the proof omits `route` binding → NF-V301
    const writeConfig = async (filename: string, bindRoute: boolean) => {
      await writeFile(
        join(cwd, filename),
        [
          `import { defineAssuranceConfig } from "@nifrajs/core/assurance"`,
          `import { definePolicyProof, defineSagaProof, v } from "@nifrajs/verify"`,
          `import { backend } from "./backend/app.ts"`,
          `import { canWrite } from "./backend/policy.ts"`,
          `export default defineAssuranceConfig({`,
          `  source: backend,`,
          `  policy: { rules: [{ name: "all", match: {}, require: [] }] },`,
          `  verification: {`,
          `    include: ["backend/policy.ts"],`,
          `    requireRouteProofs: [{ methods: ["POST"] }],`,
          `    proofs: [`,
          `      definePolicyProof({`,
          `        id: "orders.create.tenant",`,
          `        module: "backend/policy.ts",`,
          ...(bindRoute ? [`        route: { method: "POST", path: "/orders" },`] : []),
          `        domain: { actor: v.object({ tenantId: v.string() }), resource: v.object({ tenantId: v.string() }) },`,
          `        guard: canWrite,`,
          `        invariants: { isolated: (a, r, ok) => !ok || a.tenantId === r.tenantId },`,
          `      }),`,
          `      defineSagaProof({`,
          `        id: "orders.saga",`,
          `        module: "backend/policy.ts",`,
          `        initialState: { reserved: false, charged: false },`,
          `        steps: [`,
          `          { name: "reserve", execute: (s) => ({ ...s, reserved: true }), compensate: (s) => ({ ...s, reserved: false }) },`,
          `          { name: "charge", execute: (s) => ({ ...s, charged: true }), compensate: (s) => ({ ...s, charged: false }) },`,
          `        ],`,
          `        terminalInvariants: { atomic: (s) => s.reserved === s.charged },`,
          `      }),`,
          `    ],`,
          `  },`,
          `})`,
          "",
        ].join("\n"),
      )
    }

    await writeConfig("nifra.assurance.ts", false)
    expect(await runManifestEmit(cwd)).toBe(true)
    const uncovered = await collectFormalVerification(cwd, { emitCert: true })
    expect(uncovered.ok).toBe(false)
    expect(
      uncovered.diagnostics.some(
        (d) => d.code === "NF-V301" && d.evidence?.includes("uncovered-route:POST /orders"),
      ),
    ).toBe(true)

    await writeConfig("nifra.assurance.covered.ts", true)
    const covered = await collectFormalVerification(cwd, {
      config: "nifra.assurance.covered.ts",
      emitCert: true,
    })
    expect(covered.ok).toBe(true)
    expect(
      covered.obligations.some((o) => o.kind === "saga-interleaving" && o.status === "proved"),
    ).toBe(true)
    expect(covered.certificate?.obligations.length).toBe(2)

    // Path traversal in include or certificatePath fails closed
    const escaped = await collectFormalVerification(cwd, {
      source: undefined,
      verification: {
        include: ["../outside.ts"],
        certificatePath: "../escape.proof.json",
        proofs: [],
      },
    })
    expect(escaped.ok).toBe(false)
    expect(escaped.diagnostics.some((d) => d.evidence?.includes("path-escape:include"))).toBe(true)
    expect(
      escaped.diagnostics.some((d) => d.evidence?.includes("path-escape:certificatePath")),
    ).toBe(true)

    // Stale certificate where obligation set changes without touching backend/policy.ts fails closed
    await writeFile(
      join(cwd, "nifra.assurance.drifted.ts"),
      [
        `import { defineAssuranceConfig } from "@nifrajs/core/assurance"`,
        `import { definePolicyProof, v } from "@nifrajs/verify"`,
        `import { backend } from "./backend/app.ts"`,
        `import { canWrite } from "./backend/policy.ts"`,
        `export default defineAssuranceConfig({`,
        `  source: backend,`,
        `  policy: { rules: [{ name: "all", match: {}, require: [] }] },`,
        `  verification: {`,
        `    include: ["backend/policy.ts"],`,
        `    proofs: [`,
        `      definePolicyProof({`,
        `        id: "orders.create.tenant",`,
        `        module: "backend/policy.ts",`,
        `        domain: { actor: v.object({ tenantId: v.string() }), resource: v.object({ tenantId: v.string() }) },`,
        `        guard: canWrite,`,
        `        invariants: { isolated: (a, r, ok) => !ok || a.tenantId === r.tenantId },`,
        `      }),`,
        `    ],`,
        `  },`,
        `})`,
        "",
      ].join("\n"),
    )
    const drifted = await collectFormalVerification(cwd, {
      config: "nifra.assurance.drifted.ts",
      verifyCert: true,
    })
    expect(drifted.ok).toBe(false)
    expect(
      drifted.diagnostics.some(
        (d) => d.code === "NF-V301" && d.message.includes("obligation set changed"),
      ),
    ).toBe(true)
  })

  test("a project with only SQL tenant scope is verified without a verification config", async () => {
    const cwd = createFixtureProject(FIXTURES, "sql-only-")
    await mkdir(join(cwd, "backend"), { recursive: true })
    await writeFile(join(cwd, "tsconfig.json"), FIXTURE_TSCONFIG)
    await writeFile(
      join(cwd, "backend/load.ts"),
      [
        `export const invoices = pgTable("invoices", { tenantId: text() })`,
        `export const load = (t: string) => db.select().from(invoices).where(eq(invoices.tenantId, t))`,
        "",
      ].join("\n"),
    )
    const result = await collectFormalVerification(cwd, { source: {} })
    expect(result.obligations.map((o) => [o.kind, o.status])).toEqual([
      ["sql-tenant-scope", "proved"],
    ])
  })

  test("an access selector without capability definitions fails instead of matching nothing", async () => {
    const cwd = createFixtureProject(FIXTURES, "selector-")
    const result = await collectFormalVerification(cwd, {
      source: server().post("/orders", () => ({ ok: true })),
      verification: { requireRouteProofs: [{ access: "write" }], proofs: [] },
    })
    expect(result.diagnostics.flatMap((d) => d.evidence ?? [])).toContain(
      "missing:capability-definitions",
    )
  })
})
