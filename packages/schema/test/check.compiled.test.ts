import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const dir = mkdtempSync(join(import.meta.dir, ".tmp-compiled-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// The only signal for a JIT-less executable is undocumented, so a real build is what proves it.
test("a `bun compile` executable is detected, and plain Bun is not", () => {
  const entry = join(dir, "entry.ts")
  writeFileSync(
    entry,
    `import { codeIsInterpreted } from "@nifrajs/core/internal/interpreted"
import { t } from "../../src/index.ts"
const bad = t.object({ n: t.number() })["~standard"].validate({ n: "x" }) as { issues?: unknown[] }
console.log(codeIsInterpreted(), bad.issues?.length)
`,
  )
  const run = (cmd: string[]) => {
    const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  expect(run([process.execPath, entry])).toBe("false 1")
  // `bun compile` arrived in 1.5; older releases have no interpreted case to detect.
  if (!Bun.semver.satisfies(Bun.version, ">=1.5.0")) return
  const binary = join(dir, "entry")
  run([process.execPath, "compile", entry, "--outfile", binary])
  expect(run([binary])).toBe("true 1")
}, 120_000)
