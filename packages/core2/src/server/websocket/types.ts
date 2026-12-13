import type { InferOutput, StandardIssue, StandardSchemaV1 } from "../../schema/standard.ts"
import type { TransportCodecRegistry } from "../../transport-codec.ts"
import type { StatusResponse } from "../runtime-core.ts"
import type { NifraWs, NifraWsData } from "./adapter.ts"

export type MaybePromise<T> = T | Promise<T>

/** A received frame, normalized across runtimes: text → `string`, binary → `Uint8Array`. */
export type WebSocketData = NifraWsData

/** The value `message` receives: the schema's validated output when a `messageSchema` is set on the
 * handler, otherwise the raw frame (`string | Uint8Array`). */
type WsMessageInput<Schema extends StandardSchemaV1 | undefined> = Schema extends StandardSchemaV1
  ? InferOutput<Schema>
  : WebSocketData

/** The portable socket handed to WS lifecycle callbacks. Each adapter wraps its native socket. */
export interface NifraWebSocket<Data = unknown> extends NifraWs {
  /** Per-connection state seeded by the upgrade handler. */
  data: Data
}

/**
 * Per-server topic membership and broadcast adapter. The default {@link TopicRegistry} keeps sockets
 * in this process; a custom adapter can bridge those operations to a shared fan-out service. The
 * membership methods are synchronous because socket callbacks are synchronous; `publish` may be
 * asynchronous, in which case callers can await `app.publish()`.
 */
export interface TopicAdapter {
  /** Add an open socket to a topic; ignore `readyState >= 2` and make repeats idempotent. */
  subscribe(topic: string, ws: NifraWebSocket): void
  /** Remove a socket from one topic; repeated unsubscriptions must be idempotent. */
  unsubscribe(topic: string, ws: NifraWebSocket): void
  /** Drop every topic membership for a socket when it closes. */
  unsubscribeAll(ws: NifraWebSocket): void
  /** Broadcast a frame to the topic; asynchronous fan-out is returned to `app.publish()`. */
  publish(topic: string, data: string | ArrayBufferView | ArrayBuffer): void | Promise<void>
}

/**
 * The request-context subset the `upgrade()` guard sees - the same lazy accessors a route handler's
 * `c` has (cookies/headers/env are read straight off the upgrade request). Structurally a slice of the
 * core `RawContext`, so the real context object satisfies it.
 */
export interface WebSocketContext<Env = unknown> {
  readonly req: Request
  readonly params: Record<string, string>
  readonly query: unknown
  readonly cookies: Readonly<Record<string, string>>
  readonly env: Env
  readonly signal: AbortSignal
  readonly waitUntil: (promise: Promise<unknown>) => void
  boundedBody(maxBytes?: number): Promise<Uint8Array>
  boundedJson<T = unknown>(maxBytes?: number): Promise<T>
}

/** A WebSocket route's lifecycle. All callbacks optional; only `message` is needed for an echo. */
export interface WebSocketHandler<
  Data = unknown,
  Env = unknown,
  Schema extends StandardSchemaV1 | undefined = undefined,
  Send extends StandardSchemaV1 | undefined = undefined,
  Extra = unknown,
