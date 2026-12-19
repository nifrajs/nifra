/**
 * HTTP `CONNECT` tunnel `Duplex` bridge for `@nifrajs/node-engine2`.
 * Allocated strictly on demand when `options.onConnect` is provided.
 */
import { Duplex } from "node:stream"
import type { ConnectHandler, Engine2NativeServer } from "./abi.ts"
import type { Engine2Source } from "./source.ts"

const EMPTY_HEAD = Buffer.alloc(0)

export class ConnectRegistry {
  readonly #server: Engine2NativeServer
  readonly #handler: ConnectHandler
  readonly #tunnels = new Map<number, Duplex>()

  constructor(server: Engine2NativeServer, handler: ConnectHandler) {
    this.#server = server
    this.#handler = handler
    server.setTunnelCallbacks(
      (connId, chunk) => {
        const sock = this.#tunnels.get(connId)
        if (sock !== undefined && !sock.destroyed) sock.push(chunk)
      },
      (connId) => {
        const sock = this.#tunnels.get(connId)
        if (sock !== undefined) {
          this.#tunnels.delete(connId)
          if (!sock.destroyed) sock.push(null)
        }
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

    const settleSource = (): void => {
      source.settled = true
      inflight.delete(source.requestId)
      source.release()
    }

    const ensureAccepted = (sendEstablished: boolean): number | null => {
      if (accepted) return connId
      if (destroyedEarly) return null
      accepted = true
      connId = server.tunnelAccept(source.requestId, sendEstablished)
      settleSource()
      if (connId !== null) tunnels.set(connId, socket)
      return connId
    }

    const socket = new Duplex({
      read() {},
      write(chunk: Buffer | string, encoding: BufferEncoding, cb: (err?: Error | null) => void) {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding)
        // If the handler writes raw HTTP/1.1 200 itself, don't prepend another status line.
        const startsWithHttp =
          !accepted &&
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
        if (!server.tunnelWrite(id, buf)) {
          tunnels.delete(id)
          connId = null
          cb(new Error("CONNECT tunnel write failed"))
          return
        }
        cb()
      },
      final(cb: (err?: Error | null) => void) {
        const id = connId ?? (accepted || destroyedEarly ? null : ensureAccepted(true))
        if (id !== null) {
          tunnels.delete(id)
          connId = null
          server.tunnelClose(id)
        }
        cb()
      },
      destroy(err: Error | null, cb: (err?: Error | null) => void) {
        if (connId !== null) {
          const id = connId
          connId = null
          tunnels.delete(id)
          server.tunnelClose(id)
        } else if (!accepted && !source.settled) {
          destroyedEarly = true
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

    try {
      const result = this.#handler(source.request, socket, EMPTY_HEAD)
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
    for (const [id, sock] of this.#tunnels) {
      this.#server.tunnelClose(id)
      sock.destroy()
    }
    this.#tunnels.clear()
  }
}
