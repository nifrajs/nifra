/**
 * Zero-config app discovery. The CLI reads a few conventions from the project root:
 *   - `routes/`         - the file-based routes (per `@nifrajs/web/fs`).
 *   - `nifra.config.ts`  - the CLI's framework wiring (see {@link NifraFramework});
 * `backend/framework.ts` is                         used as a fallback. One of the two is required.
 *   - `backend/app.ts`      - exports `backend` (a `@nifrajs/core` server, the contract). Optional.
 *
 * Why two filenames: a multi-target app's edge entry (`_worker.ts`) imports `backend/framework.ts`
 * for the render adapter, so `backend/framework.ts` must stay edge-bundlable - it can't reference
 * Vite plugins or the SFC compiler (Bun would pull them into the `target:"browser"` worker and fail
 * on `child_process`). `nifra.config.ts` holds that build/dev tooling instead: it's imported ONLY
 * by this CLI (which runs on Bun), so its Vite plugin + SFC-compiler imports (`@vitejs/plugin-vue`,
 * `@nifrajs/web-vue/plugin`) never reach the edge bundle. A simple single-target app with no edge
 * build can put it all in `backend/framework.ts`.
 */
import { existsSync } from "node:fs"
import { isAbsolute, resolve } from "node:path"
import type { CreateWebAppOptions, CssLoadingMode } from "@nifrajs/web"
import type {
  DeploymentTargetAdapter,
  SecretExemption,
  ServerEntrySelfHost,
} from "@nifrajs/web/build"
import { assertCurrentLayout, BACKEND_APP_FILE, CONFIG_FILE, FRAMEWORK_FILE } from "./app-files.ts"
import { checkPipelineSeparation } from "./pipeline-guard.ts"

/**
 * A plugin list - either an array, or a **thunk** that returns one (optionally async). Both forms
 * are accepted; {@link resolvePlugins} normalizes them. The thunk is just a convenience for
 * deferring a plugin's construction - it does NOT make a plugin edge-safe (Bun.build follows a
 * dynamic `import()` even from an unused export, so a Vite/compiler import in an edge-bundled file
 * fails regardless). Edge safety comes from WHERE the config lives: keep these fields in
 * `nifra.config.ts` (CLI-only), not in the edge-imported `backend/framework.ts`. See the module
 * header.
 */
export type PluginsField =
  | readonly unknown[]
  | (() => readonly unknown[] | Promise<readonly unknown[]>)

/**
 * The CLI's framework wiring - exported from `nifra.config.ts` (or `backend/framework.ts` as a
 * fallback). `create-nifra` generates it. Only `adapter` + `clientModule` are required; the
 * plugin/condition fields are framework-specific extras (Vue/Svelte/Solid need them; React/Preact
 * don't).
 */
