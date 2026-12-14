/**
 * The `nifra dev --bun` boundary-plugin channel.
 *
 * Bun's dev-server bundling (`Bun.serve` HTML imports) accepts plugins ONLY through bunfig's
 * `[serve.static] plugins` - there is no programmatic option (upstream ask: oven-sh/bun#36830), and
 * a runtime `Bun.plugin()` never reaches it. Without a plugin there, a `*.fn` server-function
 * module would ship to the browser WHOLE (body, DB handles, secrets) instead of as the RPC stub the
 * production client build emits, and backend code a browser module imports would be served instead
 * of refused.
 *
 * The same channel is the only way an app's OWN `clientPlugins` (SFC compilers and the like) can reach
 * that bundler: the CLI holds them as plugin OBJECTS, and bunfig accepts only module paths - so the
 * generated module re-imports the app's config and composes them in.
 *
 * So the CLI generates, under `.nifra/dev-bun/`:
 *   - `boundary-plugin.ts` - default-exports one plugin composing the SAME `zoneGuardPlugin` +
 *     `serverFnStubPlugin` + CSS Modules transform the production build uses (imported from
 *     `@nifrajs/web`, resolved from the app - identical transforms, not re-implementations), plus
 * the     app's own `clientPlugins`;
 *   - `bunfig.toml` - the app's ENTIRE bunfig carried over verbatim (jsx, loaders, defines, install
 *     settings - dropping any of them would give dev a different Bun than the app configured), except
 *     that `[serve.static] plugins` names only the boundary plugin, which composes the app's own
 *     entries last, in their order; path-bearing entries (`preload`, plugin paths) are re-rooted at
 *     the app, because bunfig resolves relative entries against the CONFIG file's directory; and
 *     the config's `define` is layered over both `[define]` and `[serve.static] define`;
 *   - `launch-token` - a per-launch random value (see below).
 *
 * `dev --bun` then re-execs itself once with `--config=<generated>` (bunfig is read at process
 * start, so the already-running CLI can't adopt it) - see `cli.ts`.
 *
 * ## Why a random launch token, not a fixed marker
 *
 * The child must know it IS the configured child. A fixed sentinel (`SOME_VAR=1`) would let any
 * inherited environment - a CI wrapper, a shell profile, another tool - satisfy the check and skip
 * the config generation entirely, serving the app with NO boundary plugins: a silent secret leak
 * switched on by an environment variable. So the parent mints a fresh `crypto.randomUUID()` per
 * launch, writes it beside the generated config, and passes it in the child's env; the child accepts
 * only a token that matches the file, and CONSUMES the file on first read so a stale env value can
 * never satisfy a later launch. An unverifiable token means the process acts as a parent and
 * regenerates - fail closed, never serve unproven.
 */
import { timingSafeEqual } from "node:crypto"
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs"
import { relative, resolve } from "node:path"
import { readSingleCopyDeclaration } from "@nifrajs/core/single-copy"

const TOML_ESCAPES: Readonly<Record<string, string>> = {
  "\\": "\\\\",
  '"': '\\"',
  "\b": "\\b",
  "\t": "\\t",
  "\n": "\\n",
  "\f": "\\f",
  "\r": "\\r",
}

/** TOML string literal: basic (double-quoted) form. A basic string may hold no raw control
 * character, so each one is escaped along with the quote and the backslash. */
function tomlString(value: string): string {
  let out = '"'
  for (const char of value) {
    const code = char.charCodeAt(0)
    out +=
      TOML_ESCAPES[char] ??
      (code < 0x20 || code === 0x7f ? `\\u${code.toString(16).padStart(4, "0")}` : char)
  }
  return `${out}"`
}

/** A parsed bunfig: plain data from `Bun.TOML.parse`. */
type BunfigData = Record<string, unknown>

/** Parse the app's bunfig. Malformed TOML fails LOUDLY with the parse error - silently treating a
 * broken config as empty would run dev with different Bun settings than the app declares. */
export function parseUserBunfig(toml: string | undefined): BunfigData {
  if (toml === undefined) return {}
  try {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to BunfigData per upstream guard/contract
    return (Bun.TOML.parse(toml) ?? {}) as BunfigData
  } catch (err) {
    throw new Error(
      `[nifra] the app's bunfig.toml does not parse, so \`nifra dev --bun\` cannot carry it into ` +
        `the dev server's config: ${err instanceof Error ? err.message : String(err)}`,
    )
  }
}

const BARE_KEY = /^[A-Za-z0-9_-]+$/
const tomlKey = (key: string): string => (BARE_KEY.test(key) ? key : tomlString(key))

