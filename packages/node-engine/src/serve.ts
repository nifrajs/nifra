/**
 * Serve a nifra app on Nifra's Rust engine (`nifra-napi`):
 * zero-copy `inMeta`/`inData` and `outMeta`/`outData` shared buffers, lazy header/body accessors, and
 * back-pressure-aware streaming over HTTP/1.1, HTTP/2, TLS and WebSocket.
 *
 *   import { serve } from "@nifrajs/node-engine"
 *   const running = await serve(app, { port: 3000 })
 *
 * Because the engine buffers a body before the app runs, `maxBodySize` bounds the memory one request
 * can hold (plus `oversizeWindow`, for answering a body only a little over it); set it to the largest
 * body any route accepts.
 */
import { AsyncResource } from "node:async_hooks"
import {
  activateAsyncContextFrame,
  createStaticResolver,
  enableNodeDirect,
  errorReporterOf,
  hostPolicyOf,
  installFastResponse,
  lifecycleOf,
  type NodeServeOutcome,
  type NodeStopOptions,
  needsRequestScope,
  type StaticRequestResolver,
} from "@nifrajs/node/transport"
import {
  CHUNK_FRAMING_HEADROOM,
  DEFAULT_DRAIN_MS,
  DEFAULT_MAX_BODY_SIZE,
  DEFAULT_OVERSIZE_WINDOW,
  DRAIN_POLL_MS,
  INTERNAL_ERROR_BUF,
  MAX_BUFFERED_RESPONSE_BYTES,
  MAX_NATIVE_LENGTH,
  PAYLOAD_TOO_LARGE_BUF,
  type RustAddon,
  type RustUvServer,
  STREAM_CHUNK_BYTES,
} from "./abi.ts"
import {
  bindSharedListenerSocket,
  dupSharedListenerFd,
  isNativeAvailable,
  loadRustAddon,
  probe,
} from "./addon.ts"
import { createConnectDispatcher } from "./connect.ts"
import { createRequestDispatcher } from "./dispatch.ts"
import { serveWithNodeFallback } from "./fallback.ts"
import { declarativeRoutes, isServerView } from "./generated/declarative-routes.ts"
import { fixedHeaders } from "./headers.ts"
import {
  bodyCeiling,
  type EngineServer,
  type FetchHandler,
  isCap,
  mayServeSockets,
  payloadCeiling,
  type ServeOptions,
  type TlsOptions,
  type TlsSniEntry,
} from "./options.ts"
import {
  nativeMs,
  optionalNonNegCap,
  optionalNonNegMs,
  optionalPositiveCap,
  toRustCompression,
  toRustHttp2,
  toRustWsDeflate,
} from "./options-helpers.ts"
import {
  getPeerCertificate,
  setResponseTrailers,
  writeEarlyHints,
  writeInformational,
} from "./requests.ts"
import { createResponseQueue } from "./response-queue.ts"
import type { RustBatchSource } from "./source.ts"
import { createStreamWriter } from "./stream-writer.ts"
import { toRustTls, toRustTlsSni } from "./tls.ts"
import { createWsManager } from "./ws.ts"

export {
  bindSharedListenerSocket,
  dupSharedListenerFd,
  getPeerCertificate,
  isNativeAvailable,
  probe,
  setResponseTrailers,
  writeEarlyHints,
  writeInformational,
}

const INSTALL_NATIVE_PUBLISH = Symbol.for("@nifrajs/core/install-native-publish")

