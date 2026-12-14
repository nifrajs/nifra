/**
 * `@nifrajs/web/fn` - server functions: write a function, call it from a component.
 *
 * ## Every server function is a public endpoint
 *
 * This is the first thing to internalise, because the API deliberately reads like a local call. A
 * mounted function is an HTTP route anyone can POST to, with arguments entirely under the caller's
 * control. Its id has to be in the client bundle for the browser to call it, so there is no obscurity
 * to lean on. Treat one exactly as you would a hand-written `app.post`.
 *
 * What follows from that, and what this module does about it:
 *
 *   - **Input is validated, always.** `input` is not optional decoration; without a schema a function
 *     takes no arguments at all. Unvalidated arguments on a public endpoint are mass assignment.
 *   - **`application/json` only.** A cross-origin HTML form can only send urlencoded, multipart or
 *     text/plain, so requiring JSON forces a CORS preflight the browser blocks. Both alternatives were
 *     measured rather than assumed: a body schema alone still accepts a cross-origin urlencoded form
 *     (200, attacker-controlled fields), and `c.boundedJson` alone accepts the `text/plain` trick where
 *     a form's `name=value` is crafted to parse as JSON. Neither is sufficient by itself.
 *   - **Same-origin only.** A present `Origin` must match the request's own host. Defence in depth
 *     behind the JSON requirement, and it costs one comparison. Server functions exist for your own
 *     frontend; a different origin calling your backend is the typed-client story, not this one.
 *   - **No closures.** A function is a module-level export taking explicit arguments. Next serialises
 *     closed-over variables to the browser and back, which it now has to encrypt; refusing the feature
 *     removes the whole class rather than defending it.
 *
 * ## The client half
 *
 * A `*.fn.ts` module is never bundled for the browser. The client build replaces it with one stub per
 * export, each POSTing to the route below, so the bodies and everything they import stay on the server.
 *
 * Every pipeline applies this - `nifra dev --bun` included. Bun's dev-server bundler accepts plugins
 * only through bunfig `[serve.static]` (a runtime `Bun.plugin` onLoad does not reach it, measured
 * rather than assumed), so that command generates a config under `.nifra/dev-bun/` carrying this
 * same stub plugin and relaunches itself with `--config=` pointing at it; the launch is verified
 * with a per-run token and refuses to serve if the boundary cannot be proven active. Identical
 * stubs across `nifra build`, `nifra dev` (Vite), and `nifra dev --bun`.
 *
 * ## Why this is not a new lane
 *
 * A mounted function registers through the ordinary public `register()`, so it is a route like any
 * other and inherits the body cap, schema validation, capability declarations, the effect ledger, and
 * `nifra assure`. Nothing here touches the kernel or the request path, so an app that mounts none of
 * them pays exactly nothing - which is the whole reason to build it this way rather than as a
 * bespoke dispatcher.
 */
import {
  type AnyServer,
  type Context,
  defineIdentityPlugin,
  type IdentityPlugin,
  type InferInput,
  type InferOutput,
  isSameOriginRequest,
  type ResponseResult,
  type RouteSchema,
  type StandardSchemaV1,
} from "@nifrajs/core/server"
import { guardChannel, outputGuard } from "./internal/output-guard.ts"
import { SERVER_FN_NAMESPACE } from "./internal/server-boundary.ts"

/** The URL prefix every mounted function lives under. Namespaced per mount, then by export name. */
export const SERVER_FN_PREFIX = "/_nifra/fn"

type MaybePromise<T> = T | Promise<T>

/** What a server function declares about itself. */
export interface ServerFnConfig<Input> {
  /**
   * Validates the single argument. Omit it and the function takes no argument - never "any argument":
   * the caller controls this value completely, so an unvalidated one is an open door.
   */
  readonly input?: StandardSchemaV1<unknown, Input>
  /**
   * Describes what the function returns to the browser. Required whenever it returns data: keys the
   * schema does not declare are dropped, and a declared field of the wrong shape fails the call.
   */
  readonly output?: StandardSchemaV1
  /** Effect tokens, forwarded to the route so `nifra assure` and the effect ledger see them. */
  readonly capabilities?: readonly string[]
}

/**
 * A declared server function. Callable directly on the server (the same value your own server-side
 * code can await); in a client build, this module becomes typed stubs that POST under its
 * file's name (`todos.fn.ts` posts under `todos`), so {@link serverFunctions} must mount it
 * under that name.
 *
 * This is the SERVER declaration type, so context is required. Client builds replace the module with
 * a one-argument {@link ClientServerFn}; UI bindings accept either shape and adapt at that boundary.
 * Keeping the types separate prevents a direct server call from type-checking while handing the
 * declaration `undefined` for a context its implementation requires.
 *
 * `Output` is what the browser receives, after the `output` schema ran over the return. `Direct` is
 * what a direct server call returns: the function's own return, which the schema has not touched.
 */
