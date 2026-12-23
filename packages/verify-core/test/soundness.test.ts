import { afterAll, describe, expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  buildProofCertificate,
  checkVerifiedSubset,
  defineContractProof,
  defineEquivalenceProof,
  definePolicyProof,
  definePredictiveProof,
  defineSagaProof,
  defineStateMachine,
  parseProofCertificate,
  serializeProofCertificate,
  v,
  verifyContractProof,
  verifyEquivalenceProof,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifyProject,
  verifySaga,
  verifyStateMachine,
} from "../src/index.ts"
import { runZ3 } from "../src/smt/z3.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
const tempDir = async (): Promise<string> => {
  const root = await mkdtemp(join(tmpdir(), "nifra-soundness-"))
  roots.push(root)
  return root
}

const equivalence = (
  domain: Parameters<typeof defineEquivalenceProof>[0]["domain"],
  before: string,
  after: string,
) =>
  verifyEquivalenceProof(
    defineEquivalenceProof({ id: "eq", module: "m.ts", domain, before, after }),
  )

const statusOf = async (report: ReturnType<typeof equivalence>) =>
  (await report).obligations[0]?.status

describe("two functions that differ are never proved equivalent", () => {
  test.each([
    [{ x: v.string() }, '(x) => x === "\\\\u{61}"', '(x) => x === "a"'],
    [{ r: v.real({ min: 0.7, max: 0.7 }) }, "(r) => (-r) + 1 === 0.3", "(r) => true"],
    [{ flag: v.bool() }, "(flag) => +flag", "(flag) => flag"],
    [{ n: v.int({ min: 0, max: 0 }) }, "(n) => { { var n = 1 } return n }", "(n) => n"],
    [{ x: v.int() }, "function* (x) { return x }", "(x) => x"],
    [{ x: v.int() }, "async (x) => x", "(x) => x"],
    [{ x: v.int() }, "(...x) => x", "(x) => x"],
    [{ flag: v.bool() }, "(flag) => flag === 1", "(flag) => flag"],
    [{ flag: v.bool() }, "(flag) => (flag ? true : 1)", "(flag) => true"],
    [{ x: v.string() }, "(x) => +x", "(x) => x"],
  ])("%#", async (domain, before, after) => {
    expect(await statusOf(equivalence(domain, before, after))).not.toBe("proved")
  })

  test("unary plus on a boolean is its number", async () => {
    expect(await statusOf(equivalence({ f: v.bool() }, "(f) => +f", "(f) => (f ? 1 : 0)"))).toBe(
      "proved",
    )
  })

  test("strings with backslashes and non-ASCII text keep their value", async () => {
    const report = await equivalence({ x: v.string() }, '(x) => x === "a\\\\b é"', "(x) => false")
    expect(report.obligations[0]?.counterexample).toEqual({ x: "a\\b é" })
  })

  test("numbers in exponent form reach the solver", async () => {
    const domain = { r: v.real({ min: 1e-7, max: 1e-7 }) }
    expect(await statusOf(equivalence(domain, "(r) => r < 1e-6", "(r) => r > 1e-8"))).toBe("proved")
    const wide = { n: v.int({ min: 1, max: 1 }) }
    expect(await statusOf(equivalence(wide, "(n) => n < 1e21", "(n) => +n === 1"))).toBe("proved")
  })

  test("a domain that cannot be serialized is a report, not a throw", async () => {
    const report = await equivalence({ n: v.int({ max: Infinity }) }, "(n) => n", "(n) => n")
    expect(report.obligations[0]?.status).toBe("error")
  })
})

test("a record invariant with a second parameter is read by name", async () => {
  const report = await verifyPolicyProof(
    definePolicyProof({
      id: "record",
      domain: { count: v.int({ min: 0, max: 3 }) },
      guard: ({ count }: { count: number }) => count > 1,
      invariants: {
        positive: ({ count }: { count: number }, allowed: boolean) => !allowed || count > 0,
      },
    }),
  )
  expect(report.obligations.map((o) => o.status)).toEqual(["proved"])
})

describe("states an invariant can tell apart are explored apart", () => {
  test("state machine", () => {
    const report = verifyStateMachine(
      defineStateMachine<{ flag?: undefined }, "set">({
        id: "flag",
        initial: {},
        events: ["set"],
        transition: () => ({ flag: undefined }),
        invariants: { absent: (s) => !("flag" in s) },
      }),
    )
    expect(report.ok).toBe(false)
  })

  test("saga", () => {
    const report = verifySaga(
      defineSagaProof<{ done: boolean; flag?: undefined }>({
        id: "flag",
        initialState: { done: false },
        steps: [
          { name: "a", execute: (s) => ({ ...s, flag: undefined }) },
          { name: "b", execute: (s) => ({ ...s, done: true }) },
        ],
        terminalInvariants: { clean: (s) => !s.done || !("flag" in s) },
      }),
      { maxRetries: 0 },
    )
    expect(report.ok).toBe(false)
  })
})

