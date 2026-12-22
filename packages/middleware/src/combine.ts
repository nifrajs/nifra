import {
  type AnyServer,
  defineIdentityPlugin,
  type IdentityPlugin,
  type Middleware,
} from "@nifrajs/core/server"
import type { PortableMiddleware, PortablePlugin } from "@nifrajs/kit/server/portable"

export type Composable = Middleware | IdentityPlugin

function applyAll<S extends AnyServer>(app: S, items: readonly Composable[]): S {
  let current: AnyServer = app
  for (const item of items) {
    // The public `use` overload accepts both shapes; this helper intentionally preserves runtime
    // composition while leaving advanced context type threading to direct `.use(...)` chains.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: middleware/plugin union matches runtime use() overload while preserving identity typing.
    current = current.use(item as never)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: compose preserves the server instance shape when applying identity plugins.
  return current as S
}

/**
 * Compose middleware/plugins into one reusable bundle. Individual named plugins still dedupe.
 *
 * The bundle is a type **identity**: everything it contains runs, but context a member adds via
 * `derive`/`decorate` is not threaded to the caller's handler types (there is no way to sum unknown
 * members' context at the type level). Apply such a member with its own `.use(...)` instead.
 *
 * The bundle also works on `@nifrajs/edge` when every member does.
 */
export function combine<const T extends readonly Composable[]>(
  ...items: T
): T[number] extends PortableMiddleware | PortablePlugin
  ? IdentityPlugin & PortablePlugin
  : IdentityPlugin {
  // No `pluginName`: an unnamed bundle is applied every time rather than deduped.
  const bundle = <S extends AnyServer>(app: S): S => applyAll(app, items)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the marker is type-only; the return type claims it only when every member carries it.
  return bundle as IdentityPlugin & PortablePlugin
}

/** Compose middleware/plugins into one idempotent named bundle. */
export function namedCombine<const T extends readonly Composable[]>(
  name: string,
  ...items: T
): T[number] extends PortableMiddleware | PortablePlugin
  ? IdentityPlugin & PortablePlugin
  : IdentityPlugin {
  if (name.trim() === "") throw new Error("namedCombine: name is empty")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: as in combine().
  return defineIdentityPlugin(name, (app) => applyAll(app, items)) as IdentityPlugin &
    PortablePlugin
}
