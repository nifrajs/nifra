#!/usr/bin/env bun

import { join, resolve } from "node:path"
import { createInterface } from "node:readline"
import type { AgentEvent } from "@nifrajs/agent-protocol"
import {
  CodingAgentHost,
  CodingAgentRpcServer,
  discoverExtensions,
  ExtensionHost,
  FileSessionStore,
  migrateLegacySession,
  NIFRA_AGENT_INSTRUCTIONS,
  PiBackend,
  ReplayBackend,
  readReplayEvents,
  runNifraContext,
  validateExtensionModule,
} from "./index.ts"
import { runNifraVerification } from "./verification.ts"

const HELP = `nifra-agent - local coding agent host

Usage:
  nifra-agent [--backend pi|replay] [--cwd <dir>] [--once <prompt>]
              [--json] [--no-session] [--session-dir <dir>] [--session-id <id>]
              [--verify-after-turn check,assure] [--max-repair-attempts <n>]
              [--pi <command>] [--replay <file>] [--extensions]
  nifra-agent --migrate-session <id> --migrate-from <dir> --migrate-to <dir> [--json]
  nifra-agent --rpc [--cwd <dir>] [--host 127.0.0.1] [--port 0] [--expose-error-stacks]

--extensions loads and runs .nifra/extensions/** from --cwd. That is the project's own code: pass it
only for a repository you trust. Without it no extension is loaded.

Commands in interactive mode:
  /reload       reload Pi or Nifra extensions
  /compact      compact the bounded prompt window
  /checkpoint   persist a recoverable session checkpoint
  /fork [ID]    fork the current session history
  /history [N]  show bounded persisted session history
  /check        run nifra check --json
  /assure       run nifra assure --json
  /context      inspect the current Nifra project context
  /approvals    list pending approvals
  /approve ID   approve a pending action
  /deny ID      deny a pending action
  /quit         close the session
`

export interface CliOptions {
  readonly backend: string
  readonly cwd: string
  readonly once?: string
  readonly json: boolean
  readonly noSession: boolean
  readonly piCommand: string
  readonly replayFile?: string
  readonly sessionDir?: string
  readonly rpc: boolean
  readonly host: string
  readonly port: number
  readonly authToken?: string
  readonly exposeErrorStacks: boolean
  readonly sessionId?: string
  readonly migrateSession?: string
  readonly migrationSource?: string
  readonly migrationTarget?: string
  readonly verifyAfterTurn: readonly ("check" | "assure" | "test")[]
  readonly maxRepairAttempts: number
  readonly extensions: boolean
}