describe("a changed property changes the obligation's fingerprint", () => {
  const isolation = (cachedDataOf: (s: { user: null }) => unknown) =>
    verifyStateMachine(
      defineStateMachine<{ user: null }, "noop">({
        id: "iso",
        initial: { user: null },
        events: ["noop"],
        transition: (s) => s,
        invariants: {},
        identityIsolation: { identityOf: (s) => s.user, cachedDataOf },
      }),
    ).obligations[0]?.specHash

  test("identity isolation selectors", () => {
    expect(isolation(() => null)).not.toBe(isolation(() => undefined))
  })

  test("predictive bounds and invariants", () => {
    const hash = (maxDispatches: number, holds: (n: number) => boolean) =>
      verifyPredictiveCapability(
        definePredictiveProof<number, number, number>({
          id: "count",
          initialState: 0,
          actions: [1],
          predict: (n, by) => n + by,
          applyServer: (n, by) => ({ state: n + by, output: n + by }),
          reconcile: ({ output }) => output,
          invariants: { holds },
          maxDispatches,
        }),
      ).obligations[0]?.specHash
    const base = hash(2, (n) => n >= 0)
    expect(hash(1, (n) => n >= 0)).not.toBe(base)
    expect(hash(2, (n) => n > -1)).not.toBe(base)
  })
})

const check = (source: string) =>
  checkVerifiedSubset("frontend/a.ts", `"use nifra-verified"\n${source}\n`, {
    target: "frontend",
  })

describe("subset gate", () => {
  test.each([
    "export const x = ;",
    "export const load = () => import(`node:fs`)",
    'const mod = "node:fs"\nexport const load = () => import(mod)',
  ])("rejects %s", (source) => {
    expect(check(source).ok).toBe(false)
  })

  test("a literal import of a frontend module passes", () => {
    expect(check("export const load = () => import(`./view.ts`)").ok).toBe(true)
  })
})

test("a thrown value with no string form is still a report", () => {
  const report = verifyStateMachine(
    defineStateMachine<number, "go">({
      id: "bare",
      initial: 0,
      events: ["go"],
      transition: () => {
        throw Object.create(null)
      },
      invariants: { any: () => true },
    }),
  )
  expect(report.ok).toBe(false)
})

test("a certificate with malformed nested records is refused", () => {
  const good = buildProofCertificate({
    manifestContentHash: "a".repeat(64),
    solvers: {},
    verifiedModules: [],
    obligations: [],
  })
  const bad = [
    { assumedBoundaries: [null] },
    { solvers: [] },
    { solvers: { smt: { engine: "z3" } } },
  ]
  expect(parseProofCertificate(serializeProofCertificate(good)).contentHash).toBe(good.contentHash)
  for (const change of bad) {
    expect(() => parseProofCertificate(JSON.stringify({ ...good, ...change }))).toThrow(
      "not a valid",
    )
  }
})

// The stand-in solver is a shell script.
test.skipIf(process.platform === "win32")(
  "a solver that leaves a child holding its pipes still times out",
  async () => {
    const dir = await tempDir()
    const solver = join(dir, "z3")
    await writeFile(solver, "#!/bin/sh\nsleep 20 &\nwait\n")
    await chmod(solver, 0o755)
    const started = Date.now()
    const result = await runZ3("", { z3Path: solver, timeoutMs: 200 })
    expect(result.status).toBe("unknown")
    expect(Date.now() - started).toBeLessThan(10_000)
  },
  30_000,
)

describe("certificates on disk", () => {
  const project = async (): Promise<string> => {
    const cwd = await tempDir()
    for (const name of ["a.ts", "b.ts"]) {
      await writeFile(join(cwd, name), '"use nifra-verified"\nexport const one = 1\n')
    }
    return cwd
  }
  const run = (cwd: string, include: string[], extra: object) =>
    verifyProject({
      cwd,
      include,
      subjectHash: "b".repeat(64),
      proofs: [
        defineStateMachine<number, "go">({
          id: "m",
          initial: 0,
          events: ["go"],
          transition: () => 0,
          invariants: { "liveness:ready": () => true },
          liveness: [{ name: "ready", from: () => true, canReach: () => true }],
        }),
      ],
      ...extra,
    })

  test("obligations that share an id verify against their own certificate", async () => {
    const cwd = await project()
    expect((await run(cwd, ["a.ts"], { emitCert: true })).ok).toBe(true)
    expect((await run(cwd, ["a.ts"], { verifyCert: true })).diagnostics).toEqual([])
  })

  test("naming one module twice does not stand in for another", async () => {
    const cwd = await project()
    expect((await run(cwd, ["a.ts", "b.ts"], { emitCert: true })).ok).toBe(true)
    expect((await run(cwd, ["a.ts", "a.ts"], { verifyCert: true })).ok).toBe(false)
  })

  test("an unsigned certificate removes the signature of the one it replaces", async () => {
    const cwd = await project()
    const first = await run(cwd, ["a.ts"], { emitCert: true })
    const sidecar = `${first.certificatePath}.sig`
    await writeFile(sidecar, "stale")
    await run(cwd, ["a.ts"], { emitCert: true })
    expect(existsSync(sidecar)).toBe(false)
    expect(await readFile(first.certificatePath, "utf8")).toContain("contentHash")
  })
})

