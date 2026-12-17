import type { RequestPath, RouteInfo, Server, StandardSchemaV1 } from "@nifrajs/core/server"
import type { Jsonify } from "./jsonify.ts"
import type { Result } from "./result.ts"

/** Extract the accumulated route registry from a server's type (`typeof app`), ignoring its middleware context. */
export type RegistryOf<App> =
  App extends Server<infer R, infer _Ctx>
    ? R
    : App extends { readonly "~nifraEdgeRoutes": infer Routes }
      ? Routes
      : never

// --- per-method call signature ---

/**
 * The `query` option's type for a route that declares NO `query` schema. It's a descriptive string
 * literal, so passing query params to such a route fails with an error that READS OUT the fix -
 * `Type '{ page: string }' is not assignable to type 'add a `query` schema…'` - instead of the opaque
 * `not assignable to type 'never'`. The error surfaces at the call site; the fix is at the route.
 */
type QueryNotTyped =
  "add a `query` schema to this route - `{ query: z.object({ … }) }` - so the typed client can accept query params here"

type CallOptions<I extends RouteInfo> = {
  query?: [I["query"]] extends [never] ? QueryNotTyped : I["query"]
  headers?: Record<string, string>
  signal?: AbortSignal
}

/** Response metadata is a status map, so an explicitly bodyless status must keep its `undefined`
 * value instead of being treated like an omitted object property by the general `Jsonify` helper. */
type JsonifyResponses<T> = T extends object ? { [K in keyof T]: Jsonify<T[K]> } : never

/** Where a verb's body goes: slot 0 for POST/PUT/PATCH/QUERY, `options.body` for DELETE, nowhere else. */
type BodySlot<M extends string> = M extends "POST" | "PUT" | "PATCH" | "QUERY"
  ? "positional"
  : M extends "DELETE"
    ? "option"
    : "none"

/**
 * A terminal method call. The shape is **verb-aware** so the runtime can read
 * args unambiguously with no route info: body-verbs (POST/PUT/PATCH/QUERY) always take
 * the body positionally Eden-style (typed `undefined` when the route has no body
 * schema, so it's still slot 0); GET/DELETE/HEAD take only options, and a DELETE
 * whose route declares a body schema requires it as `options.body`. Returns a
 * `Result` whose data is the handler's output as it arrives over the wire
 * (`Jsonify`).
 */
type MethodCall<
  I extends RouteInfo,
  Slot extends "positional" | "option" | "none",
> = Slot extends "positional"
  ? [I["body"]] extends [never]
    ? (
        body?: undefined,
        options?: CallOptions<I>,
      ) => Promise<
        Result<Jsonify<I["output"]>, Jsonify<I["errors"]>, JsonifyResponses<I["responses"]>>
      >
    : (
        body: I["body"],
        options?: CallOptions<I>,
      ) => Promise<
        Result<Jsonify<I["output"]>, Jsonify<I["errors"]>, JsonifyResponses<I["responses"]>>
      >
  : Slot extends "option"
    ? [I["body"]] extends [never]
      ? (
          options?: CallOptions<I>,
        ) => Promise<
          Result<Jsonify<I["output"]>, Jsonify<I["errors"]>, JsonifyResponses<I["responses"]>>
        >
      : (
          options: CallOptions<I> & { body: I["body"] },
        ) => Promise<
          Result<Jsonify<I["output"]>, Jsonify<I["errors"]>, JsonifyResponses<I["responses"]>>
        >
    : (
        options?: CallOptions<I>,
      ) => Promise<
        Result<Jsonify<I["output"]>, Jsonify<I["errors"]>, JsonifyResponses<I["responses"]>>
      >

// --- typed SSE subscriptions ---

/** The SSE event payload of a route (from `app.sse()`'s `sse` schema); `never` for ordinary routes. */
type SseOf<I> = I extends { sse: infer E } ? ([E] extends [never] ? never : E) : never

export interface SubscribeOptions<I extends RouteInfo> {
  query?: [I["query"]] extends [never] ? QueryNotTyped : I["query"]
  headers?: Record<string, string>
  /** Abort to close the subscription (same effect as calling `close()`). */
  signal?: AbortSignal
  /**
   * Reconnect after a dropped/errored stream. Default `true` for a GET stream (EventSource semantics,
   * so a proxy closing an idle feed doesn't silently kill it) and `false` for one that posts a body,
   * since a reconnect sends the body again. A FINITE stream should pass `false` so a clean
   * server-side end completes the subscription instead of replaying it. Delays follow exponential
   * backoff with jitter, honoring the server's `retry:` hint when sent.
   */
  reconnect?: boolean | { baseDelayMs?: number; maxDelayMs?: number }
  /** Stream-level failures (network drop, non-2xx, bad JSON). Reconnection continues regardless. */
  onError?: (error: unknown) => void
  /** The stream ended and no reconnect will follow (clean end with `reconnect: false`, or closed). */
  onClose?: () => void
}

