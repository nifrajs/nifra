/**
 * Multi-worker `SO_REUSEPORT` cluster supervisor for `@nifrajs/node-engine2`.
 */
import cluster, { type Worker } from "node:cluster"
import { availableParallelism } from "node:os"
import type { NodeStopOptions } from "@nifrajs/node/transport"
import type { EngineServer, FetchHandler, ServeOptions } from "./abi.ts"
import { serve } from "./serve.ts"

export interface ClusterOptions extends ServeOptions {
  readonly port: number
  readonly workers?: number
  readonly respawn?: boolean
  readonly onWorkerEvent?: (event: ClusterWorkerEvent) => void
}

export type ClusterWorkerEvent =
  | { readonly type: "listening"; readonly id: number; readonly pid: number }
  | {
      readonly type: "exit"
      readonly id: number
      readonly pid: number
      readonly code: number | null
      readonly signal: string | null
      readonly respawning: boolean
    }

export interface ClusterWorkerInfo {
  readonly id: number
  readonly pid: number
}

export interface ClusterRestartOptions extends NodeStopOptions {
  readonly startTimeoutMs?: number
}

export interface ClusterPrimary {
  readonly role: "primary"
  readonly port: number
  workers(): readonly ClusterWorkerInfo[]
  stop(options?: NodeStopOptions): Promise<void>
  restart(options?: ClusterRestartOptions): Promise<void>
  reloadTls(tls?: NonNullable<ServeOptions["tls"]>): Promise<void>
  [Symbol.asyncDispose](): Promise<void>
}

export interface ClusterWorker {
  readonly role: "worker"
  readonly server: EngineServer
}

type ToWorker =
  | { readonly nifra: "init"; readonly port: number; readonly tls?: ServeOptions["tls"] }
  | { readonly nifra: "stop"; readonly options: NodeStopOptions }
  | { readonly nifra: "reloadTls"; readonly id: number; readonly tls?: ServeOptions["tls"] }

type ToPrimary =
  | { readonly nifra: "hello" }
  | { readonly nifra: "listening"; readonly port: number }
  | { readonly nifra: "error"; readonly message: string }
  | { readonly nifra: "reloaded"; readonly id: number; readonly error?: string }

const QUICK_EXIT_MS = 5000
const MAX_QUICK_EXITS = 10
const KILL_GRACE_MS = 5000
const ACK_TIMEOUT_MS = 10_000
const DEFAULT_START_TIMEOUT_MS = 30_000
const DEFAULT_DRAIN_MS = 10_000

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null
const isToWorker = (m: unknown): m is ToWorker =>
  isObj(m) && (m.nifra === "init" || m.nifra === "stop" || m.nifra === "reloadTls")
const isToPrimary = (m: unknown): m is ToPrimary =>
  isObj(m) &&
  (m.nifra === "hello" || m.nifra === "listening" || m.nifra === "error" || m.nifra === "reloaded")

export function serveCluster(
  app: () => FetchHandler | Promise<FetchHandler>,
  options: ClusterOptions,
): Promise<ClusterPrimary | ClusterWorker> {
  if (typeof options.port !== "number" || !Number.isInteger(options.port) || options.port < 1) {
    return Promise.reject(
      new TypeError("@nifrajs/node-engine2: a cluster needs a fixed positive `port`"),
    )
  }
  const workers = options.workers ?? availableParallelism()
  if (!Number.isInteger(workers) || workers < 1) {
    return Promise.reject(
      new TypeError("@nifrajs/node-engine2: `workers` must be a positive integer"),
    )
  }
  if (process.platform === "win32") {
    return Promise.reject(
      new Error("@nifrajs/node-engine2: clustering requires SO_REUSEPORT (POSIX)"),
    )
  }
  return cluster.isPrimary ? runPrimary(options, workers) : runWorker(app, options)
}