describe("code the compiler cannot read as JavaScript runs it", () => {
  test.each([
    // 1.0000000000000001e21 - 1e21 is 131072, not the 100000 their spellings differ by.
    [{ x: v.int() }, "(x) => 1.0000000000000001e21 - 1e21", "(x) => 100000"],
    // Reading `x` before its own declaration throws.
    [{ x: v.int() }, "(x) => { { const x = x; return x } }", "(x) => x"],
    [{ x: v.int() }, "(x) => { { const y = x; const x = 1; return y } }", "(x) => x"],
    [{ x: v.int() }, "(x) => { return true false }", "(x) => true"],
  ])("%#", async (domain, before, after) => {
    expect(await statusOf(equivalence(domain, before, after))).not.toBe("proved")
  })

  test("a large literal keeps the value the double holds", async () => {
    const report = equivalence(
      { x: v.int() },
      "(x) => 1.0000000000000001e21 - 1e21",
      "(x) => 131072",
    )
    expect(await statusOf(report)).toBe("proved")
  })

  test("a binding may read the one an outer scope holds under another name", async () => {
    const report = equivalence({ x: v.int() }, "(x) => { const y = x; return y }", "(x) => x")
    expect(await statusOf(report)).toBe("proved")
  })

  test("a precondition that rounds does not filter out the input it rounds on", async () => {
    const n = Number.MAX_SAFE_INTEGER
    const report = await verifyContractProof(
      defineContractProof({
        id: "rounds",
        input: { n: v.int({ min: n, max: n }) },
        requires: (n: number) => n + 2 - n === 1,
        handler: () => 0,
        ensures: () => false,
      }),
    )
    expect(report.obligations[0]?.status).not.toBe("proved")
  })
})

describe("states an invariant can tell apart are both explored", () => {
  const holds = <State>(initial: State, next: () => State, invariant: (state: State) => boolean) =>
    verifyStateMachine(
      defineStateMachine<State, "go">({
        id: "apart",
        initial,
        events: ["go"],
        transition: next,
        invariants: { invariant },
      }),
    ).ok

  test("an array with a named property, or a hole", () => {
    const flagged = (): number[] => {
      const list: number[] = []
      return Object.assign(list, { flag: true })
    }
    expect(holds<number[]>([], flagged, (s) => !("flag" in s))).toBe(false)
    const filled = (): (number | undefined)[] => [undefined]
    // biome-ignore lint/suspicious/noSparseArray: the hole is the case under test.
    expect(holds<(number | undefined)[]>([,], filled, (s) => !(0 in s))).toBe(false)
  })

  test("a null prototype", () => {
    const bare = (): object => Object.create(null)
    const plain = (s: object) => Object.getPrototypeOf(s) !== null
    expect(holds<object>({}, bare, plain)).toBe(false)
    expect(holds<object>(bare(), bare, plain)).toBe(false)
  })

  test("the initial state's undefined member changes the fingerprint", () => {
    const specHash = (initial: { flag?: undefined }) =>
      verifyStateMachine(
        defineStateMachine<{ flag?: undefined }, "go">({
          id: "print",
          initial,
          events: ["go"],
          transition: (s) => s,
          invariants: { any: () => true },
        }),
      ).obligations[0]?.specHash
    expect(specHash({})).not.toBe(specHash({ flag: undefined }))
  })

  test("a client that lacks a member the server has does not converge", () => {
    const report = verifyPredictiveCapability(
      definePredictiveProof<{ flag?: undefined }, number, null>({
        id: "settle",
        initialState: {},
        actions: [0],
        predict: (s) => s,
        applyServer: () => ({ state: { flag: undefined }, output: null }),
        reconcile: () => ({}),
      }),
    )
    expect(report.ok).toBe(false)
  })
})

test.each([
  'import fs = require("node:fs"); export { fs }',
  "export const f = (el: HTMLElement, html: string) => { el[`innerHTML`] = html }",
  'export const f = (html: string) => ({ ["innerHTML"]: html })',
  "export const f = (innerHTML: string) => ({ innerHTML })",
  'export const f = () => process["env"]',
])("the frontend gate rejects %s", (source) => {
  expect(check(source).ok).toBe(false)
})

test("a certificate whose obligation kind is not a string is refused", () => {
  const good = buildProofCertificate({
    manifestContentHash: "a".repeat(64),
    solvers: {},
    verifiedModules: [],
    obligations: [],
  })
  const obligations = [
    {
      id: "o",
      kind: ["smt-authz"],
      module: "m.ts",
      specHash: "a".repeat(64),
      solverMs: 1,
      status: "proved",
    },
  ]
  expect(() => parseProofCertificate(JSON.stringify({ ...good, obligations }))).toThrow(
    "invalid or non-proved obligation",
  )
})
