import { afterAll, describe, expect, test } from "bun:test"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  defineContractProof,
  defineEquivalenceProof,
  definePolicyProof,
  definePredictiveProof,
  defineSagaProof,
  defineStateMachine,
  matchesRouteSelector,
  v,
  verifyContractProof,
  verifyEquivalenceProof,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifyProject,
  verifySaga,
  verifyStateMachine,
} from "../src/index.ts"
import { getZ3Version, runZ3 } from "../src/smt/z3.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
async function tmp(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "vc-pipeline-"))
  roots.push(root)
  return root
}

/** A stand-in solver: answers `--version`, and `body` for a script. */
async function solver(body: string): Promise<string> {
  const path = join(await tmp(), "z3")
  await writeFile(
    path,
    `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "Z3 version 9.9.9"; exit 0; fi\n${body}\n`,
  )
  await chmod(path, 0o755)
  return path
}

// The stand-in solvers are shell scripts.
const shell = process.platform !== "win32"

describe.skipIf(!shell)("solver runner fails closed", () => {
  test.each([
    ["cat >/dev/null; echo unknown", "unknown"],
    ["cat >/dev/null; echo garbage", "error"],
    ["cat >/dev/null; echo broke >&2; exit 3", "error"],
    ["cat >/dev/null; exit 0", "error"],
  ])("%s", async (body, status) => {
    const result = await runZ3("(assert true)", { z3Path: await solver(body) })
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    expect(result.status).toBe(status as never)
  })

  test("a hung solver is killed, a missing one is an error", async () => {
    const hung = await solver("exec sleep 5")
    expect((await runZ3("", { z3Path: hung, timeoutMs: 100 })).status).toBe("unknown")
    expect((await runZ3("", { z3Path: "/nonexistent/z3" })).status).toBe("error")
    expect(await getZ3Version("/nonexistent/z3")).toBeUndefined()
  })
})

const before = "(x) => { if (x > 0) return { sign: 1 }; return { sign: 0 } }"
const equivalence = (after: string, z3Path?: string) =>
  verifyEquivalenceProof(
    defineEquivalenceProof({
      id: "eq",
      module: "m.ts",
      domain: { x: v.int({ min: -5, max: 5 }) },
      before,
      after,
    }),
    z3Path === undefined ? {} : { z3Path },
  )

describe("equivalence verdicts", () => {
  test("records compare field by field", async () => {
    expect((await equivalence("(x) => ({ sign: x > 0 ? 1 : 0 })")).obligations[0]?.status).toBe(
      "proved",
    )
    expect((await equivalence("(x) => ({ sign: x >= 0 ? 1 : 0 })")).obligations[0]?.status).toBe(
      "refuted",
    )
  })

  test.each(["(x) => x", "(x) => ({ other: 1 })", "(x) => ({ sign: 1, more: 2 })"])(
    "another return shape is refuted: %s",
    async (after) => {
      expect((await equivalence(after)).obligations[0]?.status).toBe("refuted")
    },
  )

  test.skipIf(!shell)(
    "an unsupported construct or an undecided solver proves nothing",
    async () => {
      expect((await equivalence("(x) => { while (x) {} }")).obligations[0]?.status).toBe("error")
      const unknown = await solver("cat >/dev/null; echo unknown")
      const report = await equivalence("(x) => ({ sign: x > 0 ? 1 : 0 })", unknown)
      expect([report.ok, report.obligations[0]?.status]).toEqual([false, "unknown"])
    },
  )
})

describe("policy and contract failures", () => {
  const policy = (extra: object = {}) =>
    definePolicyProof({
      id: "p",
      domain: { actor: v.object({ role: v.enum("guest", "admin") }) },
      guard: (actor: { role: string }) => actor.role === "admin",
      invariants: {
        noGuest: (actor: { role: string }, allowed: boolean) => !allowed || actor.role !== "guest",
      },
      ...extra,
    })

  test("a role rank that loses access is refuted", async () => {
    const report = await verifyPolicyProof(
      policy({ monotonicity: [{ param: "actor", field: "role", order: ["admin", "guest"] }] }),
    )
    expect(report.ok).toBe(false)
  })

  test("uncompilable guards and postconditions are errors", async () => {
    const bad = await verifyPolicyProof(policy({ guard: "(a) => { for (;;) {} }" }))
    expect(bad.obligations.every((o) => o.status === "error")).toBe(true)
    const contract = await verifyContractProof(
      defineContractProof({
        id: "c",
        input: { n: v.int({ min: 0, max: 9 }) },
        requires: (n: number) => n > 1,
        handler: (n: number) => n - 1,
        ensures: (n: number, out: number) => out > 0 && n > out,
      }),
    )
    expect(contract.ok).toBe(true)
    const broken = await verifyContractProof(
      defineContractProof({
        id: "c2",
        input: { n: v.int() },
        handler: (n: number) => new Array(n),
        ensures: { any: () => true },
      }),
    )
    expect(broken.ok).toBe(false)
  })

  test("definitions with nothing to check are refused", () => {
    expect(() => policy({ invariants: {} })).toThrow()
    expect(() =>
      defineContractProof({ id: "c", input: {}, handler: () => 1, ensures: {} }),
    ).toThrow()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    expect(() => definePredictiveProof({ ...counter, id: "ui", actions: [] as never[] })).toThrow()
    expect(() => definePredictiveProof({ ...counter, id: " " })).toThrow()
    expect(() => defineSagaProof({ id: "s", initialState: 0, steps: [] })).toThrow()
    expect(() =>
      defineStateMachine({
        id: "m",
        initial: 0,
        events: ["A"],
        transition: (s) => s,
        invariants: {},
      }),
    ).toThrow()
  })
})

