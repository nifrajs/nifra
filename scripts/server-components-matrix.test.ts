import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import {
  COMPONENT_ADAPTERS,
  runsBrowserSuites,
  selectedAdapters,
} from "./server-components-matrix.ts"

function workflow(name: string): unknown {
  return Bun.YAML.parse(
    readFileSync(new URL(`../.github/workflows/${name}`, import.meta.url), "utf8"),
  )
}

test("a selection names known adapters, and none selects them all", () => {
  expect(selectedAdapters("")).toEqual(COMPONENT_ADAPTERS)
  expect(selectedAdapters("vue,solid")).toEqual(["vue", "solid"])
  expect(() => selectedAdapters("vue,")).toThrow("Unknown server-components adapter")
  expect(() => selectedAdapters("angular")).toThrow('"angular"')
})

test("browser suites run on dev and current Node, and everywhere in the full matrix", () => {
  expect(runsBrowserSuites("vite-development", false)).toBe(true)
  expect(runsBrowserSuites("node-current", false)).toBe(true)
  expect(runsBrowserSuites("deno-current", false)).toBe(false)
  expect(runsBrowserSuites("deno-current", true)).toBe(true)
})

test("release verification runs every adapter in a shard that cancels none of the others", () => {
  const release = workflow("release.yml")
  expect(release).toHaveProperty(
    ["jobs", "verify-release-pr", "strategy", "matrix", "include"],
    COMPONENT_ADAPTERS.map((adapter) => ({ group: "server-components", adapter })),
  )
  expect(release).toHaveProperty(
    ["jobs", "verify-release-pr", "concurrency", "group"],
    expect.stringContaining("${{ matrix.adapter }}"),
  )
})

test("the nightly run keeps the full matrix for every adapter", () => {
  const nightly = workflow("server-components-nightly.yml")
  expect(nightly).toHaveProperty(
    ["jobs", "full-matrix", "strategy", "matrix", "adapter"],
    [...COMPONENT_ADAPTERS],
  )
  expect(nightly).toHaveProperty(["jobs", "full-matrix", "env", "NIFRA_COMPONENT_FULL_MATRIX"], "1")
})
