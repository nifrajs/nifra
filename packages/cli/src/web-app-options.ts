/**
 * The `createWebApp` options a CLI-run app takes from its framework config and `backend/app.ts`,
 * built in one place. `nifra dev`, the static prerender, `nifra mcp`'s render tool and the
 * hydration gate each construct the app themselves, and the generated server entry constructs it in
 * production; when each call site picked its own subset, the app they served drifted from the one
 * that ships.
 */
import { inProcessClient } from "@nifrajs/client"
import type { CreateWebAppOptions } from "@nifrajs/web"
import { FRAMEWORK_WEB_OPTIONS, type FrameworkWebOption, type NifraFramework } from "./load.ts"

type FrameworkWebAppOptions = Pick<
  CreateWebAppOptions,
  | "use"
  | "api"
  | "apiPrefix"
  | "apiStrip"
  | "mounts"
  | "csp"
  | "nonce"
  | "serverComponents"
  | "i18n"
  | "hostPolicy"
  | "live"
  | "keepAlive"
>

/** `use`, the backend as `api`, and every forwarded framework field the config sets. */
export function frameworkWebAppOptions(
  fw: NifraFramework,
  backend: unknown,
): FrameworkWebAppOptions {
  const options: Record<string, unknown> = {}
  if (fw.use !== undefined) options.use = fw.use
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: exhaustiveness/variance boundary assertion verified by control flow or generic contract
  if (backend !== undefined) options.api = inProcessClient(backend as never)
  for (const name of FRAMEWORK_WEB_OPTIONS) {
    if (fw[name] !== undefined) options[name] = fw[name]
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to FrameworkWebAppOptions per upstream guard/contract
  return options as FrameworkWebAppOptions
}

export interface BuiltClient {
  readonly entry: string
  readonly routePreload?: CreateWebAppOptions["routePreload"]
  readonly routes?: CreateWebAppOptions["routePreload"]
  readonly css?: CreateWebAppOptions["styles"]
  readonly routeStyles?: CreateWebAppOptions["routeStyles"]
  readonly copyChunks?: CreateWebAppOptions["copyChunks"]
  readonly cssLoading?: CreateWebAppOptions["cssLoading"]
}

/** What a client build contributes, so every app served from one wires the same assets. */
export function builtClientOptions(
  client: BuiltClient,
): Pick<
  CreateWebAppOptions,
  "clientEntry" | "routePreload" | "styles" | "routeStyles" | "copyChunks" | "cssLoading"
> {
  const routePreload = client.routePreload ?? client.routes
  const options: Record<string, unknown> = { clientEntry: client.entry }
  if (routePreload !== undefined) options.routePreload = routePreload
  if (client.css) options.styles = client.css
  if (client.routeStyles) options.routeStyles = client.routeStyles
  if (client.copyChunks) options.copyChunks = client.copyChunks
  if (client.cssLoading !== undefined) options.cssLoading = client.cssLoading
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: each key is copied from the manifest field of that option.
  return options as ReturnType<typeof builtClientOptions>
}

/**
 * The mount paths the app will serve ahead of page routing, read from the config alone (no app is
 * built): each `mounts` entry, plus the backend at `apiPrefix` when `backend/app.ts` exports one. A
 * mount added inside `use` is not visible here; `createWebApp` checks its own mount table at
 * startup.
 */
export function frameworkMountPaths(fw: NifraFramework, hasBackend: boolean): string[] {
  const paths: string[] = []
  for (const mount of fw.mounts ?? []) {
    if (typeof mount?.path === "string") paths.push(mount.path)
  }
  const apiPrefix = fw.apiPrefix ?? ""
  if (hasBackend && apiPrefix !== "") paths.push(apiPrefix)
  return paths
}

/** The generated server entry's imports for the forwarded fields the config sets, all from the
 * edge-safe framework module. */
export function frameworkOptionImports(
  fw: NifraFramework,
  frameworkFile: string,
): { optionImports?: Partial<Record<FrameworkWebOption, string>> } {
  const imports: Partial<Record<FrameworkWebOption, string>> = {}
  for (const name of FRAMEWORK_WEB_OPTIONS)
    if (fw[name] !== undefined) imports[name] = frameworkFile
  return Object.keys(imports).length === 0 ? {} : { optionImports: imports }
}