async function runWorker(
  app: () => FetchHandler | Promise<FetchHandler>,
  options: ClusterOptions,
): Promise<ClusterWorker> {
  const { workers: _w, respawn: _r, onWorkerEvent: _e, ...rest } = options
  const init = await new Promise<{ readonly port: number; readonly tls?: ServeOptions["tls"] }>(
    (resolve) => {
      const onMsg = (msg: unknown): void => {
        if (!isToWorker(msg)) return
        if (msg.nifra === "stop") process.exit(0)
        if (msg.nifra !== "init") return
        process.removeListener("message", onMsg)
        resolve({ port: msg.port, tls: msg.tls })
      }
      process.on("message", onMsg)
      process.send?.({ nifra: "hello" } satisfies ToPrimary)
    },
  )

  let server: EngineServer
  try {
    server = await serve(await app(), {
      ...rest,
      port: init.port,
      ...(init.tls !== undefined ? { tls: init.tls } : {}),
      engine: { ...options.engine, reusePort: true },
    })
  } catch (err) {
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err)
    const send = process.send?.bind(process)
    if (send === undefined) process.exit(1)
    send({ nifra: "error", message } satisfies ToPrimary, undefined, undefined, () =>
      process.exit(1),
    )
    throw err
  }

  let stopping: Promise<void> | undefined
  const shutdown = (stopOptions: NodeStopOptions): Promise<void> => {
    stopping ??= server.stop(stopOptions).then(
      () => process.exit(0),
      () => process.exit(1),
    )
    return stopping
  }
  process.on("message", (msg: unknown) => {
    if (!isToWorker(msg)) return
    if (msg.nifra === "stop") {
      void shutdown(msg.options)
      return
    }
    if (msg.nifra !== "reloadTls") return
    let error: string | undefined
    try {
      server.reloadTls(msg.tls)
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    process.send?.({
      nifra: "reloaded",
      id: msg.id,
      ...(error !== undefined ? { error } : {}),
    } satisfies ToPrimary)
  })
  process.on("SIGINT", () => void shutdown({}))
  process.on("SIGTERM", () => void shutdown({}))
  process.on("disconnect", () => void shutdown({}))
  process.send?.({ nifra: "listening", port: server.port } satisfies ToPrimary)
  return { role: "worker", server }
}

interface Slot {
  readonly worker: Worker
  readonly startedAt: number
  listening: boolean
  retiring: boolean
  readonly ready: Promise<void>
}

