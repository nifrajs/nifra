/**
 * Opt-in OS/container sandboxing for {@link IsolatedExtensionWorker}.
 *
 * Crash-only worker isolation does not protect against hostile repository extensions. Enabling a
 * sandbox profile wraps the worker spawn in an OS-level isolation boundary (Docker/Podman container
 * with `--network=none`, `--cap-drop=ALL`, `--read-only`, and resource limits; macOS Seatbelt
 * `sandbox-exec`; or a custom sandbox wrapper such as Bubblewrap/Firecracker/nsjail).
 */
import { basename, dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { childProcessBaseEnv } from "@nifrajs/agent-protocol"

export interface ContainerSandboxProfile {
  readonly kind: "container"
  /** Container runtime binary (`docker` or `podman`). Default `"docker"`. */
  readonly runtime?: "docker" | "podman"
  /** Container image containing the JS/TS runtime (e.g. `"oven/bun:1.3-alpine"`). */
  readonly image: string
  /** Network mode. Defaults to `"none"` (no outbound or inbound network). */
  readonly network?: "none" | "bridge"
  /** Mount workspace read-only (`true`, default) or read-write (`false`). */
  readonly readOnlyWorkspace?: boolean
  /** Memory cap passed to `--memory`. Default `"256m"`. */
  readonly memoryLimit?: string
  /** CPU quota passed to `--cpus`. Default `"1"`. */
  readonly cpuLimit?: string
  /** Process count cap passed to `--pids-limit`. Default `64`. */
  readonly pidsLimit?: number
  /** Extra worker environment names. Launcher configuration and loader variables are reserved. */
  readonly allowEnv?: readonly string[]
}

export interface MacOsSeatbeltSandboxProfile {
  readonly kind: "macos-seatbelt"
  /** Allow network access. Default `false`. */
  readonly allowNetwork?: boolean
  /** Allow writes inside `cwd`. Default `false` (read-only workspace). */
  readonly allowWorkspaceWrite?: boolean
  /** Extra readable paths needed by the runtime (e.g. executable directory). */
  readonly allowReadPaths?: readonly string[]
}

export interface CustomSandboxProfile {
  readonly kind: "custom"
  /** Forward the full worker argv, including its transport flag, and preserve stdin and stdout. */
  readonly wrap: (context: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly modulePath: string
    readonly env: Readonly<Record<string, string>>
  }) => readonly string[]
}

export type ExtensionSandboxProfile =
  | ContainerSandboxProfile
  | MacOsSeatbeltSandboxProfile
  | CustomSandboxProfile

export interface SandboxedSpawnSpec {
  readonly command: readonly string[]
  readonly env: Readonly<Record<string, string>>
  /** Force-removes what killing `command` can leave running. Set for container profiles. */
  readonly stop?: readonly string[]
}

const VALID_IMAGE = /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,255}$/
const VALID_MEM = /^[0-9]+[bBkKmMgG]?$/
const VALID_CPU = /^[0-9]+(?:\.[0-9]+)?$/
const VALID_ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
const LAUNCHER_ENV_NAME =
  /^(?:(?:DOCKER|PODMAN|CONTAINER|CONTAINERS|XDG|LD|DYLD)_|(?:BASH_ENV|ENV|SSH_AUTH_SOCK)$)/i

function escapeSbplString(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')
}

