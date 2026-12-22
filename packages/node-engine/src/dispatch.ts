/** Batch request decoding, async-scope isolation, static resolution, and HTTP dispatch. */
import { AsyncResource } from "node:async_hooks"
import {
  type HostPolicy,
  type NodeServeOutcome,
  nodeOutcomeRuntime,
  resolveRequestHost,
  resolveRequestTarget,
  type StaticRequestResolver,
} from "@nifrajs/node/transport"
import {
  BAD_REQUEST_BODY,
  FLAG_CT_JSON,
  FLAG_HAS_BODY,
  FLAG_HAS_CT,
  FLAG_HAS_HOST,
  FLAG_HAS_QUERY,
  FLAG_HOST_VALID,
  FLAG_IS_ASCII_BODY,
  FLAG_IS_WS_UPGRADE,
  FLAG_LARGE_BODY,
  FLAG_OVER_MAX_BODY,
  FLAG_STREAM_BODY,
  INTERNAL_ERROR_BODY,
  JSON_CONTENT_TYPE,
  METHOD_MASK,
  METHODS,
  PAYLOAD_TOO_LARGE_BODY,
  type RustBatchBuffers,
  type RustUvServer,
  URL_DELIMITER,
  WEBSOCKET_REFUSAL,
} from "./abi.ts"
import { beginHttpDiagnostics, hasHttpDiagnosticsSubscribers } from "./node-compat.ts"
import type { EngineServer, FetchHandler, ServeOptions } from "./options.ts"
import {
  defaultOutcomeContentType,
  type ErrorReporter,
  type ResponseQueue,
} from "./response-queue.ts"
import { RustBatchSource } from "./source.ts"
import type { StreamWriter } from "./stream-writer.ts"

export interface RequestDispatcherDeps {
  readonly app: FetchHandler
  readonly uvServer: RustUvServer
  readonly bufs: RustBatchBuffers
  readonly getServerHandle: () => EngineServer
  readonly inflight: Map<number, RustBatchSource>
  readonly serveScope: AsyncResource
  readonly requestScope: boolean
  readonly report: ErrorReporter
  readonly policy: HostPolicy
  readonly protocol: "http" | "https"
  readonly maxBodySize: number
  readonly eagerRequestSignal: boolean | undefined
  readonly checkUpgrade: boolean
  readonly policedHost: boolean
  readonly checkHost: boolean
  readonly resolveNodeSource: FetchHandler["resolveNodeSource"]
  readonly resolveWs: FetchHandler["resolveWebSocketUpgrade"]
  readonly onConnect: ServeOptions["onConnect"]
  readonly staticResolver: StaticRequestResolver | undefined
  readonly queue: ResponseQueue
  readonly writer: StreamWriter
  readonly finish: (source: RustBatchSource) => void
  readonly fail: (source: RustBatchSource, error: unknown) => void
  readonly upgradeSocket: (source: RustBatchSource) => void
  readonly dispatchConnect: (
    source: RustBatchSource,
    handler: NonNullable<ServeOptions["onConnect"]>,
  ) => void
}

export interface RequestDispatcher {
  readonly onBatch: (count: number) => void
  readonly settleOutcome: (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
  ) => void
  readonly dispatchHttp: (source: RustBatchSource, isHead?: boolean) => void
}

