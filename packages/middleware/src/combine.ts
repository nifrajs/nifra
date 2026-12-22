import type { AnyServer, Middleware, IdentityPlugin as UnmarkedPlugin } from "@nifrajs/core/server"
import type { PortableMiddleware } from "@nifrajs/kit/server/portable"
import { defineIdentityPlugin as definePortablePlugin, type IdentityPlugin } from "./_plugins.ts"

export type Composable = Middleware | UnmarkedPlugin
/** An item every nifra server can apply, as each of this package's is. */
type PortableItem = PortableMiddleware | IdentityPlugin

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
 */
export function combine(...items: readonly PortableItem[]): IdentityPlugin
export function combine(...items: readonly Composable[]): UnmarkedPlugin
export function combine(...items: readonly Composable[]): UnmarkedPlugin {
  // No `pluginName`: an unnamed bundle is applied every time rather than deduped.
  return <S extends AnyServer>(app: S): S => applyAll(app, items)
}

/** Compose middleware/plugins into one idempotent named bundle. */
export function namedCombine(name: string, ...items: readonly PortableItem[]): IdentityPlugin
export function namedCombine(name: string, ...items: readonly Composable[]): UnmarkedPlugin
export function namedCombine(name: string, ...items: readonly Composable[]): UnmarkedPlugin {
  if (name.trim() === "") throw new Error("namedCombine: name is empty")
  return definePortablePlugin(name, (app) => applyAll(app, items))
}