export function parseArgs(args: readonly string[]): CliOptions {
  let backend = "pi"
  let cwd = process.cwd()
  let once: string | undefined
  let json = false
  let noSession = false
  let extensions = false
  let piCommand = "pi"
  let replayFile: string | undefined
  let sessionDir: string | undefined
  let rpc = false
  let host = "127.0.0.1"
  let port = 0
  let authToken: string | undefined
  let exposeErrorStacks = false
  let sessionId: string | undefined
  let migrateSession: string | undefined
  let migrationSource: string | undefined
  let migrationTarget: string | undefined
  let verifyAfterTurn: readonly ("check" | "assure" | "test")[] = []
  let maxRepairAttempts = 2
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === "--backend") backend = args[++index] ?? backend
    else if (arg === "--cwd") cwd = resolve(args[++index] ?? cwd)
    else if (arg === "--once" || arg === "--message") once = args[++index]
    else if (arg === "--json") json = true
    else if (arg === "--no-session") noSession = true
    else if (arg === "--extensions") extensions = true
    else if (arg === "--session-dir") sessionDir = resolve(args[++index] ?? "")
    else if (arg === "--session-id") sessionId = args[++index]
    else if (arg === "--migrate-session") migrateSession = args[++index]
    else if (arg === "--migrate-from") migrationSource = resolve(args[++index] ?? "")
    else if (arg === "--migrate-to") migrationTarget = resolve(args[++index] ?? "")
    else if (arg === "--pi") piCommand = args[++index] ?? piCommand
    else if (arg === "--replay") replayFile = resolve(args[++index] ?? "")
    else if (arg === "--rpc") rpc = true
    else if (arg === "--host") host = args[++index] ?? host
    else if (arg === "--port") {
      port = Number(args[++index] ?? "0")
      if (!Number.isSafeInteger(port) || port < 0 || port > 65_535)
        throw new Error("--port must be an integer between 0 and 65535")
    } else if (arg === "--token") authToken = args[++index]
    else if (arg === "--expose-error-stacks") exposeErrorStacks = true
    else if (arg === "--verify-after-turn")
      verifyAfterTurn = parseVerificationNames(args[++index] ?? "")
    else if (arg === "--max-repair-attempts") {
      maxRepairAttempts = Number(args[++index] ?? "")
      if (
        !Number.isSafeInteger(maxRepairAttempts) ||
        maxRepairAttempts < 0 ||
        maxRepairAttempts > 8
      )
        throw new Error("--max-repair-attempts must be an integer between 0 and 8")
    } else if (arg === "--help" || arg === "-h") {
      console.log(HELP)
      process.exit(0)
    } else throw new Error(`unknown argument: ${arg}`)
  }
  if (backend !== "pi" && backend !== "replay") throw new Error(`unsupported backend: ${backend}`)
  if (backend === "replay" && replayFile === undefined)
    throw new Error("--backend replay requires --replay <file>")
  if (
    migrateSession === undefined &&
    (migrationSource !== undefined || migrationTarget !== undefined)
  )
    throw new Error("--migrate-from and --migrate-to require --migrate-session")
  if (
    migrateSession !== undefined &&
    (migrationSource === undefined || migrationTarget === undefined)
  )
    throw new Error("--migrate-session requires --migrate-from and --migrate-to")
  const parsed: {
    backend: string
    cwd: string
    once?: string
    json: boolean
    noSession: boolean
    extensions: boolean
    piCommand: string
    replayFile?: string
    sessionDir?: string
    rpc: boolean
    host: string
    port: number
    authToken?: string
    exposeErrorStacks: boolean
    sessionId?: string
    migrateSession?: string
    migrationSource?: string
    migrationTarget?: string
    verifyAfterTurn: readonly ("check" | "assure" | "test")[]
    maxRepairAttempts: number
  } = {
    backend,
    cwd,
    json,
    noSession,
    extensions,
    piCommand,
    rpc,
    host,
    port,
    exposeErrorStacks,
    verifyAfterTurn,
    maxRepairAttempts,
  }
  if (once !== undefined) parsed.once = once
  if (replayFile !== undefined) parsed.replayFile = replayFile
  if (sessionDir !== undefined) parsed.sessionDir = sessionDir
  if (authToken !== undefined) parsed.authToken = authToken
  if (sessionId !== undefined) parsed.sessionId = sessionId
  if (migrateSession !== undefined) parsed.migrateSession = migrateSession
  if (migrationSource !== undefined) parsed.migrationSource = migrationSource
  if (migrationTarget !== undefined) parsed.migrationTarget = migrationTarget
  return parsed
}

function parseVerificationNames(value: string): readonly ("check" | "assure" | "test")[] {
  const names = value
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean)
  const validated: ("check" | "assure" | "test")[] = []
  for (const name of names) {
    if (name !== "check" && name !== "assure" && name !== "test")
      throw new Error("--verify-after-turn must contain only check, assure, or test")
    if (!validated.includes(name)) validated.push(name)
  }
  if (validated.length === 0)
    throw new Error("--verify-after-turn must contain only check, assure, or test")
  return Object.freeze(validated)
}

export interface LineHandlers {
  /** Answers an approval command and returns true; returns false for any other line. */
  readonly answerApproval: (message: string) => Promise<boolean>
  readonly run: (message: string) => Promise<void>
  readonly stopReading: () => void
}

