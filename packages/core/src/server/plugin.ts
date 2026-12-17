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

export function definePlugin<In extends AnyServer, Out extends AnyServer>(
  name: string,
  apply: (app: In) => Out,
): DefinePluginResult<In, Out>
export function definePlugin(
  name: string,
  apply: (app: AnyServer) => AnyServer,
): NifraPlugin<AnyServer, AnyServer> {
  return Object.assign(apply, { pluginName: name })
}
