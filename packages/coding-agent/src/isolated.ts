import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve, sep } from "node:path"
import { fileURLToPath } from "node:url"
import { childProcessEnv } from "@nifrajs/agent-protocol"
import { isRecord } from "./internal/record.ts"
import { readBoundedText } from "./process.ts"
import { buildSandboxedSpawn, type ExtensionSandboxProfile } from "./sandbox.ts"

export interface IsolatedExtensionWorkerOptions {
  readonly modulePath: string
  readonly cwd: string
  /** How long one tool call may run. Default 30 s. */
  readonly timeoutMs?: number
  /** How long `start()` waits for the module to load and register. Default 30 s. */
  readonly startTimeoutMs?: number
  readonly maxMessageBytes?: number
  /** Include bounded worker exception stacks for trusted local debugging. */
  readonly exposeErrorStacks?: boolean
  readonly trustedCapabilities?: readonly string[]
  /** Optional OS/container sandbox profile wrapping the worker process. */
  readonly sandbox?: ExtensionSandboxProfile
}

export interface IsolatedExtensionTool {
  readonly name: string
  readonly description: string
  readonly capabilities: readonly string[]
}

export interface IsolatedExtensionSnapshot {
  readonly tools: readonly IsolatedExtensionTool[]
  readonly commands: readonly string[]
  readonly events: readonly string[]
}

interface WorkerMessage {
  readonly type?: string
  readonly id?: string
  readonly port?: unknown
  readonly name?: string
  readonly description?: string
  readonly capabilities?: unknown
  readonly error?: string
  readonly stack?: string
  readonly output?: unknown
}

interface PendingCall {
  readonly resolve: (value: unknown) => void
  readonly reject: (reason?: unknown) => void
  readonly timer: ReturnType<typeof setTimeout>
  readonly abort: AbortController
}

/** How long `close()` lets a worker answer SIGTERM before killing it. */
const CLOSE_GRACE_MS = 2_000
/** A stalled container runtime must not hold `close()` open. */
const STOP_TIMEOUT_MS = 10_000

/**
 * Optional process-backed extension runner. A worker crash rejects callers instead of taking down
 * the host. Built-in container and macOS Seatbelt profiles apply an OS-level boundary.
 * With a custom profile, the caller supplies the boundary through its wrap callback.
 */
export class IsolatedExtensionWorker {
  private readonly options: Required<
    Pick<IsolatedExtensionWorkerOptions, "timeoutMs" | "startTimeoutMs" | "maxMessageBytes">
  > &
    IsolatedExtensionWorkerOptions
  private process: Bun.Subprocess | undefined
  private scratchDir: string | undefined
  private queuedInputBytes = 0
  private stopCommand: (() => Promise<unknown>) | undefined
  private stopping: Promise<unknown> | undefined
  private failure: { readonly error: unknown } | undefined
  private readonly pending = new Map<string, PendingCall>()
  private readonly tools = new Map<string, IsolatedExtensionTool>()
  private readonly commands = new Set<string>()
  private readonly events = new Set<string>()
  private buffer = ""
  private readonly token: string
  private port: number | undefined
  private started = false
  private closed = false
  private readyResolve: ((snapshot: IsolatedExtensionSnapshot) => void) | undefined
  private readyReject: ((reason?: unknown) => void) | undefined
  private readonly ready = new Promise<IsolatedExtensionSnapshot>((resolveReady, rejectReady) => {
    this.readyResolve = resolveReady
    this.readyReject = rejectReady
  })

  constructor(options: IsolatedExtensionWorkerOptions) {
    this.options = {
      ...options,
      timeoutMs: options.timeoutMs ?? 30_000,
      startTimeoutMs: options.startTimeoutMs ?? 30_000,
      maxMessageBytes: options.maxMessageBytes ?? 256 * 1024,
    }
    this.token = crypto.randomUUID().replaceAll("-", "")
    if (!isAbsolute(options.modulePath))
      throw new TypeError("isolated extension: modulePath must be absolute")
    if (!isAbsolute(options.cwd)) throw new TypeError("isolated extension: cwd must be absolute")
    for (const name of ["timeoutMs", "startTimeoutMs"] as const) {
      const value = this.options[name]
      if (!Number.isSafeInteger(value) || value < 1 || value > 24 * 60 * 60_000)
        throw new RangeError(`isolated extension: ${name} is invalid`)
    }
    if (!Number.isSafeInteger(this.options.maxMessageBytes) || this.options.maxMessageBytes < 1024)
      throw new RangeError("isolated extension: maxMessageBytes must be at least 1024")
    const modulePath = realpathSync(options.modulePath)
    if (!isWithin(options.cwd, modulePath))
      throw new Error("isolated extension: module escapes cwd")
  }