export interface Subscription {
  /** Stop the subscription: aborts the live stream and cancels any pending reconnect. */
  close(): void
  /** `using sub = client.x.subscribe(...)`: the same as `close()`. A runtime without `Symbol.dispose` needs a polyfill first. */
  [Symbol.dispose](): void
}

type SubscribeCall<I extends RouteInfo> = (
  onEvent: (event: Jsonify<SseOf<I>>) => void,
  options?: SubscribeOptions<I>,
) => Subscription

/** A POST stream's `.subscribe()`: the route's body is required and is posted on every connect. */
type SubscribeBodyCall<I extends RouteInfo> = (
  onEvent: (event: Jsonify<SseOf<I>>) => void,
  options: SubscribeOptions<I> & { body: I["body"] },
) => Subscription

/** Routes declared via `app.sse()` grow a `.subscribe()` beside their verbs; one whose schema
 * declares a body is a POST route, and its `.subscribe()` takes that body. */
type SseMethods<MethodMap> = (MethodMap extends { GET: infer G }
  ? [SseOf<G>] extends [never]
    ? unknown
    : { subscribe: SubscribeCall<G & RouteInfo> }
  : unknown) &
  (MethodMap extends { POST: infer P }
    ? [SseOf<P>] extends [never]
      ? unknown
      : { subscribe: SubscribeBodyCall<P & RouteInfo> }
    : unknown)

// --- typed WebSocket handles ---

/** The WS frame contract of a route (from `app.ws()`'s schemas); `never` for ordinary routes. */
type WsOf<I> = I extends { ws: infer W extends { in: unknown; out: unknown } } ? W : never

/** `Out` is what the handle delivers: a `validateReceive` schema must produce that type. */
export interface WsCallOptions<Out = unknown> {
  /** Sent on the handshake URL as an HTTP call sends it: an array repeats its key once per item,
   * and an `undefined` value is left out. */
  query?: Record<
    string,
    string | number | boolean | readonly (string | number | boolean)[] | undefined
  >
  /** WebSocket subprotocols. A browser handshake cannot carry custom headers - authenticate via
   * `upgrade()` reading cookies/query/subprotocol, not an Authorization header. */
  protocols?: string | string[]
  /** Abort to close the socket (same effect as calling `close()`). */
  signal?: AbortSignal
  /** Socket-level failures (connection refused, abnormal close), and frames `validateReceive` refuses. */
  onError?: (error: unknown) => void
  /** Maximum pending incoming messages per iterator and per validation queue, including the frame
   * being validated. Default 256. An overrun ends that iterator or closes the socket if validation
   * fell behind. Both report through `onError`. */
  maxPendingMessages?: number
  /**
   * Check every received frame against this schema - the route's `sendSchema`, imported from the
   * module that declares it (the typed client carries the contract's types, not its schemas). A frame
   * that fails is not delivered: `onError` gets a `TypeError` naming the issues, with the frame as its
   * `cause`. Frames are still delivered in the order they arrived, an async schema included.
   */
  validateReceive?: StandardSchemaV1<unknown, Out>
}

/**
 * A live typed WebSocket connection to an `app.ws()` route. `send` accepts the route's
 * `messageSchema` input type (validated server-side at the trust boundary); received frames are
 * typed from its `sendSchema` and JSON-parsed. Binary frames are not part of the typed contract
 * and are ignored by `messages()`/`onMessage` - use `raw` for them.
 */
export interface WsHandle<In, Out> {
  /** Send one typed frame (JSON-encoded). Queued until the socket opens, so it never throws. */
  send(message: In): void
  /** Async-iterate incoming typed frames. Drains on socket close. An abort or queue overrun ends
   * this iterator and discards its buffered messages. */
  messages(options?: { signal?: AbortSignal }): AsyncIterableIterator<Out>
  /** Callback form of {@link messages}; returns an unsubscribe. */
  onMessage(callback: (message: Out) => void): () => void
  /** Resolves when the socket is open (rejects on a connect failure). */
  readonly opened: Promise<void>
  close(code?: number, reason?: string): void
  /** `using socket = client.x.ws()`: closes with the default code, as `close()` does. A runtime without `Symbol.dispose` needs a polyfill first. */
  [Symbol.dispose](): void
  /** The underlying socket, for anything off the typed contract (binary frames, bufferedAmount…). */
  readonly raw: WebSocket
}

type WsCall<I extends RouteInfo> = (
  options?: WsCallOptions<Jsonify<WsOf<I>["out"]>>,
) => WsHandle<WsOf<I>["in"], Jsonify<WsOf<I>["out"]>>

