import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { benchmarkTarget } from "../bench/target.ts"
import { kitEntries } from "./kit-entry.ts"

test("benchmark selection rejects missing, invalid, and ambiguous target flags", () => {
  expect(benchmarkTarget([])).toBe("core")
  expect(benchmarkTarget(["--target=edge"])).toBe("edge")
  expect(benchmarkTarget(["--target", "core", "--check"])).toBe("core")
  for (const args of [
    ["--target"],
    ["--target", "missing"],
    ["--target", "core", "--target=edge"],
  ]) {
    expect(() => benchmarkTarget(args)).toThrow("Expected one --target")
  }
})

test("a candidate resolves its own public subpaths or fails without falling back to core", () => {
  const tmp = mkdtempSync(join(tmpdir(), "kit-entry-"))
  try {
    const dir = join(tmp, "candidate")
    mkdirSync(dir)
    writeFileSync(join(tmp, "old.ts"), "")
    writeFileSync(join(dir, "server.ts"), "")
    const write = (name: string) =>
      writeFileSync(
        join(dir, "package.json"),
        JSON.stringify({
          name,
          private: true,
          exports: { "./server": { bun: "./server.ts" }, "./bad": { bun: "../old.ts" } },
        }),
      )
    write("@nifrajs/core")
    expect(() => kitEntries(dir)).toThrow("Invalid package")
    write("@nifrajs/candidate")
    const entry = kitEntries(dir)
    expect(entry("./server")).toBe(realpathSync(join(dir, "server.ts")))
    expect(() => entry("./ws")).toThrow("Missing Bun export")
    expect(() => entry("./bad")).toThrow("Export outside")
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})