function tomlValue(value: unknown, path: string): string {
  if (typeof value === "string") return tomlString(value)
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (Array.isArray(value)) {
    return `[${value.map((item, i) => tomlValue(item, `${path}[${i}]`)).join(", ")}]`
  }
  throw new Error(
    `[nifra] bunfig field \`${path}\` has a shape \`nifra dev --bun\` cannot re-serialize ` +
      `(supported: strings, numbers, booleans, arrays of those, and nested tables). ` +
      `Move it out of bunfig.toml for the Bun dev loop, or report the shape.`,
  )
}

const isTable = (value: unknown): value is BunfigData =>
  typeof value === "object" && value !== null && !Array.isArray(value)

/** Serialize a parsed bunfig back to TOML: scalar/array keys first, then nested tables as dotted
 * `[section]` headers, recursively. Every field round-trips or the serializer throws - a field
 * silently dropped here would be a dev server running different Bun settings than the app's. */
export function serializeBunfig(data: BunfigData): string {
  const lines: string[] = []
  const walk = (table: BunfigData, prefix: string): void => {
    const scalars = Object.entries(table).filter(([, v]) => !isTable(v))
    const tables = Object.entries(table).filter((entry): entry is [string, BunfigData] =>
      isTable(entry[1]),
    )
    if (prefix !== "" && scalars.length > 0) lines.push(`[${prefix}]`)
    for (const [key, value] of scalars) {
      lines.push(`${tomlKey(key)} = ${tomlValue(value, prefix === "" ? key : `${prefix}.${key}`)}`)
    }
    for (const [key, value] of tables) {
      const next = prefix === "" ? tomlKey(key) : `${prefix}.${tomlKey(key)}`
      // A table with ONLY sub-tables still needs no header of its own; recursion emits the leaves.
      walk(value, next)
    }
  }
  walk(data, "")
  return `${lines.join("\n")}\n`
}

/** A bunfig entry that names a file, re-rooted at the APP: bunfig resolves a relative entry against
 * the config file's own directory, which for the generated config is `.nifra/dev-bun/`. */
const resolveEntry = (entry: unknown, appRoot: string): unknown =>
  typeof entry === "string" && entry.startsWith(".") ? resolve(appRoot, entry) : entry

/** The app's own `[serve.static] plugins`, re-rooted at the app, for the boundary module to compose. */
export function userServePlugins(user: BunfigData, appRoot: string): string[] {
  const serve = isTable(user.serve) ? user.serve : {}
  const serveStatic = isTable(serve.static) ? serve.static : {}
  const plugins = Array.isArray(serveStatic.plugins) ? serveStatic.plugins : []
  return plugins.map((entry, i) => {
    const resolved = resolveEntry(entry, appRoot)
    if (typeof resolved !== "string") {
      throw new Error(`[nifra] bunfig field \`serve.static.plugins[${i}]\` must be a module path`)
    }
    return resolved
  })
}

/** Render the generated bunfig: the user's config carried whole, with `[serve.static] plugins` naming
 * only the boundary plugin (it composes the app's own entries, see {@link userServePlugins}),
 * `preload` re-rooted at the APP, and the config's `define` added to both halves. */
export function renderDevBunfig(
  boundaryPluginPath: string,
  user: BunfigData,
  appRoot: string,
  define: Readonly<Record<string, string>> = {},
  clientDefine: Readonly<Record<string, string>> = {},
): string {
  const data: BunfigData = structuredClone(user)
  if (data.preload !== undefined) {
    const entries = Array.isArray(data.preload) ? data.preload : [data.preload]
    data.preload = entries.map((entry) => resolveEntry(entry, appRoot))
  }
  const serve = isTable(data.serve) ? data.serve : {}
  data.serve = serve
  const serveStatic = isTable(serve.static) ? serve.static : {}
  serve.static = serveStatic
  serveStatic.plugins = [boundaryPluginPath]
  if (Object.keys(clientDefine).length > 0) {
    // Client only, as `nifra build` bakes the public environment into the client bundle alone. The
    // app's own bunfig defines beat it, the top-level one too (SSR reads it, so the client must agree),
    // and the config's `define` below beats both.
    const own = isTable(data.define) ? data.define : {}
    const fromEnv = Object.fromEntries(
      Object.entries(clientDefine).filter(([key]) => !(key in own)),
    )
    const shared = Object.fromEntries(Object.entries(own).filter(([key]) => key in clientDefine))
    serveStatic.define = Object.assign(
      {},
      fromEnv,
      shared,
      isTable(serveStatic.define) ? serveStatic.define : {},
    )
  }
  if (Object.keys(define).length > 0) {
    for (const [key, value] of Object.entries(define)) {
      if (typeof value !== "string") {
        throw new Error(
          `[nifra] \`define\` entry \`${key}\` must be a string of source code, such as "true" or ` +
            `'"text"' - it replaces the name in the bundle as written.`,
        )
      }
    }
    // `nifra build` applies `define` to the client and the server bundle. In dev the two halves read
    // different keys: the runtime SSR runs in honours only top-level `[define]`, Bun's dev-server
    // bundler only `[serve.static] define`. Layered last, so a clash resolves the way production does.
    data.define = Object.assign(isTable(data.define) ? data.define : {}, define)
    serveStatic.define = Object.assign(
      isTable(serveStatic.define) ? serveStatic.define : {},
      define,
    )
  }
  return (
    "# Generated by `nifra dev --bun` - do not edit. Regenerated on every dev start.\n" +
    "# The app's own bunfig is carried over verbatim; [serve.static] plugins additionally deliver\n" +
    "# the client-boundary plugins (zone guard, server-fn stubs) to Bun's dev-server\n" +
    "# bundler, which only accepts plugins via this channel (oven-sh/bun#36830). The app's\n" +
    "# config `define` is added to [define] (SSR) and [serve.static] define (client).\n" +
    serializeBunfig(data)
  )
}

