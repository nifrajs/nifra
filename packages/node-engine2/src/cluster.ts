/**
 * Multi-worker cluster supervisor for `@nifrajs/node-engine2` (`SO_REUSEPORT` or shared listener fd).
 */
import cluster, { type Worker } from "node:cluster"
import { randomBytes } from "node:crypto"
import { closeSync } from "node:fs"
import { Socket } from "node:net"
import { availableParallelism } from "node:os"
import type { NodeStopOptions } from "@nifrajs/node/transport"
import type { EngineServer, FetchHandler, ServeOptions } from "./abi.ts"
import { bindSharedListenerSocket, dupSharedListenerFd } from "./addon.ts"
import { serve } from "./serve.ts"

export interface ClusterOptions extends ServeOptions {
  readonly port: number
  readonly sharedListener?: boolean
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

function encodePem(v: unknown): unknown {
  if (typeof v === "string" || v === undefined) return v
  if (Array.isArray(v)) return v.map(encodePem)
  if (v instanceof Uint8Array) {
    return { __nifraB64: Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("base64") }
  }
  if (v instanceof ArrayBuffer) {
    return { __nifraB64: Buffer.from(v).toString("base64") }
  }
  return v
}

function decodePem(v: unknown): unknown {
  if (typeof v === "string" || v === undefined) return v
  if (Array.isArray(v)) return v.map(decodePem)
  if (isObj(v) && typeof v.__nifraB64 === "string") {
    return Buffer.from(v.__nifraB64, "base64")
  }
  return v
}

function recodeTls(tls: ServeOptions["tls"], codec: (v: unknown) => unknown): ServeOptions["tls"] {
  if (tls === undefined) return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec preserves exactOptionalPropertyTypes shape of ServeOptions["tls"]
  return {
    ...tls,
    ...(tls.cert !== undefined && {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over PEM fields
      cert: codec(tls.cert) as NonNullable<ServeOptions["tls"]>["cert"],
    }),
    ...(tls.key !== undefined && {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over PEM fields
      key: codec(tls.key) as NonNullable<ServeOptions["tls"]>["key"],
    }),
    ...(tls.ca !== undefined && {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over PEM fields
      ca: codec(tls.ca) as NonNullable<ServeOptions["tls"]>["ca"],
    }),
    ...(tls.crl !== undefined && {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over CRL PEM fields
      crl: codec(tls.crl) as NonNullable<ServeOptions["tls"]>["crl"],
    }),
    ...(tls.ticketKeys !== undefined && {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over ticketKeys binary field
      ticketKeys: codec(tls.ticketKeys) as NonNullable<ServeOptions["tls"]>["ticketKeys"],
    }),
    ...(tls.serverNames !== undefined && {
      serverNames: tls.serverNames.map((entry) => ({
        ...entry,
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over SNI cert Buffer
        ...(entry.cert !== undefined && { cert: codec(entry.cert) as Buffer }),
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: codec is symmetric encodePem/decodePem pair over SNI key Buffer
        ...(entry.key !== undefined && { key: codec(entry.key) as Buffer }),
      })),
    }),
  } as NonNullable<ServeOptions["tls"]>
}

const encodeTls = (tls: ServeOptions["tls"]): ServeOptions["tls"] => recodeTls(tls, encodePem)
const decodeTls = (tls: ServeOptions["tls"]): ServeOptions["tls"] => recodeTls(tls, decodePem)

interface WorkerInit {
  readonly port: number
  readonly tls?: ServeOptions["tls"]
  readonly listenerFd?: number
  readonly releaseFd: () => void
}

function extractReceivedListener(sendHandle: unknown): {
  readonly listenerFd?: number
  readonly releaseFd: () => void
} {
  if (!isObj(sendHandle)) return { releaseFd: () => {} }
  const onFn = Reflect.get(sendHandle, "on")
  if (typeof onFn === "function") Reflect.apply(onFn, sendHandle, ["error", () => {}])
  const inner = Reflect.get(sendHandle, "_handle")
  const rawFd =
    Reflect.get(sendHandle, "fd") ?? (isObj(inner) ? Reflect.get(inner, "fd") : undefined)
  let released = false
  if (typeof rawFd === "number" && Number.isInteger(rawFd) && rawFd >= 0) {
    const duped = dupSharedListenerFd(rawFd)
    if (duped !== undefined) {
      const destroyFn = Reflect.get(sendHandle, "destroy")
      if (typeof destroyFn === "function") Reflect.apply(destroyFn, sendHandle, [])
      return {
        listenerFd: duped,
        releaseFd: () => {
          if (released) return
          released = true
          try {
            closeSync(duped)
          } catch {
            // fd already closed
          }
        },
      }
    }
    const closeFn = Reflect.get(sendHandle, "close")
    return {
      listenerFd: rawFd,
      releaseFd: () => {
        if (released) return
        released = true
        if (typeof closeFn === "function") {
          try {
            Reflect.apply(closeFn, sendHandle, [])
          } catch {
            // handle already closed
          }
        }
      },
    }
  }
  return { releaseFd: () => {} }
}

export function serveCluster(
  app: () => FetchHandler | Promise<FetchHandler>,
  options: ClusterOptions,
): Promise<ClusterPrimary | ClusterWorker> {
  if (options.sharedListener !== undefined && typeof options.sharedListener !== "boolean") {
    return Promise.reject(
      new TypeError("@nifrajs/node-engine2: `sharedListener` must be a boolean"),
    )
  }
  const sharedListener = options.sharedListener === true
  const minPort = sharedListener ? 0 : 1
  if (
    typeof options.port !== "number" ||
    !Number.isInteger(options.port) ||
    options.port < minPort ||
    options.port > 65535
  ) {
    return Promise.reject(
      new TypeError(
        sharedListener
          ? "@nifrajs/node-engine2: `port` must be an integer between 0 and 65535"
          : "@nifrajs/node-engine2: a cluster needs a fixed positive `port` (1..65535)",
      ),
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
  const { workers: _w, respawn: _r, onWorkerEvent: _e, sharedListener: _s, ...rest } = options
  const init = await new Promise<WorkerInit>((resolve) => {
    const onMsg = (msg: unknown, sendHandle?: unknown): void => {
      if (!isToWorker(msg)) return
      if (msg.nifra === "stop") process.exit(0)
      if (msg.nifra !== "init") return
      process.removeListener("message", onMsg)
      const received = extractReceivedListener(sendHandle)
      resolve({
        port: msg.port,
        tls: decodeTls(msg.tls),
        ...(received.listenerFd !== undefined && { listenerFd: received.listenerFd }),
        releaseFd: received.releaseFd,
      })
    }
    process.on("message", onMsg)
    process.send?.({ nifra: "hello" } satisfies ToPrimary)
  })

  let server: EngineServer
  try {
    server = await serve(await app(), {
      ...rest,
      port: init.port,
      ...(init.tls !== undefined && { tls: init.tls }),
      engine:
        init.listenerFd === undefined
          ? { ...options.engine, reusePort: true }
          : { ...options.engine, listenerFd: init.listenerFd, reusePort: false },
    })
  } catch (err) {
    init.releaseFd()
    const message = err instanceof Error ? (err.stack ?? err.message) : String(err)
    const send = process.send?.bind(process)
    if (send === undefined) process.exit(1)
    send({ nifra: "error", message } satisfies ToPrimary, undefined, undefined, () =>
      process.exit(1),
    )
    throw err
  }
  init.releaseFd()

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
      server.reloadTls(decodeTls(msg.tls))
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    process.send?.({
      nifra: "reloaded",
      id: msg.id,
      ...(error !== undefined && { error }),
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
  replacing: boolean
  restartCandidate: boolean
  tlsVersion: number
  readonly ready: Promise<void>
}

interface SharedSocketState {
  readonly socket: Socket
  readonly port: number
  readonly close: () => void
}

function openSharedSocket(
  port: number,
  hostname: string | undefined,
  backlog: number | undefined,
): SharedSocketState {
  const bound = bindSharedListenerSocket(port, hostname ?? "0.0.0.0", backlog)
  if (bound === undefined) {
    throw new Error("@nifrajs/node-engine2: `sharedListener` requires the native addon")
  }
  const socket = new Socket({ fd: bound.fd, readable: false, writable: false })
  socket.on("error", () => {})
  let closed = false
  return {
    socket,
    port: bound.port,
    close: () => {
      if (closed) return
      closed = true
      socket.destroy()
    },
  }
}

async function runPrimary(options: ClusterOptions, count: number): Promise<ClusterPrimary> {
  const shared =
    options.sharedListener === true
      ? openSharedSocket(options.port, options.hostname, options.engine?.backlog)
      : undefined
  const activePort = shared?.port ?? options.port
  const slots = new Map<number, Slot>()
  const respawn = options.respawn ?? true
  const timers = new Set<NodeJS.Timeout>()
  const acks = new Map<number, (worker: number, error: string | undefined) => void>()
  let stopping = false
  let quickExits = 0
  let nextAck = 1
  // Workers that each drew their own random ticket key could not resume one another's sessions.
  const generatedTicketKeys = randomBytes(48)
  let currentTls: NonNullable<ServeOptions["tls"]> | undefined
  // A reload without keys keeps the keys the workers already use, generated or explicit.
  const withTicketKeys = (
    tls: NonNullable<ServeOptions["tls"]>,
  ): NonNullable<ServeOptions["tls"]> =>
    tls.ticketKeys === undefined
      ? { ...tls, ticketKeys: currentTls?.ticketKeys ?? generatedTicketKeys }
      : tls
  currentTls = options.tls === undefined ? undefined : withTicketKeys(options.tls)
  let currentTlsVersion = 0
  let restartChain: Promise<void> = Promise.resolve()

  const emit = (ev: ClusterWorkerEvent): void => {
    try {
      options.onWorkerEvent?.(ev)
    } catch {
      // ignore hook errors
    }
  }

  const spawn = (replacement = false, restartCandidate = false): Slot => {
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
      replacing: false,
      restartCandidate,
      tlsVersion: currentTlsVersion,
      ready,
    }
    slots.set(worker.id, slot)
    let failure: string | undefined
    worker.on("message", (msg: unknown) => {
      if (!isToPrimary(msg)) return
      if (msg.nifra === "hello") {
        if (!worker.isConnected()) return
        slot.tlsVersion = currentTlsVersion
        const encodedTls = encodeTls(currentTls)
        const reply: ToWorker = {
          nifra: "init",
          port: activePort,
          ...(encodedTls !== undefined && { tls: encodedTls }),
        }
        if (shared !== undefined) {
          worker.send(reply, shared.socket, { keepOpen: true }, () => {})
        } else {
          worker.send(reply, () => {})
        }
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
      const unexpected = !stopping && !slot.retiring && !slot.replacing && !slot.restartCandidate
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
  const signals = options.gracefulSignals === true ? {} : options.gracefulSignals || undefined
  const onSignal = (): void => {
    void stopAll(signals)
  }
  const stopAll = (stopOptions: NodeStopOptions = {}): Promise<void> => {
    shutdown ??= (async () => {
      stopping = true
      process.removeListener("SIGTERM", onSignal)
      process.removeListener("SIGINT", onSignal)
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
      shared?.close()
    })()
    return shutdown
  }

  try {
    await Promise.all(Array.from({ length: count }, () => spawn().ready))
  } catch (err) {
    await stopAll({ drainMs: 0 })
    throw err
  }
  if (signals !== undefined) {
    process.once("SIGTERM", onSignal)
    process.once("SIGINT", onSignal)
  }

  const sendReloadToSlot = (
    slot: Slot,
    targetTls: NonNullable<ServeOptions["tls"]>,
    version: number,
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      const id = nextAck++
      const encoded = encodeTls(targetTls)
      const finish = (wid: number, error: string | undefined): void => {
        clearTimeout(timer)
        acks.delete(id)
        if (error === undefined) {
          slot.tlsVersion = version
          resolve(undefined)
        } else {
          resolve(`worker ${wid}: ${error}`)
        }
      }
      const timer = setTimeout(() => finish(slot.worker.id, "timeout"), ACK_TIMEOUT_MS)
      acks.set(id, finish)
      slot.worker.send(
        {
          nifra: "reloadTls",
          id,
          ...(encoded !== undefined && { tls: encoded }),
        } satisfies ToWorker,
        (err) => {
          if (err !== null) finish(slot.worker.id, "unreachable")
        },
      )
    })

  const runRestart = async (opts: ClusterRestartOptions = {}): Promise<void> => {
    const { startTimeoutMs = DEFAULT_START_TIMEOUT_MS, ...stopOptions } = opts
    const retiring = [...slots.values()].filter((s) => s.listening)
    const retireBudget =
      (stopOptions.drainMs ?? DEFAULT_DRAIN_MS) + (stopOptions.delayMs ?? 0) + KILL_GRACE_MS
    for (const old of retiring) {
      if (stopping || old.worker.isDead() || old.replacing) continue
      old.replacing = true
      const fresh = spawn(true, true)
      const timer = setTimeout(() => fresh.worker.process.kill("SIGKILL"), startTimeoutMs)
      try {
        await fresh.ready
        if (currentTls !== undefined && fresh.tlsVersion < currentTlsVersion) {
          const reloadErr = await sendReloadToSlot(fresh, currentTls, currentTlsVersion)
          if (reloadErr !== undefined) {
            fresh.retiring = true
            if (!fresh.worker.isDead()) fresh.worker.process.kill("SIGKILL")
            throw new Error(
              `@nifrajs/node-engine2: reloadTls is not applied by the replacement worker: ${reloadErr}`,
            )
          }
        }
      } catch (err) {
        old.replacing = false
        if (old.worker.isDead() && respawn && !stopping) spawn(true)
        throw err
      } finally {
        clearTimeout(timer)
      }
      fresh.restartCandidate = false
      old.retiring = true
      const done = exited(old.worker)
      const killer = setTimeout(() => {
        if (!old.worker.isDead()) old.worker.process.kill("SIGKILL")
      }, retireBudget)
      old.worker.send({ nifra: "stop", options: stopOptions } satisfies ToWorker, (err) => {
        if (err !== null && !old.worker.isDead()) old.worker.process.kill("SIGTERM")
      })
      try {
        await done
      } finally {
        clearTimeout(killer)
      }
    }
  }

  const restart = (opts: ClusterRestartOptions = {}): Promise<void> => {
    const next = restartChain.then(() => runRestart(opts))
    restartChain = next.catch(() => {})
    return next
  }

  let reloadChain: Promise<void> = Promise.resolve()
  const runReloadTls = async (tls?: NonNullable<ServeOptions["tls"]>): Promise<void> => {
    const targetTls = tls === undefined ? currentTls : withTicketKeys(tls)
    if (targetTls === undefined) {
      throw new Error("@nifrajs/node-engine2: cluster is not running with TLS")
    }
    const targets = [...slots.values()].filter((s) => s.listening)
    if (targets.length === 0) {
      throw new Error(
        "@nifrajs/node-engine2: reloadTls is not applied: no listening workers to validate TLS",
      )
    }
    const nextVersion = tls !== undefined ? currentTlsVersion + 1 : currentTlsVersion
    const results = await Promise.all(
      targets.map((slot) => sendReloadToSlot(slot, targetTls, nextVersion)),
    )
    const failures = results.filter((e): e is string => e !== undefined)
    if (failures.length > 0) {
      throw new Error(`@nifrajs/node-engine2: reloadTls is not applied by ${failures.join("; ")}`)
    }
    if (tls !== undefined) {
      currentTls = withTicketKeys(tls)
      currentTlsVersion = nextVersion
    }
  }

  const reloadTls = (tls?: NonNullable<ServeOptions["tls"]>): Promise<void> => {
    const next = reloadChain.then(() => runReloadTls(tls))
    reloadChain = next.catch(() => {})
    return next
  }

  return {
    role: "primary",
    port: activePort,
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
