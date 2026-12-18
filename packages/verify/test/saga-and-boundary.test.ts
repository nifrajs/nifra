import { describe, expect, test } from "bun:test"
import {
  checkVerifiedSubset,
  defineSagaProof,
  flattenDomain,
  parseZ3Model,
  v,
  verifySaga,
} from "../src/index.ts"

describe("durable saga & idempotency interleaving checker (defineSagaProof)", () => {
  test("proves idempotent reserve + charge saga across crashes, retries, and compensations", () => {
    interface CheckoutSagaState {
      readonly reserved: boolean
      readonly charged: boolean
      readonly chargeCount: number
    }

    const saga = defineSagaProof<CheckoutSagaState>({
      id: "orders.checkout-saga",
      module: "backend/saga.ts",
      initialState: { reserved: false, charged: false, chargeCount: 0 },
      steps: [
        {
          name: "reserveInventory",
          execute: (s) => (s.reserved ? s : { ...s, reserved: true }),
          compensate: (s) => ({ ...s, reserved: false }),
        },
        {
          name: "chargeCard",
          execute: (s) => (s.charged ? s : { ...s, charged: true, chargeCount: s.chargeCount + 1 }),
          compensate: (s) =>
            s.charged ? { ...s, charged: false, chargeCount: s.chargeCount - 1 } : s,
        },
      ],
      invariants: {
        neverDoubleCharged: (s) => s.chargeCount >= 0 && s.chargeCount <= 1,
      },
      terminalInvariants: {
        atomicOutcome: (s) => (s.reserved && s.charged) || (!s.reserved && !s.charged),
      },
    })

    const report = verifySaga(saga, { maxRetries: 2 })
    expect(report.ok).toBe(true)
    expect(report.diagnostics).toEqual([])
    expect(report.obligations.length).toBe(2)
    expect(
      report.obligations.every((o) => o.status === "proved" && o.kind === "saga-interleaving"),
    ).toBe(true)
  })

  test("catches non-idempotent double-charge on crash-retry with NF-V104 shortest schedule", () => {
    const buggySaga = defineSagaProof({
      id: "orders.buggy-charge",
      module: "backend/saga.ts",
      initialState: { chargeCount: 0 },
      steps: [
        {
          name: "chargeCard",
          // Bug: not idempotent — retrying after crash charges twice!
          execute: (s) => ({ chargeCount: s.chargeCount + 1 }),
          compensate: (s) => ({ chargeCount: Math.max(0, s.chargeCount - 1) }),
        },
      ],
      invariants: {
        neverDoubleCharged: (s) => s.chargeCount <= 1,
      },
    })

    const report = verifySaga(buggySaga)
    expect(report.ok).toBe(false)
    expect(report.diagnostics[0]?.code).toBe("NF-V104")
    expect(report.obligations[0]?.counterexample?.schedule).toContain("exec-crash-retry:chargeCard")
  })

  test("catches leaky compensation violating terminal atomicity with NF-V104", () => {
    const leakySaga = defineSagaProof({
      id: "orders.leaky-comp",
      module: "backend/saga.ts",
      initialState: { reserved: false, charged: false },
      steps: [
        {
          name: "reserve",
          execute: (s) => ({ ...s, reserved: true }),
          // Missing compensate! Failing at step 2 leaks reservation.
        },
        {
          name: "charge",
          execute: (s) => ({ ...s, charged: true }),
        },
      ],
      terminalInvariants: {
        atomic: (s) => s.reserved === s.charged,
      },
    })

    const report = verifySaga(leakySaga)
    expect(report.ok).toBe(false)
    expect(report.diagnostics[0]?.code).toBe("NF-V104")
    expect(report.obligations[0]?.counterexample?.phase).toBe("compensated")
  })
})

describe("closed-world frontend boundary checks (subset checker)", () => {
  test("rejects server-only imports and unsafe HTML sinks in verified frontend modules", () => {
    const badFrontend = [
      `"use nifra-verified"`,
      `import { readFileSync } from "node:fs"`,
      `import { eq } from "drizzle-orm"`,
      `export function renderUnsafe(el: { innerHTML: string }, html: string) {`,
      `  el.innerHTML = html`,
      `  return { dangerouslySetInnerHTML: { __html: html }, readFileSync, eq }`,
      `}`,
    ].join("\n")

    const result = checkVerifiedSubset("frontend/checkout.ts", badFrontend, {
      requireDirective: true,
    })
    expect(result.ok).toBe(false)
    const evidence = result.diagnostics.flatMap((d) => d.evidence ?? [])
    expect(result.diagnostics.every((d) => d.code === "NF-V003")).toBe(true)
    expect(evidence).toContain("server-import:node:fs")
    expect(evidence).toContain("server-import:drizzle-orm")
    expect(evidence).toContain("unsafe-sink:innerHTML")
    expect(evidence).toContain("unsafe-sink:dangerouslySetInnerHTML")
  })

  test("accepts pure verified frontend modules without server imports or raw HTML sinks", () => {
    const cleanFrontend = [
      `"use nifra-verified"`,
      `export function nextCount(count: number, delta: number): number {`,
      `  return count + delta`,
      `}`,
    ].join("\n")

    const result = checkVerifiedSubset("frontend/counter.ts", cleanFrontend, {
      requireDirective: true,
    })
    expect(result.ok).toBe(true)
    expect(result.diagnostics).toEqual([])
  })

  test("blocks bypasses: block-comment suppressions, re-exports, dynamic import, bracket sinks, globalThis.fetch, and parses TSX cleanly", () => {
    const bypass = [
      `"use nifra-verified"`,
      `/* @ts-ignore */`,
      `export * from "node:fs"`,
      `export async function bad(el: Record<string, string>) {`,
      `  el["innerHTML"] = "<b>x</b>"`,
      `  await import("drizzle-orm")`,
      `  return globalThis.fetch("https://example.com")`,
      `}`,
    ].join("\n")

    const res = checkVerifiedSubset("frontend/bypass.ts", bypass, { requireDirective: true })
    expect(res.ok).toBe(false)
    const evidence = res.diagnostics.flatMap((d) => d.evidence ?? [])
    expect(evidence.some((e) => e.includes("@ts-ignore"))).toBe(true)
    expect(evidence).toContain("server-import:node:fs")
    expect(evidence).toContain("server-import:drizzle-orm")
    expect(evidence).toContain("unsafe-sink:innerHTML")
    expect(evidence).toContain("callee:globalThis.fetch")

    const cleanTsx = [
      `"use nifra-verified"`,
      `export function Badge(props: { label: string }) {`,
      `  return <span>{props.label}</span>`,
      `}`,
    ].join("\n")
    const tsxRes = checkVerifiedSubset("frontend/Badge.tsx", cleanTsx, { requireDirective: true })
    expect(tsxRes.ok).toBe(true)
  })

  test("rejects invalid SMT-LIB2 identifiers and parses quoted parentheses & negative rationals in Z3 models", () => {
    expect(() => flattenDomain({ "bad) (assert true": v.bool() })).toThrow(
      "invalid symbolic identifier",
    )
    const parsed = parseZ3Model(
      `sat\n(model\n  (define-fun msg () String "hello (world) ""quoted""")\n  (define-fun rate () Real (- (/ 1 2)))\n)`,
    )
    expect(parsed.msg).toBe('hello (world) "quoted"')
    expect(parsed.rate).toBe(-0.5)
  })
})
