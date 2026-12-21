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
      `@nifrajs/node-engine2: native addon not found at ${binary ?? "native/nifra-engine2/target/release"}. Build with \`cargo build --manifest-path native/nifra-engine2/Cargo.toml --release -p nifra-napi2\` or set NIFRA_RUST_ENGINE2_PATH.`,
    )
  }
  if (cachedAddon !== undefined && cachedPath === binary) return cachedAddon
  const mod = new Module(binary)
  process.dlopen(mod, binary)
  const exportsObj: unknown = mod.exports
  if (
    typeof exportsObj !== "object" ||
    exportsObj === null ||
    typeof Reflect.get(exportsObj, "createEngine2Server") !== "function" ||
    typeof Reflect.get(exportsObj, "probe") !== "function" ||
    typeof Reflect.get(exportsObj, "bindSharedListener") !== "function" ||
    typeof Reflect.get(exportsObj, "dupListenerFd") !== "function" ||
    typeof Reflect.get(exportsObj, "engine2Version") !== "function"
  ) {
    throw new TypeError(
      `@nifrajs/node-engine2: incompatible native addon at ${binary} (missing required Engine2Addon exports)`,
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: exports verified above
  cachedAddon = exportsObj as Engine2Addon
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

export const isNativeAvailable = isEngine2Available

export function probe(): import("./abi.ts").ProbeResult {
  try {
    return loadEngine2Addon().probe()
  } catch (error) {
    return {
      ok: false,
      version: "0.0.0",
      platform: process.platform,
      arch: process.arch,
      transport: "unavailable",
      reason: error instanceof Error ? error.message : String(error),
      capabilities: {},
    }
  }
}

export function bindSharedListenerSocket(
  port: number,
  host?: string,
  backlog?: number,
): { readonly fd: number; readonly port: number } | undefined {
  try {
    return loadEngine2Addon().bindSharedListener(host ?? "127.0.0.1", port, backlog ?? null)
  } catch {
    return undefined
  }
}

export function dupSharedListenerFd(fd: number): number | undefined {
  try {
    return loadEngine2Addon().dupListenerFd(fd)
  } catch {
    return undefined
  }
}