export interface NifraFramework {
  /** Optional coordinated Vite 8 component graph. Tooling stays in nifra.config.ts. */
  readonly componentPipeline?: Omit<
    import("@nifrajs/web/server-components/build").ComponentPipelineOptions,
    "root" | "outDir" | "port" | "plugins"
  >
  readonly serverComponents?: CreateWebAppOptions["serverComponents"]
  /** The render adapter, e.g. `reactAdapter` from `@nifrajs/web-react`. */
  readonly adapter: unknown
  /** The client runtime module providing `mountRouter`, e.g. `"@nifrajs/web-react/client"`. */
  readonly clientModule: string
  /** App-level middleware applied to the web app before its page routes are declared -
   * e.g. `(app) => app.use(securityHeaders())`. Runs ahead of the `api`/`mounts` hooks.
   *
   * MUST be exported from `backend/framework.ts`, not `nifra.config.ts`: `nifra build` emits a
   * server entry that imports it, and that entry is edge-bundled. See the module header. */
  readonly use?: (app: never) => void
  /** Vite plugins for `nifra dev`'s HMR, e.g. `[react()]` / `() => import("@vitejs/plugin-vue")…`. */
  readonly vitePlugins?: PluginsField
  /** Bun build plugins that compile routes for the CLIENT bundle (`nifra build`), e.g.
   * `[vueBunPlugin("dom")]`. React/Preact JSX is Bun-native → none. */
  readonly clientPlugins?: PluginsField
  /** Bun runtime plugins that compile routes for SSR - `nifra dev` (Bun-native route import) and
   * `nifra start` register them via `Bun.plugin`, e.g. `[vueBunPlugin("ssr")]`. React/Preact → none. */
  readonly serverPlugins?: PluginsField
  /** Extra Bun.build / Vite resolve conditions, e.g. Solid's `["solid"]`. */
  readonly conditions?: readonly string[]
  /** Compile-time `define` replacements, e.g. Vue's `__VUE_*` flags. */
  readonly define?: Readonly<Record<string, string>>
  /** The built-in target or configured adapter id `nifra build` emits without `--target` (default `"bun"`);
   * `nifra target <t>` rewrites it. */
  readonly target?: string
  /** Optional public build-time host adapter. Its code runs in this CLI process during builds. */
  readonly deploymentAdapter?: {
    readonly adapter: DeploymentTargetAdapter
    readonly options?: unknown
  }
  /** Ordinary Vercel SSR: Edge by default, or opt into a Node.js 22 serverless handler. */
  readonly vercelRuntime?: "edge" | "node"
  /** `"platform"` makes a `cloudflare` / `vercel` build read `c.clientIp` from the header that
   * platform's edge overwrites (`cf-connecting-ip` / `x-real-ip`). Left out, an edge build has no
   * caller address, so a per-caller `rateLimit` refuses every request. Declare it only while that edge
   * is the sole way in: served any other way the header is whatever the client sent. Self-hosting
   * targets use the socket peer either way. */
  readonly clientIp?: "platform"
  /** How the server a `bun`, `node` or `deno` build emits stops and keeps idle connections, `nifra start`
   * included: `gracefulSignals` drains it on SIGTERM and SIGINT, `idleTimeoutSec` is Bun's idle
   * connection timeout. `nifra build` checks it before building; an edge build ignores it. See
   * `ServerEntrySelfHost` in `@nifrajs/web/build`. */
  readonly selfHost?: ServerEntrySelfHost
  /** `nifra dev` settings. `indicator: false` turns the in-page issues badge off for every run
   * (`nifra dev --no-indicator` does it for one); browser errors still reach `nifra errors`.
   * `allowedHosts` lists host names the Bun dev server answers besides loopback ones; it refuses
   * every other `Host` so a DNS-rebound page cannot read it. The Vite pipeline uses Vite's own
   * `server.allowedHosts`. */
  readonly dev?: { readonly indicator?: boolean; readonly allowedHosts?: readonly string[] }
  /** Static files directory. Defaults to `<app>/public`; `false` disables it. */
  readonly publicDir?: string | false
  /** Client-visible environment prefix (default `"PUBLIC_"`; empty disables exposure). With both
   * configs, `nifra.config.ts` wins and `backend/framework.ts` fills it in when left unset. */
  readonly publicEnvPrefix?: string
  /** Reviewed false positives of `nifra build`'s secret scan. A `file` scope applies throughout that
   * file; for `private-env-value`, an `env` scope applies to every finding from that variable. */
  readonly secretExemptions?: readonly SecretExemption[]
  /** A module, relative to the app, whose default export is the `fetch` the client reaches its server
   * through, such as `serverFetch({ origin })` from `@nifrajs/web/client`. For a build that ships
   * inside a native shell while the server lives elsewhere. */
  readonly transport?: string
  /** Vite production CSS output policy. `false` emits one aggregate stylesheet for the whole client. */
  readonly cssCodeSplit?: boolean
  /** Framework-owned SSR stylesheet activation. Deferred mode is intended for aggregate CSS. */
  readonly cssLoading?: CssLoadingMode
  /** Path `backend/app.ts`'s backend is served at over HTTP, such as `"/api"`; unset or `""`, it is
   * not mounted. A page file under it can never render, so the app refuses to start and `nifra build`
   * refuses to build.
   *
   * The fields from here down reach the generated server entry, so like `use` they MUST be exported
   * from `backend/framework.ts` (re-export them from `nifra.config.ts` when both exist). */
  readonly apiPrefix?: string
  /** Strip {@link apiPrefix} before the backend sees the path, for a backend that declares its routes
   * without it. Default `false`. */
  readonly apiStrip?: boolean
  /** Apps mounted ahead of page routing - an auth handler, a webhook receiver, a backend served at an
   * extra path. See `createWebApp`'s `mounts`. */
  readonly mounts?: CreateWebAppOptions["mounts"]
  /** A hash-based Content-Security-Policy from `createCspPolicy`. Exclusive with {@link nonce}. */
  readonly csp?: CreateWebAppOptions["csp"]
  /** A per-request CSP nonce resolver. Exclusive with {@link csp}. */
  readonly nonce?: CreateWebAppOptions["nonce"]
  /** The app's locale routing, `defineI18nRouting()` from `@nifrajs/i18n/routing`: every document
   * takes its `<html lang dir>`, `Content-Language` and adapter locale from it. See `createWebApp`'s
   * `i18n`. */
  readonly i18n?: CreateWebAppOptions["i18n"]
  /** Which pages and files each host serves, from `createHostPolicy()`: checked before the app's
   * static files, mounts and pages. See `createWebApp`'s `hostPolicy`. */
  readonly hostPolicy?: CreateWebAppOptions["hostPolicy"]
  /** Live data refresh, the runtime `live()` from `@nifrajs/web/live` returns: the app serves its
   * endpoints and the client entry keeps what is on screen fresh, in `nifra dev` and in the build. */
  readonly live?: CreateWebAppOptions["live"]
  /** Which cookies say who is signed in, for an app with a `keepAlive` route: a sign-in or sign-out
   * through one drops every tab's kept pages. See `createWebApp`'s `keepAlive`. */
  readonly keepAlive?: CreateWebAppOptions["keepAlive"]
}

