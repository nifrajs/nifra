import { deepStrictEqual, ok } from "node:assert"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import { isRecord } from "@nifrajs/utils"

function features(target: "core" | "core2") {
  const output = execFileSync(
    process.execPath,
    ["bench/size/run.ts", "--target", target, "--check", "--feature-bytes"],
    { cwd: resolve(import.meta.dir, "../.."), encoding: "utf8" },
  )
  const line = output.split("\n").find((s) => s.startsWith("[{"))
  if (!line) throw Error(`Missing ${target} feature sizes`)
  const rows: unknown = JSON.parse(line)
  ok(Array.isArray(rows) && rows.length)
  const result = new Map<string, { min: number; gz: number }>()
  for (const row of rows) {
    ok(isRecord(row) && typeof row.label === "string" && !result.has(row.label))
    const { label, min, gz } = row
    ok(typeof min === "number" && Number.isSafeInteger(min) && min > 0)
    ok(typeof gz === "number" && Number.isSafeInteger(gz) && gz > 0)
    result.set(label, { min, gz })
  }
  return result
}
const core = features("core")
const candidate = features("core2")
deepStrictEqual([...candidate.keys()].sort(), [...core.keys()].sort())
for (const [label, { min, gz }] of candidate) {
  const baseline = core.get(label)!
  console.log(`${label} minified ${min} (${min - baseline.min}) gzip ${gz} (${gz - baseline.gz})`)
  ok(min <= baseline.min && gz <= baseline.gz, `${label} exceeds core`)
}