/** Routes declared via `app.ws()` (pseudo-method `"WS"`) grow a `.ws()` handle. */
type WsMethods<MethodMap> = MethodMap extends { WS: infer G }
  ? [WsOf<G>] extends [never]
    ? unknown
    : { ws: WsCall<G & RouteInfo> }
  : unknown

type Methods<MethodMap> = {
  [M in Exclude<keyof MethodMap, "WS"> as M extends "QUERY"
    ? "$query"
    : Lowercase<M & string>]: MethodCall<MethodMap[M] & RouteInfo, BodySlot<M & string>>
} & SseMethods<MethodMap> &
  WsMethods<MethodMap>

// --- reserved proxy keys ---

/**
 * Property names the runtime proxy intercepts BEFORE path resolution (`resolveSegment` and the
 * `then` guard in `createProxy`, ./client.ts). A route whose path contains a static segment
 * spelling one of these can never be reached by PROPERTY ACCESS: the access resolves to the
 * reserved behavior (verb call, `.subscribe()`, `.ws()`, root `index`, thenable guard) instead of
 * extending the path. The typed spelling for such a segment is a call on the parent node
 * (`SegmentCall` below). Verbs are intercepted case-insensitively; the rest match exactly.
 * Kept in lockstep with the runtime's `HTTP_VERBS` set.
 */
type ReservedVerbKey = "get" | "post" | "put" | "patch" | "delete" | "head" | "options"
type ReservedExactKey = "subscribe" | "ws" | "index" | "then" | "$query"

/**
 * What a reserved-named segment resolves to instead of a route node, so the collision is a
 * compile error whose message reads out the fix - not a runtime `TypeError` on a path the
 * type system claimed was fine. The typed spelling for the same route is a CALL on the parent
 * node (see `SegmentCall`); `nifra check` reports the collision at the route definition
 * (NF-C018) with the same guidance.
 */
interface ReservedSegmentCollision<Seg extends string> {
  readonly "~nifra-reserved-segment": `route segment '${Seg}' collides with a reserved client proxy key (get/post/put/patch/delete/head/options/subscribe/ws/index/then/$query) and cannot be reached by property access - call the parent node with the segment instead, parent("${Seg}").verb(), or rename the segment`
}

type IsReservedSeg<Seg extends string> = Seg extends ReservedExactKey
  ? true
  : Lowercase<Seg> extends ReservedVerbKey
    ? true
    : false

// --- path-tree construction over the registry ---

type Sub<R, Prefix extends string> = Extract<keyof R, `${Prefix}/${string}`>

type NextSeg<
  Prefix extends string,
  Path extends string,
> = Path extends `${Prefix}/${infer Seg}/${string}`
  ? Seg
  : Path extends `${Prefix}/${infer Seg}`
    ? Seg
    : never

type NextSegs<R, Prefix extends string> = {
  [P in Sub<R, Prefix> & string]: NextSeg<Prefix, P>
}[Sub<R, Prefix> & string]

/**
 * What a request carries in place of one route segment: a static segment is itself, `:id` and
 * `*path` are any `string`, and a segment that is part literal, part parameter keeps its literal
 * text - `:name.json` is `` `${string}.json` ``. Read with the router's own rules, so a name ends
 * where the router ends it and a constraint is not part of the text.
 */
type SegText<Seg extends string> = RequestPath<`/${Seg}`> extends `/${infer Text}` ? Text : never

// A segment is static when its text is the segment, a param when its text is any string (a whole
// `:name`, with or without a constraint, or a wildcard), and mixed otherwise.
type SegKind<Seg extends string> = string extends Seg
  ? "static"
  : SegText<Seg> extends Seg
    ? "static"
    : string extends SegText<Seg>
      ? "param"
      : "mixed"

// The root's empty segment (``) is never a child.
type SegsOf<Seg extends string, Kind extends string> = Seg extends ""
  ? never
  : SegKind<Seg> extends Kind
    ? Seg
    : never

type StaticSegs<R, Prefix extends string> = SegsOf<NextSegs<R, Prefix>, "static">
type ParamSeg<R, Prefix extends string> = SegsOf<NextSegs<R, Prefix>, "param">
type MixedSegs<R, Prefix extends string> = SegsOf<NextSegs<R, Prefix>, "mixed">

// `unknown` (not `{}`/`never`) is the intersection identity, so empty branches
// don't poison the node - and we never `Prettify` the node (it would strip the
// param call-signature and trip TS2456 on the recursion).
type MethodsAt<R, Prefix extends string> = Prefix extends keyof R ? Methods<R[Prefix]> : unknown

type StaticChildren<R, Prefix extends string> = {
  [Seg in StaticSegs<R, Prefix> & string]: IsReservedSeg<Seg> extends true
    ? ReservedSegmentCollision<Seg>
    : TreatyNode<R, `${Prefix}/${Seg}`>
}

