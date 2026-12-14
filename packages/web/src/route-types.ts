/**
 * `@nifrajs/web/route-types` - the generated `./+types/<route>` modules.
 *
 * Every route file gets `.nifra/types/<routes>/<dir>/+types/<name>.d.ts`, declaring a `Route`
 * namespace: the route's `Params`, the `LoaderData` and `ActionData` its output schemas let through,
 * the `LoaderArgs` its backend half receives, and its component's props. With
 * `"rootDirs": [".", "./.nifra/types"]` in tsconfig, both halves of a route import it as
 * `./+types/<name>`:
 *
 *     // routes/blog/[slug].tsx
 *     import type { Route } from "./+types/[slug]"
 *     export default function Post({ data }: Route.ComponentProps) { ... }
 *
 *     // routes/blog/[slug].backend.ts
 *     export async function loader({ api, params }: Route.LoaderArgs) { ... }
 *
 * `LoaderData` is the output type of `loaderOutput`, not the loader's return type: the data guard
 * projects the loader's value through that schema, so the schema is what the component receives.
 * `.nifra/types/register.d.ts` registers `backend/app.ts`'s `backend` with `@nifrajs/client`, so `api`
 * is typed without a route importing the backend.
 *
 * `.nifra/types/routes.d.ts` fills `RouteTable` (`@nifrajs/web`) with one `{ params, search }` entry per
 * URL pattern. Params come from the compiled pattern, the same function the router matches with, and
 * `Route.Params` reads the same patterns, so a link and the page it reaches cannot disagree. Every
 * `+types` module references the table, so a program that imports any of them loads it.
 */
import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, join, relative } from "node:path"
import { compileRoutePattern } from "@nifrajs/core/pattern"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { jsStringLiteral } from "./internal/js-string.ts"
import { toPosix } from "./internal/posix-path.ts"
import {
  buildManifest,
  filePathToRoutes,
  isMiddlewareFile,
  isRouteBackendFile,
  type LayoutEntry,
  type Manifest,
} from "./manifest.ts"

/** Where the generated types live, relative to the app root. */
export const ROUTE_TYPES_DIR = ".nifra/types"

/** The generated `RouteTable`, relative to the app root. */
export const ROUTE_TABLE_FILE = `${ROUTE_TYPES_DIR}/routes.d.ts`

const BACKEND_APP = "backend/app"
const SCRIPT_EXTS = [".ts", ".tsx", ".js", ".jsx"] as const
/** Route files whose `searchSchema` export the route table can read. */
const SEARCHABLE = /\.(?:[jt]sx?|svelte|vue)$/

export interface RouteTypesOptions {
  /** The app root: where `.nifra/` and `backend/app.ts` live. */
  readonly appRoot: string
  /** The routes directory. Defaults to `<appRoot>/routes`. */
  readonly routesDir?: string
}

type Kind = "page" | "layout"

interface RouteFile {
  readonly file: string
  readonly backend: string | undefined
  readonly kind: Kind
}

/** Every route file the router serves, once each: pages, layouts and the special pages. */
function routeFiles(manifest: Manifest): readonly RouteFile[] {
  const files = new Map<string, RouteFile>()
  const add = (entry: Pick<LayoutEntry, "file" | "backend">, kind: Kind): void => {
    if (!files.has(entry.file))
      files.set(entry.file, { file: entry.file, backend: entry.backend, kind })
  }
  for (const route of manifest.routes) add(route, "page")
  for (const layout of Object.values(manifest.layouts)) add(layout, "layout")
  for (const group of [
    manifest.errors,
    manifest.notFounds,
    manifest.statusPages,
    manifest.loadings,
  ]) {
    for (const entry of Object.values(group ?? {})) add(entry, "page")
  }
  if (manifest.notFound !== undefined) add(manifest.notFound, "page")
  return [...files.values()].sort((a, b) => codeUnitOrder(a.file, b.file))
}

/** The `{ readonly a: string; readonly b?: string }` type of a param list, or an empty object type. */
function paramFields(names: readonly string[], optional: ReadonlySet<string> = new Set()): string {
  if (names.length === 0) return "Record<never, never>"
  return `{ ${names.map((name) => `readonly ${name}${optional.has(name) ? "?" : ""}: string`).join("; ")} }`
}

