import type { PluginHost } from "@nifrajs/kit/types"
import type { Method } from "../router/router.ts"
import type { RouteSchema } from "./context.ts"
import type { AddRoute, Registry, RouteInfoFor } from "./registry.ts"
import type { AnyServer, Server } from "./server.ts"

/**
 * A nifra **plugin**: a function that augments an app - calling `use`/`derive`/`decorate` and/or
 * registering routes - and returns it. Because `derive`/`decorate` are type-threaded, an **inline**
 * `app.use((a) => a.derive(...).decorate(...))` carries the added context to handlers defined after
 * it (the `use` overload is generic over the concrete `this`). Wrap with {@link definePlugin} to
 * attach a name for idempotent dedupe (applying the same named plugin twice - e.g. transitively - is
 * a no-op).
 */
export type NifraPlugin<In extends PluginHost = AnyServer, Out extends PluginHost = In> = ((
  app: In,
) => Out) & { readonly pluginName?: string }

/**
 * A named type-identity plugin built with {@link defineIdentityPlugin}. It returns the same concrete
 * server type it receives, preserving the caller's typed registry and context across `.use()` while
 * still allowing the plugin to register runtime hooks or handlers.
 */
export type IdentityPlugin<AddedHookOutput = never> = (<R extends Registry, Ctx, HookOutput>(
  app: Server<R, Ctx, HookOutput>,
) => Server<R, Ctx, HookOutput | AddedHookOutput>) & {
  readonly pluginName?: string
}

/**
 * A named plugin built with {@link defineContextPlugin}: it adds the context `D` to every handler
 * downstream while threading the caller's route registry and existing context UNCHANGED. This is the
 * type {@link definePlugin} cannot express - `definePlugin` infers its parameter from an untyped
 * `(app) => ...` arrow, which lands on `AnyServer`, so `use` returns `Server<any, any>`.
 */
export type ContextPlugin<D extends object> = (<R extends Registry, Ctx>(
  app: Server<R, Ctx>,
) => Server<R, Ctx & D>) & { readonly pluginName?: string }

/**
 * Define a named plugin that **adds typed context and nothing else** - the `derive` case - without
 * collapsing the caller's types. `use` instantiates the generic signature against the concrete
 * receiver, so `R` and `Ctx` come back unchanged with `D` intersected onto the context.
 *
 * Use this instead of {@link definePlugin} for every `(app) => app.derive(...)` plugin. `definePlugin`
 * is only safe when the caller supplies `In`/`Out` explicitly; with the usual untyped arrow both
 * default to `AnyServer` and the typed client silently collapses to `any`.
 *
 * ```ts
 * export const requestId = defineContextPlugin<{ requestId: string }>("requestId", (app) =>
 *   app.derive(() => ({ requestId: crypto.randomUUID() })),
 * )
 * const api = server().get("/a", h).use(requestId).get("/b", h) // /a AND /b stay typed; c.requestId typed
 * ```
 */
export function defineContextPlugin<D extends object>(
  name: string,
  apply: <R extends Registry, Ctx>(app: Server<R, Ctx>) => Server<R, Ctx & D>,
): ContextPlugin<D> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin preserves all route types and contributes exactly D to the context.
  return Object.assign(apply, { pluginName: name }) as ContextPlugin<D>
}

declare const METHOD_ROUTES: unique symbol

/**
 * What `all()` and `method()` from `@nifrajs/core/methods` return: a plugin for `app.use()` that
 * registers one handler under the methods `M` of `Path`. It is opaque - apply it with `use`, which
 * reads the route's types from it and adds them to the app's registry.
 */
export interface MethodRoutesPlugin<
  M extends string,
  Path extends string,
  S extends RouteSchema,
  Output,
  Ctx,
> {
  readonly [METHOD_ROUTES]: {
    readonly methods: M
    readonly path: Path
    readonly schema: S
    readonly output: Output
    /** The context the handler was written against; the app must provide at least this. */
    readonly context: (context: Ctx) => void
  }
}

/** The standard methods among `M`, as the registry keys them. A custom token contributes none. */
type StandardMethodOf<M extends string> = Extract<Uppercase<M>, Method>

/**
 * The registry after a {@link MethodRoutesPlugin} is applied: `Path` gains the standard methods
 * among `M`. A method outside the standard set is served but not typed, so it adds nothing.
 */
export type WithMethodRoutes<
  R extends Registry,
  M extends string,
  Path extends string,
  S extends RouteSchema,
  Output,
  HookOutput,
> = [StandardMethodOf<M>] extends [never]
  ? R
  : AddRoute<R, StandardMethodOf<M>, Path, RouteInfoFor<Path, S, Output, HookOutput>>

declare const COLLAPSED: unique symbol

/**
 * What {@link definePlugin} returns when its `apply` argument never pinned the input server type -
 * the `definePlugin("x", (app) => ...)` arrow, where `app` falls back to `AnyServer`.
 *
 * It is deliberately **not callable**, so `app.use(thatPlugin)` is a type error at the call site
 * instead of a silent widening to `Server<any, any>` that surfaces hundreds of lines away as
 * `Property 'x' does not exist on type 'Promise<Result<unknown, unknown>>'` in the typed client.
 *
 * The plugin still works at runtime. To fix the type, pick the definer that matches what it does:
 *
 * - adds context via `derive`/`decorate` -> {@link defineContextPlugin}
 * - mounts routes/hooks and adds NO context -> {@link defineRouterPlugin} ({@link defineIdentityPlugin})
 * - genuinely needs `definePlugin`: annotate the parameter (`(app: typeof api) => ...`) or pass
 *   explicit type arguments (`definePlugin<typeof api, typeof api>(...)`).
 */
