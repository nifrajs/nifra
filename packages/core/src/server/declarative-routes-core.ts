import { RouteConfigError } from "@nifrajs/kit/errors"
import { type Method, Router } from "@nifrajs/kit/router/router"
import type { StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { RouteSchema } from "./context.ts"
import type { RouteDescriptor } from "./server-types.ts"

// What a schema offers for a slot whose values arrive as text: `@nifrajs/schema` sets it on a
// `t.object` (and any `t` schema that does not coerce) to the coercing form of the same schema.
const TEXT_SLOT = Symbol.for("nifra.schema.textSlot")

/**
 * `schema` with its `query`, `headers` and `cookies` schemas swapped for the text form each offers, or
 * `schema` itself when none offers one. A query string, header values and a `Cookie` header are
 * always text, so a schema that reads a boolean or a number there can only validate its coercing form.
 */
export function withTextSlots(schema: RouteSchema | undefined): RouteSchema | undefined {
  let out = schema
  for (const slot of ["query", "headers", "cookies"] as const) {
    const validate = out?.[slot]?.["~standard"].validate
    const form: StandardSchemaV1 | undefined = validate && Reflect.get(validate, TEXT_SLOT)
    if (form !== undefined) out = { ...out, [slot]: form }
  }
  return out
}

/**
 * A request's matched route template (`/users/:id`, never `/users/42`), or `undefined` when no route
 * serves it. The matcher is built on first use: by serving time every route is registered, so
 * `app.routes()` is complete, where building it when a plugin is applied would miss later routes.
 */
export function routeTemplateOf(app: {
  routes(): ReadonlyArray<RouteDescriptor>
}): (method: string, path: string) => string | undefined {
  let matcher: Router<string> | undefined
  return (method, path) => {
    if (matcher === undefined) {
      matcher = new Router<string>()
      for (const route of app.routes()) {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every registered route's method is one this router already accepted when the app registered it.
        matcher.add(route.method as Method, route.path, route.path)
      }
    }
    const found = matcher.find(method, path)
    return found.found ? found.payload : undefined
  }
}

export interface StaticResponseDefinition {
  readonly status: number
  readonly statusText: string
  readonly headers: Headers
}

const definitions = new WeakMap<object, StaticResponseDefinition>()

/**
 * Declare a bodyless response with fixed status and headers.
 * Caller-supplied Content-Length and Transfer-Encoding are rejected.
 */
export function staticResponse(init?: ResponseInit): () => Response {
  const normalized = new Response(null, init)
  for (const name of ["content-length", "transfer-encoding"]) {
    if (normalized.headers.has(name)) {
      throw new TypeError(`staticResponse cannot set the framing header "${name}"`)
    }
  }
  const definition: StaticResponseDefinition = Object.freeze({
    status: normalized.status,
    statusText: normalized.statusText,
    headers: new Headers(normalized.headers),
  })
  const handler = (): Response => createStaticResponse(definition)
  definitions.set(handler, definition)
  return Object.freeze(handler)
}

export function staticResponseDefinition(handler: unknown): StaticResponseDefinition | undefined {
  return typeof handler === "function" ? definitions.get(handler) : undefined
}

export function createStaticResponse(definition: StaticResponseDefinition): Response {
  return new Response(null, definition)
}

const HEADERS = { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff" }

/** A static prefix and one final `:name` segment: `/user/:id`, `/:id`. */
const LAST_PARAM = /^(?:\/[^/:*?]+)*\/:([A-Za-z_][A-Za-z0-9_]*)$/

/** The path of a request URL, query and fragment dropped. */
const pathOf = (url: string): string => {
  const start = url.indexOf("/", url.indexOf("//") + 2)
  const end = url.search(/[?#]/)
  return url.slice(start === -1 ? url.length : start, end === -1 ? url.length : end)
}

/**
 * Answer 200 with the route's final path parameter as plain text, exactly as the request spelled it:
 * percent-escapes are left in, not decoded. Pass the route's own path:
 *
 *     const USER = "/user/:id"
 *     server().get(USER, echoParam(USER))
 *
 * `/user/%41b` answers `%41b`. The path is a static prefix followed by one `:name` segment; anything
 * else throws, so the parameter is always the last segment. The answer is defined by the path given
 * here: a request that does not match it (the handler registered elsewhere) answers with the decoded
 * value, and one that does gets its final segment as sent, whatever route matched it.
 *
 * The raw spelling is the contract because a transport can then answer the route itself (uWS fills the
 * body in from the path without calling into JavaScript) and the bytes stay the same either way. Two
 * inputs are outside that: a malformed escape such as `%zz` is echoed as sent when the node-uws native
 * lane answers, and refused with 400 by ordinary routing; and a segment of only dots written as escapes
 * is read differently by each runtime's URL parser.
 */
export function echoParam(
  path: string,
): (context: {
  readonly params: Readonly<Record<string, string>>
  readonly req: Request
}) => Response {
  const name = LAST_PARAM.exec(path)?.[1]
  if (name === undefined) {
    throw new TypeError(
      `echoParam: ${JSON.stringify(path)} must be a static prefix and a final :name segment, like "/user/:id"`,
    )
  }
  // The router registers literal text as a request spells it (NFC, non-ASCII percent-encoded).
  const shape = path
    .normalize("NFC")
    .replace(/[^!-~]/gu, encodeURIComponent)
    .split("/")
  const depth = shape.length
  const handler = (context: {
    readonly params: Readonly<Record<string, string>>
    readonly req: Request
  }): Response => {
    const segments = pathOf(context.req.url).split("/")
    // Only a request for the path this handler was given has a raw segment to answer.
    const matches =
      segments.length === depth && shape.every((part, i) => i === depth - 1 || part === segments[i])
    return new Response(matches ? segments[depth - 1] : (context.params[name] ?? ""), {
      headers: HEADERS,
    })
  }
  Object.defineProperty(handler, Symbol.for("@nifrajs/core/echo-param"), { value: path })
  return Object.freeze(handler)
}

/**
 * A schema's own step around what answers a route, for a schema that changes how the answer it
 * describes is written: `t.bytes()` has every `Uint8Array` leave as base64. It sits on the schema's
 * `validate`, so a spread copy keeps it, and is read once, at registration.
 */
const ANSWER_STEP = Symbol.for("nifra.schema.answerStep")

/** The part of a request's context a step reads: the `c.json(...)` reply it made, and its value. */
export interface JsonReplyContext {
  readonly jsonReply?: Response | undefined
  readonly jsonBody?: unknown
  json(body: unknown, init?: ResponseInit): Response
}

/**
 * What can answer a route: its handler, and each hook whose return value takes the handler's place -
 * a `beforeHandle` that answers first, an `afterHandle` that replaces the answer, an `onError` that
 * answers an error. Each takes the request's context, as a `JsonReplyContext`.
 */
export interface AnswerStages {
  readonly handler: (context: never) => unknown
  readonly beforeHandle: readonly ((context: never) => unknown)[]
  readonly afterHandle: readonly ((result: unknown, context: never) => unknown)[]
  readonly onError: readonly ((error: unknown, context: never) => unknown)[]
}

export interface AnswerStep {
  /** Why the schema cannot describe a request or an event stream, and what to use there instead. */
  readonly misplaced: string
  /** `stages`, each wrapped so what it answers is written the schema's way. */
  readonly wrap: <S extends AnswerStages>(stages: S) => S
}

function stepOf(schema: object | undefined): AnswerStep | undefined {
  const validate = schema === undefined ? undefined : Reflect.get(schema, "~standard")?.validate
  return typeof validate === "function" ? Reflect.get(validate, ANSWER_STEP) : undefined
}

const REQUEST_FIELDS = ["params", "headers", "cookies", "query", "body", "sse"] as const

/** `stages` wrapped by each step its route's `response` and `errors` schemas carry. */
export function withAnswerSteps<S extends AnswerStages>(
  schema: RouteSchema | undefined,
  method: string,
  path: string,
  stages: S,
): S {
  if (schema === undefined) return stages
  for (const field of REQUEST_FIELDS) {
    const step = stepOf(schema[field])
    if (step !== undefined) {
      throw new RouteConfigError(
        "RESPONSE_ONLY_SCHEMA",
        `route ${method} ${path}, \`${field}\`: ${step.misplaced}`,
      )
    }
  }
  const steps = new Set<AnswerStep["wrap"]>()
  for (const answer of [schema.response, ...Object.values(schema.errors ?? {})]) {
    const step = stepOf(answer)
    if (step !== undefined) steps.add(step.wrap)
  }
  for (const wrap of steps) stages = wrap(stages)
  return stages
}

/**
 * Which `staticResponse()` routes a transport may answer on its own, without calling back into the app.
 *
 * Shared by Bun's native route table and by `@nifrajs/node-uws`, which carries a generated copy (it has
 * no runtime dependency on core). Everything is read through structural views so the copy needs no
 * import: `ServerView` names the fields of `Server` this module depends on, and a test pins them to the
 * real class. Reading them from the adapter keeps this logic out of every app's bundle.
 */

/** A fixed reply as `staticResponse()` records it. */
export interface StaticReplyView {
  readonly status: number
  readonly headers: Iterable<readonly [string, string]>
}

interface SegmentView {
  readonly kind: string
  readonly value?: string
}

export interface RouteView {
  readonly method: string
  readonly path: string
  readonly pattern: {
    readonly paramNames: readonly string[]
    readonly segments: readonly SegmentView[]
  }
  readonly assurance: readonly unknown[]
  readonly descriptor: { readonly capabilities?: readonly unknown[] | undefined }
  readonly entry: {
    readonly handler: unknown
    readonly staticResponse: StaticReplyView | undefined
    readonly schema: unknown
    readonly idempotent: unknown
    readonly ledgered: unknown
    readonly responseContract: unknown
    readonly derives: readonly unknown[]
    readonly authStages: readonly unknown[]
    readonly hasDecorations: boolean
    readonly beforeHandle: readonly unknown[]
    readonly afterHandle: readonly unknown[]
    readonly onError: readonly unknown[]
    readonly around: readonly unknown[]
  }
}

export interface ServerView {
  /** Set by `listen()`; `declarativeRoutes` sets it too, so nothing added later can be skipped. */
  sealed: boolean
  readonly validateHost: boolean
  readonly normalizeTarget: boolean
  readonly rejectMethodOverride: boolean
  readonly requestTimeoutMs: number
  readonly acceptInboundDeadlines: boolean
  readonly capacityGate: unknown
  readonly onRequestHooks: readonly unknown[]
  readonly onResponseHooks: readonly unknown[]
  readonly onResponseFinalizedHooks: readonly unknown[]
  readonly staticResponseHeaders: unknown
  readonly responseBodyTag: unknown
  readonly catalog: { entries(): readonly RouteView[] }
  readonly wsRoutes: readonly { readonly path: string }[]
  readonly fetchMounts: readonly { readonly path: string; readonly beforeRoutes: boolean }[]
}

/** One fixed-reply route handed to a transport that answers it natively. */
export interface DeclarativeRoute {
  /** A transport must keep POSTs with browser origin information on the ordinary path for the form check. */
  readonly method: "GET" | "POST"
  readonly path: string
  readonly status: number
  readonly headers: readonly (readonly [string, string])[]
  /** Set for an `echoParam` route: `path` ends in `:param`, and the body is that parameter's raw value. */
  readonly param?: string
}

/** Whether `app` has the fields of a nifra `Server` that this module reads. */
export function isServerView(app: object): app is ServerView {
  const catalog: unknown = Reflect.get(app, "catalog")
  return (
    typeof Reflect.get(app, "sealed") === "boolean" &&
    Array.isArray(Reflect.get(app, "onRequestHooks")) &&
    Array.isArray(Reflect.get(app, "wsRoutes")) &&
    Array.isArray(Reflect.get(app, "fetchMounts")) &&
    typeof catalog === "object" &&
    catalog !== null &&
    typeof Reflect.get(catalog, "entries") === "function"
  )
}

/** A response value skips every request callback, so every policy that could inspect it must be absent. */
export function transportMayAnswer(server: ServerView): boolean {
  return (
    !server.validateHost &&
    !server.normalizeTarget &&
    !server.rejectMethodOverride &&
    server.requestTimeoutMs === 0 &&
    !server.acceptInboundDeadlines &&
    server.capacityGate === undefined &&
    server.onRequestHooks.length === 0 &&
    server.onResponseHooks.length === 0 &&
    server.onResponseFinalizedHooks.length === 0 &&
    server.staticResponseHeaders === undefined &&
    server.responseBodyTag === undefined
  )
}

/** The route-level half of "nothing in the app can touch this route". */
function untouched(route: RouteView): boolean {
  const { entry } = route
  return (
    entry.schema === undefined &&
    entry.idempotent === undefined &&
    entry.ledgered === undefined &&
    entry.responseContract === undefined &&
    entry.derives.length === 0 &&
    entry.authStages.length === 0 &&
    !entry.hasDecorations &&
    entry.beforeHandle.length === 0 &&
    entry.afterHandle.length === 0 &&
    entry.onError.length === 0 &&
    entry.around.length === 0 &&
    route.assurance.length === 0 &&
    (route.descriptor.capabilities?.length ?? 0) === 0
  )
}

/**
 * The fixed reply of a `staticResponse()` route that nothing in the app can touch: no schema, derive,
 * auth, hook, ledger, contract, decoration, assurance or capability, and no path parameter.
 */
export function plainStaticResponse<R extends RouteView>(route: R): R["entry"]["staticResponse"] {
  return route.entry.staticResponse !== undefined &&
    route.pattern.paramNames.length === 0 &&
    untouched(route)
    ? route.entry.staticResponse
    : undefined
}

const ECHO_PARAM = Symbol.for("@nifrajs/core/echo-param")
const ECHO_HEADERS: readonly (readonly [string, string])[] = [
  ["content-type", "text/plain; charset=utf-8"],
  ["x-content-type-options", "nosniff"],
]

/**
 * The parameter name of an `echoParam()` route that nothing can touch and is registered under the very
 * path it was given, or `undefined`.
 */
function plainEchoParam(route: RouteView): string | undefined {
  const marked: unknown =
    typeof route.entry.handler === "function"
      ? Reflect.get(route.entry.handler, ECHO_PARAM)
      : undefined
  const name = route.pattern.paramNames[0]
  return marked === route.path &&
    route.entry.staticResponse === undefined &&
    route.pattern.paramNames.length === 1 &&
    route.pattern.segments[route.pattern.segments.length - 1]?.kind === "param" &&
    untouched(route)
    ? name
    : undefined
}

/** A segment the transport or router reads as more than a literal: a parameter, or part of one. */
const dynamic = (segment: string): boolean => segment.includes(":") || segment.includes("*")

/**
 * Whether one request may match both route patterns, written as paths. Errs toward `true`: a segment
 * that is a parameter, part of one, or a wildcard matches anything.
 */
function pathsMayShare(a: string, b: string): boolean {
  const left = a.split("/")
  const right = b.split("/")
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    const x = left[i] ?? ""
    const y = right[i] ?? ""
    if (x.startsWith("*") || y.startsWith("*")) return true
    if (!dynamic(x) && !dynamic(y) && x !== y) return false
  }
  return left.length === right.length
}

/** Whether a mount at `mountPath` may take a request that matches the route pattern `path`. */
function mountMayTake(mountPath: string, path: string): boolean {
  if (mountPath === "/") return true
  const mount = mountPath.split("/")
  const route = path.split("/")
  for (let i = 0; i < mount.length; i++) {
    const segment = route[i]
    if (segment === undefined) return false
    if (segment.startsWith("*")) return true
    if (!dynamic(segment) && segment !== mount[i]) return false
  }
  return true
}

/**
 * The routes a transport that matches exact raw paths itself (uWebSockets.js) can answer natively.
 * A fixed POST is listed too, but the transport must route browser origin information to the form check.
 * A route stays out when anything that route-level or app-level could observe the request applies,
 * when the transport could read its path as a pattern or the router would decode it, when a mount ahead
 * of the routes or a WebSocket handshake may share it, or, for an echoed parameter, when another route
 * may match a request it would answer: the router would pick the more specific one, the transport
 * would not.
 */
export function declarativeRoutes(server: ServerView): DeclarativeRoute[] {
  server.sealed = true
  const routes: DeclarativeRoute[] = []
  if (!transportMayAnswer(server)) return routes
  const all = server.catalog.entries()
  for (const route of all) {
    const { method } = route
    if (method !== "GET" && method !== "POST") continue
    const reply = plainStaticResponse(route)
    const param = reply === undefined && method === "GET" ? plainEchoParam(route) : undefined
    if (
      (reply === undefined) === (param === undefined) ||
      // A bodyless status carries no Content-Length, which a fixed reply would add.
      (reply !== undefined &&
        (reply.status < 200 ||
          reply.status === 204 ||
          reply.status === 205 ||
          reply.status === 304))
    ) {
      continue
    }
    // The transport matches the raw target: a character it would read as a pattern, or that the router
    // decodes, keeps the route with the router. An echo route's last segment is the one `:name`.
    const fixedPath =
      param === undefined ? route.path : route.path.slice(0, route.path.lastIndexOf("/"))
    if (
      !/^(\/[^:*%?#\\/]+)*\/?$/.test(fixedPath) ||
      (param !== undefined && route.path !== `${fixedPath}/:${param}`) ||
      server.fetchMounts.some(
        (mount) => mount.beforeRoutes && mountMayTake(mount.path, route.path),
      ) ||
      server.wsRoutes.some((socket) => pathsMayShare(socket.path, route.path)) ||
      (param !== undefined &&
        all.some((other) => other.path !== route.path && pathsMayShare(other.path, route.path)))
    ) {
      continue
    }
    if (param !== undefined) {
      routes.push({
        method,
        path: route.path,
        status: 200,
        headers: [...ECHO_HEADERS],
        param,
      })
    } else if (reply !== undefined) {
      routes.push({
        method,
        path: route.path,
        status: reply.status,
        headers: [...reply.headers],
      })
    }
  }
  return routes
}