/**
 * The params a route file's URL carries, read from the patterns the router matches. A page owns its own
 * patterns; a layout or special page (`_layout`, `_404`) owns those of its directory, which is the part
 * of the URL it wraps. A param some of the file's patterns lack (an optional segment) is optional.
 */
function paramsType(file: string, kind: Kind): string {
  const own = kind === "page" && !basename(file).startsWith("_")
  const dir = dirname(file)
  const owner = own ? file : dir === "." ? "index.tsx" : `${dir}/index.tsx`
  const lists = filePathToRoutes(owner).map(
    (route) => compileRoutePattern(route.pattern).paramNames,
  )
  // The last pattern has every optional segment present, so its order is the order in the URL.
  const names = lists.at(-1) ?? []
  const optional = new Set(names.filter((name) => lists.some((list) => !list.includes(name))))
  return paramFields(names, optional)
}

// A file name may hold a line terminator, which would end the `//` header comment it is quoted in.
const commentSafe = (text: string): string =>
  text.replace(
    /[\n\r\u2028\u2029]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`,
  )

/** A module specifier for `target` from a file in `fromDir`, without a script extension. */
function specifier(fromDir: string, target: string): string {
  let path = toPosix(relative(fromDir, target))
  for (const ext of SCRIPT_EXTS) if (path.endsWith(ext)) path = path.slice(0, -ext.length)
  return path.startsWith(".") ? path : `./${path}`
}

const backendAppOf = (appRoot: string): string | undefined =>
  SCRIPT_EXTS.map((ext) => join(appRoot, `${BACKEND_APP}${ext}`)).find((path) => existsSync(path))

function routeTypesModule(
  route: RouteFile,
  out: string,
  routesDir: string,
  label: string,
  register: string | undefined,
  table: string,
): string {
  const dir = dirname(out)
  const backend = route.backend === undefined ? undefined : join(routesDir, route.backend)
  // Only a script module's exports are visible to TypeScript; a .svelte/.vue/.mdx one is an ambient shim.
  const frontend = /\.[jt]sx?$/.test(route.file) ? join(routesDir, route.file) : undefined
  // A .svelte/.vue module's `searchSchema` is visible to svelte-check and vue-tsc; plain tsc sees the shim
  // and `SearchOf` falls back to the raw query. `Frontend` stays script-only: a shim has no boundaries.
  const searchable = SEARCHABLE.test(route.file) ? join(routesDir, route.file) : undefined
  const lines = [
    `// Generated by nifra from ${commentSafe(label)}. Do not edit: \`nifra types\` rewrites it.`,
  ]
  if (register !== undefined)
    lines.push(`/// <reference path="${toPosix(relative(dir, register))}" />`)
  lines.push(`/// <reference path="${toPosix(relative(dir, table))}" />`)
  lines.push(
    'import type { OutputOf, RouteActionReturn, RouteLoaderArgs, RouteLoaderReturn, SearchSchemaOf } from "@nifrajs/client"',
  )
  lines.push(
    route.kind === "page"
      ? 'import type { BoundaryLoadersOf, MetaArgs as WebMetaArgs, RenderProps, SearchOf } from "@nifrajs/web"'
      : 'import type { MetaArgs as WebMetaArgs } from "@nifrajs/web"',
  )
  lines.push("")
  if (backend !== undefined)
    lines.push(`type Backend = typeof import(${jsStringLiteral(specifier(dir, backend))})`)
  if (frontend !== undefined)
    lines.push(`type Frontend = typeof import(${jsStringLiteral(specifier(dir, frontend))})`)
  if (searchable !== undefined) {
    lines.push(
      frontend === undefined
        ? `type SearchModule = typeof import(${jsStringLiteral(specifier(dir, searchable))})`
        : "type SearchModule = Frontend",
    )
  }
  if (backend !== undefined || frontend !== undefined || searchable !== undefined) lines.push("")
  const output = (name: string) => (backend === undefined ? "null" : `OutputOf<Backend, "${name}">`)
  lines.push(
    "export namespace Route {",
    "  /** The URL params this route's path carries. */",
    `  export type Params = ${paramsType(route.file, route.kind)}`,
    "  /** What the loader sends to the browser: the output type of `loaderOutput`. */",
    `  export type LoaderData = ${output("loaderOutput")}`,
    "  /** What the action sends back: the output type of `actionOutput`. */",
    `  export type ActionData = ${output("actionOutput")}`,
    "  /** The context the backend half's loader receives. */",
    `  export type LoaderArgs = RouteLoaderArgs<Params${searchable === undefined ? "" : ", SearchSchemaOf<SearchModule>"}>`,
    "  /** The context the backend half's action receives. */",
    "  export type ActionArgs = LoaderArgs",
    "  /** The backend half's loader. Annotate it, `export const loader: Route.Loader = ...`, and what it returns is checked against `loaderOutput`. */",
    `  export type Loader = (args: LoaderArgs) => RouteLoaderReturn<${backend === undefined ? "null" : "Backend"}>`,
    "  /** The backend half's action. Annotate it, `export const action: Route.Action = ...`, and what it returns is checked against `actionOutput`. */",
    `  export type Action = (args: ActionArgs) => RouteActionReturn<${backend === undefined ? "null" : "Backend"}>`,
    "  /** What this module's `meta` function receives: its own loader data as `data`. */",
    "  export type MetaArgs = WebMetaArgs<LoaderData>",
  )
  if (route.kind === "page") {
    lines.push(
      "  /** The page component's props. */",
      '  export type ComponentProps = Omit<RenderProps, "data" | "actionData" | "params" | "search"> & {',
      "    readonly data: LoaderData",
      "    readonly actionData?: ActionData",
      "    readonly params: Params",
      "    /** The route's `searchSchema` output, the value the loader received as `ctx.search`. */",
      `    readonly search: ${searchable === undefined ? "Record<string, unknown>" : "SearchOf<SearchModule>"}`,
      "  }",
      "  /** The backend half's `boundaryLoaders`. Check it, `export const boundaryLoaders = { ... } satisfies Route.BoundaryLoaders`, and a key must name a boundary the page declares; with a `shellLoader`, every hole needs one. */",
      `  export type BoundaryLoaders = BoundaryLoadersOf<${frontend === undefined ? "unknown" : "Frontend"}, ${backend === undefined ? "unknown" : "Backend"}>`,
    )
  } else {
    lines.push(
      "  /** The layout component's props; `Children` is the adapter's children type. */",
      "  export type ComponentProps<Children = unknown> = {",
      "    readonly data: LoaderData",
      "    readonly children?: Children",
      "  }",
    )
  }
  lines.push("}", "")
  return lines.join("\n")
}

