// Runs against a real compiler: `BLOOD=/path/to/blood bun test packages/web-blood`.
import { describe, expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { contractsSource } from "../../../examples/blood-handlers/schemas.ts"
import { generateBloodRouteContracts, type JsonSchemaNode } from "../src/contracts.ts"
import { loadBloodHandlers } from "../src/handlers.ts"
import { buildBloodWasmCommand } from "../src/plugin.ts"

const blood = process.env.BLOOD ?? ""
const example = join(import.meta.dir, "../../../examples/web-blood")
const handlersExample = join(import.meta.dir, "../../../examples/blood-handlers")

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

test("each example's DOM encoder is the one the package ships", async () => {
  const shipped = await Bun.file(join(import.meta.dir, "../blood/nifra_ui.blood")).text()
  for (const name of ["web-blood", "web-blood-search"]) {
    const copy = join(import.meta.dir, `../../../examples/${name}/src/nifra_ui.blood`)
    expect(await Bun.file(copy).text()).toBe(shipped)
  }
})

test("the handler example's contracts match its schemas", async () => {
  const committed = await Bun.file(join(handlersExample, "src/contracts.blood")).text()
  expect(committed).toBe(contractsSource())
})

describe.skipIf(blood === "")("real Blood toolchain", () => {
  test("the handler example builds without imports and answers", async () => {
    const dir = mkdtempSync(join(tmpdir(), "nifra-blood-"))
    try {
      cpSync(join(handlersExample, "package.blood"), join(dir, "package.blood"))
      cpSync(join(handlersExample, "src"), join(dir, "src"), { recursive: true })
      const plan = buildBloodWasmCommand({
        manifestPath: join(dir, "package.blood"),
        packageName: "nifra-blood-pricing",
      })
      run(plan.checkArgs, plan.cwd)
      run(plan.buildArgs, plan.cwd)

      const handlers = await loadBloodHandlers(await Bun.file(plan.outputWasmPath).bytes())
      const quote = handlers.json<unknown, unknown>("quote")
      expect(quote({ lines: [{ cents: 60_000, qty: 2 }] })).toEqual({
        total_cents: 108_000,
        discount_cents: 12_000,
      })
      let rejected: unknown
      try {
        quote({ lines: [{ cents: -1, qty: 1 }] })
      } catch (thrown) {
        rejected = thrown
      }
      expect(rejected).toHaveProperty("status", 400)

      // The handler is the only check on a raw body, so it holds the line limit too.
      const lines = Array.from({ length: 501 }, () => ({ cents: 1, qty: 1 }))
      expect(() => quote({ lines })).toThrow()
      expect(quote({ lines: lines.slice(1) })).toHaveProperty("total_cents", 500)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }, 300_000)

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

  test("the search example imports only what the loader provides", () => {
    inTemporaryDir((dir) => {
      const search = join(import.meta.dir, "../../../examples/web-blood-search")
      cpSync(join(search, "package.blood"), join(dir, "package.blood"))
      cpSync(join(search, "src"), join(dir, "src"), { recursive: true })
      const plan = buildBloodWasmCommand({
        manifestPath: join(dir, "package.blood"),
        packageName: "nifra-blood-search",
      })
      run(plan.checkArgs, plan.cwd)
      run(plan.buildArgs, plan.cwd)

      const wasm = new WebAssembly.Module(new Uint8Array(Bun.mmap(plan.outputWasmPath)).slice())
      expect(
        WebAssembly.Module.imports(wasm)
          .map((i) => `${i.module}.${i.name}`)
          .sort(),
      ).toEqual(["env.nifra_flush", "env.nifra_init_strings", "env.nifra_load", "env.nifra_save"])
      const exported = WebAssembly.Module.exports(wasm).map((e) => e.name)
      for (const name of ["nifra_init_props", "on_evt", "on_str_evt"]) {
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
