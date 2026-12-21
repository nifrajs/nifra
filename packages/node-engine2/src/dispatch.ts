/**
 * Inbound batch dispatcher with full AsyncLocalStorage isolation, Host policy
 * enforcement, static file resolution, and zero-alloc sync `NodeServeOutcome` settlement.
 */
import { AsyncResource } from "node:async_hooks"
import {
  type NodeServeOutcome,
  needsRequestScope,
  nodeOutcomeRuntime,
  resolveRequestHost,
  resolveRequestTarget,
  type StaticRequestResolver,
} from "@nifrajs/node/transport"
import {
  BAD_REQUEST_BODY,
  type Engine2NativeServer,
  type EngineServer,
  type FetchHandler,
  FLAG_CT_JSON,
  FLAG_HAS_BODY,
  FLAG_HAS_CT,
  FLAG_HAS_HOST,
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
  type SharedBuffers,
} from "./abi.ts"
import type { ConnectRegistry } from "./connect.ts"
import { beginHttpDiagnostics, hasHttpDiagnosticsSubscribers } from "./diagnostics.ts"
import type { RequestBodyStreamRegistry } from "./req-body-stream.ts"
import type { ResponseQueue } from "./response-queue.ts"
import { Engine2Source } from "./source.ts"
import type { WsRegistry } from "./ws.ts"