function registerModule(out: string, backendApp: string, label: string): string {
  return [
    `// Generated by nifra from ${commentSafe(label)}. Do not edit: \`nifra types\` rewrites it.`,
    `import type { backend } from ${jsStringLiteral(specifier(dirname(out), backendApp))}`,
    "",
    'declare module "@nifrajs/client" {',
    "  interface Register {",
    "    readonly backend: typeof backend",
    "  }",
    "}",
    "",
  ].join("\n")
}

/** `routes.d.ts`: one `RouteTable` entry per route pattern, `params` from the compiled pattern. */
function routeTableModule(
  manifest: Manifest,
  out: string,
  routesDir: string,
  label: string,
): string {
  const dir = dirname(out)
  const entries = [...manifest.routes]
    .sort((a, b) => codeUnitOrder(a.pattern, b.pattern))
    .map((route) => {
      const params = paramFields(compileRoutePattern(route.pattern).paramNames)
      // A .svelte/.vue `searchSchema` is visible to svelte-check and vue-tsc; plain tsc sees the shim and
      // `SearchOf` falls back to the raw query. Slots stay script-only, and .mdx is an ambient shim.
      const search = SEARCHABLE.test(route.file)
        ? `SearchOf<typeof import(${jsStringLiteral(specifier(dir, join(routesDir, route.file)))})>`
        : "Record<string, unknown>"
      const searchIn = SEARCHABLE.test(route.file)
        ? `SearchInputOf<typeof import(${jsStringLiteral(specifier(dir, join(routesDir, route.file)))})>`
        : "Record<string, unknown>"
      const slots = /\.[jt]sx?$/.test(route.file)
        ? `RouteSlotPatternsOf<typeof import(${jsStringLiteral(specifier(dir, join(routesDir, route.file)))})>`
        : "Readonly<Record<never, never>>"
      return `    ${jsStringLiteral(route.pattern)}: { readonly params: ${params}; readonly search: ${search}; readonly searchIn: ${searchIn}; readonly slots: ${slots} }`
    })
  return [
    `// Generated by nifra from ${commentSafe(label)}. Do not edit: \`nifra types\` rewrites it.`,
    'import type { RouteSlotPatternsOf, SearchInputOf, SearchOf } from "@nifrajs/web"',
    "",
    'declare module "@nifrajs/web" {',
    "  interface RouteTable {",
    ...entries,
    "  }",
    "}",
    "",
  ].join("\n")
}