export interface PluginTypeCollapsed {
  readonly [COLLAPSED]: "definePlugin erased the caller's server type: use defineContextPlugin (adds context) or defineRouterPlugin (routes/hooks only), or pin the input type"
}

/**
 * True when `S`'s route registry is `any` - i.e. nothing pinned the plugin's input server type, so
 * every route type flowing through it is about to be widened away.
 */
export type ServerTypeUnpinned<S> = [S] extends [Server<infer R, infer _Ctx>]
  ? 0 extends 1 & R
    ? true
    : false
  : false

export type DefinePluginResult<In extends PluginHost, Out extends PluginHost> =
  ServerTypeUnpinned<In> extends true ? PluginTypeCollapsed : NifraPlugin<In, Out>

/**
 * Name + ergonomics for a plugin that **adds typed context** (`derive`/`decorate`). `app.use(myPlugin)`
 * applies it once; a second `use` of the same name is skipped (idempotent), so plugins can depend on each
 * other without double-registering hooks.
 *
 * ```ts
 * export const requestId = definePlugin("requestId", (app: typeof api) =>
 *   app.derive(() => ({ requestId: uuid() })),
 * )
 * app.use(requestId)   // downstream handlers see c.requestId
 * ```
 *
 * This helper only threads types when the caller pins the input server type - by annotating the
 * parameter as above, or with explicit type arguments. With a bare `(app) => ...` arrow `app` infers as
 * `AnyServer`, which would widen the caller's whole route registry to `any`; that case now returns
 * {@link PluginTypeCollapsed}, so `.use()` fails to compile with one error at the call site rather than
 * producing a typed client full of `any`. Prefer a definer that cannot collapse at all:
 *
 * - adds context via `derive`/`decorate` -> {@link defineContextPlugin}
 * - mounts routes/hooks and adds NO context -> {@link defineRouterPlugin} ({@link defineIdentityPlugin})
 */
export function definePlugin<
  In extends AnyServer,
  Out extends AnyServer,
  // Retain a generic identity callback while the core overload contextually types inline arrows.
  Apply extends (app: In) => Out = (app: In) => Out,
>(
  name: string,
  apply: Apply & ((app: In) => Out),
): Apply extends <Host extends PluginHost>(app: Host) => Host
  ? Apply & { readonly pluginName?: string }
  : DefinePluginResult<In, Out>
export function definePlugin<In extends PluginHost, Out extends PluginHost>(
  name: string,
  apply: (app: In) => Out,
): DefinePluginResult<In, Out>
export function definePlugin<In extends PluginHost, Out extends PluginHost>(
  name: string,
  apply: (app: In) => Out,
): NifraPlugin<In, Out> {
  return Object.assign(apply, { pluginName: name })
}

/**
 * Define a type-**identity** plugin: it registers routes/hooks as a side effect but returns the app with
 * its `Registry` + `Context` UNCHANGED. Use this (not {@link definePlugin}) for any plugin that doesn't
 * add context types - e.g. one mounting an auth handler. It threads the caller's *concrete* server type
 * through `use`, so routes declared after `app.use(plugin)` keep their types.
 *
 * Why a dedicated helper: `definePlugin((app) => app)` infers `app: Server<any, any>`, so `use` returns
 * `Server<any, any>` and the whole typed client collapses to `any`. The explicit generic return type here
 * (which a plain `Object.assign` can't preserve) is what keeps `use` returning the precise server type.
 *
 * ```ts
 * export const audit = defineIdentityPlugin("audit", (app) => app.onResponse(logResponse))
 * const api = server().get("/a", h).use(audit).get("/b", h) // /a AND /b stay typed
 * ```
 */
export function defineIdentityPlugin<AddedHookOutput = never>(
  name: string,
  // The runtime identity plugin may install lifecycle hooks whose richer type is intentionally not
  // threaded through this legacy identity seam. Accept the resulting server here so existing
  // middleware remains source-compatible; direct typed hooks and future typed middleware can use the
  // concrete Server return type without forcing every identity plugin to become response-aware.
  apply: <S extends AnyServer>(app: S) => S | AnyServer,
): IdentityPlugin<AddedHookOutput> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The installer preserves the server and adds only the declared hook output.
  return Object.assign(apply, { pluginName: name }) as IdentityPlugin<AddedHookOutput>
}

/**
 * Alias of {@link defineIdentityPlugin} with a name that says what it's FOR: a plugin that **mounts
 * routes/hooks but adds no context type** (an auth router, an audit logger). Use this - not
 * {@link definePlugin} - for any such plugin, or the typed client silently collapses to `any`. The
 * "identity" in {@link defineIdentityPlugin} refers to the type-identity it preserves; `defineRouterPlugin`
 * is the same thing under a clearer name.
 *
 * Mount routes as a **side effect**, then return the app unchanged (registering via `.get`/`.post` would
 * change the type away from the identity `S`; the mounted routes run but aren't in the caller's typed
 * registry - that's the trade that keeps everything else typed):
 *
 * ```ts
 * export const scim = defineRouterPlugin("scim", (app) => {
 *   app.get("/scim/v2/Users", listUsers) // side effect: mounted at runtime
 *   return app                           // return S unchanged → routes added after .use(scim) stay typed
 * })
 * const api = server().get("/a", h).use(scim).get("/b", h) // /a AND /b stay typed
 * ```
 */
export const defineRouterPlugin: typeof defineIdentityPlugin = defineIdentityPlugin