/** Generate a restrictive macOS Seatbelt (SBPL) profile for running an extension worker. */
export function buildSeatbeltProfile(
  options: MacOsSeatbeltSandboxProfile,
  cwd: string,
  scratchDir?: string,
): string {
  if (!isAbsolute(cwd)) {
    throw new TypeError("sandbox: cwd must be an absolute path")
  }
  const rules: string[] = [
    "(version 1)",
    "(deny default)",
    "(allow process-exec)",
    "(allow process-fork)",
    "(allow sysctl-read)",
    // No mach-lookup: it reaches the pasteboard and other services that run outside the profile.
    // The runtime aborts on its first Date or Intl call without the ICU data.
    '(allow file-read* (subpath "/usr/share/icu"))',
    // dyld opens the root directory while locating the system shared cache.
    '(allow file-read-data (literal "/"))',
    '(allow file-read* (subpath "/usr/lib") (subpath "/System/Library") (subpath "/dev"))',
    '(allow file-read* (subpath "/System/Cryptexes/OS/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library"))',
    `(allow file-read* (subpath "${escapeSbplString(resolve(cwd))}"))`,
    '(allow file-write* (literal "/dev/null"))',
  ]
  if (scratchDir !== undefined) {
    if (!isAbsolute(scratchDir)) throw new TypeError("sandbox: scratchDir must be an absolute path")
    const scratch = escapeSbplString(resolve(scratchDir))
    rules.push(`(allow file-read* file-write* (subpath "${scratch}"))`)
  }
  if (options.allowReadPaths !== undefined) {
    for (const p of options.allowReadPaths) {
      if (!isAbsolute(p))
        throw new TypeError(`sandbox: allowReadPaths entry must be absolute: ${p}`)
      rules.push(`(allow file-read* (subpath "${escapeSbplString(resolve(p))}"))`)
    }
  }
  if (options.allowWorkspaceWrite === true) {
    rules.push(`(allow file-write* (subpath "${escapeSbplString(resolve(cwd))}"))`)
  } else {
    rules.push(`(deny file-write* (subpath "${escapeSbplString(resolve(cwd))}"))`)
  }
  if (options.allowNetwork === true) {
    // IP only: a blanket network rule also opens local daemon sockets such as docker.sock.
    rules.push(
      "(allow network-outbound (remote ip))",
      "(allow network-bind network-inbound (local ip))",
      // Name resolution goes through the mDNSResponder socket, reached through /var.
      '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
      '(allow file-read-metadata (literal "/var") (literal "/private/var/run/mDNSResponder"))',
    )
  }
  return `${rules.join("\n")}\n`
}

