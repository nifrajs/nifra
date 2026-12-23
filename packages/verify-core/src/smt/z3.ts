/**
 * Deterministic Z3 SMT-LIB2 runner.
 *
 * Executes SMT-LIB2 scripts via the `z3` binary (`z3 -smt2 -in`) with fixed seeds and an explicit
 * instruction budget (`rlimit`) + wall-clock timeout. Fails closed on `unknown`, timeout, or missing
 * solver binary.
 */

import { spawn } from "node:child_process"
import { existsSync } from "node:fs"
import { delimiter, join } from "node:path"

export type SmtStatus = "unsat" | "sat" | "unknown" | "error"

export interface SmtRunOptions {
  /** Path to the z3 executable. Auto-detected from PATH and common Homebrew/system locations. */
  readonly z3Path?: string
  /** Deterministic Z3 instruction budget. Default: 500_000. */
  readonly rlimit?: number
  /** Hard wall-clock timeout in milliseconds. Default: 5_000. */
  readonly timeoutMs?: number
  /** Random seed for deterministic solving. Default: 1. */
  readonly seed?: number
}

export interface SmtRunResult {
  readonly status: SmtStatus
  readonly model?: Readonly<Record<string, string | number | boolean>>
  readonly rawOutput: string
  readonly error?: string
  readonly solverMs: number
  readonly solverVersion?: string
}

const COMMON_Z3_PATHS = ["/opt/homebrew/bin/z3", "/usr/local/bin/z3", "/usr/bin/z3"]

let cachedZ3Path: string | null | undefined
let cachedZ3Version: string | undefined

export function resolveZ3Binary(explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit
  if (cachedZ3Path !== undefined) return cachedZ3Path ?? undefined
  const envPath = process.env.NIFRA_Z3_PATH ?? process.env.Z3_PATH
  if (envPath !== undefined && envPath.trim() !== "" && existsSync(envPath)) {
    cachedZ3Path = envPath
    return envPath
  }
  const binary = process.platform === "win32" ? "z3.exe" : "z3"
  const pathDirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    const candidate = join(dir, binary)
    if (existsSync(candidate)) {
      cachedZ3Path = candidate
      return candidate
    }
  }
  for (const candidate of COMMON_Z3_PATHS) {
    if (existsSync(candidate)) {
      cachedZ3Path = candidate
      return candidate
    }
  }
  cachedZ3Path = null
  return undefined
}

export async function getZ3Version(
  explicit?: string,
  timeoutMs = 2_000,
): Promise<string | undefined> {
  if (cachedZ3Version !== undefined && explicit === undefined) return cachedZ3Version
  const bin = resolveZ3Binary(explicit)
  if (bin === undefined) return undefined
  try {
    const output = await runProcess(bin, ["--version"], "", timeoutMs)
    const match = /Z3 version\s+([0-9.]+)/i.exec(output.stdout)
    const version = match?.[1]
    if (version !== undefined && explicit === undefined) cachedZ3Version = version
    return version
  } catch {
    return undefined
  }
}

const MAX_Z3_OUTPUT_BYTES = 2 * 1024 * 1024

function runProcess(
  bin: string,
  args: readonly string[],
  stdin: string,
  timeoutMs: number,
): Promise<{
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly timedOut: boolean
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(bin, [...args], { stdio: ["pipe", "pipe", "pipe"] })
    let stdout = ""
    let stderr = ""
    let stdoutBytes = 0
    let stderrBytes = 0
    let timedOut = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
      // A descendant can hold the pipes open, and `close` waits for them.
      child.stdout.destroy()
      child.stderr.destroy()
    }, timeoutMs)

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdoutBytes >= MAX_Z3_OUTPUT_BYTES) return
      stdoutBytes += chunk.byteLength
      stdout += chunk.toString("utf8")
    })
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= MAX_Z3_OUTPUT_BYTES) return
      stderrBytes += chunk.byteLength
      stderr += chunk.toString("utf8")
    })
    child.on("error", (err) => {
      clearTimeout(timer)
      rejectPromise(err)
    })
    child.on("close", (code) => {
      clearTimeout(timer)
      resolvePromise({ stdout, stderr, code, timedOut })
    })

    // A solver that exits before reading its script raises EPIPE here; `close` reports the exit.
    child.stdin.on("error", () => {})
    child.stdin.write(stdin)
    child.stdin.end()
  })
}

