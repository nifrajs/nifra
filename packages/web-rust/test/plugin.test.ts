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
      "--target-dir",
      "native/nifra-engine/target",
      "--release",
    ])
    expect(prod.outputWasmPath).toBe(
      "native/nifra-engine/target/wasm32-unknown-unknown/release/nifra_ui_app.wasm",
    )
    expect(prod.publicUrl).toBe("/assets/nifra_ui_app.wasm")
    expect(prod.wasmOptArgs).toEqual([
      "-Oz",
      "--enable-bulk-memory",
      "-o",
      "native/nifra-engine/target/wasm32-unknown-unknown/release/nifra_ui_app.wasm",
      "native/nifra-engine/target/wasm32-unknown-unknown/release/nifra_ui_app.wasm",
    ])

    const dev = buildWasmCommand({
      manifestPath: "native/nifra-engine/Cargo.toml",
      crateName: "nifra-ui-app",
      profile: "debug",
      publicBase: "/static///",
    })
    expect(dev.wasmOptArgs).toBeNull()
    expect(dev.outputWasmPath).toBe(
      "native/nifra-engine/target/wasm32-unknown-unknown/debug/nifra_ui_app.wasm",
    )
    expect(dev.publicUrl).toBe("/static/nifra_ui_app.wasm")

    const rootManifest = buildWasmCommand({
      manifestPath: "Cargo.toml",
      crateName: "root-app",
      publicBase: "///",
    })
    expect(rootManifest.outputWasmPath).toBe("target/wasm32-unknown-unknown/release/root_app.wasm")
    expect(rootManifest.publicUrl).toBe("/root_app.wasm")
    expect(rootManifest.wasmOptArgs).not.toBeNull()
  })

  test("rustBunPlugin resolves virtual module and emits dom/ssr loaders", () => {
    const opts = { manifestPath: "Cargo.toml", crateName: "my-ui" }
    const domPlugin = rustBunPlugin("dom", opts)
    const ssrPlugin = rustBunPlugin("ssr", opts)

    let resolved: { readonly path: string; readonly namespace?: string } | undefined
    let domLoaded = ""
    domPlugin.setup({
      onResolve(_opts, cb) {
        resolved = cb({ path: "nifra-rust:my-ui" })
      },
      onLoad(_opts, cb) {
        domLoaded = cb({ path: "nifra-rust:my-ui" }).contents
      },
    })
    expect(resolved).toEqual({ path: "nifra-rust:my-ui", namespace: "nifra-rust" })
    expect(domLoaded.includes("loadWasmBridge")).toBe(true)
    expect(domLoaded.includes("/assets/my_ui.wasm")).toBe(true)

    let ssrLoaded = ""
    ssrPlugin.setup({
      onResolve(_opts, cb) {
        cb({ path: "nifra-rust:my-ui" })
      },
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
    expect(plugin.resolveId("other-module")).toBeUndefined()
    const code = plugin.load(id!)
    expect(code?.includes("loadWasmBridge")).toBe(true)
    expect(plugin.load("other-id")).toBeUndefined()

    expect(plugin.handleHotUpdate({ file: "src/app.rs" })).toEqual([])
    expect(changed).toEqual(["src/app.rs"])
    expect(plugin.handleHotUpdate({ file: "src/app.ts" })).toBe(undefined)
  })
})