const URL_DELIMITER = /[/\\?#@]/

export interface DispatchConfig {
  readonly app: FetchHandler
  readonly server: Engine2NativeServer
  readonly bufs: SharedBuffers
  readonly queue: ResponseQueue
  readonly inflight: Map<number, Engine2Source>
  readonly protocol: string
  readonly isTls: boolean
  readonly policy: Parameters<typeof resolveRequestHost>[1] & { readonly normalizeTarget: boolean }
  readonly policedHost: boolean
  readonly checkHost: boolean
  readonly maxBodySize: number
  readonly eagerRequestSignal: boolean
  readonly staticResolver: StaticRequestResolver | undefined
  readonly wsRegistry: WsRegistry | undefined
  readonly connectRegistry: ConnectRegistry | undefined
  readonly reqBodyRegistry: RequestBodyStreamRegistry | undefined
  readonly serverHandleRef: { current: EngineServer | undefined }
  readonly report: ((error: unknown) => void) | undefined
}

export function createBatchDispatcher(cfg: DispatchConfig): (count: number) => void {
  const { app, server, bufs, queue, inflight, protocol, policy, policedHost, checkHost } = cfg
  const {
    maxBodySize,
    eagerRequestSignal,
    staticResolver,
    wsRegistry,
    connectRegistry,
    reqBodyRegistry,
  } = cfg
  const { serverHandleRef, report } = cfg
  const { inMeta, inData, inSlotU32s } = bufs
  const resolveNodeSource = app.resolveNodeSource
  const normalizeTarget = policy.normalizeTarget
  const serveScope = new AsyncResource("nifra.node-engine2.serve")
  const requestScope = needsRequestScope()
  let currentRequestScope: AsyncResource | undefined
  let pooledSource: Engine2Source | undefined
  let batchDiagActive = false
  let inBatchDispatch = false

  const finish = (source: Engine2Source): void => {
    if (source.settled) return
    source.settled = true
    reqBodyRegistry?.retire(source.requestId)
    inflight.delete(source.requestId)
    source.release()
  }

  const fail = (source: Engine2Source, error: unknown): void => {
    if (error instanceof Response && !source.aborted && !source.settled && !source.headWritten) {
      settleOutcome(source, { kind: "response", response: error }, source.method === "HEAD")
      return
    }
    report?.(error)
    if (!source.aborted && !source.settled) {
      try {
        if (source.headWritten) {
          server.abortStream(source.requestId)
        } else {
          source.responseStatus = 500
          queue.respondInternalError(source.requestId)
        }
      } catch (engineErr) {
        report?.(engineErr)
      }
    }
    finish(source)
  }

  const outcomeOf = (source: Engine2Source): NodeServeOutcome | Promise<NodeServeOutcome> => {
    if (resolveNodeSource !== undefined) {
      return resolveNodeSource.call(app, source, source, nodeOutcomeRuntime)
    }
    const response = app.fetch(source.request, source)
    return response instanceof Response
      ? { kind: "response", response }
      : Promise.resolve(response).then(
          (settled): NodeServeOutcome => ({ kind: "response", response: settled }),
        )
  }

  const settleOutcome = (
    source: Engine2Source,
    outcome: NodeServeOutcome,
    isHead: boolean,
  ): void => {
    try {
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
      queue.writeComplexOutcome(source, outcome, isHead, finish, fail)
    } catch (err) {
      fail(source, err)
    }
  }

  const dispatchOutcome = (
    source: Engine2Source,
    outcome: NodeServeOutcome | Promise<NodeServeOutcome>,
    isHead: boolean,
  ): void => {
    if (outcome instanceof Promise) {
      inflight.set(source.requestId, source)
      outcome.then(
        (settled) => settleOutcome(source, settled, isHead),
        (err: unknown) => fail(source, err),
      )
    } else if (queue.queueOutcome(source.requestId, outcome, isHead)) {
      source.responseStatus = outcome.kind === "response" ? outcome.response.status : outcome.status
      source.settled = true
      reqBodyRegistry?.retire(source.requestId)
      if (!inBatchDispatch) inflight.delete(source.requestId)
      source.release()
      if (!inBatchDispatch) queue.flushSoon()
      if (pooledSource === undefined && source.canReuse()) pooledSource = source
    } else {
      inflight.set(source.requestId, source)
      queue.writeComplexOutcome(source, outcome, isHead, finish, fail)
    }
  }

  const dispatchBatched = (i: number): void => {
    const b = i * inSlotU32s
    const reqId = inMeta[b] ?? 0
    if (reqId === 0) return
    const flags = inMeta[b + 1] ?? 0

    let authority: string | undefined
    if (policedHost || checkHost || (flags & FLAG_HOST_VALID) === 0) {
      const hasInlineHost = (flags & FLAG_HAS_HOST) !== 0
      const hostOff = hasInlineHost ? (inMeta[b + 10] ?? 0) : 0
      const hostLen = hasInlineHost ? (inMeta[b + 11] ?? 0) : 0
      const inlineHost = hasInlineHost
        ? hostLen === 0
          ? ""
          : inData.toString("latin1", hostOff, hostOff + hostLen)
        : undefined
      if (policedHost) {
        const rawHost = hasInlineHost ? inlineHost : (server.getHeader(reqId, "host") ?? undefined)
        authority = resolveRequestHost(rawHost, policy)
        if (authority === undefined) {
          queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
          return
        }
      } else if (checkHost) {
        if ((flags & FLAG_HOST_VALID) === 0) {
          queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
          return
        }
        const rawHost = hasInlineHost ? inlineHost : (server.getHeader(reqId, "host") ?? undefined)
        authority = resolveRequestHost(rawHost, policy)
        if (authority === undefined) {
          queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
          return
        }
      } else {
        const sent = hasInlineHost ? (inlineHost ?? null) : server.getHeader(reqId, "host")
        if (sent === "") {
          authority = "localhost"
        } else if (sent !== null && URL_DELIMITER.test(sent)) {
          queue.queueSync(reqId, queue.tpl400, BAD_REQUEST_BODY)
          return
        }
      }
    }

    if ((flags & FLAG_OVER_MAX_BODY) !== 0) {
      queue.queueSync(reqId, queue.tpl413, PAYLOAD_TOO_LARGE_BODY)
      return
    }

    const methodIdx = flags & METHOD_MASK
    const method = METHODS[methodIdx] ?? server.getMethod(reqId) ?? "GET"
    const isHead = methodIdx === 5
    const pathOff = inMeta[b + 2] ?? 0
    const pathLen = inMeta[b + 3] ?? 0
    const queryLen = inMeta[b + 5] ?? 0

    const rawPath = inData.toString("latin1", pathOff, pathOff + pathLen)
    let pathname: string
    let search: string
    let target: string | undefined
    if (!normalizeTarget && rawPath.charCodeAt(0) === 47) {
      pathname = rawPath
      if (queryLen === 0) {
        search = ""
      } else {
        const queryOff = inMeta[b + 4] ?? 0
        search = `?${inData.toString("latin1", queryOff, queryOff + queryLen)}`
      }
    } else {
      const queryOff = inMeta[b + 4] ?? 0
      const rawQuery =
        queryLen === 0 ? "" : inData.toString("latin1", queryOff, queryOff + queryLen)
      const asSent = queryLen === 0 ? rawPath : `${rawPath}?${rawQuery}`
      target = resolveRequestTarget(asSent, normalizeTarget)
      const qIdx = target === asSent ? (queryLen === 0 ? -1 : rawPath.length) : target.indexOf("?")
      pathname = qIdx === -1 ? target : target.slice(0, qIdx)
      search = qIdx === -1 ? "" : target.slice(qIdx)
    }

    let bodyLen = 0
    let bodyText: string | null = null
    let bodyBytes: Uint8Array<ArrayBuffer> | null | undefined = null
    let contentType: string | null | undefined
    if ((flags & FLAG_HAS_BODY) !== 0) {
      bodyLen = inMeta[b + 7] ?? 0
      if ((flags & (FLAG_LARGE_BODY | FLAG_STREAM_BODY)) === 0) {
        const bodyOff = inMeta[b + 6] ?? 0
        if ((flags & FLAG_IS_ASCII_BODY) !== 0) {
          bodyText = inData.toString("latin1", bodyOff, bodyOff + bodyLen)
        } else {
          bodyBytes = new Uint8Array(bodyLen)
          bodyBytes.set(inData.subarray(bodyOff, bodyOff + bodyLen))
        }
      } else {
        bodyBytes = undefined
      }
      if ((flags & FLAG_HAS_CT) === 0) {
        contentType = null
      } else {
        const ctLen = inMeta[b + 9] ?? 0
        if ((flags & FLAG_CT_JSON) !== 0 && ctLen === 16) {
          contentType = JSON_CONTENT_TYPE
        } else {
          const ctOff = inMeta[b + 8] ?? 0
          contentType = inData.toString("latin1", ctOff, ctOff + ctLen)
        }
      }
    }

    let source: Engine2Source
    if (pooledSource?.canReuse()) {
      source = pooledSource
      pooledSource = undefined
      source.reset(
        reqId,
        method,
        pathname,
        search,
        target,
        authority,
        flags,
        bodyLen,
        bodyText,
        bodyBytes,
        contentType,
        currentRequestScope,
      )
    } else {
      source = new Engine2Source(
        server,
        reqId,
        method,
        pathname,
        search,
        target,
        authority,
        flags,
        protocol,
        bodyLen,
        bodyText,
        bodyBytes,
        contentType,
        eagerRequestSignal,
        cfg.isTls,
      )
      source.asyncScope = currentRequestScope
    }
    if (reqBodyRegistry !== undefined && (flags & FLAG_STREAM_BODY) !== 0) {
      source.attachBodyStream(reqBodyRegistry.create(reqId), maxBodySize)
    }
    if (batchDiagActive && serverHandleRef.current !== undefined) {
      source.diag = beginHttpDiagnostics(source, serverHandleRef.current)
    }

    try {
      const dispatchConnect = (): void => {
        const onReject = (r: Response): void =>
          settleOutcome(source, { kind: "response", response: r }, isHead)
        connectRegistry?.dispatch(source, onReject, (e) => fail(source, e), inflight)
      }
      if (wsRegistry !== undefined && (flags & FLAG_IS_WS_UPGRADE) !== 0) {
        wsRegistry.tryUpgrade(
          source,
          isHead,
          () => {
            if (connectRegistry !== undefined && method === "CONNECT") {
              dispatchConnect()
              return
            }
            dispatchOutcome(source, outcomeOf(source), isHead)
          },
          (response) => settleOutcome(source, { kind: "response", response }, isHead),
          (e) => fail(source, e),
          inflight,
        )
        return
      }
      if (connectRegistry !== undefined && method === "CONNECT") {
        dispatchConnect()
        return
      }
      if (staticResolver !== undefined) {
        const hit = staticResolver(
          method,
          pathname,
          (name) => source.header(name),
          () => source.request,
          authority,
        )
        if (hit !== undefined) {
          if (hit instanceof Promise) {
            inflight.set(reqId, source)
            hit.then(
              (r) => {
                if (source.aborted || source.settled) return
                try {
                  if (r !== undefined) settleOutcome(source, r, isHead)
                  else dispatchOutcome(source, outcomeOf(source), isHead)
                } catch (err) {
                  fail(source, err)
                }
              },
              (err: unknown) => fail(source, err),
            )
            return
          }
          dispatchOutcome(source, hit, isHead)
          return
        }
      }
      dispatchOutcome(source, outcomeOf(source), isHead)
    } catch (err) {
      fail(source, err)
    }
  }

  const dispatchIsolated = (index: number): void => {
    if (!requestScope) {
      serveScope.runInAsyncScope(dispatchBatched, undefined, index)
      return
    }
    const reqScope = new AsyncResource("nifra.node-engine2.request")
    const prev = currentRequestScope
    currentRequestScope = reqScope
    try {
      reqScope.runInAsyncScope(dispatchBatched, undefined, index)
    } finally {
      currentRequestScope = prev
    }
  }

  const dispatchAll = (count: number): void => {
    inBatchDispatch = true
    try {
      for (let i = 0; i < count; i++) {
        try {
          dispatchIsolated(i)
        } catch (error) {
          if (report !== undefined) {
            if (requestScope) report(error)
            else serveScope.runInAsyncScope(report, undefined, error)
          }
          const reqId = bufs.inMeta[i * bufs.inSlotU32s] ?? 0
          const source = inflight.get(reqId)
          if (source === undefined) queue.queueSync(reqId, queue.tpl500, INTERNAL_ERROR_BODY)
          else fail(source, error)
        }
      }
    } finally {
      inBatchDispatch = false
      queue.flush()
    }
  }

  return (count: number): void => {
    batchDiagActive = hasHttpDiagnosticsSubscribers()
    if (requestScope) serveScope.runInAsyncScope(dispatchAll, undefined, count)
    else dispatchAll(count)
  }
}
