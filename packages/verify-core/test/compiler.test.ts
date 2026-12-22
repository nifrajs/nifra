import { describe, expect, test } from "bun:test"
import {
  defineContractProof,
  defineEquivalenceProof,
  definePolicyProof,
  v,
  verifyContractProof,
  verifyEquivalenceProof,
  verifyPolicyProof,
} from "../src/index.ts"

const domain = {
  x: v.int({ min: -3, max: 3 }),
  flag: v.bool(),
  r: v.real({ min: -1, max: 1 }),
  only: v.enum("a"),
  user: v.object({ role: v.enum("a", "b"), age: v.int({ min: 0, max: 9 }) }),
}
const status = async (body: string) =>
  (
    await verifyEquivalenceProof(
      defineEquivalenceProof({
        id: "e",
        module: "m.ts",
        domain,
        before: `(x, flag, r, only, user) => ${body}`,
        after: `(x, flag, r, only, user) => ${body}`,
      }),
    )
  ).obligations[0]?.status

describe("the compiled subset", () => {
  test.each([
    "(x + 1) * 2 - x",
    "-x > +x || !flag && x !== 1",
    "x <= 1 && x >= -1 && x < 2",
    'only === `a` && user.role === "b"',
    "r > 0.5 ? r : -r",
    "({ ...user, x, 'quoted': true })",
    "(flag ? user : user)",
    "{ const y = x + 1; const z = y; return z }",
    '{ if (flag) { return user } else { return { role: "a", age: 1 } } }',
  ])("decides %s", async (body) => {
    expect(await status(body)).toBe("proved")
  })

  test.each([
    "x / 2",
    "x % 2",
    "~x",
    "missing",
    "x.field",
    "user.nope",
    "({ [only]: 1 })",
    "({ missing })",
    "({ ...x })",
    "({ go() {} })",
    "user + 1",
    "r + 1",
    "!user",
    "[x]",
    "flag ? user : 1",
    "flag ? { a: 1 } : { b: 1 }",
    "{ if (flag) return 1 }",
    "{ return }",
    "{ for (;;) {} }",
    "function () { return 1 }",
    "{ switch (only) { default: return 1 } }",
    '{ const { role, age } = user; return role === "a" ? age : 0 }',
    "{ let n = 0; if (flag) n = 1; return n }",
    '{ if (flag) throw new Error("no"); return 1 }',
  ])("refuses %s", async (body) => {
    expect(await status(body)).toBe("error")
  })
})

describe("a proof that cannot be compiled is that proof's error", () => {
  const policy = (guard: (a: boolean) => boolean, invariant: unknown = () => true) =>
    verifyPolicyProof(
      definePolicyProof({
        id: "p",
        module: "p.ts",
        domain: { a: v.bool() },
        guard,
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
        invariants: { i: invariant as () => boolean },
      }),
    )

  test("guard, invariant and postcondition", async () => {
    const loop = (a: boolean) => {
      while (a) return a
      return a
    }
    for (const report of [
      await policy(loop),
      await policy((a) => a, loop),
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
      await policy((() => ({ a: true })) as never),
      await policy(
        (a) => a,
        () => ({ a: true }),
      ),
    ])
      expect([report.ok, report.obligations[0]?.status, report.diagnostics[0]?.code]).toEqual([
        false,
        "error",
        "NF-V103",
      ])

    const contract = async (extra: object) =>
      verifyContractProof(
        defineContractProof({
          id: "c",
          input: { n: v.int() },
          handler: (n: number) => n,
          ensures: () => true,
          ...extra,
        }),
      )
    for (const extra of [
      { requires: () => ({ a: 1 }) },
      { ensures: () => ({ a: 1 }) },
      { handler: (n: number) => n / 2 },
    ])
      expect((await contract(extra)).obligations[0]?.status).toBe("error")
  })
})
