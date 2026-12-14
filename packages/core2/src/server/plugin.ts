import type { PluginHost } from "@nifrajs/kit/types"
import type { AnyServer, DefinePluginResult, NifraPlugin } from "./server.ts"

export {
  type ContextPlugin,
  type DefinePluginResult,
  defineContextPlugin,
  defineIdentityPlugin,
  defineRouterPlugin,
  type IdentityPlugin,
  type MethodRoutesPlugin,
  type NifraPlugin,
  type PluginTypeCollapsed,
  type ServerTypeUnpinned,
  type WithMethodRoutes,
} from "./server.ts"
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
  In extends PluginHost = AnyServer,
  Out extends PluginHost = In,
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
): NifraPlugin<In, Out> {
  return Object.assign(apply, { pluginName: name })
}
