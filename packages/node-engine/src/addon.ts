/** Native `nifra-napi` addon loader, probe, and shared listener FD helpers. */
import { existsSync } from "node:fs"
import { createRequire, Module } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { RustAddon } from "./abi.ts"
import type { ProbeResult } from "./options.ts"

let cachedAddon: RustAddon | undefined
let cachedAddonKey: string | undefined

function linuxLibcSuffix(): string {
  if (process.platform !== "linux") return ""
  try {
    const report = process.report?.getReport()
    if (typeof report === "object" && report !== null && "header" in report) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrowed Node diagnostic report object
      const header = (report as { readonly header?: { readonly glibcVersionRuntime?: string } })
        .header
      if (header?.glibcVersionRuntime !== undefined) return "-gnu"
    }
  } catch {
    // ignore report unavailability
  }
  return existsSync("/lib/ld-musl-x86_64.so.1") || existsSync("/lib/ld-musl-aarch64.so.1")
    ? "-musl"
    : "-gnu"
}

function resolvePrebuiltAddon(engineRoot: string): string | undefined {
  const libc = linuxLibcSuffix()
  const pkgTags =
    libc.length > 0
      ? [`${process.platform}-${process.arch}${libc}`, `${process.platform}-${process.arch}`]
      : [`${process.platform}-${process.arch}`]
  const req = createRequire(import.meta.url)
  for (const tag of pkgTags) {
    try {
      const resolved = req.resolve(`@nifrajs/node-engine-${tag}/nifra_napi.node`)
      if (existsSync(resolved)) return resolved
    } catch {
      // optional prebuilt package not installed
    }
  }
  const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..")
  for (const tag of pkgTags) {
    const localPrebuild = join(pkgRoot, "prebuilds", tag, "nifra_napi.node")
    if (existsSync(localPrebuild)) return localPrebuild
  }
  const library =
    process.platform === "win32"
      ? "nifra_napi.dll"
      : process.platform === "darwin"
        ? "libnifra_napi.dylib"
        : "libnifra_napi.so"
  return [`target/release/${library}`, `target/debug/${library}`, "nifra_napi.node"]
    .map((name) => join(engineRoot, name))
    .find(existsSync)
}

export function loadRustAddon(): RustAddon {
  const explicit = process.env.NIFRA_RUST_ENGINE_PATH
  const here = dirname(fileURLToPath(import.meta.url))
  const engineRoot = resolve(here, "../../../native/nifra-engine")
  const binary = explicit === undefined ? resolvePrebuiltAddon(engineRoot) : resolve(explicit)
  if (binary === undefined || !existsSync(binary)) {
    throw new TypeError(
      `@nifrajs/node-engine: a native addon is required at ${binary ?? engineRoot}. Run \`cargo build --release -p nifra-napi\` in native/nifra-engine or set NIFRA_RUST_ENGINE_PATH.`,
    )
  }
  if (cachedAddon !== undefined && cachedAddonKey === binary) return cachedAddon
  const addon = new Module(binary)
  // Cargo uses the platform's shared library extension. Load it in place.
  process.dlopen(addon, binary)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: native NAPI-RS addon conforms to RustAddon
  cachedAddon = addon.exports as RustAddon
  cachedAddonKey = binary
  return cachedAddon
}

/** Probe whether a native addon binary is available on this host and report its transport/capabilities. */
export function probe(): ProbeResult {
  try {
    return loadRustAddon().probe()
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

/** Whether the native Rust engine addon can be loaded in this process. */
export function isNativeAvailable(): boolean {
  return probe().ok
}

/** Bind a passive primary listener socket without starting a libuv accept loop in the primary. */
export function bindSharedListenerSocket(
  port: number,
  host: string | undefined,
  backlog: number | undefined,
): { readonly fd: number; readonly port: number } | undefined {
  try {
    return loadRustAddon().bindSharedListener?.(host ?? "127.0.0.1", port, backlog ?? null)
  } catch {
    return undefined
  }
}

/** Duplicate a received IPC listener descriptor so the IPC wrapper socket can close immediately. */
export function dupSharedListenerFd(fd: number): number | undefined {
  try {
    return loadRustAddon().dupListenerFd?.(fd)
  } catch {
    return undefined
  }
}
