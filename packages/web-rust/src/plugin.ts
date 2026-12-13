/**
 * `@nifrajs/web-rust/plugin` — Bun and Vite build/dev plugins for compiling Rust UI crates to
 * `wasm32-unknown-unknown` (client) and native/WASM SSR (server).
 *
 * Kept in its own entry point so build-time code never links into runtime bundles.
 */

export interface RustPluginOptions {
  /** Path to the Cargo manifest (`Cargo.toml`) for the Rust UI crate. */
  readonly manifestPath: string
  /** Package name inside the Cargo workspace. */
  readonly crateName: string
  /** Build profile (`"debug"` for fast dev rebuilds, `"release"` for `wasm-opt -Oz` production). */
  readonly profile?: "debug" | "release"
  /** Public base URL where built `.wasm` assets are served (default `"/assets"`). */
  readonly publicBase?: string
  /** Whether to run `wasm-opt -Oz` on release builds (default `true`). */
  readonly optimizeWasm?: boolean
}

export interface WasmBuildPlan {
  readonly cargoArgs: readonly string[]
  readonly wasmOptArgs: readonly string[] | null
  readonly outputWasmPath: string
  readonly publicUrl: string
}

/**
 * Pure, deterministic build command planner for `wasm32-unknown-unknown` + optional `wasm-opt`.
 */
export function buildWasmCommand(options: RustPluginOptions): WasmBuildPlan {
  const profile = options.profile ?? "release"
  const optimize = options.optimizeWasm ?? profile === "release"
  let publicBase = options.publicBase ?? "/assets"
  while (publicBase.endsWith("/")) {
    publicBase = publicBase.slice(0, -1)
  }
  const artifactName = options.crateName.replace(/-/g, "_")

  const lastSlash = Math.max(
    options.manifestPath.lastIndexOf("/"),
    options.manifestPath.lastIndexOf("\\"),
  )
  const manifestDir = lastSlash === -1 ? "" : options.manifestPath.slice(0, lastSlash)
  const targetRoot = manifestDir.length > 0 ? `${manifestDir}/target` : "target"

  const cargoArgs = [
    "build",
    "--manifest-path",
    options.manifestPath,
    "-p",
    options.crateName,
    "--target",
    "wasm32-unknown-unknown",
    "--target-dir",
    targetRoot,
    ...(profile === "release" ? ["--release"] : []),
  ]

  const targetDir = profile === "release" ? "release" : "debug"
  const outputWasmPath = `${targetRoot}/wasm32-unknown-unknown/${targetDir}/${artifactName}.wasm`
  const wasmOptArgs = optimize
    ? ["-Oz", "--enable-bulk-memory", "-o", outputWasmPath, outputWasmPath]
    : null

  return {
    cargoArgs,
    wasmOptArgs,
    outputWasmPath,
    publicUrl: `${publicBase}/${artifactName}.wasm`,
  }
}

/** Minimal BunPlugin-compatible shape so this module typechecks without requiring global Bun types. */
export interface NifraBunPlugin {
  readonly name: string
  setup(build: {
    onResolve(
      options: { readonly filter: RegExp },
      callback: (args: {
        readonly path: string
      }) => { readonly path: string; readonly namespace?: string } | undefined,
    ): void
    onLoad(
      options: { readonly filter: RegExp; readonly namespace?: string },
      callback: (args: { readonly path: string }) => {
        readonly contents: string
        readonly loader: "ts"
      },
    ): void
  }): void
}

const VIRTUAL_PREFIX = "nifra-rust:"

/**
 * Bun build/runtime plugin for `@nifrajs/web-rust`.
 * Pass `"dom"` for the browser bundle and `"ssr"` for the server bundle.
 */
export function rustBunPlugin(generate: "dom" | "ssr", options: RustPluginOptions): NifraBunPlugin {
  const plan = buildWasmCommand(options)
  return {
    name: `nifra-rust-${generate}`,
    setup(build) {
      build.onResolve({ filter: /^nifra-rust:/ }, (args) => ({
        path: args.path,
        namespace: "nifra-rust",
      }))
      build.onLoad({ filter: /.*/, namespace: "nifra-rust" }, () => {
        if (generate === "dom") {
          return {
            loader: "ts",
            contents: [
              `import { loadWasmBridge } from "@nifrajs/web-rust/client"`,
              `export const wasmUrl = ${JSON.stringify(plan.publicUrl)}`,
              `export async function boot(root) { return loadWasmBridge(root, fetch(wasmUrl)) }`,
            ].join("\n"),
          }
        }
        return {
          loader: "ts",
          contents: [
            `export const wasmUrl = ${JSON.stringify(plan.publicUrl)}`,
            `export const target = "ssr"`,
          ].join("\n"),
        }
      })
    },
  }
}

/** Minimal Vite plugin shape compatible with `@nifrajs/web`'s Vite dev/build pipeline. */
export interface NifraVitePlugin {
  readonly name: string
  resolveId(id: string): string | undefined
  load(id: string): string | undefined
  handleHotUpdate(ctx: { readonly file: string }): readonly unknown[] | undefined
}

/** Vite plugin exposing `nifra-rust:<crate>` virtual modules and `.rs` file hot-update hooks. */
export function rustVitePlugin(
  options: RustPluginOptions,
  onRustChange?: (file: string) => void,
): NifraVitePlugin {
  const plan = buildWasmCommand(options)
  const virtualId = `\0${VIRTUAL_PREFIX}${options.crateName}`

  return {
    name: "nifra-rust",
    resolveId(id: string): string | undefined {
      if (id === `${VIRTUAL_PREFIX}${options.crateName}`) return virtualId
      return undefined
    },
    load(id: string): string | undefined {
      if (id !== virtualId) return undefined
      return [
        `import { loadWasmBridge } from "@nifrajs/web-rust/client"`,
        `export const wasmUrl = ${JSON.stringify(plan.publicUrl)}`,
        `export async function boot(root) { return loadWasmBridge(root, fetch(wasmUrl)) }`,
      ].join("\n")
    },
    handleHotUpdate(ctx: { readonly file: string }): readonly unknown[] | undefined {
      if (ctx.file.endsWith(".rs")) {
        onRustChange?.(ctx.file)
        return []
      }
      return undefined
    },
  }
}