export function createRequestDispatcher(deps: RequestDispatcherDeps): RequestDispatcher {
  const {
    app,
    uvServer,
    bufs,
    getServerHandle,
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
    onConnect,
    staticResolver,
    queue,
    writer,
    finish,
    fail,
    upgradeSocket,
    dispatchConnect,
  } = deps

  let currentRequestScope: AsyncResource | undefined
  let batchDiagActive = false

  const outcomeOf = (source: RustBatchSource): NodeServeOutcome | Promise<NodeServeOutcome> => {
    if (resolveNodeSource !== undefined) {
      return resolveNodeSource.call(app, source, source, nodeOutcomeRuntime)
    }
    const response = app.fetch(source.request, source)
    return response instanceof Response
      ? { kind: "response", response }
      : Promise.resolve(response).then(
          (settled): NodeServeOutcome => ({
            kind: "response",
            response: settled,
          }),
        )
  }

  const settleOutcome = (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
  ): void => {
    // Runs from promise continuations too, where a throw would be an unhandled rejection.
    try {
      if (source.method === "CONNECT") {
        const status = outcome.kind === "response" ? outcome.response.status : outcome.status
        if (status >= 200 && status < 300) {
          if (outcome.kind === "response")
            void outcome.response.body?.cancel().catch(() => undefined)
          throw new Error("A successful CONNECT response requires an accepted tunnel")
        }
      }
      if (
        !source.aborted &&
        !source.settled &&
        queue.queueOutcome(source.requestId, outcome, isHead)
      ) {
        source.responseStatus =
          outcome.kind === "response" ? outcome.response.status : outcome.status
        finish(source)
        queue.flushSoon()
        return
      }
      writer.writeComplexOutcome(
        source,
        outcome,
        isHead,
        defaultOutcomeContentType(outcome, isHead),
      )
    } catch (error) {
      fail(source, error)
    }
  }

  const dispatchHttp = (source: RustBatchSource, isHead = false): void => {
    try {
      const outcome = outcomeOf(source)
      if (outcome instanceof Promise) {
        outcome.then(
          (settled) => settleOutcome(source, settled, isHead),
          (err: unknown) => fail(source, err),
        )
      } else {
        settleOutcome(source, outcome, isHead)
      }
    } catch (err) {
      fail(source, err)
    }
  }

  // Building the request throws on a host the URL parser rejects (`999.999.999.999`, `foo.09`,
  // `h:99999`), which passes the syntax checks. One entry: a deployment sees one authority.
  let lastBuildableHost: string | undefined
  const buildsUrl = (host: string): boolean => {
    if (host === lastBuildableHost) return true
    if (!URL.canParse(`http://${host}`)) return false
    lastBuildableHost = host
    return true
  }

  const dispatchBatched = (i: number): void => {
    const { inMeta, inData, inSlotU32s } = bufs
    const b = i * inSlotU32s
    const reqId = inMeta[b] ?? 0
    const flags = inMeta[b + 1] ?? 0

    const hasInlineHost = (flags & FLAG_HAS_HOST) !== 0
    const hostOff = hasInlineHost ? (inMeta[b + 10] ?? 0) : 0
    const hostLen = hasInlineHost ? (inMeta[b + 11] ?? 0) : 0
    const inlineHost = hasInlineHost
      ? hostLen === 0
        ? ""
        : inData.toString("latin1", hostOff, hostOff + hostLen)
      : undefined

    let authority: string | undefined
    if (policedHost) {
      const rawHost = hasInlineHost ? inlineHost : (uvServer.getHeader(reqId, "host") ?? undefined)
      authority = resolveRequestHost(rawHost, policy)
      if (authority === undefined) {
        queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
        return
      }
    } else if (checkHost) {
      // The engine's syntax check is the cheap early refusal; the authority is then normalised as
      // a Host policy would, so `EXAMPLE.COM:080` builds the same URL under either option.
      if ((flags & FLAG_HOST_VALID) === 0) {
        queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
        return
      }
      const rawHost = hasInlineHost ? inlineHost : (uvServer.getHeader(reqId, "host") ?? undefined)
      authority = resolveRequestHost(rawHost, policy)
      if (authority === undefined) {
        queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
        return
      }
    } else if ((flags & FLAG_HOST_VALID) === 0) {
      // `validateHost` off leaves the Host unchecked, but the URL carries it: one holding a URL
      // delimiter (or nothing, which swallows the first path segment) would give `req.url` a path
      // the router never saw. The flag spares the plain forms this engine call.
      const sent = hasInlineHost ? (inlineHost ?? null) : uvServer.getHeader(reqId, "host")
      if (sent === "") {
        authority = "localhost"
      } else if (sent !== null && (URL_DELIMITER.test(sent) || !buildsUrl(sent))) {
        queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
        return
      }
    } else if (hasInlineHost) {
      authority = inlineHost
    }
    if (authority !== undefined && !buildsUrl(authority)) {
      queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
      return
    }

    if ((flags & FLAG_OVER_MAX_BODY) !== 0) {
      queue.queueSync(reqId, queue.tpl413, PAYLOAD_TOO_LARGE_BODY)
      return
    }

    const methodIdx = flags & METHOD_MASK
    const method =
      methodIdx < METHODS.length
        ? (METHODS[methodIdx] ?? "GET")
        : (uvServer.getMethod(reqId) ?? "GET")
    const isHead = methodIdx === 5
    const pathOff = inMeta[b + 2] ?? 0
    const pathLen = inMeta[b + 3] ?? 0
    const queryOff = inMeta[b + 4] ?? 0
    const queryLen = inMeta[b + 5] ?? 0
    const bodyOff = inMeta[b + 6] ?? 0
    const bodyLen = inMeta[b + 7] ?? 0
    const ctOff = inMeta[b + 8] ?? 0
    const ctLen = inMeta[b + 9] ?? 0

    const hasQuery = queryLen !== 0 || (flags & FLAG_HAS_QUERY) !== 0
    const rawPath = inData.toString("latin1", pathOff, pathOff + pathLen)
    let pathname: string
    let search: string
    let target: string
    let wireTarget: string
    if (!hasQuery && !policy.normalizeTarget && rawPath.charCodeAt(0) === 47) {
      pathname = rawPath
      search = ""
      target = rawPath
      wireTarget = rawPath
    } else {
      const rawQuery =
        queryLen === 0 ? "" : inData.toString("latin1", queryOff, queryOff + queryLen)
      const asSent = hasQuery ? `${rawPath}?${rawQuery}` : rawPath
      wireTarget = asSent
      target = resolveRequestTarget(asSent, policy.normalizeTarget)
      const queryStart = target === asSent ? (hasQuery ? rawPath.length : -1) : target.indexOf("?")
      pathname = queryStart === -1 ? target : target.slice(0, queryStart)
      search = queryStart === -1 || queryStart + 1 === target.length ? "" : target.slice(queryStart)
    }

    let bodyText: string | null = null
    let bodyBytes: Uint8Array<ArrayBuffer> | null | undefined
    if ((flags & FLAG_HAS_BODY) !== 0 && (flags & (FLAG_LARGE_BODY | FLAG_STREAM_BODY)) === 0) {
      if ((flags & FLAG_IS_ASCII_BODY) !== 0) {
        bodyText = inData.toString("latin1", bodyOff, bodyOff + bodyLen)
      } else {
        // `Buffer#slice` is a view of the batch, which the next batch overwrites: copy the bytes.
        bodyBytes = new Uint8Array(bodyLen)
        bodyBytes.set(inData.subarray(bodyOff, bodyOff + bodyLen))
      }
    } else if ((flags & FLAG_HAS_BODY) === 0) {
      bodyBytes = null
    }

    // Carried in the batch, which the next one overwrites; a request with a body is where it is read.
    let contentType: string | null | undefined
    if ((flags & FLAG_HAS_BODY) !== 0) {
      if ((flags & FLAG_HAS_CT) === 0) {
        contentType = null
      } else if ((flags & FLAG_CT_JSON) !== 0 && ctLen === 16) {
        contentType = JSON_CONTENT_TYPE
      } else {
        contentType = inData.toString("latin1", ctOff, ctOff + ctLen)
      }
    }

    const isWsHandshake =
      checkUpgrade &&
      (methodIdx === 0 || method === "CONNECT") &&
      (flags & FLAG_IS_WS_UPGRADE) !== 0
    if (isWsHandshake && resolveWs === undefined) {
      if (method !== "CONNECT" || onConnect === undefined) {
        queue.queueSync(reqId, queue.tpl501, WEBSOCKET_REFUSAL)
        return
      }
    }

    const source = new RustBatchSource(
      uvServer,
      reqId,
      method,
      pathname,
      search,
      target,
      wireTarget,
      authority,
      flags,
      protocol,
      bodyLen,
      bodyText,
      bodyBytes,
      contentType,
      maxBodySize,
    )
    source.asyncScope = currentRequestScope
    if (eagerRequestSignal === true) source.eagerSignal = true
    if (batchDiagActive) {
      source.diag = beginHttpDiagnostics(source, source, getServerHandle())
    }

    if (staticResolver !== undefined && (methodIdx === 0 || methodIdx === 5)) {
      let staticAnswer: NodeServeOutcome | Promise<NodeServeOutcome | undefined> | undefined
      try {
        staticAnswer = staticResolver(
          method,
          pathname,
          (name) => source.header(name),
          () => source.request,
          authority,
        )
      } catch (err) {
        inflight.set(reqId, source)
        fail(source, err)
        return
      }
      if (staticAnswer !== undefined) {
        if (staticAnswer instanceof Promise) {
          inflight.set(reqId, source)
          staticAnswer.then(
            (settled) => {
              if (source.aborted || source.settled) {
                if (settled?.kind === "response")
                  void settled.response.body?.cancel().catch(() => undefined)
                return
              }
              if (settled === undefined) {
                if (isWsHandshake) upgradeSocket(source)
                else dispatchHttp(source, isHead)
              } else {
                writer.writeComplexOutcome(source, settled, isHead)
              }
            },
            (err: unknown) => fail(source, err),
          )
        } else {
          settleOutcome(source, staticAnswer, isHead)
        }
        return
      }
    }

    if (isWsHandshake && resolveWs !== undefined) {
      inflight.set(reqId, source)
      upgradeSocket(source)
      return
    }

    if (method === "CONNECT" && onConnect !== undefined) {
      inflight.set(reqId, source)
      dispatchConnect(source, onConnect)
      return
    }

    if (method === "CONNECT") {
      inflight.set(reqId, source)
      dispatchHttp(source, false)
      return
    }
    try {
      const outcome = outcomeOf(source)

      if (outcome instanceof Promise) {
        inflight.set(reqId, source)
        outcome.then(
          (settled) => settleOutcome(source, settled, isHead),
          (err: unknown) => fail(source, err),
        )
      } else if (queue.queueOutcome(reqId, outcome, isHead)) {
        source.responseStatus =
          outcome.kind === "response" ? outcome.response.status : outcome.status
        source.settled = true
        source.diag?.finish(source.responseStatus)
        source.release()
      } else {
        inflight.set(reqId, source)
        writer.writeComplexOutcome(
          source,
          outcome,
          isHead,
          defaultOutcomeContentType(outcome, isHead),
        )
      }
    } catch (err) {
      report?.(err)
      queue.queueSync(reqId, queue.tpl500, INTERNAL_ERROR_BODY)
      source.settled = true
      source.release()
    }
  }

  const dispatchIsolated = (index: number): void => {
    if (!requestScope) {
      serveScope.runInAsyncScope(dispatchBatched, undefined, index)
      return
    }
    const reqScope = new AsyncResource("nifra.node-engine.request")
    const prev = currentRequestScope
    currentRequestScope = reqScope
    try {
      reqScope.runInAsyncScope(dispatchBatched, undefined, index)
    } finally {
      currentRequestScope = prev
    }
  }

  const dispatchAll = (count: number): void => {
    for (let i = 0; i < count; i++) {
      try {
        dispatchIsolated(i)
      } catch (error) {
        // An exception out of this callback is uncaught and ends the process.
        report?.(error)
        const reqId = bufs.inMeta[i * bufs.inSlotU32s] ?? 0
        const source = inflight.get(reqId)
        if (source === undefined) queue.queueSync(reqId, queue.tpl500, INTERNAL_ERROR_BODY)
        else fail(source, error)
      }
    }
  }

  const onBatch = (count: number): void => {
    batchDiagActive = hasHttpDiagnosticsSubscribers()
    // Per-request scopes are created inside this one, so they inherit the context `serve()` captured.
    serveScope.runInAsyncScope(dispatchAll, undefined, count)
    queue.flush()
  }

  return { onBatch, settleOutcome, dispatchHttp }
}