export interface ServerFn<Input, Output, Direct = Output> {
  (input: Input, context: Context): MaybePromise<Direct>
  readonly [SERVER_FN]: ServerFnConfig<Input>
  /** Type-only: the browser's view of the result. Never present at run time. */
  readonly "~nifraOutput"?: Output
}

/** A redirect or an error response: control flow, not data, so no output schema applies to it. */
type ServerFnControl = Response | ResponseResult

/** The one-argument callable emitted into a client bundle for a {@link ServerFn}. */
export type ClientServerFn<Input, Output> = (input: Input) => MaybePromise<Output>

/** A UI binding boundary: source declarations and generated client stubs are both accepted. */
export type ServerFnReference<Input, Output> =
  | ServerFn<Input, Output, unknown>
  | ClientServerFn<Input, Output>

/** Brand identifying a value produced by {@link serverFn}, so mounting cannot pick up stray exports. */
export const SERVER_FN: unique symbol = Symbol.for("@nifrajs/web/server-fn")

/**
 * Declare a server function.
 *
 *     export const addTodo = serverFn(
 *       {
 *         input: t.object({ text: t.string({ minLength: 1 }) }),
 *         output: t.object({ id: t.string() }),
 *         capabilities: ["db.write"],
 *       },
 *       async ({ text }, c) => db.todos.insert({ text }),
 *     )
 *
 * The second argument receives the validated input and the ordinary nifra `Context` - `c.env`,
 * `c.clientIp`, `c.budget`, cookies, and the capability guard are all present, because this is a route.
 *
 * The caller sees what `output` lets through: the function declares an `Output` type of the schema's
 * OUTPUT, and what it returns must fit the schema's INPUT, so a field the schema drops is not in the
 * type the browser gets. A direct server call returns what the function returned, not the schema's
 * output. Without `output` the function may return nothing: any data it returns is refused at run time
 * ("declares no output schema"), so a data return is a type error here. A redirect or an error
 * `Response` may be returned either way.
 */
export function serverFn<Input = void, Schema extends StandardSchemaV1 = StandardSchemaV1>(
  config: ServerFnConfig<Input> & { readonly output: Schema },
  fn: (input: Input, context: Context) => MaybePromise<InferInput<Schema> | ServerFnControl>,
): ServerFn<Input, InferOutput<Schema>, InferInput<Schema>>
export function serverFn<Input = void>(
  config: ServerFnConfig<Input> & { readonly output?: undefined },
  // biome-ignore lint/suspicious/noConfusingVoidType: `void` inside the promised union allows handlers returning `Promise<void | Response>`.
  fn: (input: Input, context: Context) => MaybePromise<void | null | undefined | ServerFnControl>,
): ServerFn<Input, void>
export function serverFn(
  config: ServerFnConfig<unknown>,
  fn: (input: unknown, context: Context) => unknown,
): unknown {
  return Object.assign(fn, { [SERVER_FN]: config })
}

const isServerFn = (value: unknown): value is ServerFn<unknown, unknown> =>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to object per upstream guard/contract
  typeof value === "function" && SERVER_FN in (value as object)

/** An export name that is safe in a URL path without escaping. */
const EXPORT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/

/**
 * Same-origin, from `@nifrajs/core` so this seam and the WebSocket handshake cannot answer differently
 * for one request. Host must match; the Origin's scheme may be equal or stronger, never weaker - which
 * is what keeps a TLS-terminating proxy working without reading a forwarded header.
 */
const sameOrigin = isSameOriginRequest

/** The minimum a server needs to expose for functions to be mounted onto it. */
export interface ServerFnHost {
  register(
    method: "POST",
    path: string,
    schema: RouteSchema | undefined,
    handler: (context: never) => unknown,
  ): void
}

export interface ServerFunctionsOptions {
  /**
   * Origins besides the server's own that may call these functions, as the `Origin` header writes
   * them: a native shell's pages post from `tauri://localhost` or `capacitor://localhost`. Exact
   * matches, or a function that decides. Left out, only the server's own origin is accepted.
   */
  readonly origins?: ReadonlyArray<string> | ((origin: string) => boolean)
}

/** Every server function a module exports, keyed by export name. */
export type ServerFnModule = Readonly<Record<string, unknown>>

