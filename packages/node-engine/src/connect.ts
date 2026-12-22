/** HTTP CONNECT tunnel Duplex wrapper and dispatch helpers. */
import type { AsyncResource } from "node:async_hooks"
import { Duplex } from "node:stream"
import type { NodeServeOutcome } from "@nifrajs/node/transport"
import type { RustUvServer } from "./abi.ts"
import { isThenable } from "./node-compat.ts"
import type { ServeOptions } from "./options.ts"
import type { ErrorReporter } from "./response-queue.ts"
import type { RustBatchSource } from "./source.ts"

const CONNECT_STATUS_PREFIX = Buffer.from("HTTP/")
const CONNECT_STATUS_LEAD_BYTES = 9

export function classifyConnectLead(lead: Buffer): "status" | "data" | "undecided" {
  if (lead.length === 0) return "data"
  const checked = Math.min(lead.length, CONNECT_STATUS_PREFIX.length)
  for (let i = 0; i < checked; i++) {
    if (lead[i] !== CONNECT_STATUS_PREFIX[i]) return "data"
  }
  return lead.length >= CONNECT_STATUS_LEAD_BYTES ? "status" : "undecided"
}

export interface ConnectTunnelContext {
  readonly uvServer: RustUvServer
  readonly connectTunnels: Map<number, ConnectTunnelSocket>
  readonly isClosed: () => boolean
  readonly finish: (source: RustBatchSource) => void
  readonly fail: (source: RustBatchSource, error: unknown) => void
}

export class ConnectTunnelSocket extends Duplex {
  tunnelId: number | undefined
  accepted = false
  private lead: Buffer | undefined
  private paused = false
  /** Whether the peer ended its side, as against the connection going from under the tunnel. */
  private peerEnded = false
  private drainCallback: ((error?: Error | null) => void) | undefined
  readonly source: RustBatchSource
  readonly asyncScope: AsyncResource
  private readonly ctx: ConnectTunnelContext

  constructor(source: RustBatchSource, asyncScope: AsyncResource, ctx: ConnectTunnelContext) {
    super()
    this.source = source
    this.asyncScope = asyncScope
    this.ctx = ctx
  }

  /** A written prefix that may yet turn out to be the handler's own status line. */
  get statusPending(): boolean {
    return this.lead !== undefined
  }

  private endFromPeer(): void {
    this.peerEnded = true
    this.push(null)
  }

  ensureAccepted(sendEstablished = true): boolean {
    if (this.accepted) return this.tunnelId !== undefined
    if (
      this.ctx.isClosed() ||
      this.source.aborted ||
      this.source.settled ||
      this.source.headWritten
    )
      return false
    const res = this.ctx.uvServer.acceptConnect(this.source.requestId, sendEstablished ? null : 0)
    if (res === null) return false
    this.accepted = true
    this.source.headWritten = true
    this.source.responseStatus = 200
    this.ctx.finish(this.source)
    this.tunnelId = res.tunnelId
    this.ctx.connectTunnels.set(res.tunnelId, this)
    if (this.lead !== undefined) {
      const held = this.lead
      this.lead = undefined
      if (this.ctx.uvServer.tunnelWrite(res.tunnelId, held) < 0) {
        this.ctx.connectTunnels.delete(res.tunnelId)
        this.tunnelId = undefined
        return false
      }
    }
    if (res.head.byteLength > 0 && !this.push(res.head)) {
      this.paused = true
      this.ctx.uvServer.tunnelPause(res.tunnelId)
    }
    if (res.peerEnded) this.endFromPeer()
    return true
  }

  override _read(): void {
    if (this.paused && this.tunnelId !== undefined) {
      this.paused = false
      this.ctx.uvServer.tunnelResume(this.tunnelId)
    }
  }