/** The {@link NifraFramework} fields forwarded to `createWebApp` and imported by the generated server
 * entry, in one list so every command that builds the app forwards the same set. */
export const FRAMEWORK_WEB_OPTIONS = [
  "apiPrefix",
  "apiStrip",
  "mounts",
  "csp",
  "nonce",
  "serverComponents",
  "i18n",
  "hostPolicy",
  "live",
  "keepAlive",
] as const
export type FrameworkWebOption = (typeof FRAMEWORK_WEB_OPTIONS)[number]

/** Refuse a forwarded field of the wrong shape at load, naming the field, rather than letting it fail
 * later inside `createWebApp` or the generated server entry. */
function assertFrameworkWebOptions(fw: Partial<NifraFramework>, configFile: string): void {
  const wrong = (field: string, expected: string): never => {
    throw new Error(`[nifra] ${configFile}: \`${field}\` must be ${expected}.`)
  }
  if (fw.componentPipeline !== undefined) {
    const pipeline = fw.componentPipeline
    if (
      typeof pipeline !== "object" ||
      pipeline === null ||
      !["react", "vue", "svelte", "solid", "preact"].includes(pipeline.adapter) ||
      typeof pipeline.entries !== "object" ||
      pipeline.entries === null ||
      typeof pipeline.entries.client !== "string" ||
      typeof pipeline.entries.ssr !== "string" ||
      (pipeline.adapter === "react" && typeof pipeline.entries.rsc !== "string") ||
      (pipeline.adapter !== "react" && pipeline.entries.rsc !== undefined)
    )
      wrong(
        "componentPipeline",
        "an adapter plus existing client/ssr entries and a React-only rsc entry",
      )
  }
  if (fw.apiPrefix !== undefined && typeof fw.apiPrefix !== "string") {
    wrong("apiPrefix", 'a path string such as "/api", or "" to turn the backend mount off')
  }
  if (fw.apiStrip !== undefined && typeof fw.apiStrip !== "boolean") wrong("apiStrip", "a boolean")
  if (fw.mounts !== undefined && !Array.isArray(fw.mounts)) {
    wrong("mounts", "an array of { path, app } entries")
  }
  if (fw.csp !== undefined && (typeof fw.csp !== "object" || fw.csp === null)) {
    wrong("csp", "the policy createCspPolicy() returns")
  }
  if (fw.nonce !== undefined && typeof fw.nonce !== "function") {
    wrong("nonce", "a nonce resolver function, such as createNonceResolver() returns")
  }
  if (
    fw.i18n !== undefined &&
    (typeof fw.i18n !== "object" || fw.i18n === null || typeof fw.i18n.localeOf !== "function")
  ) {
    wrong("i18n", "the router defineI18nRouting() from @nifrajs/i18n/routing returns")
  }
  if (
    fw.hostPolicy !== undefined &&
    (typeof fw.hostPolicy !== "object" ||
      fw.hostPolicy === null ||
      typeof fw.hostPolicy.allows !== "function" ||
      typeof fw.hostPolicy.check !== "function")
  ) {
    wrong("hostPolicy", "the policy createHostPolicy() from @nifrajs/web returns")
  }
  if (
    fw.live !== undefined &&
    (typeof fw.live !== "object" ||
      fw.live === null ||
      typeof fw.live.publish !== "function" ||
      typeof fw.live.clientEntry !== "object")
  ) {
    wrong("live", "the runtime live() from @nifrajs/web/live returns")
  }
  if (fw.keepAlive !== undefined) {
    const names = (value: unknown): boolean =>
      value === undefined ||
      (Array.isArray(value) && value.every((name) => typeof name === "string" && name !== ""))
    if (
      typeof fw.keepAlive !== "object" ||
      fw.keepAlive === null ||
      !names(Reflect.get(fw.keepAlive, "identityCookies")) ||
      !names(Reflect.get(fw.keepAlive, "ignoreCookies"))
    )
      wrong("keepAlive", 'an object such as { identityCookies: ["sid"] }')
  }
  if (fw.publicEnvPrefix !== undefined && typeof fw.publicEnvPrefix !== "string") {
    wrong("publicEnvPrefix", 'a string such as "PUBLIC_", or "" to expose no environment variable')
  }
  if (fw.secretExemptions !== undefined && !Array.isArray(fw.secretExemptions)) {
    wrong(
      "secretExemptions",
      'an array of { rule, file, reason } entries (or { rule: "private-env-value", env, reason })',
    )
  }
  if (fw.transport !== undefined && (typeof fw.transport !== "string" || fw.transport === "")) {
    wrong("transport", 'a module path such as "./shell/transport.ts"')
  }
  if (fw.target !== undefined && typeof fw.target !== "string") {
    wrong("target", 'a deploy target name such as "bun"')
  }
  if (fw.deploymentAdapter !== undefined) {
    const configured: unknown = fw.deploymentAdapter
    if (typeof configured !== "object" || configured === null) {
      wrong("deploymentAdapter", "an object with { adapter, options? }")
    } else {
      const adapter: unknown = Reflect.get(configured, "adapter")
      if (
        typeof adapter !== "object" ||
        adapter === null ||
        typeof Reflect.get(adapter, "id") !== "string" ||
        typeof Reflect.get(adapter, "baseTarget") !== "string" ||
        typeof Reflect.get(adapter, "validateOptions") !== "function" ||
        typeof Reflect.get(adapter, "emit") !== "function"
      )
        wrong("deploymentAdapter.adapter", "a public deployment adapter from @nifrajs/web/build")
    }
  }
  if (
    fw.vercelRuntime !== undefined &&
    fw.vercelRuntime !== "edge" &&
    fw.vercelRuntime !== "node"
  ) {
    wrong("vercelRuntime", '"edge" or "node" (only for target "vercel")')
  }
  if (fw.clientIp !== undefined && fw.clientIp !== "platform") {
    wrong("clientIp", '"platform" (trust the edge platform\'s client-address header), or left out')
  }
  if (fw.dev !== undefined) {
    if (typeof fw.dev !== "object" || fw.dev === null)
      wrong("dev", "an object such as { indicator: false }")
    const indicator: unknown = Reflect.get(fw.dev, "indicator")
    if (indicator !== undefined && typeof indicator !== "boolean")
      wrong("dev.indicator", "a boolean")
    const allowedHosts: unknown = Reflect.get(fw.dev, "allowedHosts")
    if (
      allowedHosts !== undefined &&
      (!Array.isArray(allowedHosts) ||
        allowedHosts.some((host) => typeof host !== "string" || host.trim() === ""))
    )
      wrong("dev.allowedHosts", 'an array of host names such as ["app.test"]')
  }
}