/**
 * Mount a module's server functions under `namespace`, returning a plugin for `app.use(...)`.
 *
 *     import * as todos from "./actions/todos.fn"
 *     app.use(serverFunctions("todos", todos))   // -> POST /_nifra/fn/todos/addTodo
 *
 * The namespace is explicit rather than derived from the file path: a path-derived one would put the
 * build machine's layout in a public URL, and this keeps the route readable in logs and greppable in
 * the codebase. The client build's stubs call the namespace named by the module's file (`todos.fn.ts`
 * calls `todos`), so pass that same word here.
 *
 * Exports that are not server functions are ignored, so `export type` and helpers can live alongside.
 */
export function serverFunctions(
  namespace: string,
  module: ServerFnModule,
  options: ServerFunctionsOptions = {},
): IdentityPlugin {
  if (!SERVER_FN_NAMESPACE.test(namespace)) {
    throw new Error(
      `[nifra/fn] invalid server-function namespace ${JSON.stringify(namespace)} - use lowercase dot/dash segments (it becomes a URL path).`,
    )
  }
  const mounted = Object.entries(module).filter(
    (entry): entry is [string, ServerFn<unknown, unknown>] => isServerFn(entry[1]),
  )

  const origins = options.origins
  const trusted = (origin: string): boolean =>
    origins === undefined
      ? false
      : typeof origins === "function"
        ? origins(origin) === true
        : origins.includes(origin)

  const apply = <S extends AnyServer>(app: S): S => {
    for (const [name, fn] of mounted) {
      if (!EXPORT_NAME.test(name)) {
        throw new Error(
          `[nifra/fn] server function ${JSON.stringify(name)} in namespace ${JSON.stringify(namespace)} is not a valid identifier.`,
        )
      }
      const config = fn[SERVER_FN]
      const label = `server function "${namespace}.${name}"`
      const guarded = guardChannel(fn, {
        label,
        guard:
          config.output === undefined ? undefined : outputGuard(config.output, label, "output"),
        missing: "an output schema in its serverFn({ output }) config",
      })
      const schema: {
        capabilities?: readonly string[]
        body?: StandardSchemaV1<unknown, unknown>
      } = {}
      if (config.input !== undefined) schema.body = config.input
      if (config.capabilities !== undefined) schema.capabilities = config.capabilities
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
      app.register("POST", `${SERVER_FN_PREFIX}/${namespace}/${name}`, schema, ((c: Context) => {
        // Ordered cheapest-first, and BEFORE the declared function runs. The body has already been
        // parsed by the schema layer, but parsing is not a side effect - nothing the caller asked for
        // has happened yet, so rejecting here is a complete refusal.
        const request = c.req
        const contentType = request.headers.get("content-type") ?? ""
        const semi = contentType.indexOf(";")
        const mediaType = (semi === -1 ? contentType : contentType.slice(0, semi)).trim()
        if (mediaType.toLowerCase() !== "application/json") {
          // A form cannot send this content type cross-origin without a preflight. Rejecting anything
          // else is what makes form-driven CSRF against a server function impossible rather than
          // merely unlikely. Compare the media type, never search the header: `text/plain;
          // x=application/json` contains the string but is a no-preflight `text/plain` request.
          return c.json({ ok: false, error: "unsupported_media_type" }, 415)
        }
        const origin = request.headers.get("origin")
        if (origin !== null && !sameOrigin(origin, request) && !trusted(origin)) {
          return c.json({ ok: false, error: "forbidden_origin" }, 403)
        }
        return guarded(config.input === undefined ? undefined : c.body, c)
      }) as (context: never) => unknown)
    }
    return app
  }
  // A plugin name per module: the same module mounted twice stays one mount, while a second module
  // under a taken namespace mounts too, so its functions are served, or a name both modules export
  // fails as a duplicate route instead of the second module silently answering nothing.
  const indexes = MODULE_INDEXES.get(module) ?? new Map<string, number>()
  MODULE_INDEXES.set(module, indexes)
  let index = indexes.get(namespace)
  if (index === undefined) {
    index = NEXT_MODULE_INDEX.get(namespace) ?? 0
    NEXT_MODULE_INDEX.set(namespace, index + 1)
    indexes.set(namespace, index)
  }
  const suffix = index === 0 ? "" : `#${index + 1}`
  return defineIdentityPlugin(`nifra:server-fn:${namespace}${suffix}`, apply)
}

// Weak, so a module an app no longer uses (a dev reload, a discarded test app) is not held here.
const MODULE_INDEXES = new WeakMap<ServerFnModule, Map<string, number>>()
const NEXT_MODULE_INDEX = new Map<string, number>()
