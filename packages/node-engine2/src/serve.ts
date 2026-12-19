/**
 * `serve(app, options)` entrypoint for `@nifrajs/node-engine2`.
 */
import {
  activateAsyncContextFrame,
  createStaticResolver,
  enableNodeDirect,
  errorReporterOf,
  hostPolicyOf,
  installFastResponse,
  lifecycleOf,
  type NodeStopOptions,
} from "@nifrajs/node/transport"
import type {
  CompressionOptions,
  Engine2NativeOptions,
  EngineServer,
  FetchHandler,
  ServeOptions,
  TlsOptions,
  TlsSniEntry,
} from "./abi.ts"
import { isEngine2Available, loadEngine2Addon } from "./addon.ts"
import { ConnectRegistry } from "./connect.ts"
import { createBatchDispatcher } from "./dispatch.ts"
import { serveWithNodeFallback } from "./fallback.ts"
import { ResponseQueue } from "./response-queue.ts"
import type { Engine2Source } from "./source.ts"
import { normalizeSniEntry, normalizeTlsOptions } from "./tls.ts"
import { WsRegistry } from "./ws.ts"

const DEFAULT_DRAIN_MS = 10_000
const DRAIN_POLL_MS = 10

function normalizeCompression(
  opt: boolean | CompressionOptions | undefined,
): CompressionOptions | undefined {
  if (opt === undefined) return undefined
  if (typeof opt === "boolean") return { enabled: opt }
  return opt
}

