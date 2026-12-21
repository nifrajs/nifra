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
  Http2Options,
  ServeOptions,
  TlsOptions,
  TlsSniEntry,
  WsDeflateOptions,
} from "./abi.ts"
import { isEngine2Available, loadEngine2Addon } from "./addon.ts"
import { ConnectRegistry } from "./connect.ts"
import { createBatchDispatcher } from "./dispatch.ts"
import { serveWithNodeFallback } from "./fallback.ts"
import { bodyCeiling, payloadCeiling, registerFastRoutes } from "./options-helpers.ts"
import { RequestBodyStreamRegistry } from "./req-body-stream.ts"
import { ResponseQueue } from "./response-queue.ts"
import type { Engine2Source } from "./source.ts"
import { normalizeSniEntry, normalizeTlsOptions } from "./tls.ts"
import { WsRegistry } from "./ws.ts"

const DEFAULT_DRAIN_MS = 10_000
const DEFAULT_MAX_BODY_SIZE = 1_048_576
const MAX_NATIVE_LENGTH = 0xffff_ffff
const DRAIN_POLL_MS = 10

function normalizeCompression(
  opt: boolean | CompressionOptions | undefined,
): CompressionOptions | undefined {
  if (opt === undefined) return undefined
  if (typeof opt === "boolean") return { enabled: opt }
  return opt
}

function normalizeWsDeflate(
  opt: boolean | WsDeflateOptions | undefined,
): WsDeflateOptions | undefined {
  if (opt === undefined) return undefined
  if (typeof opt === "boolean") return { enabled: opt }
  return opt
}