/** Build the hardened command vector and filtered environment for a sandboxed extension worker. */
export function buildSandboxedSpawn(
  profile: ExtensionSandboxProfile,
  input: {
    readonly argv: readonly string[]
    readonly cwd: string
    readonly modulePath: string
    readonly env: Readonly<Record<string, string>>
    readonly scratchDir?: string | undefined
  },
): SandboxedSpawnSpec {
  if (!isAbsolute(input.cwd)) throw new TypeError("sandbox: cwd must be absolute")
  if (!isAbsolute(input.modulePath)) throw new TypeError("sandbox: modulePath must be absolute")
  if (input.argv.length === 0) throw new TypeError("sandbox: argv must be non-empty")

  if (profile.kind === "custom") {
    const command = profile.wrap({ ...input, argv: [...input.argv, "--stdio"] })
    if (!Array.isArray(command) || command.length === 0) {
      throw new TypeError("sandbox: custom wrap() must return a non-empty command array")
    }
    return { command: Object.freeze([...command]), env: Object.freeze({ ...input.env }) }
  }

  if (profile.kind === "macos-seatbelt") {
    const sbpl = buildSeatbeltProfile(
      {
        ...profile,
        allowReadPaths: [
          ...input.argv.slice(0, 1),
          dirname(input.argv[1] ?? input.modulePath),
          ...(profile.allowReadPaths ?? []),
        ],
      },
      input.cwd,
      input.scratchDir,
    )
    return {
      command: Object.freeze(["sandbox-exec", "-p", sbpl, ...input.argv, "--stdio"]),
      env: Object.freeze(
        input.scratchDir === undefined
          ? { ...input.env }
          : { ...input.env, TMPDIR: input.scratchDir },
      ),
    }
  }

  const runtime = profile.runtime ?? "docker"
  if (runtime !== "docker" && runtime !== "podman") {
    throw new TypeError(`sandbox: unsupported container runtime: ${String(runtime)}`)
  }
  if (!VALID_IMAGE.test(profile.image)) {
    throw new TypeError(`sandbox: invalid container image name: ${profile.image}`)
  }
  const memory = profile.memoryLimit ?? "256m"
  if (!VALID_MEM.test(memory) || !/[1-9]/.test(memory)) {
    throw new TypeError(`sandbox: invalid memoryLimit: ${memory}`)
  }
  const cpus = profile.cpuLimit ?? "1"
  if (!VALID_CPU.test(cpus) || !/[1-9]/.test(cpus)) {
    throw new TypeError(`sandbox: invalid cpuLimit: ${cpus}`)
  }
  const pidsLimit = profile.pidsLimit ?? 64
  if (!Number.isSafeInteger(pidsLimit) || pidsLimit < 1 || pidsLimit > 4096) {
    throw new RangeError("sandbox: pidsLimit must be an integer between 1 and 4096")
  }
  const network = profile.network ?? "none"
  if (network !== "none" && network !== "bridge")
    throw new TypeError("sandbox: network must be none or bridge")
  const workerPath = input.argv[1]
  if (workerPath === undefined || !isAbsolute(workerPath))
    throw new TypeError("sandbox: worker script path must be absolute")
  const moduleRelative = relative(input.cwd, input.modulePath)
  if (
    moduleRelative === "" ||
    moduleRelative === ".." ||
    moduleRelative.startsWith(`..${sep}`) ||
    isAbsolute(moduleRelative)
  ) {
    throw new TypeError("sandbox: modulePath must be inside cwd")
  }
  const mountMode = profile.readOnlyWorkspace === false ? "rw" : "ro"
  const allowEnv = new Set<string>([
    "NIFRA_EXTENSION_TOKEN",
    "NIFRA_EXTENSION_MAX_MESSAGE_BYTES",
    "NIFRA_EXTENSION_EXPOSE_ERROR_STACKS",
  ])
  if (profile.allowEnv !== undefined) {
    for (const name of profile.allowEnv) {
      if (!VALID_ENV_NAME.test(name)) {
        throw new TypeError(`sandbox: invalid environment variable name: ${name}`)
      }
      if (LAUNCHER_ENV_NAME.test(name)) {
        throw new TypeError(
          `sandbox: environment variable is reserved for the container launcher: ${name}`,
        )
      }
      allowEnv.add(name)
    }
  }

  const name = `nifra-extension-${crypto.randomUUID()}`
  const command: string[] = [
    runtime,
    "run",
    "--rm",
    `--name=${name}`,
    "--interactive",
    "--init",
    `--network=${network}`,
    "--read-only",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges:true",
    `--memory=${memory}`,
    `--cpus=${cpus}`,
    `--pids-limit=${pidsLimit}`,
    "--tmpfs=/tmp:rw,noexec,nosuid,size=64m",
    "--mount",
    bindMount(resolve(input.cwd), "/workspace", mountMode === "ro"),
    "--mount",
    bindMount(dirname(workerPath), "/nifra-worker", true),
    "-w",
    "/workspace",
    "--entrypoint=bun",
  ]

  const runtimeEnv: Record<string, string> = {}
  for (const name of childProcessBaseEnv(process.platform)) {
    const value = input.env[name]
    if (value !== undefined) runtimeEnv[name] = value
  }
  for (const name of [...allowEnv].sort()) {
    const value = Object.hasOwn(input.env, name) ? input.env[name] : undefined
    if (value !== undefined) {
      runtimeEnv[name] = value
      command.push("-e", name)
    }
  }
  command.push(
    profile.image,
    `/nifra-worker/${basename(workerPath)}`,
    `/workspace/${moduleRelative.split(sep).join("/")}`,
    "/workspace",
    "--stdio",
  )
  return {
    command: Object.freeze(command),
    env: Object.freeze(runtimeEnv),
    stop: Object.freeze([runtime, "rm", "--force", name]),
  }
}

function bindMount(source: string, target: string, readOnly: boolean): string {
  if (/[,"\r\n]/.test(source))
    throw new TypeError("sandbox: mount path contains an unsupported delimiter")
  return `type=bind,source=${source},target=${target}${readOnly ? ",readonly" : ""}`
}
