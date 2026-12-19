/**
 * Native addon loader for `nifra-napi2`.
 * Resolves `NIFRA_RUST_ENGINE2_PATH` first, then local Cargo build artifacts.
 */
import { existsSync } from "node:fs"
import { Module } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { Engine2Addon } from "./abi.ts"

let cachedAddon: Engine2Addon | undefined
let cachedPath: string | undefined

function defaultLibraryName(): string {
  if (process.platform === "win32") return "nifra_napi2.dll"
  if (process.platform === "darwin") return "libnifra_napi2.dylib"
  return "libnifra_napi2.so"
}

function resolveNativeBinary(): string | undefined {
  const explicit = process.env.NIFRA_RUST_ENGINE2_PATH
  if (explicit !== undefined) return resolve(explicit)
  const here = dirname(fileURLToPath(import.meta.url))
  const engineRoot = resolve(here, "../../../native/nifra-engine2")
  const lib = defaultLibraryName()
  return [`target/release/${lib}`, `target/debug/${lib}`, "nifra_napi2.node"]
    .map((rel) => join(engineRoot, rel))
    .find(existsSync)
}

export function loadEngine2Addon(): Engine2Addon {
  const binary = resolveNativeBinary()
  if (binary === undefined || !existsSync(binary)) {
    throw new TypeError(
      `@nifrajs/node-engine2: native addon not found at ${binary ?? "native/nifra-engine2/target/release"}. Build with \`cargo build --release -p nifra-napi2\` or set NIFRA_RUST_ENGINE2_PATH.`,
    )
  }
  if (cachedAddon !== undefined && cachedPath === binary) return cachedAddon
  const mod = new Module(binary)
  process.dlopen(mod, binary)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: NAPI-RS cdylib exports Engine2Addon
  cachedAddon = mod.exports as Engine2Addon
  cachedPath = binary
  return cachedAddon
}

export function isEngine2Available(): boolean {
  try {
    loadEngine2Addon()
    return true
  } catch {
    return false
  }
}