export function serve(app: FetchHandler, options: ServeOptions = {}): Promise<EngineServer> {
  const unixPath = options.path
  const listenerFd = options.engine?.listenerFd
  if (unixPath !== undefined) {
    if (typeof unixPath !== "string" || unixPath.length === 0) {
      throw new TypeError("@nifrajs/node-engine2: `path` must be a non-empty socket path")
    }
    if (options.port !== undefined) {
      throw new TypeError("@nifrajs/node-engine2: `path` and `port` cannot both be specified")
    }
    if (listenerFd !== undefined) {
      throw new TypeError(
        "@nifrajs/node-engine2: `path` and `engine.listenerFd` cannot both be specified",
      )
    }
  }
  if (
    listenerFd !== undefined &&
    (typeof listenerFd !== "number" || !Number.isInteger(listenerFd) || listenerFd < 0)
  ) {
    throw new TypeError("@nifrajs/node-engine2: `engine.listenerFd` must be a non-negative integer")
  }
  const port = options.port ?? 0
  if (
    unixPath === undefined &&
    (typeof port !== "number" || !Number.isInteger(port) || port < 0 || port > 65535)
  ) {
    throw new TypeError("@nifrajs/node-engine2: `port` must be an integer between 0 and 65535")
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
  const wsDeclared =
    options.wsMaxMessageSize ?? options.engine?.wsMaxMessageSize ?? payloadCeiling(app)
  const wsMaxMessageSize =
    wsDeclared === undefined ? undefined : Math.min(wsDeclared, MAX_NATIVE_LENGTH)
  const maxBodySize =
    options.maxBodySize ??
    (bodyCeiling(app) !== undefined
      ? Math.min(Math.max(DEFAULT_MAX_BODY_SIZE, bodyCeiling(app) ?? 0), MAX_NATIVE_LENGTH)
      : undefined)
  assertU32("backlog", options.engine?.backlog)
  assertU32("maxConnections", options.engine?.maxConnections)
  assertU32("maxUriSize", options.engine?.maxUriSize)
  assertU32("maxHeaderBytes", maxHeaderBytes)
  assertU32("maxHeaders", options.engine?.maxHeaders)
  assertU32("maxBodySize", maxBodySize)
  assertU32("oversizeWindow", options.oversizeWindow)
  assertU32("idleTimeoutMs", options.engine?.idleTimeoutMs)
  assertU32("requestTimeoutMs", options.engine?.requestTimeoutMs)
  assertU32("headersTimeoutMs", options.engine?.headersTimeoutMs)
  assertU32("responseTimeoutMs", options.engine?.responseTimeoutMs)
  assertU32("responseBackpressureLimit", options.engine?.responseBackpressureLimit)
  assertU32("maxPendingBytes", options.engine?.maxPendingBytes)
  assertU32("writeHighWaterMark", options.engine?.writeHighWaterMark)
  assertU32("wsMaxMessageSize", wsMaxMessageSize)
  assertU32("wsMaxBackpressure", options.engine?.wsMaxBackpressure)
  assertU32("wsMaxLifetimeMs", options.engine?.wsMaxLifetimeMs)
  const http2Enabled = typeof options.http2 === "object" ? true : options.http2
  const http2Options: Http2Options | undefined =
    typeof options.http2 === "object" ? options.http2 : undefined
  if (http2Options !== undefined) {
    assertU32("http2.maxConcurrentStreams", http2Options.maxConcurrentStreams)
    assertU32("http2.initialWindowSize", http2Options.initialWindowSize)
    assertU32("http2.connectionWindowSize", http2Options.connectionWindowSize)
    assertU32("http2.maxFrameSize", http2Options.maxFrameSize)
    assertU32("http2.maxHeaderListSize", http2Options.maxHeaderListSize)
    assertU32("http2.headerTableSize", http2Options.headerTableSize)
    assertU32("http2.maxSendBuffer", http2Options.maxSendBuffer)
    assertU32("http2.pingIntervalMs", http2Options.pingIntervalMs)
    assertU32("http2.pingTimeoutMs", http2Options.pingTimeoutMs)
    assertU32("http2.keepAliveIntervalMs", http2Options.keepAliveIntervalMs)
    assertU32("http2.keepAliveTimeoutMs", http2Options.keepAliveTimeoutMs)
    if (
      http2Options.pingIntervalMs !== undefined &&
      http2Options.keepAliveIntervalMs !== undefined &&
      http2Options.pingIntervalMs !== http2Options.keepAliveIntervalMs
    ) {
      throw new TypeError(
        "@nifrajs/node-engine2: `http2.pingIntervalMs` and `http2.keepAliveIntervalMs` cannot differ",
      )
    }
    if (
      http2Options.pingTimeoutMs !== undefined &&
      http2Options.keepAliveTimeoutMs !== undefined &&
      http2Options.pingTimeoutMs !== http2Options.keepAliveTimeoutMs
    ) {
      throw new TypeError(
        "@nifrajs/node-engine2: `http2.pingTimeoutMs` and `http2.keepAliveTimeoutMs` cannot differ",
      )
    }
  }
  const compression = normalizeCompression(options.compression)
  const wsDeflate = normalizeWsDeflate(options.wsDeflate ?? options.engine?.wsDeflate)
  if (wsDeflate !== undefined) {
    assertU32("wsDeflate.threshold", wsDeflate.threshold)
    assertU32("wsDeflate.maxDecompressedSize", wsDeflate.maxDecompressedSize)
    if (
      wsDeflate.serverMaxWindowBits !== undefined &&
      (!Number.isInteger(wsDeflate.serverMaxWindowBits) ||
        wsDeflate.serverMaxWindowBits < 8 ||
        wsDeflate.serverMaxWindowBits > 15)
    ) {
      throw new RangeError(
        "@nifrajs/node-engine2: `wsDeflate.serverMaxWindowBits` must be an integer between 8 and 15",
      )
    }
    if (
      wsDeflate.clientMaxWindowBits !== undefined &&
      (!Number.isInteger(wsDeflate.clientMaxWindowBits) ||
        wsDeflate.clientMaxWindowBits < 8 ||
        wsDeflate.clientMaxWindowBits > 15)
    ) {
      throw new RangeError(
        "@nifrajs/node-engine2: `wsDeflate.clientMaxWindowBits` must be an integer between 8 and 15",
      )
    }
    if (
      wsDeflate.level !== undefined &&
      (!Number.isInteger(wsDeflate.level) || wsDeflate.level < 0 || wsDeflate.level > 9)
    ) {
      throw new RangeError(
        "@nifrajs/node-engine2: `wsDeflate.level` must be an integer between 0 and 9",
      )
    }
  }
  const resolvedPingInterval = http2Options?.pingIntervalMs ?? http2Options?.keepAliveIntervalMs
  const resolvedPingTimeout = http2Options?.pingTimeoutMs ?? http2Options?.keepAliveTimeoutMs
  const nativeHttp2Options =
    http2Options === undefined
      ? undefined
      : {
          ...http2Options,
          ...(resolvedPingInterval !== undefined && {
            pingIntervalMs: resolvedPingInterval,
          }),
          ...(resolvedPingTimeout !== undefined && {
            pingTimeoutMs: resolvedPingTimeout,
          }),
        }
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
    ...(maxBodySize !== undefined && { maxBodySize }),
    ...(options.oversizeWindow !== undefined && { oversizeWindow: options.oversizeWindow }),
    ...(http2Enabled !== undefined && { http2: http2Enabled }),
    ...(nativeHttp2Options !== undefined && { http2Options: nativeHttp2Options }),
    ...(options.engine?.reusePort !== undefined && { reusePort: options.engine.reusePort }),
    ...(options.engine?.idleTimeoutMs !== undefined && {
      idleTimeoutMs: options.engine.idleTimeoutMs,
    }),
    ...(options.engine?.requestTimeoutMs !== undefined && {
      requestTimeoutMs: options.engine.requestTimeoutMs,
    }),
    ...(options.engine?.headersTimeoutMs !== undefined && {
      headersTimeoutMs: options.engine.headersTimeoutMs,
    }),
    ...(options.engine?.responseTimeoutMs !== undefined && {
      responseTimeoutMs: options.engine.responseTimeoutMs,
    }),
    ...(options.engine?.responseBackpressureLimit !== undefined && {
      responseBackpressureLimit: options.engine.responseBackpressureLimit,
    }),
    ...(options.engine?.maxPendingBytes !== undefined && {
      maxPendingBytes: options.engine.maxPendingBytes,
    }),
    ...(options.engine?.writeHighWaterMark !== undefined && {
      writeHighWaterMark: options.engine.writeHighWaterMark,
    }),
    ...(wsMaxMessageSize !== undefined && { wsMaxMessageSize }),
    ...(options.engine?.wsMaxBackpressure !== undefined && {
      wsMaxBackpressure: options.engine.wsMaxBackpressure,
    }),
    ...(options.engine?.wsCloseOnBackpressureLimit !== undefined && {
      wsCloseOnBackpressureLimit: options.engine.wsCloseOnBackpressureLimit,
    }),
    ...(options.engine?.wsMaxLifetimeMs !== undefined && {
      wsMaxLifetimeMs: options.engine.wsMaxLifetimeMs,
    }),
    ...(wsDeflate !== undefined && { wsDeflate }),
    ...(options.engine?.streamRequestBodies !== undefined && {
      streamRequestBodies: options.engine.streamRequestBodies,
    }),
    ...(unixPath !== undefined && { unixPath }),
    ...(listenerFd !== undefined && { listenerFd }),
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
    const label = unixPath ?? `port ${port}`
    return Promise.reject(
      new Error(`@nifrajs/node-engine2: ${label} is not available to listen on`, { cause }),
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

  const reqBodyRegistry =
    options.engine?.streamRequestBodies === true
      ? new RequestBodyStreamRegistry(nativeServer)
      : undefined

  nativeServer.setStreamCallbacks(
    (reqId: number) => {
      const source = inflight.get(reqId)
      if (source !== undefined) invokeHook(source, source.onWritable)
    },
    (reqId: number) => {
      reqBodyRegistry?.abort(reqId)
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

  if (!checkHost && !policy.normalizeTarget) {
    registerFastRoutes(app, nativeServer, staticResolver !== undefined)
  }

  const serverHandleRef: { current: EngineServer | undefined } = { current: undefined }
  onBatchImpl = createBatchDispatcher({
    app,
    server: nativeServer,
    bufs,
    queue,
    inflight,
    protocol,
    isTls: activeTls !== undefined,
    policy,
    policedHost,
    checkHost,
    maxBodySize: maxBodySize ?? DEFAULT_MAX_BODY_SIZE,
    eagerRequestSignal: options.engine?.eagerRequestSignal === true,
    staticResolver,
    wsRegistry,
    connectRegistry,
    reqBodyRegistry,
    serverHandleRef,
    report,
  })

  const signals = options.gracefulSignals === true ? {} : options.gracefulSignals || undefined
  const onSignal = (): void => {
    void stop(signals)
  }
  if (signals !== undefined) {
    process.once("SIGTERM", onSignal)
    process.once("SIGINT", onSignal)
  }

  let closed = false
  let shutdown: Promise<void> | undefined
  const stopOnce = async ({ drainMs = DEFAULT_DRAIN_MS, delayMs = 0 }: NodeStopOptions) => {
    if (closed) return
    closed = true
    if (signals !== undefined) {
      process.removeListener("SIGTERM", onSignal)
      process.removeListener("SIGINT", onSignal)
    }
    try {
      await lifecycle("stopping")
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      nativeServer.stopListening()
      wsRegistry?.closeAll()
      connectRegistry?.closeAll()
      const deadline = Date.now() + drainMs
      while ((inflight.size > 0 || nativeServer.hasUnsentOutput()) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, DRAIN_POLL_MS))
      }
    } finally {
      reqBodyRegistry?.closeAll()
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

  const normalizeSniKey = (name: string): string => {
    const trimmed = name.trim().toLowerCase()
    let end = trimmed.length
    while (end > 0 && trimmed.charCodeAt(end - 1) === 46) end--
    return end === trimmed.length ? trimmed : trimmed.slice(0, end)
  }

  const serverHandle: EngineServer = {
    port: nativeServer.port,
    ...(unixPath !== undefined && { path: unixPath }),
    stop,
    reloadTls(next?: TlsOptions) {
      if (closed) throw new Error("@nifrajs/node-engine2: the server is not running")
      const target = next ?? activeTls
      if (target === undefined) {
        throw new Error("@nifrajs/node-engine2: server is not running with TLS")
      }
      nativeServer.reloadTls(normalizeTlsOptions(target))
      activeTls = target
    },
    addServerName(entry: TlsSniEntry) {
      if (closed) throw new Error("@nifrajs/node-engine2: the server is not running")
      nativeServer.addServerName(normalizeSniEntry(entry))
      if (activeTls !== undefined) {
        const key = normalizeSniKey(entry.serverName)
        const existing = (activeTls.serverNames ?? []).filter(
          (e) => normalizeSniKey(e.serverName) !== key,
        )
        activeTls = { ...activeTls, serverNames: [...existing, entry] }
      }
    },
    removeServerName(serverName: string) {
      if (closed) throw new Error("@nifrajs/node-engine2: the server is not running")
      const removed = nativeServer.removeServerName(serverName)
      if (removed && activeTls?.serverNames !== undefined) {
        const key = normalizeSniKey(serverName)
        activeTls = {
          ...activeTls,
          serverNames: activeTls.serverNames.filter((e) => normalizeSniKey(e.serverName) !== key),
        }
      }
      return removed
    },
    [Symbol.asyncDispose]: () => stop(),
  }
  serverHandleRef.current = serverHandle
  return Promise.resolve(serverHandle)
}