  async start(): Promise<IsolatedExtensionSnapshot> {
    if (this.closed) throw new Error("isolated extension worker closed")
    if (this.started) return this.ready
    this.started = true
    const { cwd, sandbox } = this.options
    try {
      const workerPath = realpathSync(
        fileURLToPath(new URL("./isolated-worker.ts", import.meta.url)),
      )
      const modulePath = realpathSync(this.options.modulePath)
      if (sandbox?.kind === "macos-seatbelt") {
        this.scratchDir = mkdtempSync(join(realpathSync(tmpdir()), "nifra-extension-"))
      }
      const argv = [realpathSync(process.execPath), workerPath, modulePath, cwd]
      const env = childProcessEnv({
        env: process.env,
        platform: process.platform,
        names: sandbox?.kind === "container" ? (sandbox.allowEnv ?? []) : [],
        values: {
          NIFRA_EXTENSION_TOKEN: this.token,
          NIFRA_EXTENSION_MAX_MESSAGE_BYTES: String(this.options.maxMessageBytes),
          NIFRA_EXTENSION_EXPOSE_ERROR_STACKS: this.options.exposeErrorStacks === true ? "1" : "0",
        },
      })
      const spec =
        sandbox === undefined
          ? { command: argv, env }
          : buildSandboxedSpawn(sandbox, {
              argv,
              cwd,
              modulePath,
              env,
              scratchDir: this.scratchDir,
            })
      const stop = "stop" in spec ? spec.stop : undefined
      if (stop !== undefined)
        this.stopCommand = () =>
          Bun.spawn([...stop], {
            cwd,
            env: spec.env,
            stdin: "ignore",
            stdout: "ignore",
            stderr: "ignore",
            timeout: STOP_TIMEOUT_MS,
            killSignal: "SIGKILL",
          }).exited
      // The sandbox can disable networking altogether; its commands travel over stdin instead.
      this.process = Bun.spawn([...spec.command], {
        cwd,
        env: spec.env,
        stdin: sandbox === undefined ? "ignore" : "pipe",
        stdout: "pipe",
        stderr: "pipe",
      })
    } catch (error) {
      this.fail(error)
      this.tryCleanupScratch()
      return this.ready
    }
    const output = this.readOutput()
    void this.readErrors()
    // Any exit we did not ask for is a failure, a clean one included: nothing would answer. The
    // worker writes why it stopped just before exiting, and the exit can be seen first, so an exit
    // fails the start only once that output is read.
    void Promise.all([this.process.exited, output]).then(([status]) => {
      if (!this.closed) this.fail(new Error(`isolated extension worker exited with code ${status}`))
      this.tryCleanupScratch()
    })
    const deadline = setTimeout(() => {
      this.abort(
        new Error(
          `isolated extension: worker was not ready within ${this.options.startTimeoutMs}ms`,
        ),
      )
    }, this.options.startTimeoutMs)
    const settled = () => clearTimeout(deadline)
    void this.ready.then(settled, settled)
    return this.ready
  }

  get snapshot(): IsolatedExtensionSnapshot {
    return Object.freeze({
      tools: Object.freeze([...this.tools.values()]),
      commands: Object.freeze([...this.commands].sort()),
      events: Object.freeze([...this.events].sort()),
    })
  }