/**
 * Route interactive input. A running turn can be waiting on an approval, so approval commands answer
 * at once; every other line runs in order behind the turn in flight. Reading ends at `/quit`, `/exit`
 * or end of input, and settles once the queued lines have run. The first failure stops reading and
 * is rethrown.
 */
export async function dispatchLines(
  lines: AsyncIterable<string>,
  handlers: LineHandlers,
): Promise<void> {
  const failure = Promise.withResolvers<never>()
  let stopped = false
  const read = async (): Promise<void> => {
    let queue = Promise.resolve()
    for await (const line of lines) {
      if (stopped) break
      const message = line.trim()
      if (message.length === 0) continue
      if (message === "/quit" || message === "/exit") break
      if (await handlers.answerApproval(message)) continue
      queue = queue.then(() => handlers.run(message))
      void queue.catch(failure.reject)
    }
    await queue
  }
  try {
    await Promise.race([read(), failure.promise])
  } catch (error) {
    stopped = true
    handlers.stopReading()
    throw error
  }
}

export function printEvent(event: AgentEvent, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(event))
    return
  }
  if (event.type === "assistant.delta") process.stdout.write(String(event.text ?? ""))
  else if (event.type === "assistant.message")
    process.stdout.write(`\n${String(event.text ?? "")}\n`)
  else if (event.type === "tool.started")
    console.error(`\n[tool] ${String(event.name ?? "unknown")}`)
  else if (event.type === "tool.completed")
    console.error(`[tool ${event.ok === true ? "ok" : "failed"}]`)
  else if (event.type === "memory.compacted")
    console.error(`[memory] compacted ${String(event.before)} -> ${String(event.after)}`)
  else if (event.type === "extension.reloaded") console.error(`[reload] ${String(event.revision)}`)
  else if (event.type === "session.failed") console.error(`[agent] ${JSON.stringify(event.error)}`)
}

export interface CliRunOptions {
  readonly lines?: AsyncIterable<string>
  readonly signal?: AbortSignal
  readonly runVerification?: typeof runNifraVerification
  readonly runContext?: typeof runNifraContext
  readonly exit?: (code: number) => void
}

export function registerExitSignals(
  stop: () => Promise<void>,
  exit: (code: number) => void = process.exit,
): () => void {
  const handlers: Array<readonly ["SIGINT" | "SIGTERM", () => void]> = [
    ["SIGINT", () => void stop().finally(() => exit(130))],
    ["SIGTERM", () => void stop().finally(() => exit(143))],
  ]
  for (const [sig, fn] of handlers) process.once(sig, fn)
  return () => {
    for (const [sig, fn] of handlers) process.off(sig, fn)
  }
}

