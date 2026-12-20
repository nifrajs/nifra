/**
 * HTTP `CONNECT` tunnel `Duplex` bridge for `@nifrajs/node-engine2`.
 * Allocated strictly on demand when `options.onConnect` is provided.
 */
import type { AsyncResource } from "node:async_hooks"
import { Duplex } from "node:stream"
import type { ConnectHandler, Engine2NativeServer } from "./abi.ts"
import type { Engine2Source } from "./source.ts"

const EMPTY_HEAD = Buffer.alloc(0)

// Native reported the tunnel fully closed: finish both sides so the Duplex emits `close`.
// The writable side has nothing left to send, and `final` skips a connection that is gone.
const endBothSides = (socket: Duplex): void => {
  if (socket.destroyed) return
  socket.push(null)
  socket.end()
}

// Native events arrive outside the request's async scope: run the stream's own callbacks in it.
const inScope = (scope: AsyncResource | undefined, fn: () => void): void => {
  if (scope === undefined) fn()
  else scope.runInAsyncScope(fn)
}

interface TunnelEntry {
  readonly socket: Duplex
  readonly scope: AsyncResource | undefined
  readPaused: boolean
  /** The peer finished its sending side (read EOF delivered). */
  eof: boolean
  pendingWriteCb: ((err?: Error | null) => void) | undefined
}

type EarlyTunnelEvent =
  | { readonly kind: "data"; readonly connId: number; readonly chunk: Buffer }
  | { readonly kind: "eof"; readonly connId: number }
  | { readonly kind: "close"; readonly connId: number }

export class ConnectRegistry {
  readonly #server: Engine2NativeServer
  readonly #handler: ConnectHandler
  readonly #tunnels = new Map<number, TunnelEntry>()
  #acceptingEvents: EarlyTunnelEvent[] | undefined

  constructor(server: Engine2NativeServer, handler: ConnectHandler) {
    this.#server = server
    this.#handler = handler
    server.setTunnelCallbacks(
      (connId, chunk) => {
        const entry = this.#tunnels.get(connId)
        if (entry === undefined) {
          this.#acceptingEvents?.push({ kind: "data", connId, chunk })
          return
        }
        if (entry.socket.destroyed) return
        inScope(entry.scope, () => {
          if (!entry.socket.push(chunk) && !entry.readPaused) {
            if (this.#server.tunnelPauseRead(connId)) {
              entry.readPaused = true
            }
          }
        })
      },
      (connId) => {
        const entry = this.#tunnels.get(connId)
        if (entry === undefined) {
          this.#acceptingEvents?.push({ kind: "close", connId })
          return
        }
        this.#tunnels.delete(connId)
        inScope(entry.scope, () => {
          if (entry.pendingWriteCb !== undefined) {
            const cb = entry.pendingWriteCb
            entry.pendingWriteCb = undefined
            cb(new Error("CONNECT tunnel closed"))
          }
          endBothSides(entry.socket)
        })
      },
      (connId) => {
        const entry = this.#tunnels.get(connId)
        if (entry === undefined || entry.pendingWriteCb === undefined) return
        const cb = entry.pendingWriteCb
        entry.pendingWriteCb = undefined
        inScope(entry.scope, () => cb())
      },
      (connId) => {
        const entry = this.#tunnels.get(connId)
        if (entry === undefined) {
          this.#acceptingEvents?.push({ kind: "eof", connId })
          return
        }
        entry.eof = true
        inScope(entry.scope, () => {
          if (!entry.socket.destroyed) entry.socket.push(null)
        })
      },
    )
  }