/**
 * Refuse a config that puts one pipeline's plugins into the other's slot.
 *
 * Checked here rather than in `nifra check`, which holds a deliberate pre-`loadApp` invariant - reading
 * plugins means importing the app's config, which is code execution. This runs at the moment the app
 * IS loaded, so `dev`, `build` and `start` are all covered from one place, immediately before the
 * plugins are handed to a bundler.
 *
 * Throws rather than warns. A misplaced plugin does not fail the build: Bun.build has no `transform`
 * hook and Vite never calls `setup`, so the wrong-slot plugin is accepted and silently never invoked -
 * the transform just does not happen, and the output looks plausible. A loud stop with the exact move
 * is strictly better than a build that succeeds and omits the work. The classifier only fires on a
 * decisive hook shape, so a plugin it cannot place is left alone.
 */
function assertPipelineSeparation(plugins: ResolvedPlugins, configFile: string): void {
  const mismatches = checkPipelineSeparation(plugins)
  if (mismatches.length === 0) return
  throw new Error(
    `[nifra] ${configFile}: plugins are in the wrong pipeline slot. nifra supports Vite and Bun, but a phase is owned by ONE of them - a plugin in the wrong slot is silently never called.\n\n` +
      mismatches.map((m) => `  - ${m.fix}`).join("\n"),
  )
}

