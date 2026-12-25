/**
 * `@nifrajs/web-blood/plugin` — Bun and Vite build/dev plugins for compiling Blood UI packages
 * to WebAssembly (`wasm32`) with isolated release `.blood/store` caches and optional `wasm-opt`.
 *
 * Kept in its own entry point so build-time code never links into runtime browser bundles.
 */

export interface BloodPluginOptions {
  /** Path to the Blood package manifest (`package.blood` or `workspace.blood`). */
  readonly manifestPath: string
  /** Blood package or target name (e.g. `"nifra-blood-counter"`). */
  readonly packageName: string
  /** Build profile (`"debug"` for fast dev rebuilds, `"release"` for isolated DB + `wasm-opt -Oz`). */
  readonly profile?: "debug" | "release"
  /** Public base URL where built `.wasm` assets are served (default `"/assets"`). */
  readonly publicBase?: string
  /** Whether to run `wasm-opt -Oz` on release builds (default `true`). */
  readonly optimizeWasm?: boolean
  /**
   * Custom `--db` store directory. Release builds default to an isolated directory
   * (`<manifestDir>/.nifra-blood-release-db`); a relative path is read from the manifest directory, so untrusted repo `.blood/` caches are never reused.
   */
  readonly dbPath?: string
  /** Optional pinned Blood compiler version (e.g. `"0.0.23"`) validated before compiling. */
  readonly compilerVersion?: string
}

export interface BloodWasmBuildPlan {
  /** Run every planned command here: Blood finds `package.blood` from its working directory. */
  readonly cwd: string
  readonly checkArgs: readonly string[]
  readonly buildArgs: readonly string[]
  readonly wasmOptArgs: readonly string[] | null
  readonly outputWasmPath: string
  readonly publicUrl: string
  readonly dbPath: string | null
  readonly compilerVersion: string | null
}

/**
 * Pure, deterministic build command planner for Blood `wasm32` + `blood --json check` +
 * optional `wasm-opt -Oz`. Release builds isolate `--db` from `.blood/store`.
 */
const SAFE_BLOOD_PACKAGE_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

function isSafePublicBase(base: string): boolean {
  if (base.length === 0 || base.includes("\\")) return false
  for (let i = 0; i < base.length; i++) {
    const code = base.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return false
  }
  if (base.startsWith("/") && !base.startsWith("//")) {
    return !base.split("/").includes("..")
  }
  try {
    const parsed = new URL(base)
    return parsed.protocol === "https:" && !parsed.pathname.split("/").includes("..")
  } catch {
    return false
  }
}

export function buildBloodWasmCommand(options: BloodPluginOptions): BloodWasmBuildPlan {
  if (!SAFE_BLOOD_PACKAGE_RE.test(options.packageName) || options.packageName.includes("..")) {
    throw new Error(
      `@nifrajs/web-blood/plugin: invalid packageName "${options.packageName}" (must match ${SAFE_BLOOD_PACKAGE_RE} without "..")`,
    )
  }
  const profile = options.profile ?? "release"
  const optimize = options.optimizeWasm ?? profile === "release"
  let publicBase = (options.publicBase ?? "/assets").trim()
  while (publicBase.length > 1 && publicBase.endsWith("/")) {
    publicBase = publicBase.slice(0, -1)
  }
  if (!isSafePublicBase(publicBase)) {
    throw new Error(
      `@nifrajs/web-blood/plugin: invalid publicBase "${options.publicBase}" (must be a safe root-relative path or https:// URL)`,
    )
  }
  if (options.dbPath !== undefined) {
    for (let i = 0; i < options.dbPath.length; i++) {
      const code = options.dbPath.charCodeAt(i)
      if (code <= 0x1f || code === 0x7f) {
        throw new Error("@nifrajs/web-blood/plugin: dbPath contains control characters")
      }
    }
  }
  const artifactName = options.packageName.replace(/[^a-zA-Z0-9]+/g, "_")

  const lastSlash = Math.max(
    options.manifestPath.lastIndexOf("/"),
    options.manifestPath.lastIndexOf("\\"),
  )
  // A root keeps its separator: `/package.blood` lives in `/`, not in the working directory.
  const isRoot = lastSlash === 0 || options.manifestPath[lastSlash - 1] === ":"
  const manifestDir =
    lastSlash === -1 ? "" : options.manifestPath.slice(0, isRoot ? lastSlash + 1 : lastSlash)
  // Paths in the planned arguments are relative to `cwd`.
  const dbPath = options.dbPath ?? (profile === "release" ? ".nifra-blood-release-db" : null)

  const dbArgs = dbPath !== null ? ["--db", dbPath] : []
  // `check` takes paths and symbols, not a package name.
  const checkArgs = ["--json", ...dbArgs, "check"]

  const targetDir = profile === "release" ? "release" : "debug"
  const wasmFile = `target/wasm32/${targetDir}/${artifactName}.wasm`
  const dirPrefix =
    manifestDir === "" || /[\\/]$/.test(manifestDir) ? manifestDir : `${manifestDir}/`
  const outputWasmPath = `${dirPrefix}${wasmFile}`

  const buildArgs = [
    ...dbArgs,
    "build",
    options.packageName,
    "--target",
    // Blood reads a bare `wasm32` as WASI, and builds an executable without `--emit`.
    "wasm32-unknown-unknown",
    "--emit",
    "cdylib",
    profile === "release" ? "--release" : "--dev",
    "-o",
    wasmFile,
  ]

  const wasmOptArgs = optimize
    ? [
        "-Oz",
        // Blood emits no `target_features` section, so wasm-opt has to be told.
        "--enable-bulk-memory",
        "--enable-simd",
        "--enable-sign-ext",
        "--enable-mutable-globals",
        "--enable-nontrapping-float-to-int",
        "-o",
        wasmFile,
        wasmFile,
      ]
    : null

  const normalizedPrefix = publicBase === "/" ? "" : publicBase
  return {
    cwd: manifestDir.length > 0 ? manifestDir : ".",
    checkArgs,
    buildArgs,
    wasmOptArgs,
    outputWasmPath,
    publicUrl: `${normalizedPrefix}/${artifactName}.wasm`,
    dbPath,
    compilerVersion: options.compilerVersion ?? null,
  }
}