  dispatch(
    source: Engine2Source,
    onReject: (response: Response) => void,
    onFail: (error: unknown) => void,
    inflight: Map<number, Engine2Source>,
  ): void {
    let connId: number | null = null
    let accepted = false
    let destroyedEarly = false
    const server = this.#server
    const tunnels = this.#tunnels
    let tunnelEntry: TunnelEntry | undefined

    const scope = source.asyncScope
    const settleSource = (): void => {
      source.settled = true
      inflight.delete(source.requestId)
      source.release()
    }

    const ensureAccepted = (sendEstablished: boolean): number | null => {
      if (accepted) return connId
      if (destroyedEarly) return null
      accepted = true
      const early: EarlyTunnelEvent[] = []
      const prevAccepting = this.#acceptingEvents
      this.#acceptingEvents = early
      try {
        connId = server.tunnelAccept(source.requestId, sendEstablished)
      } finally {
        this.#acceptingEvents = prevAccepting
      }
      if (connId === null) {
        if (!source.settled) {
          onReject(new Response("CONNECT rejected", { status: 500 }))
        }
        return null
      }
      settleSource()
      tunnelEntry = { socket, scope, readPaused: false, eof: false, pendingWriteCb: undefined }
      tunnels.set(connId, tunnelEntry)
      const id = connId
      const entry = tunnelEntry
      inScope(scope, () => {
        for (const ev of early) {
          if (ev.connId !== id) continue
          if (ev.kind === "data") {
            if (!socket.destroyed && !socket.push(ev.chunk) && !entry.readPaused) {
              if (server.tunnelPauseRead(id)) entry.readPaused = true
            }
          } else if (ev.kind === "eof") {
            entry.eof = true
            if (!socket.destroyed) socket.push(null)
          } else {
            tunnels.delete(id)
            connId = null
            endBothSides(socket)
            break
          }
        }
      })
      return connId
    }

    const socket = new Duplex({
      read() {
        if (tunnelEntry?.readPaused && connId !== null) {
          tunnelEntry.readPaused = false
          server.tunnelResumeRead(connId)
        }
      },
      write(chunk: Buffer | string, encoding: BufferEncoding, cb: (err?: Error | null) => void) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
        // If the handler writes raw HTTP/1.1 200 itself, don't prepend another status line.
        const startsWithHttp =
          !accepted &&
          !source.isH2 &&
          buf.length >= 9 &&
          buf[0] === 72 &&
          buf[1] === 84 &&
          buf[2] === 84 &&
          buf[3] === 80 &&
          buf[4] === 47
        const id = ensureAccepted(!startsWithHttp)
        if (id === null) {
          cb(new Error("CONNECT tunnel closed"))
          return
        }
        const status = server.tunnelWrite(id, buf)
        if (status === 0) {
          tunnels.delete(id)
          connId = null
          cb(new Error("CONNECT tunnel write failed"))
          return
        }
        if (status === 2 && tunnelEntry !== undefined) {
          tunnelEntry.pendingWriteCb = cb
          return
        }
        cb()
      },
      final(cb: (err?: Error | null) => void) {
        const id = connId ?? (accepted || destroyedEarly ? null : ensureAccepted(true))
        // Only the sending side ends: inbound delivery stays registered until the peer closes.
        if (id !== null) server.tunnelClose(id, true)
        // Both directions are done on HTTP/2 once the peer already ended: native released the
        // stream, so a handler that never reads leaves nothing registered.
        if (id !== null && source.isH2 && tunnelEntry?.eof === true) {
          tunnels.delete(id)
          connId = null
        }
        cb()
      },
      destroy(err: Error | null, cb: (err?: Error | null) => void) {
        if (tunnelEntry !== undefined && tunnelEntry.pendingWriteCb !== undefined) {
          const pending = tunnelEntry.pendingWriteCb
          tunnelEntry.pendingWriteCb = undefined
          pending(err ?? new Error("CONNECT tunnel destroyed"))
        }
        if (connId !== null) {
          const id = connId
          connId = null
          tunnels.delete(id)
          server.tunnelClose(id, false)
        } else if (!accepted && !source.settled) {
          destroyedEarly = true
          server.abortStream(source.requestId)
          settleSource()
        }
        cb(err)
      },
    })
    socket.on("error", () => {
      // Registry-owned listener prevents uncaught stream errors after acceptance.
    })

    const finish = (outcome: undefined | Response): void => {
      if (outcome instanceof Response) {
        if (!accepted && !source.settled && !destroyedEarly) onReject(outcome)
        return
      }
      if (!accepted && !source.settled && !destroyedEarly) {
        ensureAccepted(true)
      }
    }

    const head = server.tunnelTakeHead(source.requestId) ?? EMPTY_HEAD
    try {
      const result = this.#handler(source.request, socket, head)
      if (result instanceof Promise) {
        if (!accepted && !source.settled && !destroyedEarly) {
          inflight.set(source.requestId, source)
        }
        result.then(finish, (err: unknown) => {
          if (!accepted) onFail(err)
          else socket.destroy(err instanceof Error ? err : new Error(String(err)))
        })
      } else {
        finish(result)
      }
    } catch (err) {
      if (!accepted) onFail(err)
      else socket.destroy(err instanceof Error ? err : new Error(String(err)))
    }
  }

  closeAll(): void {
    for (const [id, entry] of this.#tunnels) {
      if (entry.pendingWriteCb !== undefined) {
        const cb = entry.pendingWriteCb
        entry.pendingWriteCb = undefined
        cb(new Error("CONNECT tunnel closed"))
      }
      this.#server.tunnelClose(id, false)
      entry.socket.destroy()
    }
    this.#tunnels.clear()
  }
}