/** Every generated types file for the app, by absolute path. */
export function routeTypeFiles(options: RouteTypesOptions): ReadonlyMap<string, string> {
  const appRoot = options.appRoot
  const routesDir = options.routesDir ?? join(appRoot, "routes")
  const typesRoot = join(appRoot, ROUTE_TYPES_DIR)
  const files = new Map<string, string>()
  const backendApp = backendAppOf(appRoot)
  const register = backendApp === undefined ? undefined : join(typesRoot, "register.d.ts")
  if (backendApp !== undefined && register !== undefined) {
    files.set(
      register,
      registerModule(register, backendApp, toPosix(relative(appRoot, backendApp))),
    )
  }
  if (!existsSync(routesDir)) return files
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
  const listed = (readdirSync(routesDir, { recursive: true }) as string[])
    .map(toPosix)
    .filter(
      (file) =>
        /\.(?:tsx|jsx|svelte|vue|mdx)$/.test(file) ||
        isRouteBackendFile(file) ||
        isMiddlewareFile(file),
    )
  // Discovery only: the importer is never called.
  const manifest = buildManifest(listed, () => () => Promise.reject(new Error("not loaded")))
  const routesRel = toPosix(relative(appRoot, routesDir))
  const table = join(appRoot, ROUTE_TABLE_FILE)
  files.set(table, routeTableModule(manifest, table, routesDir, `${routesRel}/`))
  for (const route of routeFiles(manifest)) {
    const dir = dirname(route.file)
    const name = route.file.slice(dir === "." ? 0 : dir.length + 1).replace(/\.[^.]+$/, "")
    const out = join(typesRoot, routesRel, dir === "." ? "" : dir, "+types", `${name}.d.ts`)
    files.set(
      out,
      routeTypesModule(route, out, routesDir, `${routesRel}/${route.file}`, register, table),
    )
  }
  return files
}

/** Generated files missing or different on disk, and files on disk the app no longer generates. */
export function staleRouteTypes(options: RouteTypesOptions): readonly string[] {
  const files = routeTypeFiles(options)
  const stale: string[] = []
  for (const [path, content] of files) {
    if (!existsSync(path) || readFileSync(path, "utf8") !== content) stale.push(path)
  }
  for (const path of onDisk(join(options.appRoot, ROUTE_TYPES_DIR))) {
    if (!files.has(path)) stale.push(path)
  }
  return stale.sort()
}

function onDisk(dir: string): readonly string[] {
  if (!existsSync(dir)) return []
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to Dirent[] per upstream guard/contract
  return (readdirSync(dir, { recursive: true, withFileTypes: true }) as Dirent[])
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
}

export interface RouteTypesResult {
  /** Files written because they were missing or out of date. */
  readonly written: readonly string[]
  /** Files removed because no route generates them any more. */
  readonly removed: readonly string[]
}

/**
 * Bring `.nifra/types` up to date with the app's routes. Unchanged files are left alone, so an
 * editor watching them sees only real changes. Owns the directory: anything else in it is removed.
 */
export function writeRouteTypes(options: RouteTypesOptions): RouteTypesResult {
  const files = routeTypeFiles(options)
  const written: string[] = []
  const removed: string[] = []
  for (const [path, content] of files) {
    if (existsSync(path) && readFileSync(path, "utf8") === content) continue
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, content)
    written.push(path)
  }
  for (const path of onDisk(join(options.appRoot, ROUTE_TYPES_DIR))) {
    if (files.has(path)) continue
    rmSync(path)
    removed.push(path)
  }
  return { written: written.sort(), removed: removed.sort() }
}
