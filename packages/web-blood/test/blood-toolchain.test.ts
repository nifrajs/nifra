// Runs against a real compiler: `BLOOD=/path/to/blood bun test packages/web-blood`.
import { describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { generateBloodRouteContracts, type JsonSchemaNode } from "../src/contracts.ts"
import { buildBloodWasmCommand } from "../src/plugin.ts"

const blood = process.env.BLOOD ?? ""
const example = join(import.meta.dir, "../../../examples/web-blood")

function run(args: readonly string[], cwd: string): void {
  const result = Bun.spawnSync([blood, ...args], { cwd })
  expect(`${result.exitCode} ${result.stdout}${result.stderr}`).toStartWith("0 ")
}

function inTemporaryDir(body: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "nifra-blood-"))
  try {
    body(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe.skipIf(blood === "")("real Blood toolchain", () => {
  test("the planned commands build the example with the guest ABI", () => {
    inTemporaryDir((dir) => {
      cpSync(join(example, "package.blood"), join(dir, "package.blood"))
      cpSync(join(example, "src"), join(dir, "src"), { recursive: true })
      const plan = buildBloodWasmCommand({
        manifestPath: join(dir, "package.blood"),
        packageName: "nifra-blood-counter",
      })
      run(plan.checkArgs, plan.cwd)
      run(plan.buildArgs, plan.cwd)

      const wasm = new WebAssembly.Module(new Uint8Array(Bun.mmap(plan.outputWasmPath)).slice())
      expect(WebAssembly.Module.imports(wasm).map((i) => `${i.module}.${i.name}`)).toEqual([
        "env.nifra_flush",
      ])
      const exported = WebAssembly.Module.exports(wasm).map((e) => e.name)
      for (const name of ["memory", "blood_alloc", "blood_free", "nifra_init_props", "on_evt"]) {
        expect(exported).toContain(name)
      }
    })
  }, 300_000)

  test("generated contracts type-check", () => {
    inTemporaryDir((dir) => {
      const str: JsonSchemaNode = { type: "string" }
      const int = { type: "integer", minimum: 0 } as const
      const row = {
        type: "object" as const,
        required: ["type", "ensures", "must", "list", "nulls"],
        properties: {
          type: str,
          ensures: str,
          'q"$\n': str,
          must: int,
          optional: int,
          list: { type: "array" as const, items: int },
          nulls: { type: "array" as const, items: { type: "null" as const } },
          role: { enum: ["admin", "Admin"] },
          any: {},
        },
      }
      writeFileSync(join(dir, "package.blood"), 'Package {\n    name: "contracts"\n}\n')
      writeFileSync(
        join(dir, "contracts.blood"),
        generateBloodRouteContracts([
          { routeId: "get /rows", loader: { type: "array", items: row }, params: int, search: row },
          { routeId: "post /rows", action: str },
        ]),
      )
      run(["--db", join(dir, "db"), "check"], dir)
    })
  }, 300_000)
})