export function serve(app: FetchHandler, options: ServeOptions): Promise<EngineServer> {
  if (options.fastResponse !== undefined && typeof options.fastResponse !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `fastResponse` must be a boolean")
  }
  if (options.fallback !== undefined && typeof options.fallback !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `fallback` must be a boolean")
  }
  if (options.path !== undefined) {
    if (typeof options.path !== "string" || options.path.length === 0) {
      throw new TypeError("@nifrajs/node-engine: `path` must be a non-empty socket path")
    }
    if (options.port !== undefined) {
      throw new TypeError(
        "@nifrajs/node-engine: `path` and `port` cannot both be specified; pass one",
      )
    }
  } else if (
    (options.port !== undefined || options.engine?.listenerFd === undefined) &&
    (typeof options.port !== "number" || !Number.isInteger(options.port) || options.port < 0)
  ) {
    throw new TypeError("@nifrajs/node-engine: `port` must be a non-negative integer")
  }
  if (
    options.maxBodySize !== undefined &&
    !(isCap(options.maxBodySize) && options.maxBodySize <= MAX_NATIVE_LENGTH)
  ) {
    throw new TypeError("@nifrajs/node-engine: `maxBodySize` must be a positive integer below 2^32")
  }
  if (
    options.oversizeWindow !== undefined &&
    !(
      Number.isSafeInteger(options.oversizeWindow) &&
      options.oversizeWindow >= 0 &&
      options.oversizeWindow <= MAX_NATIVE_LENGTH
    )
  ) {
    throw new TypeError(
      "@nifrajs/node-engine: `oversizeWindow` must be a non-negative integer below 2^32",
    )
  }
  if (options.validateHost !== undefined && typeof options.validateHost !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `validateHost` must be a boolean")
  }
  if (options.onConnect !== undefined && typeof options.onConnect !== "function") {
    throw new TypeError("@nifrajs/node-engine: `onConnect` must be a function")
  }
  const hasHostPolicy = options.allowedHosts !== undefined || options.canonicalHost !== undefined
  if (options.validateHost === false && hasHostPolicy) {
    throw new TypeError(
      "@nifrajs/node-engine: `validateHost: false` is not supported with `allowedHosts` or `canonicalHost`",
    )
  }
  const staticResolver: StaticRequestResolver | undefined =
    options.static === undefined ? undefined : createStaticResolver(options.static)
  if (options.fastResponse === true) installFastResponse()
  const policy = hostPolicyOf(options)
  const protocol = options.protocol ?? (options.tls === undefined ? "http" : "https")
  if (protocol !== "http" && protocol !== "https") {
    throw new TypeError(`@nifrajs/node-engine: protocol must be "http" or "https"`)
  }

  let addon: RustAddon
  try {
    addon = loadRustAddon()
  } catch (err) {
    if (options.fallback === true) {
      if (options.onConnect !== undefined) {
        throw new Error("@nifrajs/node-engine: onConnect requires the native engine")
      }
      return serveWithNodeFallback(app, options)
    }
    throw err
  }
  activateAsyncContextFrame()
  // Capture the caller's AsyncLocalStorage store at `serve()` time so callbacks invoked directly
  // from native code inherit it without leaking `enterWith()` mutations across requests.
  const serveScope = new AsyncResource("nifra.node-engine.serve")
  // When false, re-entering `serveScope` already drops what the previous request stored.
  const requestScope = needsRequestScope()
  enableNodeDirect(app)
  const reporter = errorReporterOf(app)
  // Reporting happens inside recovery paths, which a throwing logger must not cut short.
  const report =
    reporter &&
    ((error: unknown): void => {
      try {
        reporter(error)
      } catch {
        // nowhere left to report it
      }
    })
  const lifecycle = lifecycleOf(app)
  const resolveNodeSource = app.resolveNodeSource
  const resolveWs = app.resolveWebSocketUpgrade
  const checkUpgrade = resolveWs === undefined || mayServeSockets(app)
  const policedHost = options.allowedHosts !== undefined || options.canonicalHost !== undefined
  const checkHost = options.validateHost === true || policedHost
  const host = options.hostname ?? "0.0.0.0"
  const bindPort = options.port ?? 0
  const unixPath = options.path

  // The native caps are u32: a larger one, the app's own included, is held to the largest it takes.
  const wsDeclared =
    options.wsMaxMessageSize ??
    optionalPositiveCap("wsMaxMessageSize", options.engine?.wsMaxMessageSize) ??
    payloadCeiling(app)
  const wsCap = wsDeclared === undefined ? undefined : Math.min(wsDeclared, MAX_NATIVE_LENGTH)
  const maxBodySize = Math.min(
    options.maxBodySize ?? Math.max(DEFAULT_MAX_BODY_SIZE, bodyCeiling(app) ?? 0),
    MAX_NATIVE_LENGTH,
  )
  const oversizeWindow = options.oversizeWindow ?? DEFAULT_OVERSIZE_WINDOW
  const writeHighWaterMark = optionalPositiveCap(
    "writeHighWaterMark",
    options.engine?.writeHighWaterMark,
  )
  const responseBackpressureLimit = optionalPositiveCap(
    "responseBackpressureLimit",
    options.engine?.responseBackpressureLimit,
  )
  const nativeWriteBudget =
    responseBackpressureLimit === undefined
      ? MAX_NATIVE_LENGTH
      : Math.max(
          1,
          responseBackpressureLimit -
            Math.min(CHUNK_FRAMING_HEADROOM, Math.floor(responseBackpressureLimit / 2)),
        )
  const bufferedResponseLimit = Math.min(
    writeHighWaterMark ?? MAX_BUFFERED_RESPONSE_BYTES,
    nativeWriteBudget,
  )
  const streamChunkBytes = Math.min(STREAM_CHUNK_BYTES, bufferedResponseLimit)

  const inflight = new Map<number, RustBatchSource>()
  let closed = false
  let nativePubsub = false
  let serverHandleRef: EngineServer = {
    port: 0,
    stop: async () => {},
    reloadTls: () => {},
    addServerName: () => {},
    removeServerName: () => false,
    [Symbol.asyncDispose]: async () => {},
  }
  let onBatchImpl: (count: number) => void = () => {}

  let currentTls = options.tls
  const http2Enabled = options.http2 !== undefined && options.http2 !== false
  const rustHttp2 =
    typeof options.http2 === "object" && options.http2 !== null
      ? toRustHttp2(options.http2)
      : undefined
  const idleTimeoutMs = optionalNonNegMs("idleTimeoutMs", options.engine?.idleTimeoutMs)
  const responseTimeoutMs = optionalNonNegMs("responseTimeoutMs", options.engine?.responseTimeoutMs)
  const requestTimeoutMs = optionalNonNegMs("requestTimeoutMs", options.engine?.requestTimeoutMs)
  const wsMaxLifetimeMs = optionalNonNegMs("wsMaxLifetimeMs", options.engine?.wsMaxLifetimeMs)
  const maxConnections = optionalNonNegCap("maxConnections", options.engine?.maxConnections)
  const headersTimeoutMs = nativeMs(options.engine?.headersTimeoutMs)
  const maxHeaderBytes =
    optionalPositiveCap("maxHeaderBytes", options.engine?.maxHeaderBytes) ??
    optionalPositiveCap("maxHeadSize", options.engine?.maxHeadSize)
  const maxHeaders = optionalPositiveCap("maxHeaders", options.engine?.maxHeaders)
  const maxUriSize = optionalPositiveCap("maxUriSize", options.engine?.maxUriSize)
  const maxPendingBytes = optionalPositiveCap("maxPendingBytes", options.engine?.maxPendingBytes)
  const backlog =
    options.engine?.backlog === undefined
      ? undefined
      : (() => {
          const b = options.engine.backlog
          if (!(isCap(b) && b <= 0x7fff_ffff)) {
            throw new TypeError(
              "@nifrajs/node-engine: `engine.backlog` must be a positive 32-bit integer",
            )
          }
          return b
        })()
  const wsMaxBackpressure = optionalNonNegCap(
    "wsMaxBackpressure",
    options.engine?.wsMaxBackpressure,
  )
  const wsCloseOnBackpressureLimit = options.engine?.wsCloseOnBackpressureLimit
  if (wsCloseOnBackpressureLimit !== undefined && typeof wsCloseOnBackpressureLimit !== "boolean") {
    throw new TypeError(
      "@nifrajs/node-engine: `engine.wsCloseOnBackpressureLimit` must be a boolean",
    )
  }
  const streamRequestBodies = options.engine?.streamRequestBodies
  if (streamRequestBodies !== undefined && typeof streamRequestBodies !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `engine.streamRequestBodies` must be a boolean")
  }
  const eagerRequestSignal = options.engine?.eagerRequestSignal
  if (eagerRequestSignal !== undefined && typeof eagerRequestSignal !== "boolean") {
    throw new TypeError("@nifrajs/node-engine: `engine.eagerRequestSignal` must be a boolean")
  }
  const listenerFd = options.engine?.listenerFd
  if (
    listenerFd !== undefined &&
    (typeof listenerFd !== "number" || !Number.isInteger(listenerFd) || listenerFd < 0)
  ) {
    throw new TypeError("@nifrajs/node-engine: `engine.listenerFd` must be a non-negative integer")
  }
  const wsDeflate = toRustWsDeflate(options.wsDeflate)
  const rustCompression = toRustCompression(options.compression)
  const rustTls = currentTls === undefined ? undefined : toRustTls(currentTls)

  let uvServer: RustUvServer
  try {
    uvServer = addon.createUvServer(host, bindPort, (count) => onBatchImpl(count), {
      maxBodySize,
      oversizeWindow,
      maxHeaders,
      maxUriSize,
      maxPendingBytes,
      idleTimeoutMs,
      responseTimeoutMs,
      responseBackpressureLimit,
      backlog,
      maxConnections,
      requestTimeoutMs,
      headersTimeoutMs,
      maxHeaderBytes,
      reusePort: options.engine?.reusePort,
      wsMaxMessageSize: wsCap,
      wsMaxLifetimeMs,
      wsMaxBackpressure,
      wsCloseOnBackpressureLimit,
      streamRequestBodies,
      compression: rustCompression,
      unixPath,
      listenerFd,
      wsDeflate,
      http2: http2Enabled ? true : undefined,
      ...rustHttp2,
      tls: rustTls,
    })
  } catch (cause) {
    const label = unixPath ?? `port ${bindPort}`
    return Promise.reject(
      new Error(`@nifrajs/node-engine: ${label} is not available to listen on`, {
        cause,
      }),
    )
  }

  const bufs = uvServer.getBatchBuffers()
  // A header slot needs the fifth field: an older addon would read its status as a template id.
  if (bufs.outSlotU32s < 5) {
    uvServer.close()
    throw new TypeError(
      "@nifrajs/node-engine: the native addon is older than this package, rebuild it",
    )
  }

  const finish = (source: RustBatchSource): void => {
    if (source.settled) return
    source.settled = true
    source.diag?.finish(source.responseStatus)
    inflight.delete(source.requestId)
    source.release()
  }

  const queue = createResponseQueue(uvServer, bufs, bufferedResponseLimit, report)

  const fail = (source: RustBatchSource, error: unknown): void => {
    const refused = source.isBodyRefusal(error)
    if (!refused) report?.(error)
    if (!source.aborted && !source.settled) {
      // The engine throws when it fails here; this is the last handler, so it only reports.
      try {
        if (source.headWritten) {
          // A clean end would tell the client (and any cache) the truncated body is whole.
          uvServer.abortStream(source.requestId)
        } else {
          source.responseStatus = refused ? 413 : 500
          uvServer.respondPrepared(
            source.requestId,
            refused ? queue.tpl413 : queue.tpl500,
            refused ? PAYLOAD_TOO_LARGE_BUF : INTERNAL_ERROR_BUF,
          )
          source.headWritten = true
        }
      } catch (engineError) {
        report?.(engineError)
      }
    }
    finish(source)
  }

  const writer = createStreamWriter({
    uvServer,
    bufferedResponseLimit,
    streamChunkBytes,
    jsonTemplate: queue.jsonTemplate,
    textTemplate: queue.textTemplate,
    finish,
    fail,
  })

  let settleOutcomeRef: (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
  ) => void = () => {}
  let dispatchHttpRef: (source: RustBatchSource, isHead?: boolean) => void = () => {}

  const connect = createConnectDispatcher({
    uvServer,
    serveScope,
    isClosed: () => closed,
    report,
    finish,
    fail,
    settleOutcome: (source, outcome, isHead) => settleOutcomeRef(source, outcome, isHead),
  })

  const ws = createWsManager({
    app,
    uvServer,
    resolveWs,
    onConnect: options.onConnect,
    serveScope,
    isClosed: () => closed,
    isNativePubsub: () => nativePubsub,
    finish,
    fail,
    writeComplexOutcome: writer.writeComplexOutcome,
    dispatchConnect: connect.dispatchConnect,
    dispatchHttp: (source, isHead) => dispatchHttpRef(source, isHead),
  })

  const dispatcher = createRequestDispatcher({
    app,
    uvServer,
    bufs,
    getServerHandle: () => serverHandleRef,
    inflight,
    serveScope,
    requestScope,
    report,
    policy,
    protocol,
    maxBodySize,
    eagerRequestSignal,
    checkUpgrade,
    policedHost,
    checkHost,
    resolveNodeSource,
    resolveWs,
    onConnect: options.onConnect,
    staticResolver,
    queue,
    writer,
    finish,
    fail,
    upgradeSocket: ws.upgradeSocket,
    dispatchConnect: connect.dispatchConnect,
  })

  settleOutcomeRef = dispatcher.settleOutcome
  dispatchHttpRef = dispatcher.dispatchHttp
  onBatchImpl = dispatcher.onBatch

  type NativePublishFn = (topic: string, data: string | ArrayBufferView | ArrayBuffer) => void
  type InstallNativePublishFn = (publish: NativePublishFn, remove?: boolean) => boolean
  let installedNativePublish: NativePublishFn | undefined
  const installNative = Reflect.get(app, INSTALL_NATIVE_PUBLISH)
  if (typeof installNative === "function") {
    const publishNative: NativePublishFn = (topic, data) => {
      if (closed) return
      if (typeof data === "string") {
        uvServer.wsPublishText(topic, data, null)
      } else if (data instanceof ArrayBuffer) {
        uvServer.wsPublish(topic, Buffer.from(data), true, null)
      } else {
        uvServer.wsPublish(
          topic,
          Buffer.from(data.buffer, data.byteOffset, data.byteLength),
          true,
          null,
        )
      }
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `INSTALL_NATIVE_PUBLISH` on `Server` returns `boolean` and accepts `(publish, remove?)`.
    const installer = installNative as InstallNativePublishFn
    nativePubsub = installer.call(app, publishNative, false)
    if (nativePubsub) installedNativePublish = publishNative
  }

  const abortRequest = (reqId: number): void => {
    const source = inflight.get(reqId)
    if (source === undefined) return
    source.abort()
    finish(source)
  }

  /** The engine calls these with no JavaScript above them, so a throw would end the process. */
  const guarded =
    <A extends unknown[]>(run: (...args: A) => void) =>
    (...args: A): void => {
      try {
        run(...args)
      } catch (error) {
        report?.(error)
      }
    }
  uvServer.setStreamCallbacks(
    guarded((reqId) => {
      const source = inflight.get(reqId)
      if (source === undefined) return
      const scope = source.asyncScope ?? serveScope
      scope.runInAsyncScope(() => source.onWritable?.())
    }),
    guarded((reqId) => {
      const source = inflight.get(reqId)
      const scope = source?.asyncScope ?? serveScope
      scope.runInAsyncScope(abortRequest, undefined, reqId)
    }),
  )
  if (streamRequestBodies === true) {
    uvServer.setReqBodyCallback(
      guarded((reqId, chunk, isLast) => {
        const source = inflight.get(reqId)
        if (source === undefined) return
        const scope = source.asyncScope ?? serveScope
        scope.runInAsyncScope(() => source.pushBodyChunk(chunk, isLast))
      }),
    )
  }
  uvServer.setWsCallbacks(
    guarded(ws.onOpen),
    guarded(ws.onMessage),
    guarded(ws.onClose),
    guarded(ws.onDrain),
  )
  if (options.onConnect !== undefined) {
    uvServer.setConnectCallbacks(
      guarded((tunnelId, chunk) => {
        const tunnel = connect.connectTunnels.get(tunnelId)
        if (tunnel === undefined) return
        tunnel.asyncScope.runInAsyncScope(() => tunnel.onEngineData(chunk))
      }),
      guarded((tunnelId) => {
        const tunnel = connect.connectTunnels.get(tunnelId)
        if (tunnel === undefined) return
        tunnel.asyncScope.runInAsyncScope(() => tunnel.onEngineEnd())
      }),
      guarded((tunnelId) => {
        const tunnel = connect.connectTunnels.get(tunnelId)
        if (tunnel === undefined) return
        tunnel.asyncScope.runInAsyncScope(() => tunnel.onEngineDrain())
      }),
    )
  }

  // Register staticResponse() and echoParam() routes natively in Rust (0 JS calls).
  // Skip GET native routes when `static` middleware is active, since files win over GET routes.
  if (isServerView(app) && !checkHost && !policy.normalizeTarget) {
    for (const route of declarativeRoutes(app)) {
      if (route.method === "GET" && staticResolver !== undefined) continue
      const flat = fixedHeaders(route.headers)
      if (flat === undefined) continue
      if (route.method === "POST") {
        uvServer.setStaticPostRoute(route.path, route.status, flat, Buffer.alloc(0))
      } else if (route.param !== undefined) {
        uvServer.setParamRoute(
          route.path.slice(0, route.path.lastIndexOf(":")),
          "",
          route.status,
          flat,
        )
      } else {
        uvServer.setStaticRoute(route.path, route.status, flat, Buffer.alloc(0))
      }
    }
  }

  const signals = options.gracefulSignals === true ? {} : options.gracefulSignals || undefined
  const onSignal = (): void => {
    void stop(signals)
  }
  if (signals !== undefined) {
    process.once("SIGTERM", onSignal)
    process.once("SIGINT", onSignal)
  }

  let shutdown: Promise<void> | undefined
  const stop = (stopOptions: NodeStopOptions = {}): Promise<void> => {
    shutdown ??= stopOnce(stopOptions)
    return shutdown
  }
  const stopOnce = async ({
    drainMs = DEFAULT_DRAIN_MS,
    delayMs = 0,
  }: NodeStopOptions): Promise<void> => {
    if (closed) return
    closed = true
    if (installedNativePublish !== undefined && typeof installNative === "function") {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: `INSTALL_NATIVE_PUBLISH` accepts `(publish, true)` to detach on stop.
      ;(installNative as InstallNativePublishFn).call(app, installedNativePublish, true)
      installedNativePublish = undefined
    }
    if (signals !== undefined) {
      process.removeListener("SIGTERM", onSignal)
      process.removeListener("SIGINT", onSignal)
    }
    try {
      await lifecycle("stopping")
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs))
      uvServer.stopListening()
      for (const entry of [...ws.wsSockets.values()])
        entry.closeSocket(1001, "server shutting down")
      const deadline = Date.now() + drainMs
      while (
        (inflight.size > 0 || ws.wsSockets.size > 0 || uvServer.hasUnsentOutput()) &&
        Date.now() < deadline
      ) {
        await new Promise((r) => setTimeout(r, DRAIN_POLL_MS))
      }
    } finally {
      uvServer.close()
      for (const reqId of inflight.keys()) abortRequest(reqId)
      for (const socketId of ws.wsSockets.keys()) {
        ws.runInWsEventScope(() => ws.finishSocket(socketId, 1006, ""))
      }
      for (const tunnel of [...connect.connectTunnels.values()]) tunnel.destroy()
    }
    await lifecycle("stopped")
  }

  const normalizeSniKey = (name: string): string => name.trim().replace(/\.$/, "").toLowerCase()

  const reloadTls = (tls: TlsOptions | undefined = currentTls): void => {
    if (closed) throw new Error("@nifrajs/node-engine: the server is not running")
    if (tls === undefined) {
      throw new Error("@nifrajs/node-engine: reloadTls requires a server started with `tls`")
    }
    uvServer.reloadTls(toRustTls(tls))
    currentTls = tls
  }

  const addServerName = (entry: TlsSniEntry): void => {
    if (closed) throw new Error("@nifrajs/node-engine: the server is not running")
    if (currentTls === undefined) {
      throw new Error("@nifrajs/node-engine: addServerName requires a server started with `tls`")
    }
    uvServer.addServerName(toRustTlsSni(entry))
    const key = normalizeSniKey(entry.serverName)
    const nextNames = (currentTls.serverNames ?? []).filter(
      (existing) => normalizeSniKey(existing.serverName) !== key,
    )
    nextNames.push(entry)
    currentTls = { ...currentTls, serverNames: nextNames }
  }

  const removeServerName = (serverName: string): boolean => {
    if (closed) throw new Error("@nifrajs/node-engine: the server is not running")
    const removed = uvServer.removeServerName(serverName)
    if (removed && currentTls?.serverNames !== undefined) {
      const key = normalizeSniKey(serverName)
      currentTls = {
        ...currentTls,
        serverNames: currentTls.serverNames.filter(
          (existing) => normalizeSniKey(existing.serverName) !== key,
        ),
      }
    }
    return removed
  }

  const serverHandle: {
    readonly port: number
    path?: string
    readonly stop: (options?: NodeStopOptions) => Promise<void>
    readonly reloadTls: (tls?: TlsOptions) => void
    readonly addServerName: (entry: TlsSniEntry) => void
    readonly removeServerName: (serverName: string) => boolean
    readonly [Symbol.asyncDispose]: () => Promise<void>
  } = {
    port: uvServer.port,
    stop,
    reloadTls,
    addServerName,
    removeServerName,
    [Symbol.asyncDispose]: () => stop(),
  }
  if (unixPath !== undefined) serverHandle.path = unixPath
  serverHandleRef = serverHandle
  return Promise.resolve(serverHandle)
}
