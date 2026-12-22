import { describe, expect, test } from "bun:test"
import {
  buildProofCertificate,
  checkVerifiedSubset,
  defineBoundaryAxiom,
  defineContractProof,
  definePolicyProof,
  parseProofCertificate,
  serializeProofCertificate,
  signProofCertificate,
  v,
  verifyContractProof,
  verifyPolicyProof,
  verifyProofCertificateSignature,
} from "../src/index.ts"

describe("subset checker (use nifra-verified)", () => {
  test("accepts pure TypeScript inside the verified subset", () => {
    const code = [
      `"use nifra-verified"`,
      `export function canReadOrder(actorTenant: string, orderTenant: string, role: "admin" | "member" | "guest"): boolean {`,
      `  if (role === "guest") return false`,
      `  return actorTenant === orderTenant`,
      `}`,
    ].join("\n")
    const result = checkVerifiedSubset("src/auth/orders.ts", code, { requireDirective: true })
    expect(result.ok).toBe(true)
    expect(result.hasDirective).toBe(true)
    expect(result.diagnostics).toEqual([])
  })

  test("rejects any, type assertions, while loops, loose equality, ambient I/O, and NF-V suppressions", () => {
    const code = [
      `"use nifra-verified"`,
      `export function bad(x: any) {`,
      `  // nifra-expect NF-V101: skip`,
      `  while (x == 1) { fetch("https://example.com"); return x as number }`,
      `  return process.env.SECRET`,
      `}`,
    ].join("\n")
    const result = checkVerifiedSubset("src/auth/bad.ts", code)
    expect(result.ok).toBe(false)
    const codes = new Set(result.diagnostics.map((d) => d.code))
    expect(codes.has("NF-V001")).toBe(true)
    expect(codes.has("NF-V002")).toBe(true)
    expect(codes.has("NF-V003")).toBe(true)
  })
})

describe("Z3 SMT policy proofs (definePolicyProof)", () => {
  test("proves tenant isolation and guest denial hold across all symbolic inputs", async () => {
    const proof = definePolicyProof({
      id: "orders.read.tenant-isolation",
      module: "src/auth/orders-policy.ts",
      route: { method: "GET", path: "/orders/:id" },
      domain: {
        actor: v.object({
          id: v.string({ nonEmpty: true }),
          tenantId: v.string({ nonEmpty: true }),
          role: v.enum("admin", "member", "guest"),
        }),
        resource: v.object({
          ownerId: v.string({ nonEmpty: true }),
          tenantId: v.string({ nonEmpty: true }),
        }),
      },
      guard: (actor, resource) =>
        actor.role !== "guest" &&
        actor.tenantId === resource.tenantId &&
        (actor.role === "admin" || actor.id === resource.ownerId),
      invariants: {
        noCrossTenantAccess: (actor, resource, allowed) =>
          !allowed || actor.tenantId === resource.tenantId,
        guestNeverAllowed: (actor, _resource, allowed) => actor.role !== "guest" || !allowed,
      },
    })

    const report = await verifyPolicyProof(proof)
    expect(report.ok).toBe(true)
    expect(report.diagnostics).toEqual([])
    expect(report.obligations.length).toBe(2)
    expect(report.obligations.every((o) => o.status === "proved")).toBe(true)
  })

  test("refutes an AI-introduced precedence bug with a concrete Z3 counterexample", async () => {
    const buggyProof = definePolicyProof({
      id: "orders.read.buggy",
      module: "src/auth/orders-policy.ts",
      domain: {
        actor: v.object({
          tenantId: v.string({ nonEmpty: true }),
          role: v.enum("admin", "member", "guest"),
        }),
        resource: v.object({
          tenantId: v.string({ nonEmpty: true }),
        }),
      },
      // Bug: admin bypasses tenant boundary!
      guard: (actor, resource) =>
        actor.role === "admin" || (actor.role !== "guest" && actor.tenantId === resource.tenantId),
      invariants: {
        noCrossTenantAccess: (actor, resource, allowed) =>
          !allowed || actor.tenantId === resource.tenantId,
      },
    })

    const report = await verifyPolicyProof(buggyProof)
    expect(report.ok).toBe(false)
    expect(report.obligations[0]?.status).toBe("refuted")
    expect(report.obligations[0]?.counterexample?.["actor.role"]).toBe("admin")
    expect(report.obligations[0]?.counterexample?.["actor.tenantId"]).not.toBe(
      report.obligations[0]?.counterexample?.["resource.tenantId"],
    )
    expect(report.diagnostics[0]?.code).toBe("NF-V101")
    expect(report.diagnostics[0]?.evidence?.join(" ")).toContain("actor.role=admin")
  })
})

