/** A received frame, normalized: text → `string`, binary → `Uint8Array`. */
export type NifraWsData = string | Uint8Array

/** The portable socket a nifra WS handler sees: `NifraWebSocket` with its data unknown. */
export interface NifraWs {
  send(data: string | ArrayBufferView | ArrayBuffer): void
  close(code?: number, reason?: string): void
  readonly readyState: number
  subscribe(topic: string): void
  unsubscribe(topic: string): void
  getBufferedAmount?(): number
  cork?(callback: () => void): void
  data: unknown
  readonly raw: unknown
}

/** The socket-membership surface the adapter wires `ws.subscribe` to. */
export interface WsPubSub {
  subscribe(topic: string, ws: NifraWs): void
  unsubscribe(topic: string, ws: NifraWs): void
  unsubscribeAll(ws: NifraWs): void
}

/** The post-upgrade callbacks of a `WebSocketHandler`. */
export interface NifraWsHandler {
  open?(ws: NifraWs): void | Promise<void>
  message?(ws: NifraWs, data: NifraWsData): void | Promise<void>
  close?(ws: NifraWs, code: number, reason: string): void | Promise<void>
  drain?(ws: NifraWs): void | Promise<void>
  error?(ws: NifraWs, error: unknown): void | Promise<void>
  deflate?:
    | boolean
    | {
        readonly serverNoContextTakeover?: boolean
        readonly clientNoContextTakeover?: boolean
        readonly serverMaxWindowBits?: number
        readonly clientMaxWindowBits?: number
        readonly threshold?: number
        readonly maxDecompressedSize?: number
        readonly level?: number
        readonly sharedCompressor?: boolean
      }
}

/** What `resolveWebSocketUpgrade` returns, as the adapters read it. */
export type WsUpgradeOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "reject"; readonly response: Response }
  | {
      readonly kind: "upgrade"
      readonly handler: NifraWsHandler
      readonly data: unknown
      readonly pubsub: WsPubSub
      readonly maxPayloadBytes?: number
      /** Builds `ws.send` with the route's outbound contract (`validateSend`). */
      sender?(
        handler: NifraWsHandler,
        send: (payload: string | ArrayBufferView | ArrayBuffer) => void,
        onError: (error: unknown) => void,
      ): (payload: string | ArrayBufferView | ArrayBuffer) => void
    }
