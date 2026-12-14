import { afterEach, beforeEach, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { run, scanRustSource } from "./check-rust-anti-slop.ts"

const FIXTURE = `
// Justified allow comment stays clean
#[allow(dead_code)]
fn helper() {}

#[allow(dead_code)]
fn unjustified_helper() {}

#[allow(clippy::all)]
fn blanket_helper() {}

pub fn unsafe_checks(ptr: *const u8) -> u8 {
    // Safety: caller guarantees ptr is valid and aligned.
    let a = unsafe { *ptr };
    let b = unsafe { *ptr };
    a.wrapping_add(b)
}

pub fn prod_panics(opt: Option<i32>) -> i32 {
    // nifra-allow(noUnwrapOrExpectInProd): verified non-empty invariant
    let ok = opt.unwrap();
    let bad = opt.expect("boom");
    if bad < 0 {
        panic!("negative");
    }
    if ok == 42 {
        todo!("later");
    }
    ok
}

pub fn strings_and_comments_ignored() -> &'static str {
    // unsafe { panic!("ignored") } .unwrap()
    let _s = "unsafe { x.unwrap(); panic!(); dbg!(1); }";
    r#"raw .expect("ignored") todo!()"#
}

#[cfg(test)]
mod tests {
    #[test]
    fn tests_can_unwrap_and_panic() {
        let x: Option<i32> = Some(1);
        assert_eq!(x.unwrap(), 1);
        if false {
            panic!("ok in test");
        }
    }
}
`

let project: string
let baseline: string

const git = (...args: string[]): void => {
  const result = spawnSync("git", args, { cwd: project, encoding: "utf8" })
  if (result.status !== 0) {
    throw new Error(result.stderr)
  }
}

const writeTracked = async (rel: string, content: string): Promise<void> => {
  const full = join(project, rel)
  await mkdir(join(full, ".."), { recursive: true })
  await writeFile(full, content)
  git("add", rel)
}

beforeEach(async () => {
  project = await mkdtemp(join(tmpdir(), "rust-anti-slop-"))
  baseline = join(project, "rust-anti-slop-baseline.json")
  git("init", "-q")
  await writeTracked("native/demo/src/lib.rs", FIXTURE)
})

afterEach(async () => {
  await rm(project, { recursive: true, force: true })
})

test("flags each anti-slop rule accurately and ignores comments, strings, and #[cfg(test)]", () => {
  const findings = scanRustSource("native/demo/src/lib.rs", FIXTURE)
  expect(findings.map((f) => `${f.rule}:${f.snippet}`)).toEqual([
    "unjustifiedAllow:allow(dead_code)",
    "noBlanketAllow:allow(clippy::all)",
    "undocumentedUnsafe:unsafe { ... }",
    "noUnwrapOrExpectInProd:.expect(...)",
    "noPanicInProd:panic!(...)",
    "noTodoOrDebugMacro:todo!(...)",
  ])
})

test("ratchet freezes existing findings, rejects new ones, and ignores untracked files", async () => {
  const paths = { root: project, baseline, scanRoots: ["native"] as const }
  expect(run([], paths).code).toBe(2)
  expect(run(["--update"], paths).code).toBe(0)
  expect(run([], paths).code).toBe(0)

  // Untracked file must not be counted
  await writeFile(join(project, "native/demo/src/local.rs"), "pub fn x() { dbg!(1); }\n")
  expect(run([], paths).code).toBe(0)

  // Tracked regression must fail
  await writeTracked("native/demo/src/added.rs", "pub fn x() { dbg!(1); }\n")
  const failed = run([], paths)
  expect(failed.code).toBe(1)
  expect(failed.report.join("\n")).toContain("native/demo/src/added.rs#noTodoOrDebugMacro")

  // --update refuses to raise; --accept-increase without --update errors
  expect(run(["--update"], paths).code).toBe(1)
  expect(run(["--accept-increase"], paths).code).toBe(2)
  expect(run(["--update", "--accept-increase"], paths).code).toBe(0)
  expect(run([], paths).code).toBe(0)

  // Removing the regression allows tightening the baseline
  git("rm", "-q", "-f", "native/demo/src/added.rs")
  expect(run([], paths).report.join("\n")).toContain("entries improved")
  expect(run(["--update"], paths).code).toBe(0)
  expect(await readFile(baseline, "utf8")).not.toContain("added.rs")
})