describe("Z3 SMT contract proofs (defineContractProof)", () => {
  test("proves refund handler preserves non-negative balance for all valid integers", async () => {
    const refundProof = defineContractProof({
      id: "orders.refund",
      module: "src/orders/refund.ts",
      input: {
        totalCents: v.int({ min: 0 }),
        refundCents: v.int({ min: 0 }),
      },
      requires: (totalCents, refundCents) => refundCents <= totalCents,
      handler: (totalCents, refundCents) => {
        const remaining = totalCents - refundCents
        const status = remaining === 0 ? "fully_refunded" : "partially_refunded"
        return { remaining, status }
      },
      ensures: (totalCents, refundCents, result) =>
        result.remaining >= 0 && result.remaining + refundCents === totalCents,
    })

    const report = await verifyContractProof(refundProof)
    expect(report.ok).toBe(true)
    expect(report.obligations[0]?.status).toBe("proved")
  })

  test("refutes missing upper-bound check with concrete integer counterexample", async () => {
    const buggyRefund = defineContractProof({
      id: "orders.refund.buggy",
      module: "src/orders/refund.ts",
      input: {
        totalCents: v.int({ min: 0 }),
        refundCents: v.int({ min: 0 }),
      },
      // Missing `refundCents <= totalCents` precondition or clamp!
      handler: (totalCents, refundCents) => ({ remaining: totalCents - refundCents }),
      ensures: (_totalCents, _refundCents, result) => result.remaining >= 0,
    })

    const report = await verifyContractProof(buggyRefund)
    expect(report.ok).toBe(false)
    expect(report.diagnostics[0]?.code).toBe("NF-V102")
    const ce = report.obligations[0]?.counterexample
    expect(typeof ce?.totalCents).toBe("number")
    expect(typeof ce?.refundCents).toBe("number")
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    expect((ce?.refundCents as number) > (ce?.totalCents as number)).toBe(true)
  })
})

describe("ProofCertificate (nifra.proof.json)", () => {
  test("builds canonical hashed certificate, detects tampering, and verifies Ed25519 signature", async () => {
    const boundary = defineBoundaryAxiom({
      id: "db.orders.findById",
      module: "src/orders/boundaries.ts",
      assumptions: ["out.totalCents >= 0"],
    })
    const cert = buildProofCertificate({
      manifestContentHash: "a".repeat(64),
      solvers: {
        smt: { engine: "z3", version: "4.13.4", seed: 1, rlimit: 500_000 },
      },
      verifiedModules: [{ path: "src/auth/orders-policy.ts", sha256: "b".repeat(64) }],
      obligations: [
        {
          id: "orders.read#noCrossTenantAccess",
          kind: "smt-authz",
          module: "src/auth/orders-policy.ts",
          specHash: "c".repeat(64),
          status: "proved",
          solverMs: 12,
        },
      ],
      assumedBoundaries: [
        {
          id: boundary.id,
          module: boundary.module ?? "src/orders/boundaries.ts",
          runtimeSchemaEnforced: true,
          assumptions: boundary.assumptions,
        },
      ],
    })

    const json = serializeProofCertificate(cert)
    const parsed = parseProofCertificate(json)
    expect(parsed.contentHash).toBe(cert.contentHash)

    // Tampering with the certificate must fail hash verification
    const tampered = json.replace("orders.read#noCrossTenantAccess", "orders.read#tampered")
    expect(() => parseProofCertificate(tampered)).toThrow(/contentHash mismatch/)

    // Detached Ed25519 sign + verify
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const pair = (await crypto.subtle.generateKey("Ed25519", true, [
      "sign",
      "verify",
    ])) as CryptoKeyPair
    const sig = await signProofCertificate(cert, {
      algorithm: "Ed25519",
      keyId: "test-key-1",
      sign: (payload) => crypto.subtle.sign("Ed25519", pair.privateKey, payload),
    })
    expect(await verifyProofCertificateSignature(cert, sig, pair.publicKey)).toBe(true)
  })
})
