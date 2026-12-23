import { afterAll, describe, expect, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  checkVerifiedSubset,
  definePolicyProof,
  defineSagaProof,
  defineStateMachine,
  v,
  verifyProject,
} from "../src/index.ts"

const TMP_ROOT = mkdtempSync(join(tmpdir(), "verify-core-standalone-"))

afterAll(() => {
  rmSync(TMP_ROOT, { recursive: true, force: true })
})

describe("@nifrajs/verify-core (framework-agnostic standalone engine)", () => {
  test("has zero @nifrajs/* runtime dependencies in package.json", () => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const pkg = JSON.parse(readFileSync(join(import.meta.dir, "../package.json"), "utf8")) as {
      dependencies?: Record<string, string>
    }
    const deps = Object.keys(pkg.dependencies ?? {})
    expect(deps).toEqual([])
  })

  test("verifies a standalone non-Nifra TypeScript app (custom directive, Z3 + state-machine + saga, Ed25519 cert)", async () => {
    const cwd = join(TMP_ROOT, "express-nextjs-app")
    await mkdir(join(cwd, "src/auth"), { recursive: true })
    await mkdir(join(cwd, "frontend"), { recursive: true })

    await writeFile(
      join(cwd, "src/auth/policy.ts"),
      [
        `"use verified"`,
        `export function canAccessInvoice(actor: { orgId: string; role: string }, invoice: { orgId: string }): boolean {`,
        `  return actor.role !== "viewer" && actor.orgId === invoice.orgId`,
        `}`,
        "",
      ].join("\n"),
    )
    await writeFile(
      join(cwd, "frontend/billing.tsx"),
      [
        `"use verified"`,
        `export function BillingBadge(props: { status: "idle" | "paid" }) {`,
        `  return <span>{props.status}</span>`,
        `}`,
        "",
      ].join("\n"),
    )

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const pair = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair

    const baseOpts = {
      cwd,
      directive: "use verified",
      include: ["src/auth/policy.ts", "frontend/billing.tsx"],
      certificatePath: "proof.cert.json",
      proofs: [
        definePolicyProof({
          id: "billing.invoice.isolation",
          module: "src/auth/policy.ts",
          domain: {
            actor: v.object({
              orgId: v.string({ nonEmpty: true }),
              role: v.enum("owner", "admin", "viewer"),
            }),
            invoice: v.object({ orgId: v.string({ nonEmpty: true }) }),
          },
          guard: (actor: { orgId: string; role: string }, invoice: { orgId: string }) =>
            actor.role !== "viewer" && actor.orgId === invoice.orgId,
          invariants: {
            orgIsolated: (actor, invoice, allowed) => !allowed || actor.orgId === invoice.orgId,
            viewerDenied: (actor, _invoice, allowed) => actor.role !== "viewer" || !allowed,
          },
        }),
        defineStateMachine({
          id: "billing.ui",
          module: "frontend/billing.tsx",
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          initial: { authed: false, status: "idle" as "idle" | "paid" },
          events: ["LOGIN", "PAY", "LOGOUT"] as const,
          transition: (s, ev): { authed: boolean; status: "idle" | "paid" } => {
            if (ev === "LOGIN") return { authed: true, status: "idle" }
            if (ev === "LOGOUT") return { authed: false, status: "idle" }
            return s.authed ? { authed: true, status: "paid" } : s
          },
          invariants: {
            noUnauthPaid: (s) => !(s.status === "paid" && !s.authed),
          },
        }),
        defineSagaProof({
          id: "billing.charge-saga",
          module: "src/auth/policy.ts",
          initialState: { locked: false, billed: false },
          steps: [
            {
              name: "lock",
              execute: (s) => ({ ...s, locked: true }),
              compensate: (s) => ({ ...s, locked: false }),
            },
            {
              name: "bill",
              execute: (s) => ({ ...s, billed: true }),
              compensate: (s) => ({ ...s, billed: false }),
            },
          ],
          terminalInvariants: {
            atomic: (s) => s.locked === s.billed,
          },
        }),
      ],
      signer: (keyId: string) => ({
        keyId,
        sign: async (payload: Uint8Array) =>
          new Uint8Array(
            await crypto.subtle.sign("Ed25519", pair.privateKey, new Uint8Array(payload)),
          ),
      }),
      publicKey: () => pair.publicKey,
      requireSignature: true,
    }

    const emitted = await verifyProject({ ...baseOpts, emitCert: true, sign: "kms-prod-1" })
    expect(emitted.ok).toBe(true)
    expect(emitted.obligations.length).toBe(4)
    expect(emitted.signaturePath).toBe(join(cwd, "proof.cert.json.sig"))

    const verified = await verifyProject({ ...baseOpts, verifyCert: true })
    expect(verified.ok).toBe(true)
    expect(verified.signatureVerified).toBe(true)
  })

  test("blocks Prisma and Node builtins in standalone frontend modules without Nifra", () => {
    const bad = [
      `"use verified"`,
      `import { PrismaClient } from "@prisma/client"`,
      `export const x = PrismaClient`,
    ].join("\n")
    const res = checkVerifiedSubset("frontend/page.ts", bad, {
      requireDirective: true,
      directive: "use verified",
    })
    expect(res.ok).toBe(false)
    expect(res.diagnostics[0]?.evidence).toContain("server-import:@prisma/client")
  })

  test("supports external VerifyPreset with serverOnlyPackages and discoverRoutes + requireRouteProofs", async () => {
    const cwd = join(TMP_ROOT, "nextjs-preset-app")
    await mkdir(join(cwd, "frontend"), { recursive: true })
    await writeFile(
      join(cwd, "frontend/client.ts"),
      [`"use verified"`, `import { cookies } from "next/headers"`, `export const c = cookies`].join(
        "\n",
      ),
    )

    const nextjsPreset = {
      name: "nextjs",
      directive: "use verified",
      serverOnlyPackages: ["next/headers", "server-only"],
      discoverRoutes: () => [
        { method: "GET", path: "/api/health" },
        { method: "POST", path: "/api/billing" },
      ],
    }

    const res = await verifyProject({
      cwd,
      preset: nextjsPreset,
      include: ["frontend/client.ts"],
      requireRouteProofs: [{ methods: ["POST"], prefix: "/api/" }],
      proofs: [
        definePolicyProof({
          id: "billing.auth",
          domain: {
            actor: v.object({ orgId: v.string() }),
            target: v.object({ orgId: v.string() }),
          },
          guard: (actor: { orgId: string }, target: { orgId: string }) =>
            actor.orgId === target.orgId,
          invariants: { isolated: (a, t, ok) => !ok || a.orgId === t.orgId },
        }),
      ],
    })
    expect(res.ok).toBe(false)
    expect(res.diagnostics.some((d) => d.evidence?.includes("server-import:next/headers"))).toBe(
      true,
    )
    expect(
      res.diagnostics.some((d) => d.evidence?.includes("uncovered-route:POST /api/billing")),
    ).toBe(true)
  })
})
