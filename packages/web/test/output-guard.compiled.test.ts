import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const dir = mkdtempSync(join(import.meta.dir, ".tmp-compiled-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

// The projector's name says which path was built: generated code, or the closure.
test("a `bun compile` executable projects with closures, plain Bun with generated code", () => {
  const entry = join(dir, "entry.ts")
  writeFileSync(
    entry,
    `import { outputGuard } from "../../src/internal/output-guard.ts"
const schema = {
  jsonSchema: { type: "object", properties: { a: { type: "string" } } },
  "~standard": { version: 1, vendor: "test", validate: (value: unknown) => ({ value }) },
}
const project = outputGuard(schema, "route", "output").project
console.log(project?.name, JSON.stringify(project?.({ a: "kept", b: "dropped" }, { issues: [] } as never)))
`,
  )
  const run = (cmd: string[]) => {
    const result = Bun.spawnSync(cmd, { stdout: "pipe", stderr: "pipe" })
    if (result.exitCode !== 0) throw new Error(result.stderr.toString())
    return result.stdout.toString().trim()
  }
  expect(run([process.execPath, entry])).toBe('project {"a":"kept"}')
  // `bun compile` arrived in 1.5; older releases have no interpreted case to detect.
  if (!Bun.semver.satisfies(Bun.version, ">=1.5.0")) return
  const binary = join(dir, "entry")
  run([process.execPath, "compile", entry, "--outfile", binary])
  expect(run([binary])).toBe('closure {"a":"kept"}')
}, 120_000)