/** Minimal BunPlugin-compatible shape so this module typechecks without global Bun types. */
export interface NifraBloodBunPlugin {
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

const VIRTUAL_PREFIX = "nifra-blood:"

function renderDomVirtualModule(publicUrl: string): string {
  return [
    `import { loadWasmBridge } from "@nifrajs/web-blood/client"`,
    `export const wasmUrl = ${JSON.stringify(publicUrl)}`,
    `export async function boot(root, options) {`,
    // Resolved against the origin, so a `<base href>` cannot move a root-relative module.
    `  const res = fetch(new URL(wasmUrl, location.origin), { redirect: "error" }).then((r) => {`,
    `    if (!r.ok) throw new Error(\`@nifrajs/web-blood: failed to fetch \${wasmUrl} (\${r.status})\`)`,
    `    return r`,
    `  })`,
    `  return loadWasmBridge(root, res, options)`,
    `}`,
  ].join("\n")
}

/**
 * Bun build/runtime plugin for `@nifrajs/web-blood`.
 * Pass `"dom"` for the browser bundle and `"ssr"` for the server bundle.
 */
export function bloodBunPlugin(
  generate: "dom" | "ssr",
  options: BloodPluginOptions,
): NifraBloodBunPlugin {
  const plan = buildBloodWasmCommand(options)
  const expectedSpec = `${VIRTUAL_PREFIX}${options.packageName}`
  // One namespace per package. Bun refuses `.` there, and `@` cannot occur in a package name.
  const namespace = `nifra-blood-${options.packageName.replaceAll(".", "@")}`
  return {
    name: `nifra-blood-${generate}-${options.packageName}`,
    setup(build) {
      build.onResolve({ filter: /^nifra-blood:/ }, (args) => {
        if (args.path !== expectedSpec) return undefined
        return {
          path: args.path,
          namespace,
        }
      })
      build.onLoad({ filter: /.*/, namespace }, () => {
        if (generate === "dom") {
          return {
            loader: "ts",
            contents: renderDomVirtualModule(plan.publicUrl),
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
export interface NifraBloodVitePlugin {
  readonly name: string
  resolveId(id: string): string | undefined
  load(id: string): string | undefined
  handleHotUpdate(ctx: { readonly file: string }): readonly unknown[] | undefined
}

/** Vite plugin exposing `nifra-blood:<pkg>` virtual modules and `.blood` file hot-update hooks. */
export function bloodVitePlugin(
  options: BloodPluginOptions,
  onBloodChange?: (file: string) => void,
): NifraBloodVitePlugin {
  const plan = buildBloodWasmCommand(options)
  const virtualId = `\0${VIRTUAL_PREFIX}${options.packageName}`

  return {
    name: `nifra-blood-${options.packageName}`,
    resolveId(id: string): string | undefined {
      if (id === `${VIRTUAL_PREFIX}${options.packageName}`) return virtualId
      return undefined
    },
    load(id: string): string | undefined {
      if (id !== virtualId) return undefined
      return renderDomVirtualModule(plan.publicUrl)
    },
    handleHotUpdate(ctx: { readonly file: string }): readonly unknown[] | undefined {
      if (ctx.file.endsWith(".blood")) {
        onBloodChange?.(ctx.file)
        return []
      }
      return undefined
    },
  }
}