const counter = {
  initialState: { n: 0 },
  actions: [1],
  predict: (s: { n: number }, d: number) => ({ n: s.n + d }),
  applyServer: (s: { n: number }, d: number) => ({ state: { n: s.n + d }, output: d }),
  reconcile: ({ previous, output }: { previous: { n: number }; output: number }) => ({
    n: previous.n + output,
  }),
}

describe("model checker limits and invariants", () => {
  test("predictive: broken invariant and exhausted bound", () => {
    const broken = verifyPredictiveCapability(
      definePredictiveProof({
        ...counter,
        id: "ui",
        module: "ui.ts",
        invariants: { atMostOne: (s) => s.n <= 1 },
      }),
    )
    expect(broken.obligations.map((o) => o.status)).toEqual(["proved", "refuted"])
    const bounded = verifyPredictiveCapability(
      definePredictiveProof({ ...counter, id: "ui", module: "ui.ts" }),
      { maxStates: 2 },
    )
    expect(bounded.obligations[0]?.status).toBe("unknown")
    const held = verifyPredictiveCapability(
      definePredictiveProof({ ...counter, id: "ui", invariants: { nonNegative: (s) => s.n >= 0 } }),
    )
    expect(held.ok).toBe(true)
  })

  const machine = defineStateMachine({
    id: "m",
    module: "m.ts",
    initial: 0,
    events: ["UP"],
    transition: (s) => (s + 1) % 8,
    invariants: { small: (s) => s < 100 },
  })
  const saga = defineSagaProof<number>({
    id: "s",
    module: "s.ts",
    initialState: 0,
    steps: [{ name: "a", execute: (s) => s + 1, compensate: (s) => s - 1 }],
    invariants: { never: (s) => s < 1 },
  })

  test("an exhausted bound and a broken saga invariant are reported", () => {
    expect(verifyStateMachine(machine, { maxStates: 2 }).ok).toBe(false)
    expect(verifySaga(saga).ok).toBe(false)
    expect(verifySaga(saga, { maxStates: 1 }).obligations[0]?.status).toBe("unknown")
  })
})

test("route selectors", () => {
  const route = { method: "post", path: "/api/orders" }
  expect(matchesRouteSelector(route, { methods: ["POST"], prefix: "/api" })).toBe(true)
  for (const selector of [
    { methods: ["GET"] },
    { paths: ["/x"] },
    { prefix: "/admin" },
    { match: () => false },
  ])
    expect(matchesRouteSelector(route, selector)).toBe(false)
})

