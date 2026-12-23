import { describe, expect, test } from "bun:test"
import { bloodBunPlugin, bloodVitePlugin, buildBloodWasmCommand } from "../src/plugin.ts"

describe("@nifrajs/web-blood/plugin", () => {
  test("buildBloodWasmCommand plans isolated release DB + wasm-opt and fast debug builds", () => {
    const prod = buildBloodWasmCommand({
      manifestPath: "examples/web-blood/package.blood",
      packageName: "nifra-blood-counter",
      compilerVersion: "0.0.19",
    })
    expect(prod.cwd).toBe("examples/web-blood")
    expect(prod.dbPath).toBe(".nifra-blood-release-db")
    expect(prod.compilerVersion).toBe("0.0.19")
    expect(prod.checkArgs).toEqual(["--json", "--db", ".nifra-blood-release-db", "check"])
    expect(prod.buildArgs).toEqual([
      "--db",
      ".nifra-blood-release-db",
      "build",
      "nifra-blood-counter",
      "--target",
      "wasm32-unknown-unknown",
      "--emit",
      "cdylib",
      "--release",
      "-o",
      "target/wasm32/release/nifra_blood_counter.wasm",
    ])
    expect(prod.outputWasmPath).toBe(
      "examples/web-blood/target/wasm32/release/nifra_blood_counter.wasm",
    )
    expect(prod.publicUrl).toBe("/assets/nifra_blood_counter.wasm")
    expect(prod.wasmOptArgs?.slice(-3)).toEqual([
      "-o",
      "target/wasm32/release/nifra_blood_counter.wasm",
      "target/wasm32/release/nifra_blood_counter.wasm",
    ])

    const dev = buildBloodWasmCommand({
      manifestPath: "package.blood",
      packageName: "counter",
      profile: "debug",
      publicBase: "/static///",
    })
    expect(dev.cwd).toBe(".")
    expect(dev.dbPath).toBeNull()
    expect(dev.buildArgs).toContain("--dev")
    expect(dev.wasmOptArgs).toBeNull()
    expect(dev.outputWasmPath).toBe("target/wasm32/debug/counter.wasm")
    expect(dev.publicUrl).toBe("/static/counter.wasm")
  })

  test("bloodBunPlugin resolves virtual module and emits dom/ssr loaders", () => {
    const opts = { manifestPath: "package.blood", packageName: "my-blood-ui" }
    const domPlugin = bloodBunPlugin("dom", opts)
    const ssrPlugin = bloodBunPlugin("ssr", opts)

    let resolved: { readonly path: string; readonly namespace?: string } | undefined
    let domLoaded = ""
    domPlugin.setup({
      onResolve(_opts, cb) {
        resolved = cb({ path: "nifra-blood:my-blood-ui" })
      },
      onLoad(_opts, cb) {
        domLoaded = cb({ path: "nifra-blood:my-blood-ui" }).contents
      },
    })
    expect(resolved).toEqual({
      path: "nifra-blood:my-blood-ui",
      namespace: "nifra-blood-my-blood-ui",
    })
    expect(domLoaded.includes("@nifrajs/web-blood/client")).toBe(true)
    expect(domLoaded.includes("/assets/my_blood_ui.wasm")).toBe(true)

    let ssrLoaded = ""
    ssrPlugin.setup({
      onResolve(_opts, cb) {
        cb({ path: "nifra-blood:my-blood-ui" })
      },
      onLoad(_opts, cb) {
        ssrLoaded = cb({ path: "nifra-blood:my-blood-ui" }).contents
      },
    })
    expect(ssrLoaded.includes("loadWasmBridge")).toBe(false)
    expect(ssrLoaded.includes('target = "ssr"')).toBe(true)
  })

  test("bloodVitePlugin resolves virtual module and intercepts .blood hot updates", () => {
    const changed: string[] = []
    const plugin = bloodVitePlugin(
      { manifestPath: "package.blood", packageName: "my-blood-ui" },
      (file) => changed.push(file),
    )

    expect(plugin.name).toBe("nifra-blood-my-blood-ui")
    const id = plugin.resolveId("nifra-blood:my-blood-ui")
    expect(id).toBe("\0nifra-blood:my-blood-ui")
    expect(plugin.resolveId("other-module")).toBeUndefined()
    expect(plugin.load(id!)?.includes("loadWasmBridge")).toBe(true)

    expect(plugin.handleHotUpdate({ file: "src/counter.blood" })).toEqual([])
    expect(changed).toEqual(["src/counter.blood"])
    expect(plugin.handleHotUpdate({ file: "src/app.ts" })).toBeUndefined()
  })

  test("rejects CLI flag injection, unsafe publicBase, and scopes Bun plugin resolution to its own package", () => {
    expect(() =>
      buildBloodWasmCommand({ manifestPath: "package.blood", packageName: "--evil" }),
    ).toThrow("invalid packageName")
    expect(() =>
      buildBloodWasmCommand({ manifestPath: "package.blood", packageName: "a..b" }),
    ).toThrow("invalid packageName")
    expect(() =>
      buildBloodWasmCommand({
        manifestPath: "package.blood",
        packageName: "counter",
        publicBase: "//untrusted.invalid/assets",
      }),
    ).toThrow("invalid publicBase")
    expect(() =>
      buildBloodWasmCommand({
        manifestPath: "package.blood",
        packageName: "counter",
        publicBase: "/assets/../secret",
      }),
    ).toThrow("invalid publicBase")

    const plugin = bloodBunPlugin("dom", { manifestPath: "package.blood", packageName: "alpha" })
    let otherResolved: unknown = "unset"
    plugin.setup({
      onResolve(_opts, cb) {
        otherResolved = cb({ path: "nifra-blood:beta" })
      },
      onLoad() {},
    })
    expect(otherResolved).toBeUndefined()
  })

  test("a manifest at the filesystem root keeps the root as its directory", () => {
    for (const [manifestPath, cwd] of [
      ["/package.blood", "/"],
      ["C:\\package.blood", "C:\\"],
      ["package.blood", "."],
    ] as const) {
      expect(buildBloodWasmCommand({ manifestPath, packageName: "a" }).cwd).toBe(cwd)
    }
    const root = buildBloodWasmCommand({ manifestPath: "/package.blood", packageName: "a" })
    expect(root.outputWasmPath).toBe("/target/wasm32/release/a.wasm")
  })

  test("Bun accepts the namespace of a dotted package name", async () => {
    const result = await Bun.build({
      entrypoints: ["nifra-blood:ui.core"],
      plugins: [bloodBunPlugin("ssr", { manifestPath: "package.blood", packageName: "ui.core" })],
    })
    expect(await result.outputs[0]?.text()).toContain("ui_core.wasm")
  })
})