/** Normalize a {@link PluginsField} (array | thunk | undefined) to a fresh array, awaiting a thunk. */
export async function resolvePlugins(field: PluginsField | undefined): Promise<unknown[]> {
  const value = typeof field === "function" ? await field() : field
  return value ? [...value] : []
}

export interface ResolvedPlugins {
  readonly vitePlugins: readonly unknown[]
  readonly clientPlugins: readonly unknown[]
  readonly serverPlugins: readonly unknown[]
}

export interface LoadedApp {
  readonly cwd: string
  /** Absolute path of the config this app was loaded from - `nifra.config.ts`, or
   * `backend/framework.ts` as the fallback. `nifra dev`'s Bun pipeline re-imports it from a
   * GENERATED module so the app's own
   * `clientPlugins` reach Bun's dev-server bundler, which takes plugins only as module paths. */
  readonly configPath: string
  readonly routesDir: string
  /** Build output dir (also where `nifra start` reads `manifest.json` + serves `/assets/*`). */
  readonly outDir: string
  readonly framework: NifraFramework
  /** Plugin thunks resolved exactly once during app loading and reused by every command phase. */
  readonly resolvedPlugins: ResolvedPlugins
  /** The `backend` export from `backend/app.ts`, or `undefined` if there's no `backend/app.ts`. */
  readonly backend: unknown
}

/** An API-only app as the backend readers see it: `backend/app.ts` and no web config. */
export interface BackendOnlyApp {
  readonly cwd: string
  readonly backend: unknown
  readonly framework?: undefined
}

/** What the backend readers (routes, context, hooks, OpenAPI, the app's MCP surface) load. */
export type IntrospectedApp = LoadedApp | BackendOnlyApp

/** How a command reaches the app. The MCP server hands out one whose calls both refuse. */
export interface AppLoader {
  (outDirName?: string): Promise<LoadedApp>
  /** The whole app with a web config, else `backend/app.ts` alone. */
  readonly backend: () => Promise<IntrospectedApp>
}

export interface LoadAppOptions {
  /** Optional dynamic-import query used by long-lived MCP processes to bust Bun's module cache. */
  readonly importQuery?: string
}

/**
 * Root-level monorepo config - exported from `nifra.config.ts` at the workspace root.
 * Each key in `apps` is the short name used to namespace MCP tools (`nifra_<name>_context` etc.);
 * each value is a path relative to the root that contains its own `nifra.config.ts` /
 * `backend/framework.ts`.
 *
 * Example:
 * ```ts
 * // nifra.config.ts (workspace root)
 * export const apps = {
 *   dashboard: "./apps/dashboard",
 *   portal:    "./apps/portal",
 * }
 * ```
 */
export interface NifraMonorepoConfig {
  readonly apps: Readonly<Record<string, string>>
}

/**
 * Detect whether `cwd` is a monorepo root: has `nifra.config.ts` that exports `apps`, but no
 * `routes/` directory (so it's not itself a nifra app). Returns the `apps` map if so, else `null`.
 */
export async function detectMonorepo(
  cwd: string,
  options: LoadAppOptions = {},
): Promise<NifraMonorepoConfig | null> {
  const configPath = resolve(cwd, "nifra.config.ts")
  if (!existsSync(configPath) || existsSync(resolve(cwd, "routes"))) return null
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: dynamic module import returns untyped namespace; exports are verified at load boundary
  const mod = (await import(
    options.importQuery ? `${configPath}?${options.importQuery}` : configPath
  ).catch(() => null)) as Partial<NifraMonorepoConfig> | null
  if (!mod || typeof mod.apps !== "object" || mod.apps === null) return null
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to Record<string, string> per upstream guard/contract
  return { apps: mod.apps as Record<string, string> }
}

