import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { relocate } from "../../../bench/phase4/mutations.ts"
import { generateMutants, loadBaseline, loadEquivalents } from "../../../scripts/mutate.ts"

test("split mutation keys cannot disappear or match two files", () => {
  const root = resolve(import.meta.dir, "../../..")
  const path = "packages/core2/src/ledger/digest.ts"
  const mutants = generateMutants(path, readFileSync(resolve(root, path), "utf8"))
  const entries =
    loadEquivalents(resolve(root, "mutation-equivalents.json"))[
      "packages/core/src/ledger.ts"
    ]?.filter((e) => e.fn === "computeEffectDigest") ?? []
  expect(entries.length).toBeGreaterThan(0)
  expect(relocate(entries, new Map([[path, mutants]]))).toEqual({ [path]: entries })
  expect(() => relocate(entries, new Map())).toThrow("found 0")
  expect(() =>
    relocate(
      entries,
      new Map([
        [path, mutants],
        ["other.ts", mutants],
      ]),
    ),
  ).toThrow("found 2")
})

test("the omitted trace field keeps exactly its original equivalent mutation", () => {
  const root = resolve(import.meta.dir, "../../..")
  const path = "packages/core2/src/capabilities/execute.ts"
  const mutants = generateMutants(path, readFileSync(resolve(root, path), "utf8"))
  const entries =
    loadEquivalents(resolve(root, "mutation-equivalents.json"))[
      "packages/core/src/capabilities.ts"
    ]?.filter((e) => e.fn === "executeCapability") ?? []
  expect(entries).toHaveLength(1)
  const [entry] = entries
  if (!entry) throw Error("Missing trace equivalent")
  const moved = relocate(entries, new Map([[path, mutants]]))
  expect(moved[path]).toEqual([
    { ...entry, code: "...(trace === undefined ? undefined : { trace })," },
  ])
  expect(() =>
    relocate(
      entries.map((e) => ({ ...e, from: "different" })),
      new Map([[path, mutants]]),
    ),
  ).toThrow("found 0")
})

test("durable transitions keep both occurrences of each error code mutation", () => {
  const root = resolve(import.meta.dir, "../../..")
  const path = "packages/core2/src/durable-effect/journal.ts"
  const mutants = generateMutants(path, readFileSync(resolve(root, path), "utf8"))
  const entries =
    loadBaseline(resolve(root, "mutation-baseline.json"))[
      "packages/core/src/durable-effect.ts"
    ]?.filter((e) => e.fn === "transition" && e.code.includes("...(errorCode")) ?? []
  expect(entries).toHaveLength(6)
  const parts = new Map([[path, mutants]])
  expect(relocate(entries, parts)[path]).toEqual(
    entries.map((e) => ({
      ...e,
      code: "...(errorCode === undefined ? undefined : { errorCode }),",
    })),
  )
  expect(() =>
    relocate(
      entries.map((e) => ({ ...e, nth: 2 })),
      parts,
    ),
  ).toThrow("found 0")
})