  async invokeTool(name: string, input: unknown): Promise<unknown> {
    await this.start()
    if (this.failure !== undefined) throw this.failure.error
    if (!this.tools.has(name)) throw new Error(`isolated extension: unknown tool ${name}`)
    const id = crypto.randomUUID().replaceAll("-", "")
    const abort = new AbortController()
    const result = new Promise<unknown>((resolveResult, rejectResult) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        abort.abort()
        rejectResult(new Error(`isolated extension: tool ${name} timed out`))
      }, this.options.timeoutMs)
      const unref =
        typeof timer === "object" && timer !== null ? Reflect.get(timer, "unref") : undefined
      if (typeof unref === "function") unref.call(timer)
      this.pending.set(id, { resolve: resolveResult, reject: rejectResult, timer, abort })
    })
    void this.sendInvoke(id, name, input, abort.signal).catch((error: unknown) => {
      const pending = this.pending.get(id)
      if (pending === undefined) return
      clearTimeout(pending.timer)
      this.pending.delete(id)
      pending.reject(error)
    })
    return result
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      if (!this.started) return
      this.fail(new Error("isolated extension worker closed"))
      // Windows has no signal for the runtime client to forward, so its container would outlive it.
      if (process.platform === "win32") this.removeContainer()
      this.process?.kill()
    }
    // An extension can ignore SIGTERM, so the wait is bounded.
    const force = setTimeout(() => this.forceKill(), CLOSE_GRACE_MS)
    try {
      await this.process?.exited
    } finally {
      clearTimeout(force)
    }
    await this.stopping
    this.cleanupScratch()
  }

  /** End a worker that broke the protocol: nothing more it writes is read. */
  private abort(error: unknown): void {
    this.failure ??= { error }
    this.buffer = ""
    this.fail(error)
    this.forceKill()
  }

  private forceKill(): void {
    this.removeContainer()
    this.process?.kill("SIGKILL")
  }

  private removeContainer(): void {
    if (this.stopping !== undefined) return
    try {
      this.stopping = this.stopCommand?.()
    } catch {
      // A runtime that cannot be spawned leaves only the client process to kill.
    }
  }

  private cleanupScratch(): void {
    if (this.scratchDir === undefined) return
    rmSync(this.scratchDir, { recursive: true, force: true })
    this.scratchDir = undefined
  }

  private tryCleanupScratch(): void {
    try {
      this.cleanupScratch()
    } catch (error) {
      this.fail(error)
    }
  }

  private async sendInvoke(
    id: string,
    name: string,
    input: unknown,
    signal: AbortSignal,
  ): Promise<void> {
    const text = JSON.stringify({ type: "invoke", id, name, input })
    const bytes = Buffer.byteLength(text, "utf8")
    if (bytes > this.options.maxMessageBytes)
      throw new RangeError("isolated extension: message is too large")
    if (this.options.sandbox !== undefined) {
      const inputPipe = this.process?.stdin
      if (inputPipe === undefined || typeof inputPipe === "number")
        throw new Error("isolated extension: worker input pipe unavailable")
      signal.throwIfAborted()
      const frameBytes = bytes + 1
      if (this.queuedInputBytes + frameBytes > 2 * (this.options.maxMessageBytes + 1))
        throw new Error("isolated extension: worker input queue is full")
      this.queuedInputBytes += frameBytes
      try {
        await inputPipe.write(`${text}\n`)
        await inputPipe.flush()
      } finally {
        this.queuedInputBytes -= frameBytes
      }
      return
    }
    const port = this.port
    if (!isValidPort(port))
      throw new Error("isolated extension: worker control endpoint unavailable")
    const response = await fetch(`http://127.0.0.1:${port}/invoke`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
      },
      body: text,
      signal,
    })
    const body = await readBoundedText(response.body, this.options.maxMessageBytes)
    if (body.truncated) throw new Error("isolated extension: worker response exceeded limit")
    if (!response.ok)
      throw new Error(`isolated extension: worker request failed (${response.status})`)
    let message: WorkerMessage
    try {
      message = toWorkerMessage(JSON.parse(body.text))
    } catch {
      throw new Error("isolated extension: worker returned invalid JSON")
    }
    if (message.type !== "result" || message.id !== id)
      throw new Error("isolated extension: worker returned an invalid result")
    this.handle(message)
  }

  private async readOutput(): Promise<void> {
    const stdout = this.process?.stdout
    if (stdout === undefined || stdout === null || typeof stdout === "number") return
    const reader = stdout.getReader()
    const decoder = new TextDecoder()
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (value !== undefined) this.consume(decoder.decode(value, { stream: true }))
        if (this.failure !== undefined) {
          await reader.cancel()
          break
        }
      }
      this.consume(decoder.decode())
    } catch (error) {
      this.abort(error)
    } finally {
      reader.releaseLock()
    }
  }

  private async readErrors(): Promise<void> {
    const stderr = this.process?.stderr
    if (stderr === undefined || stderr === null || typeof stderr === "number") return
    await readBoundedText(stderr, this.options.maxMessageBytes).catch(() => {})
  }

  private consume(text: string): void {
    if (this.failure !== undefined) return
    this.buffer += text
    if (Buffer.byteLength(this.buffer, "utf8") > this.options.maxMessageBytes * 2) {
      this.abort(new Error("isolated extension: worker output exceeded limit"))
      return
    }
    for (;;) {
      const newline = this.buffer.indexOf("\n")
      if (newline < 0) return
      const line = this.buffer.slice(0, newline)
      this.buffer = this.buffer.slice(newline + 1)
      if (line.length === 0) continue
      let message: WorkerMessage
      try {
        message = toWorkerMessage(JSON.parse(line))
      } catch {
        this.abort(new Error("isolated extension: worker emitted invalid JSON"))
        return
      }
      this.handle(message)
    }
  }

  private handle(message: WorkerMessage): void {
    if (message.type === "ready") {
      const port = message.port
      if (this.options.sandbox !== undefined) {
        if (port !== undefined) {
          this.abort(
            new Error("isolated extension: expected stdin readiness from sandboxed worker"),
          )
          return
        }
        this.port = undefined
      } else {
        if (!isValidPort(port)) {
          this.abort(new Error("isolated extension: worker control endpoint is invalid"))
          return
        }
        this.port = port
      }
      this.readyResolve?.(this.snapshot)
      this.readyResolve = undefined
      this.readyReject = undefined
      return
    }
    if (message.type === "registration") {
      const rawCapabilities = message.capabilities ?? []
      if (
        !Array.isArray(rawCapabilities) ||
        !rawCapabilities.every((capability): capability is string => typeof capability === "string")
      ) {
        this.abort(new Error("isolated extension: invalid capability list"))
        return
      }
      const denied = rawCapabilities.find(
        (capability) => !(this.options.trustedCapabilities ?? []).includes(capability),
      )
      if (denied !== undefined) {
        this.abort(new Error(`isolated extension: untrusted capability ${denied}`))
        return
      }
      if (typeof message.name === "string")
        this.tools.set(
          message.name,
          Object.freeze({
            name: message.name,
            description: message.description ?? "",
            capabilities: Object.freeze([...rawCapabilities]),
          }),
        )
      return
    }
    if (message.type === "fatal") {
      this.abort(workerError(message))
      return
    }
    if (message.type === "command" && typeof message.name === "string")
      this.commands.add(message.name)
    if (message.type === "event" && typeof message.name === "string") this.events.add(message.name)
    if (message.type !== "result" || typeof message.id !== "string") return
    const pending = this.pending.get(message.id)
    if (pending === undefined) return
    clearTimeout(pending.timer)
    this.pending.delete(message.id)
    if (message.error !== undefined) pending.reject(workerError(message))
    else pending.resolve(message.output)
  }

  private fail(error: unknown): void {
    this.readyReject?.(error)
    this.readyReject = undefined
    this.readyResolve = undefined
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.abort.abort()
      pending.reject(error)
    }
    this.pending.clear()
  }
}

function isWithin(root: string, candidate: string): boolean {
  const path = relative(resolve(root), resolve(candidate))
  // On Windows a path on another drive has no relative form, so `relative` returns it absolute.
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path))
}

function isValidPort(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 65_535
}

function toWorkerMessage(value: unknown): WorkerMessage {
  if (!isRecord(value)) return {}
  const message: {
    type?: string
    id?: string
    port?: unknown
    name?: string
    description?: string
    capabilities?: unknown
    error?: string
    stack?: string
    output?: unknown
  } = {}
  if (typeof value.type === "string") message.type = value.type
  if (typeof value.id === "string") message.id = value.id
  if ("port" in value && value.port !== undefined) message.port = value.port
  if (typeof value.name === "string") message.name = value.name
  if (typeof value.description === "string") message.description = value.description
  if ("capabilities" in value && value.capabilities !== undefined) {
    message.capabilities = value.capabilities
  }
  if (typeof value.error === "string") message.error = value.error
  if (typeof value.stack === "string") message.stack = value.stack
  if ("output" in value) message.output = value.output
  return message
}

function workerError(message: WorkerMessage): Error {
  const error = new Error(message.error ?? "isolated extension worker failed")
  if (message.stack !== undefined) error.stack = message.stack
  return error
}