async function runPrimary(options: ClusterOptions, count: number): Promise<ClusterPrimary> {
  const slots = new Map<number, Slot>()
  const respawn = options.respawn ?? true
  const timers = new Set<NodeJS.Timeout>()
  const acks = new Map<number, (worker: number, error: string | undefined) => void>()
  let stopping = false
  let quickExits = 0
  let nextAck = 1
  let currentTls = options.tls

  const emit = (ev: ClusterWorkerEvent): void => {
    try {
      options.onWorkerEvent?.(ev)
    } catch {
      // ignore hook errors
    }
  }

  const spawn = (replacement = false): Slot => {
    const worker = cluster.fork()
    let resolve!: () => void
    let reject!: (err: Error) => void
    const ready = new Promise<void>((res, rej) => {
      resolve = res
      reject = rej
    })
    ready.catch(() => {})
    const slot: Slot = {
      worker,
      startedAt: Date.now(),
      listening: false,
      retiring: false,
      ready,
    }
    slots.set(worker.id, slot)
    let failure: string | undefined
    worker.on("message", (msg: unknown) => {
      if (!isToPrimary(msg)) return
      if (msg.nifra === "hello") {
        if (!worker.isConnected()) return
        const reply: ToWorker = {
          nifra: "init",
          port: options.port,
          ...(currentTls !== undefined ? { tls: currentTls } : {}),
        }
        worker.send(reply, () => {})
      } else if (msg.nifra === "listening") {
        slot.listening = true
        emit({ type: "listening", id: worker.id, pid: worker.process.pid ?? 0 })
        resolve()
      } else if (msg.nifra === "error") {
        failure = msg.message
      } else {
        acks.get(msg.id)?.(worker.id, msg.error)
      }
    })
    worker.once("exit", (code, signal) => {
      slots.delete(worker.id)
      const unexpected = !stopping && !slot.retiring
      quickExits = Date.now() - slot.startedAt < QUICK_EXIT_MS && unexpected ? quickExits + 1 : 0
      const again =
        unexpected && respawn && (slot.listening || replacement) && quickExits <= MAX_QUICK_EXITS
      emit({
        type: "exit",
        id: worker.id,
        pid: worker.process.pid ?? 0,
        code,
        signal,
        respawning: again,
      })
      if (!slot.listening) reject(new Error(failure ?? `worker exited early (code ${code})`))
      if (!again) return
      const delay = quickExits === 0 ? 0 : Math.min(5000, 100 * 2 ** (quickExits - 1))
      const t = setTimeout(() => {
        timers.delete(t)
        if (!stopping) spawn(true)
      }, delay)
      timers.add(t)
    })
    return slot
  }

  const exited = (w: Worker): Promise<void> =>
    w.isDead() ? Promise.resolve() : new Promise((r) => w.once("exit", () => r()))

  let shutdown: Promise<void> | undefined
  const stopAll = (stopOptions: NodeStopOptions = {}): Promise<void> => {
    shutdown ??= (async () => {
      stopping = true
      for (const t of timers) clearTimeout(t)
      timers.clear()
      const budget =
        (stopOptions.drainMs ?? DEFAULT_DRAIN_MS) + (stopOptions.delayMs ?? 0) + KILL_GRACE_MS
      const all = [...slots.values()].map((s) => s.worker)
      const killer = setTimeout(() => {
        for (const w of all) if (!w.isDead()) w.process.kill("SIGKILL")
      }, budget)
      for (const w of all) {
        if (w.isConnected()) {
          w.send({ nifra: "stop", options: stopOptions } satisfies ToWorker, (err) => {
            if (err !== null) w.process.kill("SIGTERM")
          })
        } else w.process.kill("SIGTERM")
      }
      await Promise.all(all.map(exited))
      clearTimeout(killer)
    })()
    return shutdown
  }

  try {
    await Promise.all(Array.from({ length: count }, () => spawn().ready))
  } catch (err) {
    await stopAll({ drainMs: 0 })
    throw err
  }

  const restart = async (opts: ClusterRestartOptions = {}): Promise<void> => {
    const { startTimeoutMs = DEFAULT_START_TIMEOUT_MS, ...stopOptions } = opts
    const retiring = [...slots.values()].filter((s) => s.listening)
    for (const old of retiring) {
      if (stopping || old.worker.isDead()) continue
      const fresh = spawn()
      const timer = setTimeout(() => fresh.worker.process.kill("SIGKILL"), startTimeoutMs)
      try {
        await fresh.ready
      } finally {
        clearTimeout(timer)
      }
      old.retiring = true
      const done = exited(old.worker)
      old.worker.send({ nifra: "stop", options: stopOptions } satisfies ToWorker, (err) => {
        if (err !== null && !old.worker.isDead()) old.worker.process.kill("SIGTERM")
      })
      await done
    }
  }

  const reloadTls = async (tls?: NonNullable<ServeOptions["tls"]>): Promise<void> => {
    const targets = [...slots.values()].filter((s) => s.listening)
    const failures: string[] = []
    await Promise.all(
      targets.map(
        (slot) =>
          new Promise<void>((resolve) => {
            const id = nextAck++
            const finish = (wid: number, error: string | undefined): void => {
              clearTimeout(timer)
              acks.delete(id)
              if (error !== undefined) failures.push(`worker ${wid}: ${error}`)
              resolve()
            }
            const timer = setTimeout(() => finish(slot.worker.id, "timeout"), ACK_TIMEOUT_MS)
            acks.set(id, finish)
            slot.worker.send(
              { nifra: "reloadTls", id, ...(tls !== undefined ? { tls } : {}) } satisfies ToWorker,
              (err) => {
                if (err !== null) finish(slot.worker.id, "unreachable")
              },
            )
          }),
      ),
    )
    if (failures.length > 0) {
      throw new Error(`@nifrajs/node-engine2: reloadTls failed: ${failures.join("; ")}`)
    }
    if (tls !== undefined) currentTls = tls
  }

  return {
    role: "primary",
    port: options.port,
    workers: () =>
      [...slots.values()]
        .filter((s) => s.listening)
        .map((s) => ({ id: s.worker.id, pid: s.worker.process.pid ?? 0 })),
    stop: stopAll,
    restart,
    reloadTls,
    [Symbol.asyncDispose]: () => shutdown ?? stopAll(),
  }
}
