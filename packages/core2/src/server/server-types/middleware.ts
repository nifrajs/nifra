import type { Context, Platform } from "../context.ts"
import type {
  NodeRequestHook,
  NodeResponseBodyHook,
  NodeResponseHook,
  RenderBodyHook,
  ResponseBodyHook,
  ResponseHeadersHook,
} from "../node-outcome-hook.ts"
import type { MaybePromise, OnRequestResult } from "../request-types.ts"

/**
 * A bundle of lifecycle hooks applied together via {@link Server.use} - the unit
 * `@nifrajs/middleware` ships (cors, security headers, rate-limit). Every hook is
 * optional and wired to its lifecycle point. Middleware carrying a portable response tier must be
 * marked with `withResponseObserver()` from `@nifrajs/core/response-observer`, or the server must
 * install `responseObserver()` before the bundle is applied. Middleware is context-agnostic (sees
 * the base `Context`); `use` does no context-type merging - the full type-merging
 * plugin system is deferred, and `.use` is reserved as its future entry point.
 */
export interface Middleware {
  readonly name?: string
  readonly onRequest?: (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
  /** Allocation-light Node equivalent of `onRequest` for header-only hooks. */
  readonly onNodeRequest?: NodeRequestHook
  readonly around?: <T>(context: Context, next: () => MaybePromise<T>) => MaybePromise<T>
  readonly beforeHandle?: (context: Context) => MaybePromise<unknown>
  readonly afterHandle?: (result: unknown, context: Context) => MaybePromise<unknown>
  readonly onResponse?: (response: Response, req: Request) => MaybePromise<Response>
  /**
   * Header-only equivalent of `onResponse` for the Node-direct serializer. It is used only when every
   * response hook in the app supplies this paired native implementation; arbitrary response transforms
   * continue through the Web Response path.
   */
  readonly onNodeResponse?: NodeResponseHook
  /**
   * Response headers with NO per-request decision behind them. Declared here instead of written by a
   * hook, they are folded into response construction, so a bundle that only sets static headers does
   * not cost the app its fused/native lanes (see {@link Server.responseHeaders}). They are defaults:
   * anything the request produced wins. Reach for `onResponseHeaders` the moment a value depends on
   * the request, the route, or the response.
   */
  readonly responseHeaders?: Readonly<Record<string, string>>
  /**
   * PORTABLE header-only response hook - the recommended shape when the middleware only reads or
   * writes headers. One implementation runs on every runtime: inside the Web `onResponse` walk
   * against the response's own `Headers`, and on Node as a self-paired native hook against the
   * outcome record - so it never forces the Node adapter off its direct writer. Use `onResponse` +
   * an optional `onNodeResponse` twin only when the hook must see a real `Response`.
   */
  readonly onResponseHeaders?: ResponseHeadersHook
  /** Allocation-light Node-direct twin for a portable header-only hook; keep its wire semantics identical. */
  readonly onNodeResponseHeaders?: NodeResponseHook
  /**
   * PORTABLE post-serialization body hook - the payload tier. Receives the final
   * framework-serialized bytes (already resident on every runtime; no stream is drained) plus the
   * header view and status, and may return replacement bytes. Raw handler-returned `Response`s
   * (proxies, SSE, streamed SSR) are skipped by contract - transforming those needs `onResponse`.
   */
  readonly onResponseBody?: ResponseBodyHook
  /** Allocation-light Node-direct twin for a portable body hook; keep its wire semantics identical. */
  readonly onNodeResponseBody?: NodeResponseBodyHook
  /**
   * A synchronous fast path for `onResponseBody`, taken when the framework renders a value a handler
   * returned: one `Response` is built from its result instead of two. Only for a hook that is
   * idempotent on its own output (a reply it rendered with new bytes skips the hook on the Web
   * path, and any other pass over it must find nothing left to do). It applies only while this hook is the first response hook of the app, so
   * nothing registered before it can have run first, and not on a response carrying `c.set` headers,
   * cookies, static response headers, or the idempotency plugin. A throw is logged and declines the fast path for the next 100,000
   * replies: `onResponseBody` then handles them and fails through the response pipeline, as it always has.
   */
  readonly renderBody?: RenderBodyHook
  /**
   * Response transform for untagged/raw responses (streams, proxied fetches, and framework errors).
   * Framework-serialized payloads use `onResponseBody` and remain on the Node direct lane.
   */
  readonly onResponseRaw?: (response: Response, req: Request) => MaybePromise<Response>
  readonly onResponseFinalized?: (outcome: ResponseFinalization, req: Request) => MaybePromise<void>
  readonly onError?: (error: unknown, context: Context) => MaybePromise<unknown>
}

/** The terminal response-pipeline outcome observed after every transforming `onResponse` hook. */
export interface ResponseFinalization {
  /** The final response, or the last response available when a transformation failed. */
  readonly response: Response
  /** A response-hook failure. Terminal observers run fail-open before the error is rethrown. */
  readonly error?: unknown
}