  override _write(
    chunk: Buffer | Uint8Array | string,
    encoding: BufferEncoding,
    callback: (error?: Error | null) => void,
  ): void {
    let buf = Buffer.isBuffer(chunk)
      ? chunk
      : typeof chunk === "string"
        ? Buffer.from(chunk, encoding)
        : Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)
    let establish = true
    if (!this.accepted && !this.source.isH2) {
      const head = this.lead === undefined ? buf : Buffer.concat([this.lead, buf])
      const kind = classifyConnectLead(head)
      if (kind === "undecided") {
        this.lead = Buffer.from(head)
        callback()
        return
      }
      this.lead = undefined
      buf = head
      establish = kind === "data"
    }
    if (!this.ensureAccepted(establish) || this.tunnelId === undefined) {
      callback(new Error("CONNECT tunnel closed"))
      return
    }
    const res = this.ctx.uvServer.tunnelWrite(this.tunnelId, buf)
    if (res < 0) {
      callback(new Error("CONNECT tunnel closed"))
    } else if (res === 1) {
      callback()
    } else {
      this.drainCallback = callback
    }
  }

  override _final(callback: (error?: Error | null) => void): void {
    if (
      !this.ensureAccepted(true) ||
      this.tunnelId === undefined ||
      !this.ctx.uvServer.tunnelEnd(this.tunnelId)
    ) {
      callback(new Error("CONNECT tunnel closed"))
      return
    }
    callback()
  }

  override _destroy(err: Error | null, callback: (error?: Error | null) => void): void {
    this.lead = undefined
    const cb = this.drainCallback
    this.drainCallback = undefined
    if (cb !== undefined) cb(err ?? new Error("CONNECT tunnel destroyed"))
    if (this.tunnelId !== undefined) {
      this.ctx.connectTunnels.delete(this.tunnelId)
      if (!this.writableFinished || !this.readableEnded)
        this.ctx.uvServer.tunnelDestroy(this.tunnelId)
      this.tunnelId = undefined
    } else if (!this.source.settled && !this.source.aborted) {
      this.ctx.fail(this.source, err ?? new Error("CONNECT tunnel destroyed"))
    }
    callback(err)
  }

  onEngineData(chunk: Buffer): void {
    if (this.destroyed) return
    if (chunk.byteLength === 0) {
      this.endFromPeer()
      return
    }
    if (!this.push(chunk)) {
      this.paused = true
      if (this.tunnelId !== undefined) this.ctx.uvServer.tunnelPause(this.tunnelId)
    }
  }

  onEngineEnd(): void {
    if (this.tunnelId !== undefined) {
      this.ctx.connectTunnels.delete(this.tunnelId)
      this.tunnelId = undefined
    }
    const cb = this.drainCallback
    this.drainCallback = undefined
    if (cb !== undefined) cb(new Error("CONNECT tunnel closed"))
    // The connection is gone, so nothing will end the writable side: close once the handler has
    // what was received. Unread bytes of a cut stream are not all of it, and waiting for a reader
    // would hold `close` back for as long as there is none.
    if (this.readableEnded || (!this.peerEnded && this.readableLength > 0)) {
      this.destroy()
      return
    }
    this.once("end", () => this.destroy())
    if (!this.peerEnded) this.push(null)
    // A stream nobody is reading does not notice its own end without a read.
    if (this.readableLength === 0) this.read(0)
  }

  onEngineDrain(): void {
    const cb = this.drainCallback
    this.drainCallback = undefined
    if (cb !== undefined) cb()
  }
}

export interface ConnectDispatcherDeps {
  readonly uvServer: RustUvServer
  readonly serveScope: AsyncResource
  readonly isClosed: () => boolean
  readonly report: ErrorReporter
  readonly finish: (source: RustBatchSource) => void
  readonly fail: (source: RustBatchSource, error: unknown) => void
  readonly settleOutcome: (
    source: RustBatchSource,
    outcome: NodeServeOutcome,
    isHead: boolean,
  ) => void
}

export function createConnectDispatcher(deps: ConnectDispatcherDeps): {
  readonly connectTunnels: Map<number, ConnectTunnelSocket>
  readonly dispatchConnect: (
    source: RustBatchSource,
    handler: NonNullable<ServeOptions["onConnect"]>,
  ) => void
} {
  const connectTunnels = new Map<number, ConnectTunnelSocket>()
  const ctx: ConnectTunnelContext = {
    uvServer: deps.uvServer,
    connectTunnels,
    isClosed: deps.isClosed,
    finish: deps.finish,
    fail: deps.fail,
  }

  const dispatchConnect = (
    source: RustBatchSource,
    handler: NonNullable<ServeOptions["onConnect"]>,
  ): void => {
    const scope = source.asyncScope ?? deps.serveScope
    const socket = new ConnectTunnelSocket(source, scope, ctx)
    socket.on("error", (error: Error) => deps.report?.(error))
    const onError = (error: unknown): void => {
      if (!socket.accepted) deps.fail(source, error)
      else
        socket.destroy(
          error instanceof Error ? error : new Error("CONNECT handler failed", { cause: error }),
        )
    }
    const settle = (settled: Response | undefined): void => {
      if (settled instanceof Response) {
        if (!socket.accepted && !source.settled && !source.aborted) {
          deps.settleOutcome(source, { kind: "response", response: settled }, false)
        } else {
          void settled.body?.cancel().catch(() => undefined)
          socket.destroy()
        }
        return
      }
      if (!socket.accepted && !source.settled && !source.aborted) {
        // A status line may still be arriving: the write that completes it, or `end()`, accepts.
        if (!socket.statusPending && !socket.ensureAccepted()) socket.destroy()
      }
    }
    try {
      const out = handler(source.request, socket, deps.uvServer.takeConnectHead(source.requestId))
      if (isThenable(out)) void Promise.resolve(out).then(settle).catch(onError)
      else settle(out)
    } catch (error) {
      onError(error)
    }
    // Until it is accepted the tunnel is registered nowhere, so losing the request closes it.
    if (!socket.accepted && !source.settled && !source.aborted) {
      source.onAbort ??= () => socket.destroy()
    }
  }

  return { connectTunnels, dispatchConnect }
}