> {
  /**
   * Cross-site WebSocket hijacking (CSWSH) guard - checked BEFORE `upgrade()`. A browser does not
   * apply CORS to WebSocket handshakes and DOES send the page's cookies, so without an Origin check
   * any site can open an authenticated socket to your app. Set this to lock the route to known
   * origins: a string allow-list (exact `Origin` header match) or a predicate. A request whose
   * `Origin` doesn't match (or is absent, for the allow-list form) is rejected with `403` before any
   * per-connection work.
   *
   * **When omitted, the default is same-origin:** a cross-origin BROWSER handshake (an `Origin` header
   * whose host differs from the request's) is rejected with `403`. Non-browser clients (no `Origin`) and
   * same-origin browsers pass. Set this to allow specific cross-origin clients, or `() => true` for a
   * genuinely public socket. Non-browser clients can spoof `Origin`, so this is a browser-CSWSH defense,
   * not authentication - pair it with auth in `upgrade()`.
   */
  allowedOrigins?: ReadonlyArray<string> | ((origin: string | null) => boolean)
  /**
   * The capability ids this socket's code may reach, exactly as an HTTP route's `capabilities`.
   * `nifra capabilities check` compares them with the effects reachable from the module that
   * registers the socket. The handshake context carries the guard, so a runtime beacon in `upgrade()`
   * (or one that keeps `c`) fails closed on an undeclared capability.
   */
  capabilities?: readonly string[]
  /**
   * Runs in the HTTP request context **before** the upgrade, last in the chain an HTTP `GET` to the
   * same path runs: after {@link allowedOrigins}, then the `authenticate()` stages, `derive`s and
   * `beforeHandle`s registered before this route, any of which can refuse the handshake. `c` carries
   * what they derived. Return the initial per-connection `data` (→ `ws.data`), or a `Response` or
   * `status(...)` to **reject** the upgrade (the client never connects). Omit to accept with
   * `data: undefined`. A thrown `Response` rejects with it; any other throw goes to the route's
   * `onError` hooks, then a flat 500.
   */
  upgrade?(c: WebSocketContext<Env> & Extra): MaybePromise<Data | Response | StatusResponse>
  /**
   * Contract-first messages: a Standard Schema (`t`, zod, valibot, …) validating each **inbound** frame.
   * Text frames are parsed as JSON first. When set, `message` receives the validated, typed value; a
   * non-JSON or schema-invalid frame is routed to `onInvalidMessage` (or dropped if that's omitted).
   */
  messageSchema?: Schema
  /**
   * The **outbound** frame contract (server → client), a Standard Schema. Purely type-level: it types
   * the frames the typed client's `.ws()` handle receives, and documents what this route pushes. The
   * server does NOT runtime-validate its own sends by default - the inbound `messageSchema` guards the
   * trust boundary; outbound honesty is the handler author's code. Set {@link validateSend} to opt into
   * a synchronous runtime check of JSON text/UTF-8 binary frames.
   */
  sendSchema?: Send
  /**
   * Opt-in runtime enforcement for {@link sendSchema}. Invalid JSON, schema failures, and async
   * validators are dropped before the native socket's `send()` runs and reported to `error()` when it
   * exists. This is a development/contract check for the server's own output, not an inbound security
   * boundary. It is off by default and requires `sendSchema` at registration.
   */
  validateSend?: boolean
  /** Decode versioned transport frames before inbound schema validation. Omit for legacy JSON. */
  transport?: {
    readonly registry: TransportCodecRegistry
    readonly maxBytes?: number
    /** Whether an inbound frame may decode to a value holding a `RegExp`. Default `false`: a
     * client-supplied pattern is code (catastrophic backtracking stalls the event loop), so such a
     * frame is treated as invalid. */
    readonly acceptRegExp?: boolean
  }
  open?(ws: NifraWebSocket<Data>): MaybePromise<void>
  message?(ws: NifraWebSocket<Data>, data: WsMessageInput<Schema>): MaybePromise<void>
  /** Inbound frame that failed JSON parse or `messageSchema` validation (only fires when a schema is
   * set). `raw` is the original frame; `issues` are the Standard Schema issues (one synthetic issue for
   * a JSON parse failure). Omit to silently drop invalid frames. */
  onInvalidMessage?(
    ws: NifraWebSocket<Data>,
    issues: ReadonlyArray<StandardIssue>,
    raw: WebSocketData,
  ): MaybePromise<void>
  /** The connection closed. `code` and `reason` are the server's own close when it closed first
   * (`ws.close()`, or 1009 for a message over the cap), the peer's when the peer did, and 1006 when
   * the connection dropped without a close frame. */
  close?(ws: NifraWebSocket<Data>, code: number, reason: string): MaybePromise<void>
  /** Fires when a backpressured socket becomes writable again (native transports that track queued bytes). */
  drain?(ws: NifraWebSocket<Data>): MaybePromise<void>
  error?(ws: NifraWebSocket<Data>, error: unknown): MaybePromise<void>
  /** Per-route RFC 7692 `permessage-deflate` override on native transports that support it. */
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

/**
 * The outcome of `app.resolveWebSocketUpgrade(req)` - for serving adapters:
 * - `pass` - not a WS upgrade for a registered WS route; handle as a normal HTTP request.
 * - `reject` - a WS route matched but `upgrade()` rejected (or the path was malformed); return `response`.
 * - `upgrade` - perform the runtime upgrade, then dispatch the native socket's events to `handler`,
 *   seeding `ws.data` with `data`.
 */
export type WebSocketUpgradeOutcome =
  | { readonly kind: "pass" }
  | { readonly kind: "reject"; readonly response: Response }
  | {
      readonly kind: "upgrade"
      readonly handler: WebSocketHandler
      readonly data: unknown
      /** The app's topic adapter - the adapter wires `ws.subscribe` + close-cleanup to it. */
      readonly pubsub: TopicAdapter
      /** The installed runtime's {@link attachWebSocket}, carried on the outcome so an adapter can wire
       * a standard socket without a static import of the WS implementation (which would defeat the
       * `.use(websocket())` tree-shaking). `@nifrajs/workers` may import `attachWebSocket` directly instead. */
      readonly attach: WsAttach
      readonly maxPayloadBytes?: number
      /** Builds `ws.send` over an adapter's native send, enforcing the route's {@link
       * WebSocketHandler.validateSend}. Set on every outcome a nifra app produces; an adapter that
       * wires its own sockets instead of calling `attach` (Node, Deno) builds `send` with it. */
      readonly sender?: WsSender
    }

/** The send-builder the upgrade outcome carries (the installed runtime's `sender`). */
export type WsSender = (
  handler: WebSocketHandler,
  send: (payload: string | ArrayBufferView | ArrayBuffer) => void,
  onError: (error: unknown) => void,
) => (payload: string | ArrayBufferView | ArrayBuffer) => void

/** The socket-wiring signature the upgrade outcome carries (the installed runtime's `attach`). */
export type WsAttach = (
  socket: StandardWebSocket,
  handler: WebSocketHandler,
  data: unknown,
  options: { openNow: boolean; pubsub: TopicAdapter; maxPayloadBytes?: number | undefined },
) => NifraWebSocket

/**
 * A standard server-side `WebSocket` - the half returned by Deno's `Deno.upgradeWebSocket` and the
 * Workers `WebSocketPair`. {@link attachWebSocket} wires one to a nifra handler, so the Deno and Workers
 * bridges share all the dispatch/normalization/error-isolation logic (only the upgrade call differs).
 */
export interface StandardWebSocket {
  send(data: string | ArrayBufferView | ArrayBuffer): void
  close(code?: number, reason?: string): void
  readonly readyState: number
  binaryType?: string
  addEventListener(type: string, listener: (event: never) => void): void
}