/** Parse a Z3 `(get-model)` response into a flat key -> primitive map. */
export function parseZ3Model(
  output: string,
  symbolToPath?: ReadonlyMap<string, string>,
): Readonly<Record<string, string | number | boolean>> {
  const result: Record<string, string | number | boolean> = {}
  // Matches: (define-fun <name> () <sort>\n    <value>)
  // String literal branch comes first so strings containing `)` or `""` parse accurately.
  const defineFun =
    /\(define-fun\s+([^\s()]+)\s+\(\)\s+(Bool|Int|Real|String)\s+("(?:[^"]|"")*"|\(-\s+\(\/\s+[0-9.]+\s+[0-9.]+\)\)|\(-\s+[0-9.]+\)|\(\/\s+[0-9.]+\s+[0-9.]+\)|[^)\s]+)\s*\)/g
  let match = defineFun.exec(output)
  while (match !== null) {
    const rawSym = match[1]
    const sort = match[2]
    const rawVal = match[3]?.trim()
    if (rawSym === undefined || sort === undefined || rawVal === undefined) continue
    const key = symbolToPath?.get(rawSym) ?? rawSym.replaceAll("__", ".")
    if (sort === "Bool") {
      result[key] = rawVal === "true"
    } else if (sort === "Int" || sort === "Real") {
      const negDivMatch = /^\(-\s+\(\/\s+([0-9.]+)\s+([0-9.]+)\)\)$/.exec(rawVal)
      const negMatch = /^\(-\s+([0-9.]+)\)$/.exec(rawVal)
      const divMatch = /^\(\/\s+([0-9.]+)\s+([0-9.]+)\)$/.exec(rawVal)
      if (negDivMatch?.[1] !== undefined && negDivMatch?.[2] !== undefined) {
        result[key] = -(Number(negDivMatch[1]) / Number(negDivMatch[2]))
      } else if (negMatch?.[1] !== undefined) {
        result[key] = -Number(negMatch[1])
      } else if (divMatch?.[1] !== undefined && divMatch?.[2] !== undefined) {
        result[key] = Number(divMatch[1]) / Number(divMatch[2])
      } else {
        const parsed = Number(rawVal)
        result[key] = Number.isNaN(parsed) ? rawVal : parsed
      }
    } else if (sort === "String") {
      if (rawVal.startsWith('"') && rawVal.endsWith('"')) {
        result[key] = rawVal
          .slice(1, -1)
          .replaceAll('""', '"')
          .replace(/\\u\{([0-9a-fA-F]+)\}/g, (_, hex) =>
            String.fromCodePoint(Number.parseInt(hex, 16)),
          )
      } else {
        result[key] = rawVal
      }
    }
    match = defineFun.exec(output)
  }
  return Object.freeze(result)
}

/** Execute an SMT-LIB2 script in Z3 with deterministic options. */
export async function runZ3(
  smt2Body: string,
  options: SmtRunOptions = {},
  symbolToPath?: ReadonlyMap<string, string>,
): Promise<SmtRunResult> {
  const started = performance.now()
  const bin = resolveZ3Binary(options.z3Path)
  if (bin === undefined) {
    return Object.freeze({
      status: "error",
      rawOutput: "",
      error: "Z3 solver binary not found (install `z3` or set NIFRA_Z3_PATH)",
      solverMs: Math.round(performance.now() - started),
    })
  }

  const seed = options.seed ?? 1
  const rlimit = options.rlimit ?? 500_000
  const timeoutMs = options.timeoutMs ?? 5_000
  const timeoutSec = Math.max(1, Math.ceil(timeoutMs / 1000))

  const script = [
    `(set-option :smt.random_seed ${seed})`,
    `(set-option :sat.random_seed ${seed})`,
    `(set-option :rlimit ${rlimit})`,
    `(set-option :produce-models true)`,
    smt2Body,
    `(check-sat)`,
    `(get-model)`,
    "",
  ].join("\n")

  try {
    const [proc, solverVersion] = await Promise.all([
      runProcess(bin, ["-smt2", "-in", `-T:${timeoutSec}`], script, timeoutMs),
      // The version is only a label: it never holds the result past the caller's deadline.
      getZ3Version(options.z3Path, Math.min(2_000, timeoutMs)),
    ])
    const solverMs = Math.round(performance.now() - started)

    if (proc.timedOut) {
      return Object.freeze({
        status: "unknown",
        rawOutput: proc.stdout,
        error: `Z3 exceeded timeout (${timeoutMs}ms)`,
        solverMs,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(solverVersion === undefined ? {} : { solverVersion }),
      })
    }

    const firstLine = proc.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0)

    if (firstLine === "unsat") {
      return Object.freeze({
        status: "unsat",
        rawOutput: proc.stdout,
        solverMs,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(solverVersion === undefined ? {} : { solverVersion }),
      })
    }
    if (firstLine === "sat") {
      return Object.freeze({
        status: "sat",
        model: parseZ3Model(proc.stdout, symbolToPath),
        rawOutput: proc.stdout,
        solverMs,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(solverVersion === undefined ? {} : { solverVersion }),
      })
    }
    if (firstLine === "unknown") {
      return Object.freeze({
        status: "unknown",
        rawOutput: proc.stdout,
        error: "Z3 returned unknown (rlimit or undecidable theory)",
        solverMs,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(solverVersion === undefined ? {} : { solverVersion }),
      })
    }

    return Object.freeze({
      status: "error",
      rawOutput: proc.stdout || proc.stderr,
      error: proc.stderr.trim() || proc.stdout.trim() || `Z3 exited with code ${proc.code}`,
      solverMs,
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(solverVersion === undefined ? {} : { solverVersion }),
    })
  } catch (err) {
    return Object.freeze({
      status: "error",
      rawOutput: "",
      error: err instanceof Error ? err.message : String(err),
      solverMs: Math.round(performance.now() - started),
    })
  }
}
