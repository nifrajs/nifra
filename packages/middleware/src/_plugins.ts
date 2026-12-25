/**
 * The plugin definers and types this package builds with. Each plugin here uses only the hooks every
 * nifra server has, so it is marked for edge's `use()` too.
 */
import {
  type ContextPlugin as CoreContextPlugin,
  type IdentityPlugin as CoreIdentityPlugin,
  defineContextPlugin as defineCoreContextPlugin,
  defineIdentityPlugin as defineCoreIdentityPlugin,
} from "@nifrajs/core/server"
import type { PortablePlugin } from "@nifrajs/kit/server/portable"

export type IdentityPlugin<AddedHookOutput = never> = CoreIdentityPlugin<AddedHookOutput> &
  PortablePlugin

export type ContextPlugin<D extends object> = CoreContextPlugin<D> & PortablePlugin

export function defineIdentityPlugin(
  name: string,
  apply: Parameters<typeof defineCoreIdentityPlugin>[1],
): IdentityPlugin {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the marker is type-only, and the parity tests apply each plugin on both servers.
  return defineCoreIdentityPlugin(name, apply) as IdentityPlugin
}

/** For a plugin that registers routes or hooks and adds nothing to the context. */
export const defineRouterPlugin: typeof defineIdentityPlugin = defineIdentityPlugin

export function defineContextPlugin<D extends object>(
  name: string,
  apply: Parameters<typeof defineCoreContextPlugin<D>>[1],
): ContextPlugin<D> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the marker is type-only, and the parity tests apply each plugin on both servers.
  return defineCoreContextPlugin<D>(name, apply) as ContextPlugin<D>
}