/**
 * Load all apps declared in a monorepo config. Returns `{ name, cwd, app }[]` in declaration order.
 * Individual app load failures throw - each app must be valid.
 */
export async function loadMonorepoApps(
  rootCwd: string,
  config: NifraMonorepoConfig,
): Promise<Array<{ name: string; cwd: string }>> {
  return Object.entries(config.apps).map(([name, rel]) => ({
    name,
    cwd: resolve(rootCwd, rel),
  }))
}

const isAdapter = (v: unknown): boolean => typeof v === "object" && v !== null

const importWithQuery = (path: string, query: string | undefined): Promise<unknown> =>
  import(query === undefined || query === "" ? path : `${path}?${query}`)

/** Whether `cwd` has a web config file, the one thing that makes it more than its backend. */
export const hasAppConfig = (cwd: string): boolean =>
  existsSync(resolve(cwd, CONFIG_FILE)) || existsSync(resolve(cwd, FRAMEWORK_FILE))

/**
 * What reads only the backend: the whole app when it has a web config, else `backend/app.ts`
 * alone, so an API-only app needs no adapter for its routes, context, hooks or OpenAPI document.
 */
export async function loadBackendApp(
  cwd: string,
  options: LoadAppOptions = {},
): Promise<IntrospectedApp> {
  if (hasAppConfig(cwd)) return loadApp(cwd, "dist", options)
  assertCurrentLayout(cwd)
  const backendPath = resolve(cwd, BACKEND_APP_FILE)
  if (!existsSync(backendPath)) {
    throw new Error(
      `[nifra] no ${CONFIG_FILE}, ${FRAMEWORK_FILE} or ${BACKEND_APP_FILE} in ${cwd}: a web app needs its config, an API-only app its ${BACKEND_APP_FILE}`,
    )
  }
  const backend =
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    ((await importWithQuery(backendPath, options.importQuery)) as { backend?: unknown }).backend
  return { cwd, backend }
}

/** The fields the generated server entry imports from backend/framework.ts, and `publicEnvPrefix`,
 * which `nifra check` reads there too: each command must draw the browser-env line in one place. */
const SERVER_OPTIONS = [...FRAMEWORK_WEB_OPTIONS, "use", "publicEnvPrefix"] as const

/**
 * `config` with each server option it leaves unset taken from backend/framework.ts, so `nifra dev` and
 * the server entry `nifra build` generates read one value without nifra.config.ts re-exporting it.
 */
async function withServerOptions(
  config: Partial<NifraFramework>,
  frameworkPath: string,
  importQuery: string | undefined,
): Promise<Partial<NifraFramework>> {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a config module, read like nifra.config.ts; every web option taken from it is validated below.
  const framework = (await importWithQuery(frameworkPath, importQuery)) as Partial<NifraFramework>
  const taken: Record<string, unknown> = {}
  for (const name of SERVER_OPTIONS) {
    if (config[name] === undefined && framework[name] !== undefined) taken[name] = framework[name]
  }
  assertFrameworkWebOptions(taken, FRAMEWORK_FILE)
  return { ...config, ...taken }
}

/** Discover + validate the app conventions rooted at `cwd`. Prefers `nifra.config.ts`, falls back
 * to `backend/framework.ts`; with both, a server option nifra.config.ts leaves unset comes from
 * backend/framework.ts. Throws a clear, actionable error if neither exists or the config is
 * malformed. */