describe("project runner and certificate", () => {
  test("emits, signs, verifies, and reports every kind of drift", async () => {
    const cwd = await tmp()
    await writeFile(join(cwd, "p.ts"), `"use verified"\nexport const ok = (a: boolean) => a\n`)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    const keys = (await crypto.subtle.generateKey("Ed25519", false, [
      "sign",
      "verify",
    ])) as CryptoKeyPair
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    const other = (await crypto.subtle.generateKey("Ed25519", false, [
      "sign",
      "verify",
    ])) as CryptoKeyPair
    const proof = definePolicyProof({
      id: "p",
      route: { method: "GET", path: "/a" },
      domain: { a: v.bool() },
      guard: (a: boolean) => a,
      invariants: { same: (a: boolean, allowed: boolean) => allowed === a },
    })
    const base = {
      cwd,
      include: ["p.ts"],
      proofs: [proof],
      directive: "use verified",
      certificatePath: "c.json",
      boundaries: [],
      signer: (keyId: string) => ({
        keyId,
        sign: async (payload: Uint8Array) =>
          new Uint8Array(
            await crypto.subtle.sign("Ed25519", keys.privateKey, new Uint8Array(payload)),
          ),
      }),
      publicKey: () => keys.publicKey,
      requireSignature: true,
    }
    const first = await verifyProject({ ...base, emitCert: true, sign: "k" })
    expect(first.diagnostics).toEqual([])
    const check = async (extra: object = {}) =>
      (await verifyProject({ ...base, verifyCert: true, ...extra })).diagnostics
        .map((d) => d.message)
        .join("\n")
    expect(await check()).toBe("")
    expect(await check({ publicKey: () => other.publicKey })).toContain("verification failed")
    expect(await check({ publicKey: undefined })).toContain("publicKey")
    expect(await check({ subjectHash: "a".repeat(64) })).toContain("subject hash changed")
    expect(
      await check({ boundaries: [{ kind: "boundary-axiom", id: "b", assumptions: [] }] }),
    ).toContain("assumedBoundaries")
    expect(await check({ certificatePath: "none.json" })).toContain("missing")

    const failing = await verifyProject({
      ...base,
      sign: "k",
      signer: () => {
        throw new Error("kms down")
      },
    })
    expect(failing.ok).toBe(false)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
    expect((await verifyProject({ ...base, sign: "k", signer: undefined as never })).ok).toBe(false)
    expect(await check()).toBe("")

    const sig = await readFile(join(cwd, "c.json.sig"), "utf8")
    await rm(join(cwd, "c.json.sig"))
    expect(await check()).toContain("signature missing")
    await writeFile(join(cwd, "c.json.sig"), sig.replace(/[0-9a-f]{64}/, "0".repeat(64)))
    expect(await check()).not.toBe("")
    await writeFile(join(cwd, "c.json.sig"), sig)

    const subjectHash = first.certificate?.manifestContentHash
    await writeFile(join(cwd, "p.ts"), `"use verified"\nexport const ok = (a: boolean) => !!a\n`)
    expect(await check({ subjectHash })).toContain("p.ts changed")
    await writeFile(join(cwd, "q.ts"), `"use verified"\nexport const q = 1\n`)
    const wider = await check({ subjectHash, include: ["p.ts", "q.ts"] })
    expect(wider).toContain("module set changed")
    const second = definePolicyProof({ ...proof, id: "p2" })
    expect(await check({ subjectHash, proofs: [proof, second] })).toContain("obligation set")
    expect(await check({ subjectHash, proofs: [second] })).toContain("p2#same")
    await writeFile(join(cwd, "c.json"), "not json")
    expect(await check()).not.toBe("")
  })

  test("refuses bad input and missing coverage", async () => {
    const cwd = await tmp()
    const preset = {
      name: "x",
      discoverRoutes: () => [{ method: "GET", path: "/a" }],
      resolveSubjectHash: () => "a".repeat(64),
    }
    const report = await verifyProject({
      cwd,
      include: ["../out.ts", "missing.ts"],
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the test forces the type to reach this case.
      proofs: [{ kind: "nope" } as never],
      certificatePath: "../c.json",
      requireRouteProofs: [{ prefix: "/" }],
      preset,
    })
    const text = report.diagnostics.map((d) => d.message).join("\n")
    for (const part of ["escapes", "not found", "Unrecognized", "/a matches"])
      expect(text).toContain(part)
    const empty = await verifyProject({
      cwd,
      include: [],
      proofs: [],
      requireRouteProofs: [{ prefix: "/" }],
    })
    expect(empty.diagnostics.map((d) => d.evidence?.[0])).toEqual([
      "empty:proofs",
      "missing:preset.discoverRoutes",
    ])
    const kinds = await verifyProject({
      cwd,
      include: [],
      preset,
      emitCert: true,
      z3Rlimit: 100_000,
      timeoutMs: 4_000,
      maxStates: 1_000,
      proofs: [
        definePredictiveProof({ ...counter, id: "ui" }),
        defineContractProof({
          id: "c",
          input: { n: v.int({ min: 0, max: 3 }) },
          handler: (n: number) => n,
          ensures: { nonNegative: (_n: number, out: number) => out >= 0 },
        }),
        defineStateMachine({
          id: "m",
          initial: 0,
          events: ["A"],
          transition: (s) => s,
          invariants: { zero: (s) => s === 0 },
        }),
      ],
    })
    expect(kinds.diagnostics).toEqual([])
    expect(kinds.certificate?.manifestContentHash).toBe("a".repeat(64))
  })
})

describe("policy and contract verdicts", () => {
  const ranked = definePolicyProof({
    id: "ranked",
    module: "p.ts",
    domain: { actor: v.object({ role: v.enum("guest", "admin") }), flag: v.bool() },
    guard: (actor: { role: string }, flag: boolean) => actor.role === "admin" && flag,
    invariants: {
      noGuest: (actor: { role: string }, _flag: boolean, allowed: boolean) =>
        !allowed || actor.role === "admin",
    },
    monotonicity: [{ param: "actor", field: "role", order: ["guest", "admin"] }],
  })
  const contract = defineContractProof({
    id: "half",
    module: "c.ts",
    input: { n: v.int({ min: 0, max: 4 }) },
    handler: (n: number) => n - 1,
    ensures: (n: number, out: number) => out >= n,
  })

  test("proved and refuted", async () => {
    expect((await verifyPolicyProof(ranked)).obligations.map((o) => o.status)).toEqual([
      "proved",
      "proved",
    ])
    const refuted = await verifyContractProof(contract)
    expect([refuted.obligations[0]?.status, refuted.diagnostics[0]?.code]).toEqual([
      "refuted",
      "NF-V102",
    ])
  })

  test.skipIf(!shell)("an undecided solver is not a proof", async () => {
    const z3Path = await solver("cat >/dev/null; echo unknown")
    for (const report of [
      await verifyPolicyProof(ranked, { z3Path }),
      await verifyContractProof(contract, { z3Path }),
    ]) {
      expect(report.ok).toBe(false)
      expect(report.obligations.every((o) => o.status === "unknown")).toBe(true)
    }
  })
})
