import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { relocate } from "../../../bench/phase4/mutations.ts"
import { generateMutants, loadEquivalents } from "../../../scripts/mutate.ts"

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
  const moved = relocate(entries, new Map([[path, mutants]]))
  expect(moved[path]).toEqual([
    { ...entries[0], code: "...(trace === undefined ? undefined : { trace })," },
  ])
  expect(() =>
    relocate(
      entries.map((e) => ({ ...e, from: "different" })),
      new Map([[path, mutants]]),
    ),
  ).toThrow("found 0")
})
