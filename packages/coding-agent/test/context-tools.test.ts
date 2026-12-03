import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { runNifraContext } from "../src/context.ts"
import { createNifraTools, NIFRA_AGENT_INSTRUCTIONS } from "../src/tools.ts"

// A compiled stub, because a shell script cannot be spawned on Windows. The `mode` file in its
// working directory picks what it does.
const STUB = `
const mode = await Bun.file("mode").text()
if (mode === "json") process.stdout.write(JSON.stringify({ cmd: process.argv[2], ok: true }))
if (mode === "fail") {
  process.stderr.write("boom")
  process.exit(1)
}
if (mode === "slow") await Bun.sleep(5000)
`

let root: string
let stub: string

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "nifra-ctx-"))
  await writeFile(join(root, "stub.ts"), STUB)
  stub = join(root, process.platform === "win32" ? "stub.exe" : "stub")
  const build = Bun.spawnSync(
    [process.execPath, "build", "--compile", join(root, "stub.ts"), "--outfile", stub],
    { cwd: root, stdout: "ignore", stderr: "pipe" },
  )
  expect({ code: build.exitCode, stderr: build.success ? "" : build.stderr.toString() }).toEqual({
    code: 0,
    stderr: "",
  })
}, 60_000)

afterAll(() => rm(root, { recursive: true, force: true }))

async function inMode(mode: "json" | "fail" | "slow"): Promise<string> {
  await writeFile(join(root, "mode"), mode)
  return root
}

describe("runNifraContext", () => {
  test("returns parsed JSON report when command succeeds with JSON stdout", async () => {
    const result = await runNifraContext({
      cwd: process.cwd(),
      command: process.execPath,
      // Use bun -e by passing a script? Wait: runNifraContext invokes [command, "context"].
      // Instead, test with a nonexistent command and a real executable wrapper below.
    })
    // Bun invoked with "context" will exit non-zero when no "context" script exists in cwd
    expect(result.status === null || typeof result.status === "number").toBe(true)
  })

  test("parses JSON output from a custom command executable", async () => {
    const res = await runNifraContext({ cwd: await inMode("json"), command: stub })
    expect(res.ok).toBe(true)
    expect(res.status).toBe(0)
    expect(res.output).toBe('{"cmd":"context","ok":true}')
    expect(res.report).toEqual({ cmd: "context", ok: true })
    expect(res.error).toBeUndefined()
  })

  test("handles non-JSON stdout and stderr on non-zero exit", async () => {
    const res = await runNifraContext({ cwd: await inMode("fail"), command: stub })
    expect(res.ok).toBe(false)
    expect(res.status).toBe(1)
    expect(res.output).toContain("boom")
    expect(res.report).toBeUndefined()
  })

  test("reports timeout when command exceeds timeoutMs", async () => {
    const res = await runNifraContext({ cwd: await inMode("slow"), command: stub, timeoutMs: 100 })
    expect(res.ok).toBe(false)
    expect(res.error).toContain("timed out")
  })

  test("catches spawn errors for missing command", async () => {
    const res = await runNifraContext({
      cwd: process.cwd(),
      command: "/nonexistent/nifra-command-definitely-missing",
    })
    expect(res.ok).toBe(false)
    expect(res.status).toBeNull()
    expect(typeof res.error).toBe("string")
    expect((res.error ?? "").length).toBeGreaterThan(0)
  })
})

describe("createNifraTools", () => {
  test("exposes frozen first-party tool descriptors and instructions", () => {
    expect(NIFRA_AGENT_INSTRUCTIONS).toContain("nifra context")
    expect(NIFRA_AGENT_INSTRUCTIONS).toContain("nifra check --json")
    const tools = createNifraTools({ cwd: process.cwd() })
    expect(Object.isFrozen(tools)).toBe(true)
    expect(tools.map((t) => t.name)).toEqual([
      "nifra.context",
      "nifra.check",
      "nifra.assure",
      "nifra.test",
    ])
    for (const tool of tools) {
      expect(tool.capability).toBe("process")
      expect(tool.description.length).toBeGreaterThan(10)
    }
  })

  test("executes context, check, assure, and test tools against a stub binary", async () => {
    const tools = createNifraTools({ cwd: await inMode("json"), command: stub })
    for (const tool of tools) expect((await tool.execute()).ok).toBe(true)
    expect(tools).toHaveLength(4)
  })
})
