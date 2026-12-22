import { describe, expect, test } from "bun:test"
import {
  compileFunctionToSmt,
  defineEquivalenceProof,
  definePolicyProof,
  definePredictiveProof,
  defineSagaProof,
  flattenDomain,
  guardBoundary,
  v,
  verifyEquivalenceProof,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifySaga,
} from "@nifrajs/verify-core"
import { canonicalJson } from "../../verify-core/src/canonical-json.ts"

const equivalence = (before: string, after: string, domain = { x: v.int() }) =>
  verifyEquivalenceProof(defineEquivalenceProof({ id: "e", module: "m.ts", domain, before, after }))

describe("claims the proofs must not make", () => {
  test("integer arithmetic that JavaScript would round is not proved", async () => {
    expect((await equivalence("(x) => (x + 1) - x", "(x) => 1")).ok).toBe(false)
    const bounded = { x: v.int({ min: 0, max: 100 }) }
    expect((await equivalence("(x) => (x + 1) - x", "(x) => 1", bounded)).ok).toBe(true)
  })

  test("a binding inside a branch does not reach what follows it", async () => {
    const before = "(x) => { const y = 1; if (x > 0) { const y = 2 } return y }"
    expect((await equivalence(before, "(x) => 1")).ok).toBe(true)
  })

  test("consecutive branches compile the shared rest once", () => {
    const flat = flattenDomain({ flag: v.bool() })
    const body = "if (flag) { if (flag) return false }\n".repeat(24)
    const flag = flat.env.get("flag")
    if (flag === undefined) throw new Error("no symbolic flag")
    const out = compileFunctionToSmt(`(flag) => { ${body} return true }`, [flag])
    expect(out.kind === "expr" && out.smt.length).toBeLessThan(20_000)
  })

  test("a single destructured key reads the domain by name, and a misspelled rule fails", async () => {
    const report = await verifyPolicyProof(
      definePolicyProof({
        id: "p",
        domain: { count: v.int({ min: 0 }) },
        guard: ({ count }: { count: number }) => count >= 0,
        invariants: { nonNegative: (count: number, allowed: boolean) => !allowed || count >= 0 },
        monotonicity: [{ param: "rol", field: "x", order: ["a", "b"] }],
      }),
    )
    expect(report.obligations.map((o) => o.status).sort()).toEqual(["error", "proved"])
  })

  test("a reconcile that adopts the server's total diverges when responses are reordered", () => {
    const report = verifyPredictiveCapability(
      definePredictiveProof({
        id: "ui",
        initialState: { n: 0 },
        actions: [{ d: 1 }, { d: 2 }],
        predict: (s: { n: number }, a: { d: number }) => ({ n: s.n + a.d }),
        applyServer: (s: { n: number }, a: { d: number }) => ({
          state: { n: s.n + a.d },
          output: s.n + a.d,
        }),
        reconcile: ({ output }: { output: number }) => ({ n: output }),
      }),
    )
    expect(report.ok).toBe(false)
  })

  test("a step that fails before committing is not compensated", () => {
    const report = verifySaga(
      defineSagaProof<{ held: number }>({
        id: "s",
        initialState: { held: 0 },
        steps: [
          {
            name: "hold",
            execute: (s) => ({ held: s.held + 1 }),
            compensate: (s) => ({ held: s.held - 1 }),
          },
        ],
        terminalInvariants: { nonNegative: (s) => s.held >= 0 },
      }),
      { maxRetries: 0 },
    )
    expect(report.ok).toBe(true)
  })

  test("state that canonical JSON would erase is refused, and __proto__ is kept", () => {
    expect(() => canonicalJson({ at: new Date(0) })).toThrow(TypeError)
    expect(canonicalJson(JSON.parse('{"__proto__":1}'))).toBe('{"__proto__":1}')
    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, () => 0, Symbol("s")])
      expect(() => canonicalJson({ value })).toThrow(TypeError)
  })

  test("an empty issues array is still a validation failure", async () => {
    const schema = { "~standard": { version: 1 as const, validate: () => ({ issues: [] }) } }
    await expect(guardBoundary("b", schema, () => 1)).rejects.toThrow("Boundary assumption")
  })
})
