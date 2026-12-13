import { describe, expect, test } from "bun:test"
import { buildWasmCommand, rustBunPlugin, rustVitePlugin } from "../src/plugin.ts"

describe("@nifrajs/web-rust/plugin", () => {
  test("buildWasmCommand plans release cargo + wasm-opt and debug builds accurately", () => {
    const prod = buildWasmCommand({
      manifestPath: "native/nifra-engine/Cargo.toml",
      crateName: "nifra-ui-app",
    })
    expect(prod.cargoArgs).toEqual([
      "build",
      "--manifest-path",
      "native/nifra-engine/Cargo.toml",
      "-p",
      "nifra-ui-app",
      "--target",
      "wasm32-unknown-unknown",
      "--release",
    ])
    expect(prod.outputWasmPath).toBe("target/wasm32-unknown-unknown/release/nifra_ui_app.wasm")
    expect(prod.publicUrl).toBe("/assets/nifra_ui_app.wasm")
    expect(prod.wasmOptArgs).toEqual([
      "-Oz",
      "--enable-bulk-memory",
      "-o",
      "target/wasm32-unknown-unknown/release/nifra_ui_app.wasm",
      "target/wasm32-unknown-unknown/release/nifra_ui_app.wasm",
    ])

    const dev = buildWasmCommand({
      manifestPath: "native/nifra-engine/Cargo.toml",
      crateName: "nifra-ui-app",
      profile: "debug",
      publicBase: "/static/",
    })
    expect(dev.wasmOptArgs).toBeNull()
    expect(dev.outputWasmPath).toBe("target/wasm32-unknown-unknown/debug/nifra_ui_app.wasm")
    expect(dev.publicUrl).toBe("/static/nifra_ui_app.wasm")
  })

  test("rustBunPlugin emits dom loader for client and lightweight metadata for ssr", () => {
    const opts = { manifestPath: "Cargo.toml", crateName: "my-ui" }
    const domPlugin = rustBunPlugin("dom", opts)
    const ssrPlugin = rustBunPlugin("ssr", opts)

    let domLoaded = ""
    domPlugin.setup({
      onResolve() {},
      onLoad(_opts, cb) {
        domLoaded = cb({ path: "nifra-rust:my-ui" }).contents
      },
    })
    expect(domLoaded.includes("loadWasmBridge")).toBe(true)
    expect(domLoaded.includes("/assets/my_ui.wasm")).toBe(true)

    let ssrLoaded = ""
    ssrPlugin.setup({
      onResolve() {},
      onLoad(_opts, cb) {
        ssrLoaded = cb({ path: "nifra-rust:my-ui" }).contents
      },
    })
    expect(ssrLoaded.includes("loadWasmBridge")).toBe(false)
    expect(ssrLoaded.includes('target = "ssr"')).toBe(true)
  })

  test("rustVitePlugin resolves virtual module and intercepts .rs hot updates", () => {
    const changed: string[] = []
    const plugin = rustVitePlugin({ manifestPath: "Cargo.toml", crateName: "my-ui" }, (file) =>
      changed.push(file),
    )

    const id = plugin.resolveId("nifra-rust:my-ui")
    expect(id).toBe("\0nifra-rust:my-ui")
    const code = plugin.load(id!)
    expect(code?.includes("loadWasmBridge")).toBe(true)

    expect(plugin.handleHotUpdate({ file: "src/app.rs" })).toEqual([])
    expect(changed).toEqual(["src/app.rs"])
    expect(plugin.handleHotUpdate({ file: "src/app.ts" })).toBe(undefined)
  })
})
