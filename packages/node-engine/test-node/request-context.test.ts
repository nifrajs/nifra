/**
 * `enterWith()` in one request never shows in the next, on either Node storage implementation, and a
 * resource per request is created only where isolation needs one.
 */
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

const run = promisify(execFile)
const fixture = fileURLToPath(new URL("./request-context-fixture.ts", import.meta.url))
const defaultNeedsScope = Number(process.versions.node.split(".")[0]) < 24

interface Report {
  readonly http: Readonly<Record<string, readonly string[]>>
  readonly sent: number
  readonly requestScopes: number
}

const modes = [
  { name: "default storage", flags: [], perRequest: defaultNeedsScope },
  { name: "--no-async-context-frame", flags: ["--no-async-context-frame"], perRequest: true },
]

for (const mode of modes) {
  test(`${mode.name}: no store crosses requests`, async () => {
    const { stdout } = await run(process.execPath, [...mode.flags, fixture])
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the fixture prints exactly this shape
    const report = JSON.parse(stdout) as Report
    for (const [scenario, values] of Object.entries(report.http)) {
      assert.deepEqual(values, ["outer", "outer"], scenario)
    }
    assert.equal(report.requestScopes, mode.perRequest ? report.sent : 0)
  })
}
