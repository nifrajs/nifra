import { accessSync, constants, statSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import { publicErrorDetails } from "./errors.ts"
import { safeEnv } from "./internal/safe-env.ts"
import { type BoundedProcessResult, runBoundedProcess } from "./process.ts"

export interface VerificationResult {
  readonly name: "check" | "assure" | "test"
  readonly ok: boolean
  readonly status: number | null
  readonly report?: unknown
  readonly output?: string
  readonly error?: string
  readonly stack?: string
  /** The gate's command was not found or cannot run, so nothing was checked; never a repair task. */
  readonly unavailable?: true
}

export interface VerificationRepairTask {
  readonly id: string
  readonly verification: VerificationResult["name"]
  readonly cwd: string
  readonly reason: string
  readonly capabilities: readonly string[]
  readonly output?: string
  readonly report?: unknown
  readonly stack?: string
}

/** Turn a failed gate into a bounded, auditable repair task for the agent loop. */
export function createVerificationRepairTask(
  result: VerificationResult,
  cwd: string,
): VerificationRepairTask | undefined {
  if (result.ok || result.unavailable === true) return undefined
  const task: {
    id: string
    verification: VerificationResult["name"]
    cwd: string
    reason: string
    capabilities: readonly string[]
    output?: string
    report?: unknown
    stack?: string
  } = {
    id: `verification-${result.name}-${Date.now().toString(36)}`,
    verification: result.name,
    cwd,
    reason:
      result.error ??
      `${result.name} failed${result.status === null ? "" : ` with exit ${result.status}`}`,
    capabilities: Object.freeze(["process", "read", "write"]),
  }
  if (result.output !== undefined) task.output = result.output.slice(0, 32_768)
  if (result.report !== undefined) task.report = result.report
  if (result.stack !== undefined) task.stack = result.stack
  return Object.freeze(task)
}

export interface VerificationOptions {
  readonly cwd: string
  readonly command?: string
  /** Arguments placed before the gate name; useful for portable interpreter-backed test commands. */
  readonly commandArgs?: readonly string[]
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly exposeErrorStacks?: boolean
}

export type ReviewExecutionErrorCode =
  | "timeout"
  | "output-truncated"
  | "invalid-report"
  | "spawn-failed"

export interface ReviewOptions {
  readonly cwd: string
  readonly command?: string
  readonly commandArgs?: readonly string[]
  readonly strict?: boolean
  readonly diff?: string
  readonly timeoutMs?: number
  readonly maxOutputBytes?: number
  readonly env?: Readonly<Record<string, string | undefined>>
}

export interface ReviewExecutionResult {
  readonly name: "review"
  readonly ok: boolean
  readonly status: number | null
  /** A parsed, content-free ReviewReport. Raw stdout/stderr is intentionally never returned. */
  readonly report?: unknown
  readonly errorCode?: ReviewExecutionErrorCode
}

const REVIEW_GIT_REF = /^[A-Za-z0-9][A-Za-z0-9._/@+-]{0,255}$/

/** Validate the only repository selector exposed by the host review RPC. */
export function isSafeReviewDiff(value: unknown): value is string {
  return (
    typeof value === "string" &&
    REVIEW_GIT_REF.test(value) &&
    !value.includes("..") &&
    !value.includes("@{") &&
    !value.includes("//") &&
    !value.endsWith(".") &&
    !value.endsWith("/") &&
    !value
      .split("/")
      .some((part) => part.length === 0 || part === "." || part === ".." || part.startsWith("."))
  )
}

/** Run `nifra review --json` with the same bounded process discipline as the existing gates. */
export async function runNifraReview(options: ReviewOptions): Promise<ReviewExecutionResult> {
  if (options.strict !== undefined && typeof options.strict !== "boolean")
    throw new TypeError("review strict must be a boolean")
  if (options.diff !== undefined && !isSafeReviewDiff(options.diff))
    throw new TypeError("review diff is not a safe Git ref")
  const command = options.command ?? "nifra"
  const commandArgs = options.commandArgs ?? []
  const args = ["review", "--json"]
  if (options.strict === true) args.push("--strict")
  if (options.diff !== undefined) args.push("--diff", options.diff)
  const maxOutputBytes = options.maxOutputBytes ?? 1_048_576
  let run: BoundedProcessResult
  try {
    run = await runBoundedProcess([command, ...commandArgs, ...args], {
      cwd: options.cwd,
      env: safeEnv(options.env),
      timeoutMs: options.timeoutMs ?? 120_000,
      maxStdoutBytes: maxOutputBytes,
      maxStderrBytes: maxOutputBytes,
    })
  } catch {
    return { name: "review", ok: false, status: null, errorCode: "spawn-failed" }
  }
  const { stdout, stderr, status } = run
  if (run.timedOut) return { name: "review", ok: false, status, errorCode: "timeout" }
  if (stdout.truncated || stderr.truncated)
    return { name: "review", ok: false, status, errorCode: "output-truncated" }
  try {
    const raw: unknown = JSON.parse(stdout.text)
    const { parseReviewReport } = await import("@nifrajs/agent-review")
    const report = await parseReviewReport(raw)
    return {
      name: "review",
      ok: status === 0 && report.ok,
      status,
      report,
    }
  } catch {
    return { name: "review", ok: false, status, errorCode: "invalid-report" }
  }
}

/**
 * Run an existing Nifra gate without importing the large framework CLI into the agent runtime.
 * `check` and `assure` are `nifra` commands; `test` is the project's own suite, run with `bun test`
 * by the Bun this agent runs on.
 */
export async function runNifraVerification(
  name: "check" | "assure" | "test",
  options: VerificationOptions,
): Promise<VerificationResult> {
  const command = options.command ?? (name === "test" ? process.execPath : "nifra")
  const commandArgs = options.commandArgs ?? []
  const args = name === "test" ? ["test"] : [name, "--json"]
  const timeoutMs = options.timeoutMs ?? 120_000
  try {
    const maxOutputBytes = options.maxOutputBytes ?? 1_048_576
    const { stdout, stderr, status, timedOut } = await runBoundedProcess(
      [command, ...commandArgs, ...args],
      {
        cwd: options.cwd,
        env: safeEnv(options.env),
        timeoutMs,
        maxStdoutBytes: maxOutputBytes,
        maxStderrBytes: maxOutputBytes,
      },
    )
    const output = stdout.text || stderr.text
    let report: unknown
    try {
      report = JSON.parse(stdout.text)
    } catch {
      report = undefined
    }
    const verificationResult: {
      name: "check" | "assure" | "test"
      ok: boolean
      status: number | null
      report?: unknown
      output?: string
      error?: string
    } = {
      name,
      ok: !timedOut && status === 0,
      status,
    }
    if (report !== undefined) verificationResult.report = report
    if (output.length > 0) verificationResult.output = output
    if (timedOut) verificationResult.error = `nifra ${name} timed out after ${timeoutMs}ms`
    return verificationResult
  } catch (error) {
    if (commandMissing(error, options.cwd))
      return {
        name,
        ok: false,
        status: null,
        unavailable: true,
        error: `${command} is not installed or cannot run, so ${name} did not run`,
      }
    const details = publicErrorDetails(
      error,
      "verification failed",
      options.exposeErrorStacks === true,
    )
    const failed: {
      name: "check" | "assure" | "test"
      ok: false
      status: null
      error: string
      stack?: string
    } = {
      name,
      ok: false,
      status: null,
      error: details.message,
    }
    if (details.stack !== undefined) failed.stack = details.stack
    return failed
  }
}

/**
 * Whether a gate's command can be found and run from `cwd`, without running the gate. `test` runs
 * on the Bun this agent runs on, so it is always available unless `command` replaces it.
 */
export function isVerificationAvailable(
  name: "check" | "assure" | "test",
  options: Pick<VerificationOptions, "cwd" | "command" | "env">,
): boolean {
  const command = options.command ?? (name === "test" ? process.execPath : "nifra")
  if (!command.includes("/") && !(process.platform === "win32" && command.includes("\\")))
    return Bun.which(command, { PATH: safeEnv(options.env).PATH ?? "" }) !== null
  try {
    accessSync(isAbsolute(command) ? command : resolve(options.cwd, command), constants.X_OK)
    return true
  } catch {
    return false
  }
}

// Bun reports a missing executable and a missing cwd alike (ENOENT), so the cwd decides which.
function commandMissing(error: unknown, cwd: string): boolean {
  const code =
    typeof error === "object" && error !== null && "code" in error ? error.code : undefined
  if (code !== "ENOENT" && code !== "EACCES") return false
  try {
    return statSync(cwd).isDirectory()
  } catch {
    return false
  }
}