/**
 * The call for one param segment. A constraint is not part of the name: `:id{[0-9]+}` is called
 * with `{ id }`, and the node below is the route as it was registered.
 */
type ParamCall<
  R,
  Prefix extends string,
  Seg extends string,
> = Seg extends `:${infer Name}{${string}}`
  ? (params: Record<Name, string>) => TreatyNode<R, `${Prefix}/${Seg}`>
  : Seg extends `:${infer Name}`
    ? (params: Record<Name, string>) => TreatyNode<R, `${Prefix}/${Seg}`>
    : Seg extends `*${infer Name}`
      ? (params: Record<Name extends "" ? "*" : Name, string>) => TreatyNode<R, `${Prefix}/${Seg}`>
      : never

/** One callable carrying every signature in a union of functions. */
type EveryCall<Calls> = (Calls extends unknown ? (call: Calls) => void : never) extends (
  call: infer All,
) => void
  ? All
  : never

// One position can hold several param routes (`:id{[0-9]+}` beside `:slug`, or a param beside a
// wildcard). Each gets its own signature, picked by the name in the argument - so routes that share
// a position should not share a name, or the first one's types answer for both.
type ParamChild<R, Prefix extends string> = [ParamSeg<R, Prefix>] extends [never]
  ? unknown
  : EveryCall<ParamCall<R, Prefix, ParamSeg<R, Prefix>>>

/**
 * The call spelling for a static child segment: `api("users").get()` is `api.users.get()`.
 *
 * This is the ONLY spelling that can reach a reserved-named segment - property access resolves the
 * reserved key first - but it is typed for EVERY static segment, not just the colliding ones. The
 * runtime has always behaved this way: the apply trap appends any scalar argument as one literal
 * path segment, the same path params take. Typing it narrowly made the escape itself a moving
 * target, because which segments collide is decided by the reserved set, and that set can grow. A
 * call site written as `api("users")` keeps compiling if `users` is ever reserved; the same site
 * written as `api.users` would not. Widening this costs one call signature and removes a whole
 * class of future break.
 *
 * Placed after `ParamChild` in the node intersection, so on a node with both, an object argument
 * resolves to the param signature and a string literal falls through to this one - matching the
 * runtime, which reads an object as a param bag and a scalar as the segment itself.
 */
type SegmentCall<R, Prefix extends string> = [StaticSegs<R, Prefix>] extends [never]
  ? unknown
  : <S extends StaticSegs<R, Prefix> & string>(segment: S) => TreatyNode<R, `${Prefix}/${S}`>

type MixedCall<R, Prefix extends string, Seg extends string> = Seg extends unknown
  ? (segment: SegText<Seg>) => TreatyNode<R, `${Prefix}/${Seg}`>
  : never

/**
 * The call for a segment that is part literal, part parameter. It has no single param to name, so
 * it takes the segment as it appears in the request: `/files/:name.json` is
 * `api.files("report.json")`, `/v:major.:minor` is `api("v1.2")`. The argument's type is the
 * segment's literal text around any string, so `api.files("report.txt")` does not compile.
 *
 * Placed last in the node intersection. A segment the registry declares as static resolves to
 * `SegmentCall` first - `api.files("index.json")` is the static `/files/index.json` when there is
 * one, which is also the route the server picks. Two mixed segments at one position that accept the
 * same text resolve to whichever was registered first.
 */
type MixedChild<R, Prefix extends string> = [MixedSegs<R, Prefix>] extends [never]
  ? unknown
  : EveryCall<MixedCall<R, Prefix, MixedSegs<R, Prefix>>>

type TreatyNode<R, Prefix extends string> = MethodsAt<R, Prefix> &
  StaticChildren<R, Prefix> &
  ParamChild<R, Prefix> &
  SegmentCall<R, Prefix> &
  MixedChild<R, Prefix>

// The root path "/" is reached as `api.index.get()` (Eden convention).
type RootIndex<R> = "/" extends keyof R ? { readonly index: Methods<R["/"]> } : unknown

/**
 * The Eden-style proxy type for a route registry - the shared core used by both
 * `Treaty<App>` (coupled, from `typeof app`) and `client(contract, url)`
 * (decoupled, from a contract's `RegistryFor`).
 */
export type TreatyFromRegistry<R> = TreatyNode<R, ""> & RootIndex<R>

/**
 * The Eden-style proxy type for a server. Use a named alias for readable errors:
 *
 *   type App = typeof app
 *   const api: Treaty<App> = client<App>("http://localhost:3000")
 *   await api.users({ id: "1" }).get()      // GET /users/:id
 *   await api.users.post({ name: "Ada" })   // POST /users  (body positional)
 *   await api.index.get()                   // GET /
 */
export type Treaty<App> = TreatyFromRegistry<RegistryOf<App>>
