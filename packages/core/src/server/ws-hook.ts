import type { ProtoPoisoning } from "@nifrajs/kit/server/proto-guard"
import type {
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  TopicRegistry,
  WebSocketContext,
  WebSocketHandler,
  WsSender,
} from "./websocket.ts"

/** The Bun serve `websocket` callback trio, closed over one app's topic adapter. The `ws`
 * params are `unknown` so `Bun.*` types never leak into the public `.d.ts`; the implementation
 * narrows to its structural `BunSocket` view. */
export interface BunWsHandlers {
  open(ws: unknown): void
  message(ws: unknown, message: string | ArrayBuffer | Uint8Array): void
  close(ws: unknown, code: number, reason: string): void
  /** The listener's `maxPayloadLength`: the largest `wsMaxPayloadBytes` among the app and the apps
   * mounted on it. A socket whose app declares less checks its own cap per message. */
  readonly maxPayloadLength: number
}

/** What `@nifrajs/core/ws` registers: everything `server.ts` and `toFetchHandler` need at runtime. */
export interface WsRuntime {
  /** `wrapWebSocketMessageValidation` - applied once at `app.ws()` registration. */
  wrapHandler(
    handler: WebSocketHandler,
    protoPoisoning: ProtoPoisoning,
    maxJsonDepth?: number,
  ): WebSocketHandler
  /** `handshakeUpgradeStep` - the step a handshake's route chain ends in. */
  upgradeStep(handler: WebSocketHandler): (ctx: WebSocketContext) => unknown
  /** `acceptedHandshake` - the acceptance a chain ended in, `undefined` when it refused. */
  accepted(result: unknown): { readonly data: unknown } | undefined
  /** One in-process pub/sub registry per app (backs `ws.subscribe` + `app.publish`). */
  createTopics(): TopicRegistry
  /** The Bun `websocket` config for `listen()` when the app has WS routes. `nativePubsub` routes
   * `ws.subscribe` through Bun's own pub/sub (set when no route validates outbound frames). `app` is
   * the listening server, whose mount table names the payload caps the listener has to admit. */
  bunHandlers(topics: TopicAdapter, nativePubsub?: boolean, app?: object): BunWsHandlers
  /** `attachWebSocket` - wires a standard server socket (Workers `WebSocketPair`) to a handler. */
  attach(
    socket: StandardWebSocket,
    handler: WebSocketHandler,
    data: unknown,
    options: { openNow: boolean; pubsub: TopicAdapter },
  ): NifraWebSocket
  /** `webSocketSender` - `ws.send` for an adapter that wires its own sockets (Node, Deno). */
  sender: WsSender
  /** Binds the multi-listener native pub/sub installer onto a server instance (outside the base bundle). */
  pub(
    app: object,
    eligible: () => boolean,
    set: (
      publish: ((topic: string, data: string | ArrayBufferView | ArrayBuffer) => void) | undefined,
    ) => void,
  ): void
}
