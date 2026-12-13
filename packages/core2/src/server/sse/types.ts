/** One SSE frame. Every field is optional; `data` may be multi-line (emitted as multiple `data:` lines). */
export interface SSEMessage {
  readonly data?: string
  readonly event?: string
  readonly id?: string
  /** Client reconnection delay hint, ms (coerced to an integer). */
  readonly retry?: number
  /** A `: comment` line (e.g. a keep-alive ping). */
  readonly comment?: string
}

/** The stream handed to the `run` callback. */
export interface SSEStream {
  /**
   * Enqueue an event frame. No-op once the stream is closed, including after a client that fell
   * more than `maxBufferedBytes` behind was dropped.
   */
  send(message: SSEMessage): void
  /** End the stream now. */
  close(): void
  /** Aborts when the stream ends - use it to tear down subscriptions and loops. */
  readonly signal: AbortSignal
}

/** Minimal context shape `sse` needs - the live request, for its client-disconnect signal. */
export interface SSEContext {
  readonly req: Request
}

export interface SSEInit {
  readonly status?: number
  // Derived from the `Headers` constructor so we don't depend on the DOM lib's `HeadersInit`
  // (core is DOM-free for edge-safety).
  readonly headers?: ConstructorParameters<typeof Headers>[0]
  /**
   * Send a `: ` comment ping every N ms. There is no default: without it a quiet stream sends no
   * bytes. That keeps a proxy from dropping the connection, and it keeps a Bun server from closing
   * it: Bun cuts a connection that moves no bytes for the idle timeout (`idleTimeoutSec` of
   * `listen()`, `idleTimeout` of `Bun.serve`; 10 seconds by default), so on Bun use an interval
   * well under the timeout you run with. Under `listen()`, `withIdleTimeout` from
   * `@nifrajs/core/idle-timeout` holds one stream's connection open instead. `app.fetch` has no
   * listener, so a test through it never sees the cut.
   */
  readonly keepAlive?: number
  /**
   * Bytes of sent events one client may leave unread, default 1 MiB. Past it the client is dropped:
   * `signal` aborts, the queued frames are released, and later sends are no-ops, so a reader that
   * stalls cannot hold server memory without limit. Raise it for a burst larger than this sent before
   * the client can read. A single frame over the cap is also refused; `Infinity` turns the limit off.
   */
  readonly maxBufferedBytes?: number
}

export const DEFAULT_MAX_BUFFERED_BYTES = 1024 * 1024

/**
 * The stream handed to an `app.sse()` handler: `send` takes the route's TYPED event payload and
 * serializes it (JSON) into the SSE `data:` field - the compile-time half of the `sse` contract.
 */
export interface TypedSSEStream<Event> {
  /** Send one typed event. `init` sets the optional SSE frame fields (`event`, `id`, `retry`). */
  send(event: Event, init?: Pick<SSEMessage, "event" | "id" | "retry">): void
  /** Send a `: comment` line (e.g. an explicit ping). */
  comment(text: string): void
  /** End the stream now. */
  close(): void
  /** Aborts when the stream ends - use it to tear down subscriptions and loops. */
  readonly signal: AbortSignal
}