/** A TS/JS import specifier for `target` as seen from `fromDir`, always `./`-prefixed and posix-slashed
 * so it reads as a FILE path to the module loader rather than a package name. */
function relativeSpecifier(fromDir: string, target: string): string {
  const rel = relative(fromDir, target).replaceAll("\\", "/")
  return rel.startsWith(".") ? rel : `./${rel}`
}

/**
 * The generated plugin module: compose the production boundary plugins, the production CSS Modules
 * transform, and the APP's own `clientPlugins` into one default export.
 *
 * The `@nifrajs/*` specifiers are bare so they resolve from the APP's install (the module lives under
 * the app's `.nifra/`), keeping dev transforms byte-identical to production's.
 *
 * `configPath` is the app's `nifra.config.ts` (or `backend/framework.ts`). Importing it here is the
 * only way an app's `clientPlugins` can reach Bun's dev-server bundler at all: that bundler takes
 * plugins as module PATHS via bunfig, never as the plugin objects the CLI already holds in memory.
 * Without this an app whose transforms live in `clientPlugins` had no working Bun dev loop - its
 * client would be bundled with the transform silently missing. `setup` is async because
 * `clientPlugins` may be a thunk.
 *
 * `servePlugins` are the app's own bunfig `[serve.static] plugins`, composed last and in order rather
 * than listed beside this module, so that every plugin reaching the bundler registers through
 * `reserveDevSpecifiers` (see `@nifrajs/web/internal/dev-reserved`).
 *
 * `singleCopy` is whether `package.json` declares `"nifra": { "singleCopy": [...] }`. The declared
 * resolver then runs where `buildClient` runs it, after the zone guard; an app that also lists
 * `singleCopyPlugin()` in `clientPlugins` gets its own instance in that place, once.
 *
 * `publicEnvPrefix` is the value `loadApp` resolved across both configs, written in as a literal:
 * importing it from `configPath` would miss one set only in `backend/framework.ts`.
 */