export async function runCli(
  argv: readonly string[] = Bun.argv.slice(2),
  io: CliRunOptions = {},
): Promise<void> {
  const options = parseArgs(argv)
  const verify = io.runVerification ?? runNifraVerification
  const context = io.runContext ?? runNifraContext
  const exit = io.exit ?? process.exit
  if (options.migrateSession !== undefined) {
    const report = await migrateLegacySession({
      sessionId: options.migrateSession,
      sourceRoot: options.migrationSource!,
      targetRoot: options.migrationTarget!,
    })
    if (options.json) console.log(JSON.stringify({ type: "session.migrated", report }))
    else
      console.log(
        `[session] migrated ${report.records} evidence records (${report.firstSeq ?? "empty"}..${report.lastSeq ?? "empty"}) digest ${report.digest}`,
      )
    return
  }
  let backend: ReplayBackend | PiBackend
  if (options.backend === "replay") {
    backend = new ReplayBackend({ events: await readReplayEvents(options.replayFile!) })
  } else {
    const piOptions: {
      command: string
      noSession: boolean
      appendSystemPrompt: string
      enableNifraTools: boolean
      sessionDir?: string
    } = {
      command: options.piCommand,
      noSession: options.noSession,
      appendSystemPrompt: NIFRA_AGENT_INSTRUCTIONS,
      enableNifraTools: true,
    }
    if (options.sessionDir !== undefined) piOptions.sessionDir = options.sessionDir
    backend = new PiBackend(piOptions)
  }
  // A module's top-level code runs as soon as it is imported, before any capability check can refuse
  // it, so a cloned repository's extensions load only when the user asks.
  const extensionRoots = options.extensions ? await discoverExtensions(options.cwd) : []
  const extensions = new ExtensionHost({
    cwd: options.cwd,
    roots: extensionRoots,
    validate: validateExtensionModule,
  })

  if (options.rpc) {
    const rpcOptions: {
      backend: ReplayBackend | PiBackend
      cwd: string
      hostname: string
      port: number
      authToken?: string
      exposeErrorStacks: boolean
      sessionStore?: FileSessionStore
      extensions: ExtensionHost
      maxRepairAttempts: number
      verifyAfterTurn: readonly ("check" | "assure" | "test")[]
    } = {
      backend,
      cwd: options.cwd,
      hostname: options.host,
      port: options.port,
      exposeErrorStacks: options.exposeErrorStacks,
      extensions,
      maxRepairAttempts: options.maxRepairAttempts,
      verifyAfterTurn: options.verifyAfterTurn,
    }
    if (options.authToken !== undefined) rpcOptions.authToken = options.authToken
    if (options.sessionDir !== undefined) {
      rpcOptions.sessionStore = new FileSessionStore({ root: join(options.sessionDir, "events") })
    }
    const rpc = new CodingAgentRpcServer(rpcOptions)
    const handle = await rpc.start()
    const ready = { type: "rpc.ready", url: handle.url, token: handle.token, protocol: 1 }
    if (options.json) console.log(JSON.stringify(ready))
    else console.error(`nifra-agent RPC listening at ${handle.url} (token: ${handle.token})`)
    if (io.signal !== undefined) {
      if (!io.signal.aborted) {
        await new Promise<void>((resolve) => {
          io.signal?.addEventListener("abort", () => resolve(), { once: true })
        })
      }
      await rpc.stop()
      return
    }
    const unregister = registerExitSignals(() => rpc.stop(), exit)
    try {
      await new Promise<void>(() => {})
    } finally {
      unregister()
    }
    return
  }

  const hostOptions =
    options.sessionDir === undefined
      ? {
          backend,
          extensions,
          maxRepairAttempts: options.maxRepairAttempts,
          verifyAfterTurn: options.verifyAfterTurn,
        }
      : {
          backend,
          sessionStore: new FileSessionStore({ root: join(options.sessionDir, "events") }),
          extensions,
          maxRepairAttempts: options.maxRepairAttempts,
          verifyAfterTurn: options.verifyAfterTurn,
        }
  const host = new CodingAgentHost(hostOptions)
  const startOptions: { cwd: string; backend: string; sessionId?: string } = {
    cwd: options.cwd,
    backend: options.backend,
  }
  if (options.sessionId !== undefined) startOptions.sessionId = options.sessionId
  await host.start(startOptions)
  const stop = async (): Promise<void> => {
    await host.stop("process exit")
  }
  const unregisterSignals = io.lines === undefined ? registerExitSignals(stop, exit) : undefined

  const send = async (message: string): Promise<void> => {
    for await (const event of host.prompt(message)) printEvent(event, options.json)
  }

  const run = async (message: string): Promise<void> => {
    if (message === "/reload") {
      const result = await host.reload()
      if (options.json) console.log(JSON.stringify({ type: "extension.reloaded", ...result }))
      else console.error(`[reload] ${result.rolledBack ? "rolled back" : result.revision}`)
      return
    }
    if (message === "/compact") {
      const result = await host.compact("manual")
      if (options.json) console.log(JSON.stringify({ type: "memory.compacted", ...result }))
      else console.error(`[memory] compacted ${result.before} -> ${result.after}`)
      return
    }
    if (message === "/checkpoint") {
      await host.checkpoint()
      if (options.json) console.log(JSON.stringify({ type: "session.checkpoint", ok: true }))
      else console.error("[session] checkpoint saved")
      return
    }
    const forkCommand = /^\/fork(?:\s+([^\s]+))?$/.exec(message)
    if (forkCommand !== null) {
      const result = await host.fork(forkCommand[1])
      if (options.json) console.log(JSON.stringify({ type: "session.forked", ...result }))
      else console.log(`[session] forked ${result.sessionId}`)
      return
    }
    const historyCommand = /^\/history(?:\s+(\d+))?$/.exec(message)
    if (historyCommand !== null) {
      const result = await host.history(
        historyCommand[1] === undefined ? 20 : Number(historyCommand[1]),
      )
      if (options.json) console.log(JSON.stringify({ type: "session.history", entries: result }))
      else for (const entry of result) console.log(`${entry.seq} · ${entry.type}`)
      return
    }
    if (message === "/check") {
      const result = await verify("check", { cwd: options.cwd })
      if (options.json) console.log(JSON.stringify({ type: "verification.completed", ...result }))
      else
        console.error(
          `[check] ${result.ok ? "passed" : "failed"}${result.status === null ? "" : ` (exit ${result.status})`}`,
        )
      return
    }
    if (message === "/assure") {
      const result = await verify("assure", { cwd: options.cwd })
      if (options.json) console.log(JSON.stringify({ type: "verification.completed", ...result }))
      else
        console.error(
          `[assure] ${result.ok ? "passed" : "failed"}${result.status === null ? "" : ` (exit ${result.status})`}`,
        )
      return
    }
    if (message === "/context") {
      const result = await context({ cwd: options.cwd })
      if (options.json) console.log(JSON.stringify({ type: "context.completed", ...result }))
      else console.log(result.output ?? JSON.stringify(result.report ?? result))
      return
    }
    await send(message)
  }

  const answerApproval = async (message: string): Promise<boolean> => {
    if (message === "/approvals") {
      const result = host.pendingApprovals
      if (options.json) console.log(JSON.stringify({ type: "approval.list", pending: result }))
      else if (result.length === 0) console.log("No pending approvals")
      else
        for (const approval of result)
          console.log(`${approval.id} · ${approval.capability} · ${approval.action}`)
      return true
    }
    const approvalCommand = /^(\/approve|\/deny)\s+([^\s]+)$/.exec(message)
    if (approvalCommand !== null) {
      const result = await host.resolveApproval(
        approvalCommand[2]!,
        approvalCommand[1] === "/approve",
        "CLI decision",
      )
      if (options.json)
        console.log(
          JSON.stringify({
            type: "approval.resolved",
            ...(result ?? { error: "approval not found" }),
          }),
        )
      else
        console.log(
          result === undefined
            ? "Approval not found"
            : `${result.approved ? "Approved" : "Denied"} ${result.approvalId}`,
        )
      return true
    }
    return false
  }

  try {
    if (options.once !== undefined) {
      await send(options.once)
      return
    }
    if (!options.json) {
      console.log("nifra-agent connected to Pi. Type a prompt, /reload, /check, or /quit.")
    }
    if (io.lines !== undefined) {
      await dispatchLines(io.lines, { answerApproval, run, stopReading: () => {} })
      return
    }
    const readline = createInterface({
      input: process.stdin,
      output: options.json ? undefined : process.stdout,
    })
    try {
      await dispatchLines(readline, { answerApproval, run, stopReading: () => readline.close() })
    } finally {
      readline.close()
    }
  } finally {
    try {
      await stop()
    } finally {
      unregisterSignals?.()
    }
  }
}

if (import.meta.main) {
  runCli(Bun.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  })
}
