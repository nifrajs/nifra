import { afterAll, describe, expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { extractDiffEquivalenceProofs } from "../src/auto/diff-equivalence.ts"
import { discoverVerifiableModules } from "../src/auto/discover.ts"
import { slicePureDecisionCore } from "../src/auto/slice.ts"
import { extractUiProofs } from "../src/auto/ui-extract.ts"
import { verifyPredictiveCapability, verifyStateMachine } from "../src/index.ts"

const roots: string[] = []
afterAll(async () => {
  for (const root of roots) await rm(root, { recursive: true, force: true })
})
async function write(root: string, files: Readonly<Record<string, string>>): Promise<string> {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), content)
  }
  return root
}
async function project(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "nifra-ui-"))
  roots.push(root)
  return write(root, files)
}

const ui = `
export interface View { readonly authenticated: boolean; readonly loading: boolean; readonly userToken: string; readonly total: number; readonly items: string[] }
export type Event = "LOAD" | "DONE" | "OUT"
export function step(s: View, e: Event): View {
  if (e === "OUT") return { authenticated: false, loading: false, userToken: "", total: 0, items: [] }
  if (e === "LOAD") return { authenticated: true, loading: true, userToken: "t", total: s.total, items: s.items }
  return { authenticated: s.authenticated, loading: false, userToken: s.userToken, total: 1, items: s.items }
}
export interface Cart { readonly count: number; readonly open: boolean; readonly note: string }
export interface Add { readonly by: number; readonly pin: boolean; readonly tag: string }
export function predictAdd(c: Cart, a: Add): Cart { return { count: c.count + a.by, open: c.open, note: c.note } }
export function applyAddServer(c: Cart, a: Add) { return { state: predictAdd(c, a), output: a.by } }
export function reconcileAdd(args: { previous: Cart; input: Add; output: number }): Cart {
  return { count: args.previous.count + args.output, open: args.previous.open, note: args.previous.note }
}
`

test("UI proofs are extracted from a state machine and a predict triple, and hold", async () => {
  const found = await discoverVerifiableModules(await project({ "frontend/view.ts": ui }))
  const report = await extractUiProofs(found)
  expect(report.proofs.map((p) => p.kind)).toEqual(["state-machine", "predictive-ui"])
  for (const proof of report.proofs) {
    if (proof.kind === "state-machine") expect(verifyStateMachine(proof).ok).toBe(true)
    if (proof.kind === "predictive-ui") expect(verifyPredictiveCapability(proof).ok).toBe(true)
  }
  const excluded = await extractUiProofs(found, {
    excludeInvariants: [
      "noUnauthLoad",
      "userTokenClearedOnSignOut",
      "nonNegative_total",
      "loadingAlwaysSettles",
      "nonNegative_count",
    ],
  })
  expect(excluded.proofs.map((p) => p.kind)).toEqual(["predictive-ui"])
})

const head = {
  "backend/a.ts": `
export type Tier = "free" | "paid"
export interface Who { readonly tier: Tier; readonly ok: boolean }
export const same = (who: Who, kind: "x" | "y", name: string, n: number, t: Tier): boolean => who.ok
export const arity = (a: boolean): boolean => a
export const opaque = (a: Date): boolean => !a
export async function later(a: boolean) { return a }
export function kept(a: boolean): boolean { return a }
`,
}

describe("differential equivalence", () => {
  test("changed pure functions become proofs, and the rest say why not", async () => {
    const cwd = await project(head)
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=a@b.c", "-c", "user.name=a", ...args], { cwd })
    git("init", "-q")
    git("add", ".")
    git("commit", "-qm", "base")
    await write(cwd, {
      "backend/a.ts": head["backend/a.ts"]
        .replace("=> who.ok", "=> !!who.ok")
        .replace("(a: boolean): boolean => a", "(a: boolean, b: boolean): boolean => a && b")
        .replace("=> !a", "=> !!!a"),
      "backend/new.ts": "export const fresh = (a: boolean) => a\n",
    })
    const found = extractDiffEquivalenceProofs(await discoverVerifiableModules(cwd), "HEAD")
    expect(found.proofs.map((p) => p.id)).toEqual(["auto.diff.equivalence.backend.a.same"])
    expect(found.skipped.join("\n")).toContain("arity changed")
    expect(found.skipped.join("\n")).toContain("outside SMT subset")
  })
})

describe("slicing a handler", () => {
  const slice = (source: string) => slicePureDecisionCore(source)
  test("keeps the decision between reads and writes", () => {
    const result = slice(`async (id) => {
      const row = await db.load(id)
      const next = row - 1
      await db.save(next)
      return next
    }`)
    expect([result.ok, result.params]).toEqual([true, ["id", "row"]])
    expect(slice("function (a) { const b = a; return b }").ok).toBe(true)
  })

  test.each([
    "(a) => a",
    "async () => { await db.one() }",
    "async (a) => { log(a); await db.save(a) }",
    "async (a) => { const b = a; await db.save(b); audit(b) }",
    "async (a) => { const [x] = await db.load(a) }",
    "const",
  ])("declines %s", (source) => {
    expect(slice(source).ok).toBe(false)
  })
})
