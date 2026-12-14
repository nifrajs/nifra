import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { kitEntries } from "../../../scripts/kit-entry.ts"

const root = resolve(import.meta.dir, "../../..")
const worker = join(root, "scripts/kit-worker.ts")
type Lane = "core" | "edge"

function transcript(lane: Lane, dir: string) {
  const run = spawnSync(process.execPath, [worker, lane, dir], {
    cwd: tmpdir(),
    timeout: 15000,
    encoding: "utf8",
  })
  if (run.error) throw run.error
  if (run.status !== 0)
    throw new Error(`${dir} parity child exited ${run.status}: ${run.stderr.slice(-2000)}`)
  return run.stdout.trim().split("\n")
}

function compare(expected: string[], actual: string[]) {
  for (const [i, line] of expected.entries()) {
    if (line !== actual[i])
      throw new Error(`Wire difference at row ${i + 1}\nexpected ${line}\nreceived ${actual[i]}`)
  }
  if (expected.length !== actual.length) throw new Error("Extra parity rows")
}

function mirror(lane: Lane, dir: string) {
  const original = join(root, "packages", lane)
  cpSync(join(original, "src"), join(dir, "src"), { recursive: true })
  const manifest = readFileSync(join(original, "package.json"), "utf8")
  writeFileSync(
    join(dir, "package.json"),
    manifest.replace(`"@nifrajs/${lane}"`, `"@nifrajs/${lane}2"`),
  )
}

for (const lane of ["core", "edge"] as const) {
  const candidate = join(root, "packages", `${lane}2`)
  const partial =
    lane === "core" &&
    existsSync(join(candidate, "PORTING.md")) &&
    !existsSync(join(candidate, "package.json"))
  const available = existsSync(candidate) && !partial
  test(`${lane} wire parity against ${partial ? "core2 modules with oracle Server" : available ? `${lane}2` : "disposable oracle mirror"}`, () => {
    const expected = transcript(lane, join(root, "packages", lane))
    expect(expected).toHaveLength(lane === "core" ? 102 : 65)
    for (const status of [200, 400, 403, 404, 405, 410, 413, 415, 422, 500])
      expect(expected.some((row) => row.includes(`"status":${status},`))).toBe(true)
    if (lane === "core") {
      expect(expected.some((line) => line.startsWith('{"id":"conflict","status":409,'))).toBe(true)
      expect(expected.some((line) => line.startsWith('{"id":"hooks","status":204,'))).toBe(true)
      const order = Buffer.from('["request","derive","before","handler","after"]').toString("hex")
      expect(expected.find((line) => line.startsWith('{"id":"order",'))).toContain(order)
      for (const withAfter of [false, true]) {
        const values = { sync: false, async: 0, continue: withAfter ? "changed" : "handled" }
        for (const [mode, value] of Object.entries(values)) {
          const row = expected.find((line) =>
            line.startsWith(`{"id":"early ${withAfter} ${mode}",`),
          )
          expect(row).toContain('"status":200,')
          expect(row).toContain(`"bytes":"${Buffer.from(JSON.stringify(value)).toString("hex")}"`)
        }
      }
      for (const stage of ["derive", "before", "handler", "after"]) {
        const row = (id: string) =>
          expected.find((line) => line.startsWith(`{"id":"overlap ${stage} ${id}",`))
        expect(row("reject")).toContain('"status":500,')
        for (const id of ["first", "last"]) {
          expect(row(id)).toContain('"status":200,')
          expect(row(id)).toContain(`["x-request-id","${id}"]`)
          expect(row(id)).toContain(`"bytes":"${Buffer.from(JSON.stringify(id)).toString("hex")}"`)
        }
      }
      for (const id of [
        "/mount/item",
        "/group/one",
        "/merge",
        "/platform",
        "/feed",
        "/cookies",
        "order",
        "first",
        "replay",
        "ws",
      ]) {
        expect(expected.some((row) => row.startsWith(`{"id":"${id}","status":200,`))).toBe(true)
      }
    }
    const temp = mkdtempSync(join(import.meta.dir, ".tmp-parity-"))
    try {
      const copy = join(temp, `${lane}2`)
      if (!available || lane === "core") mirror(lane, copy)
      if (partial) cpSync(join(candidate, "src"), join(copy, "src"), { recursive: true })
      compare(expected, transcript(lane, available ? candidate : copy))
      if (lane === "core") {
        // Corrupt only the response bytes through a public export, independent of the Server layout.
        const file = kitEntries(copy)("./not-found")
        renameSync(file, `${file}.original.ts`)
        writeFileSync(
          file,
          `import { notFound as original } from ${JSON.stringify(`${file}.original.ts`)}
export const notFound = () => original(() => new Response("broken", {status: 410}))`,
        )
        const broken = transcript(lane, copy)
        expect(() => compare(expected, broken)).toThrow("Wire difference")
      }
    } finally {
      rmSync(temp, { recursive: true, force: true })
    }
  }, 65000)
}
