import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { compareCounts, findRustClones, run, WINDOW } from "./check-rust-clones.ts"

const rustBlock = (name: string): string => `pub fn ${name}(a: i32, b: i32, label: &str) -> i32 {
    let mut total = a + b * 2 - a / 3;
    if total > 10 && !label.is_empty() {
        for idx in 0..b {
            total = total.wrapping_add(idx * 3 + label.len() as i32);
        }
        return total - 1;
    }
    let fallback = total.saturating_mul(4).saturating_add(b);
    fallback ^ (a << 2)
}
`

test("a block copied between two files of one crate is one clone, both copies counted", () => {
  const { clones, counts } = findRustClones([
    { path: "native/nifra-engine/crates/alpha/src/one.rs", text: rustBlock("first") },
    {
      path: "native/nifra-engine/crates/alpha/src/two.rs",
      text: `const UNRELATED: i32 = 1;\n${rustBlock("second")}`,
    },
  ])
  expect(clones).toHaveLength(1)
  const [clone] = clones
  expect(clone?.crateName).toBe("alpha")
  expect(clone?.tokens).toBeGreaterThanOrEqual(WINDOW)
  expect([clone?.a.path, clone?.b.path]).toEqual([
    "native/nifra-engine/crates/alpha/src/one.rs",
    "native/nifra-engine/crates/alpha/src/two.rs",
  ])
  expect(clone?.b.firstLine).toBe(2)
  expect(counts).toEqual({ alpha: 2 * (clone?.tokens ?? 0) })
})

test("a copy in another crate or inside #[cfg(test)] is not counted", () => {
  const crossCrate = findRustClones([
    { path: "native/nifra-engine/crates/alpha/src/one.rs", text: rustBlock("first") },
    { path: "native/nifra-engine/crates/beta/src/one.rs", text: rustBlock("second") },
  ])
  expect(crossCrate).toEqual({ clones: [], counts: {} })

  const inTest = findRustClones([
    { path: "native/nifra-engine/crates/alpha/src/one.rs", text: rustBlock("first") },
    {
      path: "native/nifra-engine/crates/alpha/src/two.rs",
      text: `#[cfg(test)]\nmod tests {\n${rustBlock("second")}\n}\n`,
    },
  ])
  expect(inTest).toEqual({ clones: [], counts: {} })
})

test("shared use imports are not counted as clones", () => {
  const imports = Array.from(
    { length: 25 },
    (_, i) => `use std::collections::HashMap as M${i};`,
  ).join("\n")
  const found = findRustClones([
    {
      path: "native/nifra-engine/crates/alpha/src/one.rs",
      text: `${imports}\npub const A: i32 = 1;\n`,
    },
    {
      path: "native/nifra-engine/crates/alpha/src/two.rs",
      text: `${imports}\npub const B: i32 = 2;\n`,
    },
  ])
  expect(found).toEqual({ clones: [], counts: {} })
})

test("compareCounts compares increases and decreases cleanly", () => {
  expect(compareCounts({ alpha: 10, gone: 5 }, { alpha: 90 })).toEqual({
    increased: [{ crateName: "alpha", was: 10, now: 90 }],
    decreased: [{ crateName: "gone", was: 5, now: 0 }],
  })
})

test("a tracked copy fails the gate until accepted; an untracked copy is ignored", async () => {
  const project = await mkdtemp(join(tmpdir(), "rust-clones-"))
  const baseline = join(project, "rust-clones-baseline.json")
  const git = (...args: string[]): void => {
    const result = spawnSync("git", args, { cwd: project, encoding: "utf8" })
    if (result.status !== 0) {
      throw new Error(result.stderr)
    }
  }
  const write = async (file: string, text: string, tracked: boolean): Promise<void> => {
    await writeFile(join(project, file), text)
    if (tracked) {
      git("add", file)
    }
  }
  const gate = (...flags: string[]) =>
    run(["bun", "check-rust-clones.ts", ...flags], { cwd: project, baseline })

  try {
    git("init", "-q")
    await mkdir(join(project, "native/nifra-engine/crates/alpha/src"), { recursive: true })
    await write("native/nifra-engine/crates/alpha/src/one.rs", rustBlock("first"), true)
    expect((await gate()).code).toBe(2)
    expect((await gate("--update")).code).toBe(0)
    expect(JSON.parse(await readFile(baseline, "utf8"))).toEqual({})

    await write("native/nifra-engine/crates/alpha/src/local.rs", rustBlock("local"), false)
    expect((await gate()).code).toBe(0)

    await write("native/nifra-engine/crates/alpha/src/two.rs", rustBlock("second"), true)
    const refused = await gate()
    expect(refused.code).toBe(1)
    expect(refused.report.join("\n")).toContain("alpha: 0 ->")
    expect((await gate("--update")).code).toBe(1)
    expect((await gate("--update", "--accept-increase")).code).toBe(0)
    expect((await gate()).code).toBe(0)
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})