export function serve(app: FetchHandler, options: ServeOptions = {}): Promise<EngineServer> {
  const port = options.port ?? 0
  if (typeof port !== "number" || !Number.isInteger(port) || port < 0) {
    throw new TypeError("@nifrajs/node-engine2: `port` must be a non-negative integer")
  }
  const hasHostPolicy = options.allowedHosts !== undefined || options.canonicalHost !== undefined
  if (options.validateHost === false && hasHostPolicy) {
    throw new TypeError(
      "@nifrajs/node-engine2: `validateHost: false` is not supported with `allowedHosts` or `canonicalHost`",
    )
  }
  const protocol = options.protocol ?? (options.tls !== undefined ? "https" : "http")
  if (protocol !== "http" && protocol !== "https") {
    throw new TypeError('@nifrajs/node-engine2: protocol must be "http" or "https"')
  }
  if (options.fallback === true && !isEngine2Available()) {
    return serveWithNodeFallback(app, options)
  }
  if (options.fastResponse === true) installFastResponse()

  const addon = loadEngine2Addon()
  activateAsyncContextFrame()
  enableNodeDirect(app)

  const policy = hostPolicyOf(options)
  const policedHost = hasHostPolicy
  const checkHost = options.validateHost === true || policedHost
  const staticResolver =
    options.static !== undefined ? createStaticResolver(options.static) : undefined
  const reporter = errorReporterOf(app)
  const report =
    reporter &&
    ((error: unknown): void => {
      try {
        reporter(error)
      } catch {
        // ignore reporter failure
      }
    })
  const lifecycle = lifecycleOf(app)

  const assertU32 = (name: string, value: number | undefined): void => {
    if (value === undefined) return
    if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
      throw new RangeError(
        `@nifrajs/node-engine2: \`${name}\` must be an integer between 0 and 4294967295`,
      )
    }
  }
  const maxHeaderBytes = options.engine?.maxHeaderBytes ?? options.engine?.maxHeadSize
  assertU32("backlog", options.engine?.backlog)
  assertU32("maxConnections", options.engine?.maxConnections)
  assertU32("maxUriSize", options.engine?.maxUriSize)
  assertU32("maxHeaderBytes", maxHeaderBytes)
  assertU32("maxHeaders", options.engine?.maxHeaders)
  assertU32("maxBodySize", options.maxBodySize)
  assertU32("oversizeWindow", options.oversizeWindow)
  assertU32("idleTimeoutMs", options.engine?.idleTimeoutMs)
  assertU32("requestTimeoutMs", options.engine?.requestTimeoutMs)
  assertU32("wsMaxMessageSize", options.engine?.wsMaxMessageSize)
  const compression = normalizeCompression(options.compression)
  let activeTls: TlsOptions | undefined = options.tls
  const nativeTls = activeTls !== undefined ? normalizeTlsOptions(activeTls) : undefined
  const nativeOpts: Engine2NativeOptions = {
    ...(options.engine?.backlog !== undefined && { backlog: options.engine.backlog }),
    ...(options.engine?.maxConnections !== undefined && {
      maxConnections: options.engine.maxConnections,
    }),
    ...(options.engine?.maxUriSize !== undefined && { maxUriSize: options.engine.maxUriSize }),
    ...(maxHeaderBytes !== undefined && { maxHeaderBytes }),
    ...(options.engine?.maxHeaders !== undefined && { maxHeaders: options.engine.maxHeaders }),
    ...(options.maxBodySize !== undefined && { maxBodySize: options.maxBodySize }),
    ...(options.oversizeWindow !== undefined && { oversizeWindow: options.oversizeWindow }),
    ...(options.http2 !== undefined && { http2: options.http2 }),
    ...(options.engine?.reusePort !== undefined && { reusePort: options.engine.reusePort }),
    ...(options.engine?.idleTimeoutMs !== undefined && {
      idleTimeoutMs: options.engine.idleTimeoutMs,
    }),
    ...(options.engine?.requestTimeoutMs !== undefined && {
      requestTimeoutMs: options.engine.requestTimeoutMs,
    }),
    ...(options.engine?.wsMaxMessageSize !== undefined && {
      wsMaxMessageSize: options.engine.wsMaxMessageSize,
    }),
    ...(compression !== undefined && { compression }),
    ...(nativeTls !== undefined && { tls: nativeTls }),
  }

  let onBatchImpl: ((count: number) => void) | undefined
  const onBatch = (count: number): void => {
    onBatchImpl?.(count)
  }

  const host = options.hostname ?? "0.0.0.0"
  let nativeServer: ReturnType<typeof addon.createEngine2Server>
  try {
    nativeServer = addon.createEngine2Server(host, port, onBatch, nativeOpts)
  } catch (cause) {
    return Promise.reject(
      new Error(`@nifrajs/node-engine2: port ${port} is not available to listen on`, { cause }),
    )
  }

  const bufs = nativeServer.sharedBuffers()
  const inflight = new Map<number, Engine2Source>()
  const queue = new ResponseQueue(nativeServer, bufs, report)

  const invokeHook = (source: Engine2Source, fn: (() => void) | undefined): void => {
    if (fn === undefined) return
    if (source.asyncScope !== undefined) {
      source.asyncScope.runInAsyncScope(fn)
    } else {
      fn()
    }
  }

  nativeServer.setStreamCallbacks(
    (reqId: number) => {
      const source = inflight.get(reqId)
      if (source !== undefined) invokeHook(source, source.onWritable)
    },
    (reqId: number) => {
      const source = inflight.get(reqId)
      if (source !== undefined) {
        if (source.asyncScope !== undefined) {
          source.asyncScope.runInAsyncScope(() => source.abort())
        } else {
          source.abort()
        }
        inflight.delete(reqId)
        source.release()
      }
    },
  )

  const wsRegistry =
    app.resolveWebSocketUpgrade !== undefined
      ? new WsRegistry(nativeServer, app, report)
      : undefined
  const connectRegistry =
    options.onConnect !== undefined
      ? new ConnectRegistry(nativeServer, options.onConnect)
      : undefined

  onBatchImpl = createBatchDispatcher({
    app,
    server: nativeServer,
    bufs,
    queue,
    inflight,
    protocol,
    policy,
    policedHost,
    checkHost,
    staticResolver,
    wsRegistry,
    connectRegistry,
    report,
  })

  let closed = false
  let shutdown: Promise<void> | undefined
  const stopOnce = async ({ drainMs = DEFAULT_DRAIN_MS, delayMs = 0 }: NodeStopOptions) => {
    if (closed) return
    closed = true
    try {
      await lifecycle("stopping")
      nativeServer.stopListening()
      wsRegistry?.closeAll()
      connectRegistry?.closeAll()
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      const deadline = Date.now() + drainMs
      while ((inflight.size > 0 || nativeServer.hasUnsentOutput()) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, DRAIN_POLL_MS))
      }
    } finally {
      nativeServer.close()
      for (const source of inflight.values()) {
        source.abort()
        source.release()
      }
      inflight.clear()
    }
    await lifecycle("stopped")
  }

  const stop = (stopOptions: NodeStopOptions = {}): Promise<void> => {
    shutdown ??= stopOnce(stopOptions)
    return shutdown
  }

  return Promise.resolve({
    port: nativeServer.port,
    stop,
    reloadTls(next?: TlsOptions) {
      if (closed) throw new Error("@nifrajs/node-engine2: server is closed")
      const target = next ?? activeTls
      if (target === undefined) {
        throw new Error("@nifrajs/node-engine2: server is not running with TLS")
      }
      nativeServer.reloadTls(normalizeTlsOptions(target))
      activeTls = target
    },
    addServerName(entry: TlsSniEntry) {
      if (closed) throw new Error("@nifrajs/node-engine2: server is closed")
      nativeServer.addServerName(normalizeSniEntry(entry))
    },
    removeServerName(serverName: string) {
      if (closed) throw new Error("@nifrajs/node-engine2: server is closed")
      return nativeServer.removeServerName(serverName)
    },
    [Symbol.asyncDispose]: () => stop(),
  })
}