export async function loadApp(
  cwd: string,
  outDirName = "dist",
  options: LoadAppOptions = {},
): Promise<LoadedApp> {
  // nifra.config.ts is the CLI's config (it may import Vite plugins / the SFC compiler, which a
  // multi-target app keeps OUT of the edge-imported backend/framework.ts). backend/framework.ts is
  // the fallback for a simple single-target app that has no edge build.
  assertCurrentLayout(cwd)
  const configFile = existsSync(resolve(cwd, CONFIG_FILE)) ? CONFIG_FILE : FRAMEWORK_FILE
  const configPath = resolve(cwd, configFile)
  if (!existsSync(configPath)) {
    throw new Error(
      `[nifra] no ${CONFIG_FILE} or ${FRAMEWORK_FILE} found in ${cwd}.\n` +
        "      nifra is zero-config but needs one of them exporting at least:\n" +
        "        export const adapter = reactAdapter            // from @nifrajs/web-react\n" +
        '        export const clientModule = "@nifrajs/web-react/client"\n' +
        "      (create-nifra scaffolds this for you.)" +
        (existsSync(resolve(cwd, BACKEND_APP_FILE))
          ? `\n      With ${BACKEND_APP_FILE} and no web config this is an API-only app: \`nifra routes\`,\n` +
            "      `nifra context`, `nifra openapi` and `nifra mcp` read its backend; pages need the config."
          : ""),
    )
  }
  if (!existsSync(resolve(cwd, "routes"))) {
    throw new Error(
      `[nifra] no routes/ directory in ${cwd} - nifra apps are file-routed under routes/.`,
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows object to Partial shape for optional property reads with undefined checks
  const loaded = (await importWithQuery(configPath, options.importQuery)) as Partial<NifraFramework>
  const fw =
    configFile === CONFIG_FILE && existsSync(resolve(cwd, FRAMEWORK_FILE))
      ? await withServerOptions(loaded, resolve(cwd, FRAMEWORK_FILE), options.importQuery)
      : loaded
  if (!isAdapter(fw.adapter) || typeof fw.clientModule !== "string") {
    throw new Error(
      `[nifra] ${configFile} must export \`adapter\` (a render adapter object) and \`clientModule\` (a string).`,
    )
  }
  assertFrameworkWebOptions(fw, configFile)
  // A `clientModule` given as a RELATIVE path (a local client entry, e.g. `./src/client.tsx`) is
  // resolved to absolute here. It is embedded verbatim as an import specifier in the generated client
  // entry, and `nifra dev` and `nifra build` write that entry into DIFFERENT directories - so a relative
  // specifier would resolve against different bases and load in one phase but not the other. A bare or
  // package specifier (`@nifrajs/web-react/client`) or an already-absolute path is location-independent
  // and passes through unchanged.
  let clientModule: string
  if (fw.clientModule.startsWith("./") || fw.clientModule.startsWith("../")) {
    // The value is embedded in generated import source, not passed directly to a filesystem API.
    // Keep it absolute but slash-normalized so the generated module is identical on POSIX and
    // Windows (Bun accepts an absolute drive path with forward slashes).
    clientModule = resolve(cwd, fw.clientModule).replaceAll("\\", "/")
  } else {
    // A specifier that is neither `./`-relative, scoped (`@…`), nor absolute is read as a BARE PACKAGE
    // specifier - resolved against `node_modules`, not `cwd`. If a real local file sits at that path
    // (a `./` was forgotten: `src/client.tsx` instead of `./src/client.tsx`), the bundler would ignore
    // the file, fail to find a package, and surface an opaque "cannot resolve" deep in the build. Reject
    // it here with the one-character fix rather than letting it fail silently.
    if (
      !isAbsolute(fw.clientModule) &&
      !fw.clientModule.startsWith("@") &&
      existsSync(resolve(cwd, fw.clientModule))
    ) {
      throw new Error(
        `[nifra] clientModule "${fw.clientModule}" has no "./" prefix, so it is read as a bare package ` +
          `specifier - but a local file exists at that path. Prefix it with "./" (e.g. ` +
          `"./${fw.clientModule}") so \`nifra dev\` and \`nifra build\` resolve the same local entry.`,
      )
    }
    clientModule = fw.clientModule
  }
  const [vitePlugins, clientPlugins, serverPlugins] = await Promise.all([
    resolvePlugins(fw.vitePlugins),
    resolvePlugins(fw.clientPlugins),
    resolvePlugins(fw.serverPlugins),
  ])
  const resolvedPlugins = { vitePlugins, clientPlugins, serverPlugins }
  assertPipelineSeparation(resolvedPlugins, configFile)

  let backend: unknown
  const backendPath = resolve(cwd, BACKEND_APP_FILE)
  if (existsSync(backendPath)) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    backend = ((await importWithQuery(backendPath, options.importQuery)) as { backend?: unknown })
      .backend
  }

  return {
    cwd,
    configPath,
    routesDir: resolve(cwd, "routes"),
    outDir: resolve(cwd, outDirName),
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to NifraFramework, per upstream guard/contract
    framework: { ...fw, clientModule } as NifraFramework,
    resolvedPlugins,
    backend,
  }
}