export function renderBoundaryPluginModule(
  configPath?: string,
  pluginDir?: string,
  servePlugins: readonly string[] = [],
  singleCopy = false,
  publicEnvPrefix?: string,
): string {
  const appImport =
    configPath !== undefined && pluginDir !== undefined
      ? `import * as appConfig from ${tomlString(relativeSpecifier(pluginDir, configPath))}\n`
      : ""
  const appPluginsSetup =
    appImport === ""
      ? "    const appPlugins = []\n"
      : `    // The app's OWN client transforms (SFC compilers etc.). \`clientPlugins\` may be a thunk.
    const field = appConfig.clientPlugins
    const appPlugins = (typeof field === "function" ? await field() : field) ?? []
`
  const singleCopySetup = singleCopy
    ? `    const listedSingleCopy = appPlugins.find((p) => p?.name === "nifra-single-copy")
    ;(listedSingleCopy ?? singleCopyPlugin({ cwd: appRoot })).setup(guarded)
`
    : ""
  // Without a declaration the app's plugins are read where they are set up, as before.
  const appSetup =
    appImport === ""
      ? ""
      : singleCopy
        ? "    for (const p of appPlugins) if (p !== listedSingleCopy) await p.setup(guarded)\n"
        : `${appPluginsSetup}    for (const p of appPlugins) await p.setup(guarded)\n`
  const serveSetup =
    servePlugins.length === 0
      ? ""
      : `    // The app's own bunfig [serve.static] plugins, as Bun would load them, in their order.
    for (const specifier of ${JSON.stringify(servePlugins)}) {
      const plugin = (await import(specifier)).default
      if (typeof plugin?.setup !== "function") {
        throw new TypeError(\`[nifra] bunfig.toml [serve.static] plugin "\${specifier}" does not default-export a bundler plugin\`)
      }
      await plugin.setup(guarded)
    }
`
  return `// Generated by \`nifra dev\` (Bun pipeline) - do not edit. Regenerated on every dev start.
import { importGlobPlugin, serverFnStubPlugin, zoneGuardPlugin } from "@nifrajs/web/build"
import { reserveDevSpecifiers } from "@nifrajs/web/internal/dev-reserved"
import { cssModulesBunPlugin } from "@nifrajs/web/plugins/css-modules"
${singleCopy ? 'import { singleCopyPlugin } from "@nifrajs/core/single-copy"\n' : ""}${appImport}
// This module lives at <app>/.nifra/dev-bun/, so the app root is two directories up.
const appRoot = Bun.fileURLToPath(new URL("../../", import.meta.url))
const zones = zoneGuardPlugin({
  appRoot,${publicEnvPrefix === undefined ? "" : `\n  publicEnvPrefix: ${JSON.stringify(publicEnvPrefix)},`}
})
const fn = serverFnStubPlugin()
const cssModules = cssModulesBunPlugin("dom")
const globs = importGlobPlugin({ root: appRoot })

export default {
  name: "nifra-dev-boundary",
  async setup(build) {
    // Every plugin below registers through this view: a resolve filter matching the dev entry script
    // or Bun's built-in React refresh runtime breaks the page even when its handler declines.
    const guarded = reserveDevSpecifiers(build)
${singleCopy ? appPluginsSetup : ""}    // Boundary first: an app plugin must never get to transform a module that the boundary is about
    // to refuse or stub, or the transform decides what ships instead of the boundary.
    zones.setup(guarded)
${singleCopySetup}    fn.setup(guarded)
    cssModules.setup(guarded)
${appSetup}${serveSetup}    // Last, as in buildClient: a module another plugin loads is that plugin's.
    globs.setup(guarded)
  },
}
`
}

export interface BunDevConfig {
  readonly bunfigPath: string
  /** Per-launch random value the re-exec'd child must present (and the file copy it must match). */
  readonly launchToken: string
}

const TOKEN_FILE = "launch-token"

/** Write the generated config for an app; returns the bunfig path to re-exec with and the fresh
 * launch token to pass in the child's environment. `configPath` (the app's `nifra.config.ts` /
 * `backend/framework.ts`) is what lets the app's own `clientPlugins` reach Bun's dev-server
 * bundler; `define` and `publicEnvPrefix` are the loaded config's own. `clientDefine` is what only the
 * client bundle gets: the public environment, which `nifra build` inlines and Bun's dev bundler does not. */
export async function writeBunDevConfig(
  appRoot: string,
  configPath?: string,
  define?: Readonly<Record<string, string>>,
  publicEnvPrefix?: string,
  clientDefine?: Readonly<Record<string, string>>,
): Promise<BunDevConfig> {
  const dir = resolve(appRoot, ".nifra", "dev-bun")
  mkdirSync(dir, { recursive: true })
  const pluginPath = resolve(dir, "boundary-plugin.ts")
  const userToml = await Bun.file(resolve(appRoot, "bunfig.toml"))
    .text()
    .catch(() => undefined)
  const user = parseUserBunfig(userToml)
  writeFileSync(
    pluginPath,
    renderBoundaryPluginModule(
      configPath,
      dir,
      userServePlugins(user, appRoot),
      readSingleCopyDeclaration(appRoot) !== undefined,
      publicEnvPrefix,
    ),
  )
  const bunfigPath = resolve(dir, "bunfig.toml")
  writeFileSync(bunfigPath, renderDevBunfig(pluginPath, user, appRoot, define, clientDefine))
  const launchToken = crypto.randomUUID()
  writeFileSync(resolve(dir, TOKEN_FILE), launchToken)
  return { bunfigPath, launchToken }
}

/**
 * Child-side proof of a configured launch: the presented token must match the token file the parent
 * just wrote, compared in constant time. The file is CONSUMED (deleted) on the first attempt either
 * way, so a stale environment value can never satisfy a later launch. `false` means this process
 * cannot prove the boundary config is active and must act as a parent (regenerate + re-exec) - the
 * fail-closed direction.
 */
export function consumeLaunchToken(appRoot: string, presented: string | undefined): boolean {
  if (presented === undefined || presented === "") return false
  const path = resolve(appRoot, ".nifra", "dev-bun", TOKEN_FILE)
  let stored: string
  try {
    stored = readFileSync(path, "utf8")
  } catch {
    return false
  }
  try {
    unlinkSync(path)
  } catch {
    // Already consumed by a race - the comparison below still decides on the bytes read.
  }
  const a = Buffer.from(stored)
  const b = Buffer.from(presented)
  return a.length === b.length && timingSafeEqual(a, b)
}
