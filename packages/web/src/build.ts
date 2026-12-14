import { formatBuildLog } from "./diagnostic.ts"
import { publicEnvDefines } from "./internal/public-env.ts"

export {
  buildWithDeploymentAdapter,
  DEPLOYMENT_ADAPTER_API_VERSION,
  type DeploymentAdapterBuildInput,
  type DeploymentAdapterBuildResult,
  type DeploymentAdapterContext,
  type DeploymentAdapterFile,
  type DeploymentAdapterOutput,
  type DeploymentTargetAdapter,
} from "./deployment-adapter.ts"

export { publicEnvDefines } from "./internal/public-env.ts"

/**
 * `@nifrajs/web/build` - the production build (Bun-only, build-time). `buildClient` codegens + bundles
 * the client entry (content-hashed, code-split); `buildServer` codegens the static-import server
 * manifest + bundles a self-contained **worker** for the disk-less edge (Cloudflare Workers). Both
 * are Bun-specific and never on the request path (own subpath, like `@nifrajs/web/fs`); the *output*
 * runs on any runtime.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { cp, lstat, mkdir, realpath } from "node:fs/promises"
import {
  dirname,
  isAbsolute,
  join,
  basename as pathBasename,
  posix,
  relative,
  resolve as resolvePath,
  sep,
} from "node:path"
import { brotliCompressSync, gzipSync } from "node:zlib"
import {
  singleCopyPlugin as declaredSingleCopyPlugin,
  readSingleCopyDeclaration,
} from "@nifrajs/core/single-copy"
import { isHiddenPath, ONE_DAY, staticEncodingSuffix } from "@nifrajs/core/static-file"
import { type BunPlugin, Glob } from "bun"
import {
  aggregateSizeReport,
  type BuildManifest,
  type BuildTarget,
  type BuildTargetPlan,
  type Bundler,
  buildAssetPaths,
  type ChunkSize,
  type ClientRouteAssets,
  clientRouteAssets,
  detectNodeBuiltinsInClient,
  detectServerOnlyInClient,
  formatNodeBuiltinLeak,
  formatServerOnlyLeak,
  parseBuildTarget,
  parseManifestBuildAssets,
  parseManifestClientEntry,
  parseManifestCopyChunks,
  parseManifestCssLoading,
  parseManifestRouteStyles,
  parseManifestStyles,
  planBuildTarget,
  type ServerBuild,
  type SizeReport,
  type VercelRuntime,
  validateVercelRuntime,
} from "./build-plan.ts"
import { sanitizeOutputNames } from "./chunk-names.ts"
import { type CssLoadingMode, normalizeCssCodeSplit, normalizeCssLoading } from "./css-contract.ts"
import { discoverRoutes } from "./fs.ts"
import { generateServerManifest, type LiveClientEntry } from "./index.ts"
import {
  clientEntryFiles,
  pageStyles,
  serverLoaderRoutes,
  writeClientEntry,
  writeClientManifest,
  writeServerManifest,
} from "./internal/build-steps.ts"
import { clientPreloads } from "./internal/client-preloads.ts"
import { missingClientEntry } from "./internal/codegen.ts"
import { loadCopySplit } from "./internal/copy-split.ts"
import { assertDisposableDir } from "./internal/disposable-dir.ts"
import { entryChunks } from "./internal/entry-chunks.ts"
import { escapeRegExp } from "./internal/escape-regexp.ts"
import { dedupePolicyFor } from "./internal/identity-policy.ts"
import { emitPluginImages, isImageAssetUrl } from "./internal/image-assets.ts"
import { adapterRefusal } from "./internal/node-adapter.ts"
import { nodeHandlerSource } from "./internal/node-handler-source.ts"
import { assertIdentityParity } from "./internal/parity.ts"
import {
  type ServerPrerenderedPage,
  servablePrerenderedPages,
} from "./internal/prerendered-pages.ts"
import { privateEnvCheck } from "./internal/private-env.ts"
import { publicUrlPaths } from "./internal/public-url.ts"
import { clientReportRoutes } from "./internal/report-hydration.ts"
import {
  assertNoSecrets,
  buildEnvironment,
  emittedScanFiles,
  formatSecretFindings,
  graphScanInput,
  originName,
  publicScanFiles,
  type SecretExemption,
  SecretScanError,
  scanForSecrets,
  textOf,
} from "./internal/secret-scan.ts"
import {
  generateServerFnStub,
  SERVER_FN_MODULE,
  serverFnNamespace,
} from "./internal/server-boundary.ts"
import { formatUnsupportedBuiltins, unsupportedBuiltins } from "./internal/target-compat.ts"
import {
  accountEmittedFiles,
  bunModuleSource,
  type EmittedFile,
  formatClientGraphVerdict,
  formatServerGraphVerdict,
  formatUnaccountedOutput,
  verifyClientGraph,
  verifyServerGraph,
} from "./internal/zone-graph.ts"
import { type ClientModuleGraph, fromBunMetafile } from "./module-graph.ts"
import { assertNoImportGlob, importGlobPlugin } from "./plugins/import-glob.ts"
import { zoneGuardPlugin } from "./plugins/zone-guard.ts"
// `buildTarget(static)` drives the SSG prerender engine directly (it's also re-exported below).
import { type PrerenderOptions, prerenderRoutes } from "./prerender.ts"
import { createZoneClassifier } from "./zones.ts"

export * from "./build-plan.ts"

const basename = (path: string): string => pathBasename(path)
// The lazy shape declares `const loaders`, the eager shape `const modules`. Anchored at a line start,
// NOT `.includes("const loaders =")`: the real emit is `const loaders: Record<...> = {`, whose `:` type
// annotation sits between the name and the `=`, so the ` =` substring never matched and every lazy
// manifest was re-synced as eager (silently converting `import()` splitting into a single eager bundle).
const MANIFEST_IS_LAZY = /^const loaders\b/m
const entryName = (file: string): string => {
  const base = basename(file)
  const dot = base.lastIndexOf(".")
  return dot === -1 ? base : base.slice(0, dot)
}

/** The slice of Bun's build metafile this build path reads: per JS OUTPUT, its source `entryPoint` and
 * the `cssBundle` Bun emitted for that entry. The guard-facing import graph is adapted separately by
 * `fromBunMetafile`; this smaller view is only for the per-route stylesheet map. */
interface BunMetafile {
  readonly outputs?: Readonly<
    Record<
      string,
      {
        readonly entryPoint?: string
        readonly cssBundle?: string
        readonly inputs?: Readonly<Record<string, unknown>>
      }
    >
  >
}

// A page a bun or node build answers from its file (`generateServerEntry`'s `prerenderedPages`).
export type { ServerPrerenderedPage } from "./internal/prerendered-pages.ts"
// The secret scan every client build, `public/` copy and prerender runs.
export type { SecretExemption, SecretRule } from "./internal/secret-scan.ts"
// Build-time SSG: prerender opted-in static + dynamic routes to `index.html` (+ static `_data.json`),
// run after `buildClient`.
export {
  type CloudflarePagesRoutes,
  type CloudflarePagesRoutesOptions,
  cloudflarePagesRoutes,
  dataFileFor,
  htmlFileFor,
  type PrerenderApp,
  type PrerenderEntry,
  type PrerenderOptions,
  type PrerenderResult,
  prerenderRoutes,
} from "./prerender.ts"

export interface BuildClientOptions {
  /** Collect initial client assets for the build report without adding data to deploy artifacts. */
  readonly onRouteAssets?: ((routes: readonly ClientRouteAssets[]) => void) | undefined
  /** The `routes/` directory to discover (absolute path). */
  readonly routesDir: string
  /** Output directory for the bundle + `manifest.json` (absolute path). */
  readonly outDir: string
  /** The adapter's client runtime (exports `mountRouter`), e.g. `"@nifrajs/web-solid/client"`. */
  readonly clientModule: string
  /** Route/layout file → import specifier (default: `${routesDir}/${file}`). */
  readonly resolve?: (file: string) => string
  /** Adapter build plugins (e.g. `solidBunPlugin("dom")`). */
  readonly plugins?: readonly BunPlugin[]
  /** `Bun.build` export conditions (e.g. `["bun", "browser"]`). */
  readonly conditions?: readonly string[]
  /** Compile-time replacements (e.g. `{ "process.env.NODE_ENV": '"production"' }`). */
  readonly define?: Readonly<Record<string, string>>
  /** Minify the output (default `true`). */
  readonly minify?: boolean
  /** URL prefix the assets are served under (default `"/assets/"`); also Bun's chunk `publicPath`. */
  readonly publicPath?: string
  /**
   * Directory of user-authored static files copied into the build and served at the root (default
   * `"public"`). Absent directory ⇒ nothing copied, no error.
   *
   * NOT the same thing as {@link publicPath}, despite the names: that is the URL prefix for
   * content-hashed bundle chunks and never covers files an author put on disk. The collision is a
   * real source of confusion, which is why both are spelled out here.
   */
  readonly publicDir?: string | false
  /**
   * Prefix that opts an environment variable into the **client** bundle (Vite/Next convention; default
   * `"PUBLIC_"`). Every var in the build environment whose name starts with this prefix is baked into
   * the client `define` as `"process.env.NAME": JSON.stringify(value)`, so `process.env.PUBLIC_API_URL`
   * compiles to its literal value in the browser. Vars WITHOUT the prefix are never exposed - the bare
   * `process.env` define resolves them to `undefined`, so server secrets can't leak into the client
   * bundle. Set to `""` to disable auto-exposure entirely (no var is baked in). `options.define` still
   * wins over an auto-exposed var (it's layered last). Sourced from `Bun.env` (falls back to
   * `process.env`) at build time. */
  readonly publicEnvPrefix?: string
  /**
   * Reviewed false positives of the secret scan, which fails the build when a bundle, source map or
   * `public/` file carries what looks like a credential or the value of a non-public environment
   * variable. Each names its rule, its file (or, for an environment value, its variable) and a reason.
   */
  readonly secretExemptions?: readonly SecretExemption[]
  /**
   * Move copy tables (`@nifrajs/i18n/copy`) into one chunk per locale, so a page's JavaScript carries
   * only the copy of the locale it renders in (default: on when minifying). The server bundle keeps
   * every table whole; the server entry passes the manifest's `copyChunks` to `createWebApp`.
   */
  readonly copySplit?: boolean
  /**
   * The server runs `createWebApp({ live })`: the client entry sends route loads through its live load
   * endpoint and keeps what is on screen fresh: the runtime's `clientEntry`.
   */
  readonly live?: LiveClientEntry | undefined
  /**
   * A module whose default export is the `fetch` the client router reaches its server through (see
   * {@link serverFetch}). For pages that ship inside a native shell while the server lives elsewhere:
   * the route-data GETs, prefetches and action POSTs go through it.
   */
  readonly transport?: string | undefined
}

/**
 * The `process.env.<NAME>` → `JSON.stringify(value)` define entries for every env var whose name
 * carries `prefix` (the Vite/Next public-env convention). Exposing ONLY the prefixed vars is the
 * security boundary: an unprefixed var (a secret) never gets a define, so the bare `process.env`
 * define resolves it to `undefined` in the client bundle. An empty `prefix` exposes nothing (the
 * opt-out). Pure + exported so the prefix/redaction contract is unit-testable without a real build.
 */

/**
 * Cloudflare Pages rejects a `_routes.json` with more than 100 include+exclude rules combined, or any
 * single rule longer than 100 characters.
 */
const CF_MAX_ROUTE_RULES = 100
const CF_MAX_RULE_LENGTH = 100

export interface CloudflareRouteRules {
  readonly include: readonly string[]
  readonly exclude: readonly string[]
  /** Public files the budget could not name, so the build can say so instead of capping silently. */
  readonly omitted: readonly string[]
}

/**
 * What a route pattern's first URL segment says about the paths it can reach.
 *
 * The three cases are genuinely different and collapsing them is a fail-open bug: `/` reaches only the
 * root and can never match below a directory, while `/:locale/about` can match below ANY directory, and
 * both would otherwise read as "no literal first segment". `dynamic` is also where unrecognised syntax
 * lands, deliberately - a pattern form this does not understand must never be taken as proof that
 * nothing matches.
 */
type FirstSegment =
  | { readonly kind: "root" }
  | { readonly kind: "literal"; readonly value: string }
  | { readonly kind: "dynamic" }

function firstSegmentOf(pattern: string): FirstSegment {
  const first = pattern.split("/").find((segment) => segment !== "")
  if (first === undefined) return { kind: "root" }
  return /^[A-Za-z0-9._-]+$/.test(first) ? { kind: "literal", value: first } : { kind: "dynamic" }
}

/**
 * Directories under `public/` whose every file can be replaced by one `/<dir>/*` rule.
 *
 * Safe only when no route can ever be served beneath that directory, because the glob does not merely
 * describe today's files - it hands Pages every future path under the prefix, and the worker never sees
 * them. A `public/blog/hero.png` next to a `/blog/:slug` route is the ordinary case that breaks: the
 * glob would send `/blog/my-post` to the CDN, which has no such file, and the page 404s in production
 * only. So a directory collapses only when every route pattern starts with a literal segment that is
 * something else. One dynamic first segment anywhere (`/:locale/…`) disables collapsing entirely, which
 * is correct - such a route can match under any directory name.
 *
 * A collapsed directory also gives up the app's own 404 page for a missing file beneath it, since the
 * request never reaches the worker. That is the right trade for a directory that holds only static
 * files: a missing image should fail as a fast CDN 404, not as an HTML error page.
 */
function collapsibleDirs(
  publicFiles: readonly string[],
  routePatterns: readonly string[],
): ReadonlySet<string> {
  const reserved = new Set<string>()
  for (const pattern of routePatterns) {
    const first = firstSegmentOf(pattern)
    // A dynamic first segment can match anywhere, so nothing is collapsible at all.
    if (first.kind === "dynamic") return new Set()
    // `root` reserves nothing: `/` cannot match a path below a directory.
    if (first.kind === "literal") reserved.add(first.value)
  }
  const dirs = new Set<string>()
  for (const file of publicFiles) {
    const slash = file.indexOf("/", 1)
    if (slash === -1) continue // a root-level file has no directory to collapse into
    const dir = file.slice(1, slash)
    if (!reserved.has(dir)) dirs.add(dir)
  }
  return dirs
}

/**
 * Build the cloudflare `_routes.json` rules for a set of copied public files, within Cloudflare's budget.
 *
 * `exclude` is what Pages serves straight from the CDN instead of invoking the worker, so naming every
 * public file is ideal - and impossible past ~99 of them. A `public/` of icons, fonts and share images
 * clears 100 easily, and the rejection lands at `wrangler pages deploy`, long after the build reported
 * success.
 *
 * A glob is emitted only where it cannot be wrong. `/assets/*` always is: the build owns that prefix
 * outright, since it is where the hashed bundle is written. A `public/` subdirectory is different - the
 * name is the author's, and a `/blog/*` rule would hand Pages every future path under `/blog/`, so a
 * `/blog/:slug` route would 404 from the CDN in production only. {@link collapsibleDirs} therefore
 * collapses a directory only after checking it against the app's real route patterns, which is what
 * makes the compaction safe rather than merely smaller. Everything else stays an exact path, and a name
 * containing `*` is dropped rather than escaped, since the rule would become a wildcard.
 *
 * What still does not fit is dropped, which is safe because the list is only an optimization: the
 * generated worker serves any allowlisted path it receives through the ASSETS binding, so an omitted
 * file costs one worker invocation, not a 404.
 */
export function cloudflareRouteRules(
  publicFiles: readonly string[],
  /**
   * Every route pattern the app serves. Required, not defaulted: an empty list means "this app serves
   * no routes", which makes every directory collapsible - a defensible answer to state deliberately and
   * a dangerous one to arrive at by forgetting the argument.
   */
  routePatterns: readonly string[],
): CloudflareRouteRules {
  const include = ["/*"]
  const exclude = ["/assets/*"]
  const omitted: string[] = []

  // Collapse only where the route table proves nothing can be served beneath the directory, and only
  // when the per-file list would not have fit anyway - a smaller `_routes.json` is worth nothing on its
  // own, and exact paths keep the app's own 404 for a missing file under that directory.
  const perFileFits = publicFiles.length + include.length + exclude.length <= CF_MAX_ROUTE_RULES
  const collapsible = perFileFits ? new Set<string>() : collapsibleDirs(publicFiles, routePatterns)
  const emitted = new Set<string>()

  for (const file of publicFiles) {
    const slash = file.indexOf("/", 1)
    const dir = slash === -1 ? undefined : file.slice(1, slash)
    const collapsed = dir !== undefined && collapsible.has(dir)
    const rule = collapsed ? `/${dir}/*` : file
    if (emitted.has(rule)) continue // already covered by a rule emitted for an earlier file
    // A `*` in a FILE name would turn that file's own rule into a wildcard. A collapsed rule's `*` is
    // ours and deliberate, and the file's name never appears in it, so the check applies to one case.
    if (!collapsed && file.includes("*")) {
      omitted.push(file)
      continue
    }
    if (include.length + exclude.length >= CF_MAX_ROUTE_RULES || rule.length > CF_MAX_RULE_LENGTH) {
      omitted.push(file)
      continue
    }
    exclude.push(rule)
    emitted.add(rule)
  }
  return { include, exclude, omitted }
}

/** The built asset map - the server reads `entry` for the client script + serves `assets`. */
/**
 * Copy `from` into `to`, returning the URL paths copied (sorted). Hidden entries other than
 * `.well-known` are skipped, as development never serves them: every target ships this list, and a
 * CDN-hosted one serves whatever was copied.
 *
 * Lives here, not in `public-dir.ts`, because it is BUILD-time: it reaches for `Bun.Glob` and
 * `node:fs`, and `public-dir.ts` is reachable from the client bundle graph through the package
 * entry - a dynamic `import("bun")` there fails the browser build outright.
 */
export async function copyPublicDir(from: string, to: string): Promise<string[]> {
  const source = resolvePath(from)
  const sourceReal = await realpath(source)
  const copied: string[] = []
  for await (const rel of new Glob("**/*").scan({ cwd: source, dot: true, onlyFiles: false })) {
    if (isHiddenPath(rel)) continue
    const candidate = join(source, rel)
    const candidateStat = await lstat(candidate)
    if (candidateStat.isSymbolicLink()) {
      throw new Error(`[nifra/web] publicDir entry escapes its root through a symlink: ${rel}`)
    }
    if (!candidateStat.isFile()) continue
    const candidateReal = await realpath(candidate)
    if (candidateReal !== sourceReal && !candidateReal.startsWith(sourceReal + sep)) {
      throw new Error(`[nifra/web] publicDir entry escapes its root through a symlink: ${rel}`)
    }
    const target = join(to, rel)
    await mkdir(join(target, ".."), { recursive: true })
    await cp(candidateReal, target)
    copied.push(...publicUrlPaths(rel))
  }
  return copied.sort()
}

/**
 * Re-emit a committed server-manifest from a freshly-discovered route tree, PRESERVING its baked
 * client-asset references (`clientEntry` / `styles` / `routeStyles`) and its eager-vs-lazy shape. This is
 * what makes `nifra sync-manifest` a route-table refresh (renamed / added / removed routes) that does NOT
 * need a full build. It deliberately does NOT rebuild the client bundle: a brand-new HYDRATING route still
 * needs a full build so its client chunk exists - this only re-syncs the server manifest's route table.
 * Pure: `source` + the discovered `manifest` in, new source out.
 */
export function resyncServerManifestSource(
  source: string,
  manifest: Parameters<typeof generateServerManifest>[0],
  routesPrefix: string,
): string {
  const cssLoading = parseManifestCssLoading(source)
  const copyChunks = parseManifestCopyChunks(source)
  const buildAssets = parseManifestBuildAssets(source)
  return generateServerManifest(
    manifest,
    (() => {
      const obj: {
        lazy: boolean
        buildAssets?: string[]
        copyChunks?: Record<string, string>
        cssLoading?: CssLoadingMode
        resolve: (file: string) => string
        clientEntry: string
        styles: string[]
        routeStyles: Record<string, string[]>
      } = {
        resolve: (file) => `${routesPrefix}${file}`,
        clientEntry: parseManifestClientEntry(source) ?? "",
        styles: parseManifestStyles(source),
        routeStyles: parseManifestRouteStyles(source),
        lazy: MANIFEST_IS_LAZY.test(source),
      }
      if (cssLoading !== undefined) obj.cssLoading = cssLoading
      if (copyChunks !== undefined) obj.copyChunks = copyChunks
      if (buildAssets !== undefined) obj.buildAssets = buildAssets
      return obj
    })(),
  )
}

/**
 * Diff the route files a committed server-manifest imports against the files freshly discovered in
 * `routes/`. Returns the `missing` (in routes/, not in manifest - stale manifest) and `extra` (in
 * manifest, gone from routes/ - dangling import) sets. Empty arrays ⇒ in sync. Pure - the caller
 * supplies both file lists (the committed source is parsed via {@link parseManifestRouteFiles}; the
 * fresh list comes from `discoverRoutes`). Lists need not be pre-sorted; the result is sorted.
 */
/**
 * Build the client bundle for a file-routed app. Writes the hashed assets + `manifest.json` to
 * `outDir` and returns the manifest. Throws (with the bundler logs) on build failure - never
 * silently ships a broken bundle.
 */
export async function buildClient(options: BuildClientOptions): Promise<BuildManifest> {
  const { routesDir, outDir, clientModule } = options
  const root = resolvePath(dirname(routesDir))
  await assertIdentityParity(root)
  const resolve = options.resolve ?? ((file: string) => `${routesDir}/${file}`)
  const publicPath = options.publicPath ?? "/assets/"

  // outDir inside publicDir folds the build output back into the public copy on the next run (the
  // bundle lands at public/assets/assets/*), and the dev/prod parity assert then throws on paths no
  // one authored. Reject the overlap up front - no copy behavior is correct for this layout, and the
  // parity symptom names neither option so the cause is unrecoverable from the message.
  const publicRoot = options.publicDir === false ? undefined : (options.publicDir ?? "public")
  if (publicRoot !== undefined) {
    const publicResolved = resolvePath(publicRoot)
    const outResolved = resolvePath(outDir)
    if (outResolved === publicResolved || outResolved.startsWith(publicResolved + sep)) {
      throw new Error(
        `[nifra/web] outDir (${outResolved}) is inside publicDir (${publicResolved}). The public ` +
          `copy would fold the build output back into itself. Move outDir outside publicDir, or ` +
          `pass publicDir: false if the app has no hand-authored static files.`,
      )
    }
  }

  mkdirSync(outDir, { recursive: true })

  const routeManifest = discoverRoutes(routesDir)
  // The bootstrap's filename is `_nifra`-namespaced (not `entry.ts`) so its `[name]` can't collide with
  // a user route named `entry.tsx` when the CSS mapping below excludes the bootstrap's aggregate CSS.
  const mode = options.minify === false ? "development" : "production"
  const copySplit =
    (options.copySplit ?? mode === "production")
      ? await loadCopySplit(root, { skip: [outDir] })
      : undefined
  // PUBLIC_*-prefixed env → client define (Vite/Next convention). Sourced from the build env (`Bun.env`,
  // falling back to `process.env`). Only prefixed vars are baked in; unprefixed secrets stay undefined
  // in the client via the bare `process.env` → `({})` define below. Caller's `options.define` wins (it's
  // layered after these in the `define` object). `Bun` may be absent under non-Bun typecheck - guard it.
  const buildEnv = (typeof Bun !== "undefined" ? Bun.env : undefined) ?? process.env
  const publicDefines = publicEnvDefines(options.publicEnvPrefix ?? "PUBLIC_", buildEnv)
  const privateEnv = privateEnvCheck(options.publicEnvPrefix ?? "PUBLIC_")
  const { dir: entryDir, file: entryFile } = writeClientEntry(
    routesDir,
    ".nifra-client-",
    routeManifest,
    {
      clientModule,
      resolve,
      serverLoaderRoutes:
        options.resolve === undefined && !options.plugins?.length && mode === "production"
          ? serverLoaderRoutes(routesDir, routeManifest)
          : undefined,
      copyChunks: copySplit !== undefined,
      live: options.live,
      transport: options.transport === undefined ? undefined : resolvePath(options.transport),
    },
  )

  // As ADDITIONAL entrypoints the manifest can map each route to its chunk URLs for matched-route
  // preload. `resolve(file)` is the same specifier the bootstrap imports, so the entrypoint + lazy
  // import are the same module (dedup).
  const routeFiles = clientEntryFiles(routeManifest)

  // `metafile: true` asks Bun for the input/output graph - specifically `outputs[js].entryPoint`
  // (the source file) + `outputs[js].cssBundle` (that entry's emitted stylesheet). It's the robust
  // entry→CSS link for per-route splitting: keyed by the unique source path, so it survives
  // same-basename collisions (`index.tsx` + `blog/index.tsx`) that a filename match can't. Not yet in
  // `@types/bun`'s `BuildConfig`, so spread it in (spread props skip the excess-property check).
  const buildExtras = { metafile: true, throw: false }
  const classifier = createZoneClassifier({ appRoot: root, routesDir, generatedFiles: [entryFile] })
  const refused = new Map<string, string>()
  // No `outdir`: the bundle stays in memory until the graph proves it holds browser code only.
  const result = await (async () => {
    try {
      return await Bun.build(
        (() => {
          const obj: {
            define: { "process.env": string; "process.env.NODE_ENV": string }
            conditions?: string[]
            minify: boolean
            plugins: BunPlugin[]
            metafile: boolean
            throw: boolean
            entrypoints: string[]
            target: "browser"
            naming: string
            publicPath: string
            splitting: true
          } = {
            entrypoints: [entryFile, ...routeFiles.map(resolve)],
            target: "browser",
            naming: "[name]-[hash].[ext]",
            publicPath,
            splitting: true,
            ...buildExtras,
            minify: options.minify ?? true,
            plugins: [
              // First, so it sees every file before another plugin's `onLoad` claims it.
              zoneGuardPlugin({
                appRoot: root,
                classifier,
                onDenied: (file, reason) => refused.set(file, reason),
              }),
              ...declaredSingleCopyPlugins(root),
              reactDedupePlugin(routesDir),
              preactDedupePlugin(routesDir),
              svelteDedupePlugin(routesDir),
              serverFnStubPlugin(),
              ...(options.plugins ?? []),
              // Before the copy split: it claims a module that calls the glob and reads it through the split.
              importGlobPlugin({ root }),
              // Last: it rewrites a module no other plugin claims, and the ones that do read through it.
              ...(copySplit === undefined ? [] : [copySplit.plugin]),
            ],
            define: {
              "process.env": "{}",
              "process.env.NODE_ENV": JSON.stringify(mode),
              ...publicDefines,
              ...options.define,
            },
          }
          if (options.conditions) obj.conditions = [...options.conditions]
          return obj
        })(),
      )
    } finally {
      rmSync(entryDir, { recursive: true, force: true })
    }
  })()
  const cwd = process.cwd()
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  const clientMeta = (result as { metafile?: BunMetafile }).metafile
  if (!result.success) {
    // A refused file can be what broke the build (a backend module importing a server-only built-in),
    // so the refusal is the error to show, not the bundler's symptom.
    const verdict =
      refused.size > 0 && clientMeta !== undefined
        ? formatClientGraphVerdict(
            verifyClientGraph(fromBunMetafile(clientMeta), {
              classifier,
              sourceOf: bunModuleSource(cwd),
              privateEnv,
              refused: new Set(refused.keys()),
            }),
          )
        : undefined
    if (verdict !== undefined) throw new Error(verdict)
    if (refused.size > 0) throw new Error(formatRefusedFiles(refused, root))
    throw new Error(
      `[nifra/web] client build failed:\n${result.logs.map((l) => formatBuildLog(l, root)).join("\n")}`,
    )
  }

  const emitted: EmittedFile[] = await Promise.all(
    result.outputs.map(async (out): Promise<EmittedFile> => {
      if (out.kind === "sourcemap") return { name: out.path, kind: "map", text: await out.text() }
      if (out.kind === "asset") {
        if (out.path.endsWith(".css"))
          return { name: out.path, kind: "css", text: await out.text() }
        const text = textOf(new Uint8Array(await out.arrayBuffer()))
        const obj: { text?: string; name: string; kind: "asset" } = {
          name: out.path,
          kind: "asset",
        }
        if (!(text === undefined)) obj.text = text
        return obj
      }
      return { name: out.path, kind: "code", text: await out.text() }
    }),
  )
  assertNoImportGlob(
    emitted.flatMap((file) =>
      file.kind === "code" ? [[relative(cwd, file.name), file.text ?? ""] as const] : [],
    ),
  )
  const eager = new Map<string, string[]>()
  const clientGraph = withEmittedImports(fromBunMetafile(clientMeta), emitted, publicPath, eager)
  const verdict = verifyClientGraph(clientGraph, {
    classifier,
    sourceOf: bunModuleSource(cwd),
    privateEnv,
    refused: new Set(refused.keys()),
  })
  // Two independent records of one fact: a file the plugin refused that the graph never shows means the
  // graph is missing evidence, and the build cannot prove anything else about it either.
  const reported = new Set(verdict.leaks.map((leak) => resolvePath(root, leak.module)))
  const unseen = [...refused.keys()].filter((file) => !reported.has(file))
  const graphMessage = formatClientGraphVerdict(
    unseen.length === 0
      ? verdict
      : {
          ...verdict,
          gaps: [
            ...verdict.gaps,
            ...unseen.map(
              (file) => `${file} was refused while loading but is missing from the graph`,
            ),
          ],
        },
  )
  if (graphMessage !== undefined) throw new Error(graphMessage)
  // #4: a `node:` builtin (e.g. `node:crypto`) pulled into a CLIENT chunk builds fine (Bun substitutes a
  // browser polyfill) but breaks/leaks at runtime. Fail with the chain (entry → … → builtin), through the
  // SHARED formatter so the Vite pipeline's identical guard reads byte-for-byte the same.
  const nodeBuiltinLeak = formatNodeBuiltinLeak(detectNodeBuiltinsInClient(clientGraph))
  if (nodeBuiltinLeak !== undefined) throw new Error(nodeBuiltinLeak)

  // A module that imports the `backend-only` marker yet reached a client chunk: library code the zones
  // cannot place on a side by path alone. Same shared formatter as the Vite pipeline.
  const serverOnlyLeak = formatServerOnlyLeak(detectServerOnlyInClient(clientGraph))
  if (serverOnlyLeak !== undefined) throw new Error(serverOnlyLeak)

  const unaccounted = formatUnaccountedOutput(
    accountEmittedFiles(emitted, clientGraph, {
      classifier,
      sourceOf: bunModuleSource(cwd),
      outDir: resolvePath(outDir),
    }),
  )
  if (unaccounted !== undefined) throw new Error(unaccounted)

  const publicDir = options.publicDir === false ? undefined : (options.publicDir ?? "public")
  const copy = copySplit?.chunks(publicPath)
  const { sources, originsOf } = graphScanInput(clientGraph, bunModuleSource(cwd), classifier)
  const secrets = formatSecretFindings(
    scanForSecrets(
      (() => {
        const obj: {
          exemptions?: readonly SecretExemption[]
          sources: import("./zones.ts").SecretScanFile[]
          artifacts: import("./zones.ts").SecretScanFile[]
          env: NodeJS.ProcessEnv
          publicEnvPrefix: string
        } = {
          sources,
          artifacts: [
            ...emitted.flatMap((file) => {
              if (file.text === undefined) return []
              const name = file.name.replace(/^\.\//, "")
              return emittedScanFiles(name, file.text, originsOf(name))
            }),
            ...(copy?.files ?? []).flatMap((file) => emittedScanFiles(file.name, file.text)),
            ...(publicDir !== undefined && existsSync(publicDir)
              ? publicScanFiles(publicDir, originName(root, resolvePath(publicDir)))
              : []),
          ],
          env: buildEnv,
          publicEnvPrefix: options.publicEnvPrefix ?? "PUBLIC_",
        }
        if (options.secretExemptions) obj.exemptions = options.secretExemptions
        return obj
      })(),
    ),
  )
  if (secrets !== undefined) throw new Error(secrets)

  const outputs = await Promise.all(
    result.outputs.map(async (out) => {
      const path = join(outDir, out.path)
      await Bun.write(path, out)
      return { kind: out.kind, path }
    }),
  )
  for (const file of copy?.files ?? []) writeFileSync(join(outDir, file.name), file.text)

  // Rename any chunk whose basename isn't URL-safe (dynamic-route files become `[slug]-hash.js`) and
  // rewrite the references - otherwise the lazy import 404s and the route silently never hydrates.
  const renamed = sanitizeOutputNames(outputs)
  const toUrl = (path: string): string =>
    `${publicPath}${renamed.get(basename(path)) ?? basename(path)}`
  // Each entry's chunk is the output the metafile names that entry's source for. The position among the
  // entry-point outputs ([bootstrap, ...routeFiles]) is only the fallback, for an entry the metafile
  // does not name by path (a `resolve` that returns a bare specifier). A route's chunks = its layout
  // chain + own file.
  const entryPoints = outputs.filter((o) => o.kind === "entry-point")
  if (entryPoints.length !== routeFiles.length + 1) {
    throw new Error(
      `[nifra/web] expected ${routeFiles.length + 1} entry-point outputs (bootstrap + ${routeFiles.length} routes), got ${entryPoints.length}`,
    )
  }
  const bySource = entryChunks(clientMeta?.outputs ?? {}, cwd)
  const chunkOf = (source: string, position: number): string | undefined => {
    const path = bySource.get(resolvePath(source)) ?? entryPoints[position]?.path
    return path === undefined ? undefined : toUrl(path)
  }
  const entryUrl = chunkOf(entryFile, 0)
  if (entryUrl === undefined) throw new Error("[nifra/web] build produced no entry-point output")
  const fileToChunk = new Map<string, string>()
  routeFiles.forEach((file, i) => {
    const url = chunkOf(resolve(file), i + 1)
    if (url !== undefined) fileToChunk.set(file, url)
  })
  const chunksFor = (chainFiles: readonly string[]): string[] =>
    chainFiles.map((f) => fileToChunk.get(f)).filter((u): u is string => u !== undefined)
  const routes: Record<string, string[]> = {}
  for (const route of routeManifest.routes) {
    routes[route.id] = chunksFor([
      ...route.layoutIds.map((id) => routeManifest.layouts[id]?.file ?? ""),
      route.file,
    ])
  }
  if (routeManifest.notFound) routes._404 = chunksFor([routeManifest.notFound.file])

  // CSS - aggregate: an `import "./x.css"` anywhere → a content-hashed `.css` asset (Bun strips the
  // import from the JS). The bootstrap lazily imports every route, so its **aggregate** stylesheet is
  // the whole app's CSS - the always-safe fallback `createWebApp` links when a route has no per-route
  // entry below. Fallback to all CSS assets if Bun emitted no distinct aggregate.
  const bootstrapName = entryName(entryFile) // `_nifra-entry`
  const cssNameOf = (path: string): string => {
    const base = basename(path)
    return base.slice(0, base.lastIndexOf("-")) // strip `-${hash}.css`
  }
  // `css` is the union of every emitted stylesheet, matching the Vite pipeline (build-vite.ts) so the
  // field means the same thing on both bundlers. The bootstrap aggregate lists first, preserving the
  // fallback link order `createWebApp` uses (whole-app stylesheet before any route-scoped one); the
  // per-route `cssBundle` outputs follow. Dropping those per-route outputs (the old `aggregate`-only
  // shape) left them in `manifest.assets` but not `css`, so a route-scoped stylesheet normalized to
  // `asset:css` and tripped the module-graph parity contract - a bundler-dependent divergence.
  const cssAssets = outputs.filter((o) => o.kind === "asset" && o.path.endsWith(".css"))
  const css: readonly string[] = [
    ...cssAssets.filter((o) => cssNameOf(o.path) === bootstrapName),
    ...cssAssets.filter((o) => cssNameOf(o.path) !== bootstrapName),
  ].map((o) => toUrl(o.path))

  // CSS - per-route: each route/layout file is its own entrypoint, so the build metafile records its
  // `cssBundle` - exactly the CSS that file's subtree uses (shared-component CSS is inlined into each
  // consumer; verified). Keyed by the metafile's unique source `entryPoint`, so it survives
  // same-basename collisions (`index.tsx` + `blog/index.tsx`) that a filename match can't. A page then
  // links only its layout chain + own CSS (deduped); an empty array means the page needs no CSS at all.
  // Absent (→ aggregate fallback) only if Bun emits no metafile/cssBundle - never silently incomplete.
  const cssByEntry = new Map<string, string>()
  const bootstrapEntry = resolvePath(entryFile)
  let bootstrapSources: readonly string[] = []
  const routeSources = new Set<string>()
  for (const out of Object.values(clientMeta?.outputs ?? {})) {
    if (out.entryPoint !== undefined && out.cssBundle !== undefined) {
      const entry = resolvePath(cwd, out.entryPoint)
      cssByEntry.set(entry, toUrl(out.cssBundle))
      const sources = Object.keys(clientMeta?.outputs?.[out.cssBundle]?.inputs ?? {})
      if (entry === bootstrapEntry) bootstrapSources = sources
      else for (const source of sources) routeSources.add(source)
    }
  }
  // A stylesheet the client module imports is bundled only into the bootstrap's CSS, which also holds
  // every route's (the bootstrap imports each route lazily). When it carries CSS no route entry owns,
  // every page links that bundle first, the whole-app stylesheet before any route-scoped one, as a
  // Vite page links the bootstrap's; otherwise the page renders without it.
  const leadingCss = bootstrapSources.some((source) => !routeSources.has(source))
    ? cssByEntry.get(bootstrapEntry)
    : undefined
  const stylesFor = (chainFiles: readonly string[]): readonly string[] => {
    const urls = chainFiles
      .map((f) => (f ? cssByEntry.get(resolvePath(resolve(f))) : undefined))
      .filter((u): u is string => u !== undefined)
    if (leadingCss !== undefined) urls.unshift(leadingCss)
    return [...new Set(urls)]
  }
  // A compiler plugin may attach a global stylesheet to the generated bootstrap rather than to a
  // route entry (StyleX's atomic CSS is one example). In that shape there is no useful per-route map:
  // emitting `routeId: []` would suppress the aggregate `styles` fallback in `createWebApp` and render
  // SSR pages unstyled. Keep routeStyles absent until at least one authored route entry owns CSS.
  const routeCssEntries = [...cssByEntry.keys()].filter((entry) => entry !== bootstrapEntry)
  const routeStyles =
    css.length > 0 && routeCssEntries.length > 0 ? pageStyles(routeManifest, stylesFor) : {}

  // Copy `public/` into the output next to the hashed assets. A missing directory is normal (most
  // apps have none) and must not fail the build.
  const publicFiles =
    publicDir !== undefined && existsSync(publicDir) ? await copyPublicDir(publicDir, outDir) : []

  const copyChunks = copy?.urls ?? {}
  const images = emitPluginImages(options.plugins ?? [], outDir, publicPath)
  const assets = [...outputs.map((o) => toUrl(o.path)), ...Object.values(copyChunks), ...images]
  const imports = new Map([...eager].map(([file, deps]) => [toUrl(file), deps.map(toUrl)]))
  const manifest = writeClientManifest(
    {
      entry: entryUrl,
      assets,
      routes,
      routePreload: clientPreloads(entryUrl, routes, assets, imports),
    },
    { publicFiles, css, routeStyles, copyChunks },
    { routesDir, publicDir, outDir },
  )
  options.onRouteAssets?.(
    clientRouteAssets(manifest, clientReportRoutes(routesDir, routeManifest.routes), imports),
  )
  return manifest
}

export interface BuildServerOptions {
  /** The `routes/` directory to discover (absolute path). */
  readonly routesDir: string
  /** The worker entry module (absolute path) - your `worker.ts`. It imports `{ manifest, clientEntry }`
   * from the generated `./server-manifest`, builds `createWebApp`, and `export default toFetchHandler(app)`. */
  readonly serverEntry: string
  /** Output directory for the bundled worker (absolute path). */
  readonly outDir: string
  /**
   * The manifest `buildClient` returned. Supplies {@link clientEntry}, {@link styles},
   * {@link routeStyles}, {@link copyChunks} and {@link buildAssets} at once, so none can be forgotten
   * (a forgotten `styles` ships unstyled pages); an option given explicitly still wins.
   */
  readonly client?: BuildManifest
  /** The content-hashed client entry URL (from `buildClient`'s manifest) - **baked** into the generated
   * server manifest, since a disk-less worker can't read `manifest.json` at runtime. Required unless
   * {@link client} is given. */
  readonly clientEntry?: string
  /** The app's aggregate stylesheet URLs (`buildClient`'s `BuildManifest.css`) - baked into the generated
   * manifest so the server entry hands them to `createWebApp` (→ `<link rel="stylesheet">`). Omit ⇒ no CSS
   * link (the built SSR page would otherwise render unstyled). */
  readonly styles?: readonly string[] | undefined
  /** Per-route stylesheet URLs (`buildClient`'s `BuildManifest.routeStyles`) - baked alongside `styles`. */
  readonly routeStyles?: Readonly<Record<string, readonly string[]>> | undefined
  /** Copy chunk URLs by locale (`buildClient`'s `BuildManifest.copyChunks`) - baked as `copyChunks`. */
  readonly copyChunks?: Readonly<Record<string, string>> | undefined
  /**
   * Every file the build emitted, by request path (`buildClient`'s `assets` plus its `publicFiles`):
   * baked as `buildAssets` and `isBuildAsset(pathname)` for a host policy or a hand-written static
   * handler. Defaults from {@link client}; without either, the manifest exports neither name.
   */
  readonly buildAssets?: readonly string[] | undefined
  /** How framework-owned stylesheet links should activate before hydration (default `"blocking"`). */
  readonly cssLoading?: CssLoadingMode
  /** Route/layout file → import specifier in the generated manifest (default: a relative path from the
   * manifest's location - written next to `serverEntry` - to `routesDir`). */
  readonly resolve?: (file: string) => string
  /** Filename for the generated server-manifest module, written next to `serverEntry` (default
   * `"server-manifest.ts"`); your `serverEntry` imports it as `./server-manifest`. */
  readonly manifestFile?: string
  /** Adapter build plugins (e.g. `solidBunPlugin("ssr")` - Solid routes need their SSR transform at
   * build time; React's JSX is Bun-native and needs none). */
  readonly plugins?: readonly BunPlugin[]
  /** `Bun.build` resolution conditions (default `["workerd", "edge-light", "browser"]`) - selects each
   * dependency's edge build. */
  readonly conditions?: readonly string[]
  /** Compile-time replacements (default `{ "process.env.NODE_ENV": '"production"' }` → production
   * React/Solid on the edge). Pass an explicit object to override (e.g. `{}` to opt out). */
  readonly define?: Readonly<Record<string, string>>
  /** Minify the output (default `true`). */
  readonly minify?: boolean
  /** `Bun.build` target (default `"browser"` - the right shape for edge runtimes: Cloudflare Workers,
   * Vercel Edge, Deno, Deno Deploy). Use `"node"` for a `@nifrajs/node` server (so `node:*` built-ins
   * stay external), or `"bun"` for a Bun server. The default `conditions` + the edge resolve shims
   * only apply to the `"browser"` target; `"node"`/`"bun"` resolve their own renderer builds via the
   * matching condition. */
  readonly target?: "browser" | "node" | "bun"
  /** Node built-ins the runtime that runs the bundle has besides what `target` implies, kept as imports
   * of the runtime's own module: neither polyfilled nor refused. `buildTarget` passes `node:crypto` for
   * Deno, where Bun's `browser` stand-in for it has no working `createHash`. */
  readonly providedBuiltins?: readonly string[]
  /** **Lazy/code-split routes** (default `false`): emit `() => import(route)` loaders + bundle with
   * `splitting`, so each route is its own chunk loaded on first request (smaller cold-start parse)
   * instead of all parsed at boot. The output becomes the worker entry **+ chunk files** in `outDir`
   * - on Cloudflare, ship them with wrangler's `no_bundle` + `find_additional_modules` + an ESModule
   * `rule` (Node/Deno import the chunks natively). Eager (one self-contained file) stays the default. */
  readonly lazy?: boolean
  /** The app root the zone rules classify against (default: the directory holding `routesDir`). */
  readonly root?: string
  /** Modules a build tool wrote or names as an entry (the adapter module a generated entry imports).
   * Like `serverEntry` and the generated manifest, they may import both halves of a route. */
  readonly generatedFiles?: readonly string[]
  /** The public-env prefix the app's browser code may read (default `"PUBLIC_"`). Shared code in
   * the server bundle is held to it too. */
  readonly publicEnvPrefix?: string
}

/** The built worker bundle - point your `wrangler.toml`'s `main` at `worker`. */
/**
 * react-dom's `exports["./server"]` maps the `bun` condition to a Bun-API server build that crashes
 * on workerd, and `Bun.build` always applies the `bun` condition (it wins over `workerd`/`edge-light`),
 * so conditions alone can't select the edge build. This shim pins `react-dom/server` to its edge build
 * (`server.edge.js`, which exports `renderToReadableStream`). A no-op when nothing imports react-dom
 * (e.g. a Solid worker) - the resolver only runs on a match.
 */
const reactDomEdgePlugin = (from: string): BunPlugin => ({
  name: "nifra-react-dom-edge",
  setup(build) {
    build.onResolve({ filter: /^react-dom\/server$/ }, () => ({
      path: Bun.resolveSync("react-dom/server.edge", from),
    }))
  },
})

/**
 * Dedupe React to a single copy. A `file:`-linked package can ship its OWN `react` under its own
 * node_modules, so the bundle ends up with two React cores - each with its own hook dispatcher - and SSR
 * throws the cryptic `null is not an object (evaluating '…H.useState')` (the second renderer's dispatcher
 * is null). This was the #1 time-sink in app builds. Pinning `react` + its JSX runtimes to ONE resolved
 * copy (the app's, from `from`) guarantees a single dispatcher; `react-dom`, which imports `react`, then
 * shares it - so the class can't occur rather than needing a named error. No-op when React isn't used
 * (an unresolvable spec is skipped; the resolver only fires on an exact match). React core is
 * condition-agnostic, so pinning it doesn't disturb the edge/browser/server conditions that select
 * react-dom's build.
 */
const REACT_DEDUPE_SPECS = dedupePolicyFor("react").bunSpecs ?? []
export const reactDedupePlugin = (from: string): BunPlugin =>
  pinnedSpecsPlugin("nifra-react-dedupe", REACT_DEDUPE_SPECS, from)

/** Pins each of `specs` to the one copy `from` resolves; a spec that does not resolve is left alone. */
function pinnedSpecsPlugin(name: string, specs: readonly string[], from: string): BunPlugin {
  return {
    name,
    setup(build) {
      for (const spec of specs) {
        let resolved: string
        try {
          resolved = Bun.resolveSync(spec, from)
        } catch {
          continue
        }
        build.onResolve({ filter: new RegExp(`^${escapeRegExp(spec)}$`) }, () => ({
          path: resolved,
        }))
      }
    },
  }
}

/**
 * Dedupe Preact to a single copy - the Preact analogue of `reactDedupePlugin`, closing the same class of
 * bug for the Preact framework (which had NO build-time dedup before). A `file:`-linked package can ship
 * its OWN `preact`, so the bundle ends up with two Preact cores; since `preact-render-to-string` mutates
 * `preact`'s shared `options` global and `preact/hooks` writes the SAME global, two copies → two `options`
 * → SSR throws `undefined is not an object (… __H)` (the vnode's hook state was set up on the other copy).
 * Pinning `preact` + its hooks/compat/jsx subpaths to ONE resolved copy (the app's, from `from`) makes the
 * renderer and the components share one core. No-op when Preact isn't used (an unresolvable spec is
 * skipped). Preact core is condition-agnostic, so pinning it doesn't disturb any condition selection - and
 * unlike react-dom there is no edge-vs-server build to preserve, so pinning the subpaths is safe.
 */
const PREACT_DEDUPE_SPECS = dedupePolicyFor("preact").bunSpecs ?? []
export const preactDedupePlugin = (from: string): BunPlugin =>
  pinnedSpecsPlugin("nifra-preact-dedupe", PREACT_DEDUPE_SPECS, from)

const SVELTE_DEDUPE_PATTERN = dedupePolicyFor("svelte").bunPattern ?? /^svelte($|\/internal\/)/
/**
 * Dedupe Svelte to a single copy - the Svelte analogue of `reactDedupePlugin`/`preactDedupePlugin`, closing
 * the same class of bug for Svelte (which had NO build-time dedup before). A workspace- or file-linked
 * `@nifrajs/web-svelte` can resolve its OWN `svelte` (e.g. a sibling repo's install store) while the app's
 * components resolve another - SAME version, two physical copies. Svelte 5's client runtime
 * (`svelte/internal/client`) holds module-level component-context state, so two copies means the compiled
 * components register on one runtime while `hydrate` runs on the other → hydration throws
 * `Cannot read properties of undefined (reading 'call')` and the server-rendered markup is wiped.
 *
 * Pin every `svelte` + `svelte/internal/*` import to the ONE copy resolvable from `from` (the app root) so
 * the renderer (`hydrate`/`mount`) and the compiled components share one runtime. Unlike react/preact (a
 * fixed subpath list), Svelte has many internal subpaths, so each matched import is resolved dynamically.
 * `svelte/compiler` (build-time only, not in the bundle) doesn't match the filter and is left alone. No-op
 * when Svelte isn't used / isn't resolvable from `from`.
 *
 * Svelte is NOT condition-agnostic, unlike React and Preact: its bare entry maps `browser` to the client
 * runtime and `default` to the server one. `Bun.resolveSync` answers for the process running the build -
 * a server runtime - so pinning its answer put the SERVER entry into a browser bundle, where `hydrate`
 * throws and the page never becomes interactive. For a browser bundle the package is therefore pinned by
 * DIRECTORY and its export map is read with the bundle's own conditions.
 */
export const svelteDedupePlugin = (from: string): BunPlugin => ({
  name: "nifra-svelte-dedupe",
  setup(build) {
    // Absent when the plugin runs as a runtime plugin rather than inside `Bun.build`; a build with no
    // `target` is a browser build (Bun's default).
    const config =
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
      (build as { config?: { target?: string; conditions?: string | readonly string[] } }).config
    const browser = config !== undefined && (config.target ?? "browser") === "browser"
    const conditions = new Set<string>([
      "browser",
      "import",
      ...(typeof config?.conditions === "string"
        ? [config.conditions]
        : (config?.conditions ?? [])),
    ])
    // The pinned copy's export map, read once. `null` when Svelte is not resolvable from the app root.
    let pinned: { readonly root: string; readonly map: Record<string, unknown> } | null | undefined
    const pin = (): { readonly root: string; readonly map: Record<string, unknown> } | null => {
      if (pinned !== undefined) return pinned
      try {
        const manifest = Bun.resolveSync("svelte/package.json", from)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
        const map = (JSON.parse(readFileSync(manifest, "utf8")) as { exports?: unknown }).exports
        pinned =
          typeof map === "object" && map !== null
            ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows validated object value to a string-keyed record for property inspection
              { root: dirname(manifest), map: map as Record<string, unknown> }
            : null
      } catch {
        pinned = null
      }
      return pinned
    }
    build.onResolve({ filter: SVELTE_DEDUPE_PATTERN }, (args) => {
      try {
        if (browser) {
          const copy = pin()
          const target =
            copy === null
              ? undefined
              : exportTarget(copy.map[`.${args.path.slice("svelte".length)}`], conditions)
          if (copy !== null && target !== undefined) return { path: join(copy.root, target) }
        }
        return { path: Bun.resolveSync(args.path, from) }
      } catch {
        return undefined // not resolvable from the app root - leave Bun's default resolution
      }
    })
  },
})

/** Walk one `exports` entry the way a resolver does: the first key, in the package's own order, that is
 * an active condition (or `default`) wins. */
function exportTarget(entry: unknown, conditions: ReadonlySet<string>): string | undefined {
  if (typeof entry === "string") return entry
  if (typeof entry !== "object" || entry === null) return undefined
  for (const [key, value] of Object.entries(entry)) {
    if (key !== "default" && !conditions.has(key)) continue
    const target = exportTarget(value, conditions)
    if (target !== undefined) return target
  }
  return undefined
}

/**
 * The app's declared single-copy rule, applied to the bundle.
 *
 * The three plugins above cover the framework runtimes by name, which is the case that bites hardest
 * and needs no configuration. This one covers what a name list cannot know: `@nifrajs/*` (two copies
 * of `@nifrajs/core` are two `Server` classes, and `Server` has private members, so `.merge()` stops
 * accepting the other's app) and whatever else the app named in
 * `"nifra": { "singleCopy": [...] }`.
 *
 * Nothing declared means no plugin at all - the plan does filesystem work, so it is not built for the
 * majority of apps that have a single copy of everything and never think about this.
 */
const declaredSingleCopyPlugins = (root: string): readonly BunPlugin[] =>
  readSingleCopyDeclaration(root) === undefined ? [] : [declaredSingleCopyPlugin({ cwd: root })]

/**
 * Give each output chunk the specifiers its emitted code imports. Bun's metafile does not record them
 * (its output `imports` stay empty even for an external the code keeps), so they are read from the code.
 * A specifier under `publicPath` or relative to the chunk is mapped back to the output it names.
 */
function withEmittedImports(
  graph: ClientModuleGraph,
  emitted: readonly EmittedFile[],
  publicPath?: string,
  eager?: Map<string, string[]>,
): ClientModuleGraph {
  const scanner = new Bun.Transpiler({ loader: "js" })
  const imports = new Map<string, string[]>()
  for (const file of emitted) {
    if (file.kind !== "code" || file.text === undefined) {
      imports.set(posix.normalize(file.name), [])
      continue
    }
    const fileName = posix.normalize(file.name)
    const internalPath = (path: string): string | undefined => {
      if (publicPath !== undefined && path.startsWith(publicPath))
        return path.slice(publicPath.length)
      if (path.startsWith("./") || path.startsWith("../"))
        return posix.join(posix.dirname(fileName), path)
      return undefined
    }
    const edges = scanner.scanImports(file.text)
    imports.set(
      fileName,
      edges.map(({ path }) => internalPath(path) ?? path),
    )
    if (eager !== undefined) {
      eager.set(
        fileName,
        edges.flatMap(({ kind, path }) => {
          const dependency = kind === "import-statement" ? internalPath(path) : undefined
          return dependency === undefined ? [] : [dependency]
        }),
      )
    }
  }
  const chunks: Record<string, ClientModuleGraph["chunks"][string]> = {}
  // A chunk with no emitted file keeps no `imports`, which the verifiers treat as missing evidence.
  for (const [path, chunk] of Object.entries(graph.chunks)) {
    const kept = imports.get(posix.normalize(path))
    chunks[path] = kept === undefined ? chunk : { ...chunk, imports: kept }
  }
  return { ...graph, chunks }
}

/**
 * Refusals the bundler stopped on before it produced a graph, so without import chains. Files sharing
 * one reason share one line: with no chain to tell them apart, 50 lines would say one thing 50 times.
 */
function formatRefusedFiles(refused: ReadonlyMap<string, string>, root: string): string {
  const byReason = new Map<string, string[]>()
  for (const [file, reason] of refused) {
    const rel = relative(root, file).replaceAll("\\", "/")
    const shown = rel.startsWith("..") ? file : rel
    const files = byReason.get(reason)
    if (files === undefined) byReason.set(reason, [shown])
    else files.push(shown)
  }
  const lines = [...byReason].map(([reason, files]) => {
    const more = files.length > 5 ? ` and ${files.length - 5} more` : ""
    return `  - ${files.slice(0, 5).join(", ")}${more}: ${reason}`
  })
  return `[nifra/web] the browser build reached code that may not ship to a browser:\n${lines.join("\n")}`
}

export {
  checkHostReach,
  type HostReachOptions,
  type HostReachReport,
  type HostReachResult,
} from "./host-reach.ts"
export { importGlobPlugin } from "./plugins/import-glob.ts"
export { zoneGuardPlugin } from "./plugins/zone-guard.ts"

/**
 * Server functions in the CLIENT build: replace each `*.fn.ts` module with stubs that call the routes
 * the server mounted, so the function bodies - and everything they import - never reach a browser.
 *
 * The generation itself is in `internal/server-boundary.ts` so the Vite pipeline emits identical stubs
 * from the same code; two hand-written copies would be a client that works in dev and 404s in
 * production.
 *
 * CLIENT-only. The server build keeps the real module, which is what `serverFunctions()` mounts.
 */
export const serverFnStubPlugin = (): BunPlugin => ({
  name: "nifra-server-fn-stub",
  setup(build) {
    build.onLoad({ filter: SERVER_FN_MODULE }, async (args) => ({
      contents: generateServerFnStub(
        await Bun.file(args.path).text(),
        serverFnNamespace(args.path),
      ),
      loader: "js",
    }))
  },
})

/**
 * `solid-js` and `@solidjs/web` select their **server** runtime (`renderToStream`) via the `worker`
 * condition, but `Bun.build` 1.3.14 **segfaults** when the `worker` condition is active
 * (https://bun.report). And without `worker`, `browser` (which precedes the other server conditions in
 * their exports maps) wins → the *dom* runtime, which can't SSR. So this shim pins both straight to what
 * the running Bun resolves them to (their `node` server build), sidestepping the crashing condition.
 * Lazy (resolved on match) + a no-op when nothing imports them (e.g. a React worker). Drop it (and use
 * the `worker` condition) once Bun is fixed.
 */
const solidServerPlugin = (from: string): BunPlugin => ({
  name: "nifra-solid-server",
  setup(build) {
    build.onResolve({ filter: /^(?:solid-js|@solidjs\/web)$/ }, (args) => ({
      path: Bun.resolveSync(args.path, from),
    }))
  },
})

/** Keeps each of `provided` an import of the runtime's own module. Bun.build's `external` loses to its
 * `browser` stand-in for a Node built-in; an `onResolve` answer does not. Any other built-in resolves
 * as it would without the plugin. */
function providedBuiltinsPlugin(provided: ReadonlySet<string>): BunPlugin {
  return {
    name: "nifra:provided-builtins",
    setup(build) {
      build.onResolve({ filter: /^node:/ }, (args) =>
        provided.has(args.path) ? { path: args.path, external: true } : undefined,
      )
    },
  }
}

/**
 * Build a self-contained **worker bundle** for a file-routed app on a disk-less edge (Cloudflare
 * Workers / workerd). Discovers routes (build-time fs), codegens the static-import server manifest
 * (`generateServerManifest`, written next to `serverEntry`), then bundles `serverEntry` with
 * `Bun.build` using **edge conditions** + the adapter's SSR plugins. The output imports no `node:fs`
 * and does no dynamic-path import, so it runs on workerd: point `wrangler.toml`'s `main` at it and
 * serve the client assets via Workers Assets. Throws (with the bundler logs) on failure - never
 * silently ships a broken worker.
 */
export async function buildServer(options: BuildServerOptions): Promise<ServerBuild> {
  const { routesDir, serverEntry, outDir, client } = options
  if (
    client !== undefined &&
    (typeof client !== "object" ||
      client === null ||
      typeof client.entry !== "string" ||
      !Array.isArray(client.assets))
  ) {
    throw new TypeError(
      "[nifra/web] buildServer `client` must be the manifest buildClient returned ({ entry, assets, ... })",
    )
  }
  const clientEntry = options.clientEntry ?? client?.entry
  if (clientEntry === undefined) throw missingClientEntry(clientEntry)
  const styles = options.styles ?? client?.css
  const routeStyles = options.routeStyles ?? client?.routeStyles
  const copyChunks = options.copyChunks ?? client?.copyChunks
  const cssLoading = options.cssLoading ?? client?.cssLoading
  const buildAssets =
    options.buildAssets ?? (client === undefined ? undefined : buildAssetPaths(client))
  const entryDir = dirname(serverEntry)
  mkdirSync(outDir, { recursive: true })

  const lazy = options.lazy ?? false
  const target = options.target ?? "browser"
  // Edge (browser) target: Bun's `bun` condition contaminates react-dom's server build + the `worker`
  // condition segfaults Bun.build on solid, so force the edge/server builds via shims. The `node`/`bun`
  // targets resolve those correctly via their own condition, so the shims (and edge conditions) don't
  // apply - defaults become `[target]` (e.g. react-dom → server.node.js under `node`).
  const edge = target === "browser"
  const conditions = options.conditions ?? (edge ? ["workerd", "edge-light", "browser"] : [target])
  const manifestFile = writeServerManifest(options, {
    clientEntry,
    styles,
    routeStyles,
    cssLoading,
    copyChunks,
    buildAssets,
    lazy,
  })

  const provided = new Set(options.providedBuiltins)
  const result = await Bun.build({
    entrypoints: [serverEntry],
    outdir: outDir,
    target,
    metafile: true,
    conditions: [...conditions],
    define: {
      ...(options.define ?? { "process.env.NODE_ENV": '"production"' }),
      // Tag every BUNDLED SSR output so @nifrajs/web-react's react-dom adapter takes the static
      // (bundled, deduped) react-dom instead of re-rooting react-dom/server to a DISK copy at runtime.
      // A `target:"bun"` bundle still has `Bun.resolveSync` under the Bun runtime, so without this tag the
      // adapter re-imports a SECOND react-dom from node_modules - a second React core whose hook dispatcher
      // is null for the bundled components → SSR throws `…H.useRef of null`. Always set (a structural fact
      // of bundling, layered after any caller `define` so it can't be overridden). Unbundled Bun runtimes
      // (nifra dev/start, nifra_render) never define it, so they still re-root - the dev dual-install fix.
      "process.env.NIFRA_SSR_BUNDLED": '"1"',
      "globalThis.__NIFRA_EDGE_RUNTIME__": edge ? "true" : "false",
    },
    minify: options.minify ?? true,
    // Lazy → one chunk per route (loaded on first request); eager → a single self-contained file.
    splitting: lazy,
    plugins: [
      ...(provided.size > 0 ? [providedBuiltinsPlugin(provided)] : []),
      ...declaredSingleCopyPlugins(resolvePath(dirname(routesDir))),
      ...(edge ? [reactDomEdgePlugin(entryDir), solidServerPlugin(entryDir)] : []),
      reactDedupePlugin(entryDir),
      preactDedupePlugin(entryDir),
      ...(options.plugins ?? []),
      importGlobPlugin({ root: resolvePath(options.root ?? dirname(routesDir)) }),
    ],
  })
  if (!result.success) {
    const root = resolvePath(options.root ?? dirname(routesDir))
    throw new Error(
      `[nifra/web] server build failed:\n${result.logs.map((l) => formatBuildLog(l, root)).join("\n")}`,
    )
  }
  // Named as the metafile names outputs: relative to `outdir`.
  const nameOf = (path: string): string => relative(outDir, path).replaceAll("\\", "/")
  const emitted = await Promise.all(
    result.outputs.map(
      async (out): Promise<EmittedFile> =>
        out.kind === "sourcemap" || out.kind === "asset"
          ? { name: nameOf(out.path), kind: out.kind === "sourcemap" ? "map" : "asset" }
          : { name: nameOf(out.path), kind: "code", text: await out.text() },
    ),
  )
  const serverGraph = withEmittedImports(
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    fromBunMetafile((result as { metafile?: BunMetafile }).metafile),
    emitted,
  )
  const appRoot = resolvePath(options.root ?? dirname(routesDir))
  const classifier = createZoneClassifier({
    appRoot,
    routesDir,
    generatedFiles: [serverEntry, manifestFile, ...(options.generatedFiles ?? [])].map((file) =>
      resolvePath(file),
    ),
  })
  const sourceOf = bunModuleSource(process.cwd())
  const labelOf = (id: string): string => {
    const source = sourceOf(id)
    return source.kind === "file" ? relative(appRoot, source.file).replaceAll("\\", "/") : id
  }
  const refusal =
    formatServerGraphVerdict(
      verifyServerGraph(serverGraph, {
        classifier,
        sourceOf,
        privateEnv: privateEnvCheck(options.publicEnvPrefix ?? "PUBLIC_"),
      }),
    ) ??
    formatUnsupportedBuiltins(unsupportedBuiltins(serverGraph, target, labelOf, provided), target)
  if (refusal !== undefined) {
    // Bun wrote the bundle already; a refused build leaves nothing a deploy step could pick up.
    for (const output of result.outputs) rmSync(output.path, { force: true })
    throw new Error(refusal)
  }
  const entryOutput = result.outputs.find((o) => o.kind === "entry-point")
  if (entryOutput === undefined) {
    throw new Error("[nifra/web] server build produced no entry-point output")
  }
  return { worker: entryOutput.path, outputs: result.outputs.map((o) => o.path) }
}

// ===================================================================================================
// `nifra build --target` - package the engine above into one command that emits a full deploy dir.
//
// An app already declares everything the build needs through nifra's conventions: `adapter` +
// `clientModule` (nifra.config.ts / framework.ts), an optional `backend` (backend.ts), and `routes/`.
// The ONLY thing apps used to hand-write per target was the server entry (`_worker.ts`, `server-bun.ts`,
// …) - so we GENERATE it here (per target) instead of asking each app to ship five near-identical files.
// ===================================================================================================

/** The `createWebApp` options a generated server entry can import from the app's framework module. */
export const SERVER_ENTRY_OPTIONS = [
  "apiPrefix",
  "apiStrip",
  "mounts",
  "csp",
  "nonce",
  "i18n",
  "hostPolicy",
  "live",
  "keepAlive",
] as const
export type ServerEntryOption = (typeof SERVER_ENTRY_OPTIONS)[number]
/** Each importable option mapped to the specifier of the module that exports it. */
export type ServerEntryOptionImports = Readonly<Partial<Record<ServerEntryOption, string>>>

/**
 * Where `c.clientIp` comes from in a generated server entry. Left out (the default), an edge target has
 * no caller address at all and a self-hosting target uses the socket peer. `"platform"` also trusts the
 * header an edge target's platform overwrites at its edge (see {@link PLATFORM_CLIENT_IP_HEADERS}); it
 * changes nothing on a self-hosting target, whose socket peer is already the platform's answer.
 */
export type ServerEntryClientIp = "platform"

/**
 * Settings the server of a self-hosting target (`bun`, `node`, `deno`) starts with; an edge target has
 * no process of its own and ignores them. `gracefulSignals` stops the server gracefully on SIGTERM and
 * SIGINT (`docker stop`, Ctrl-C): `true`, or the `{ drainMs, delayMs }` its `stop()` takes.
 * `idleTimeoutSec` is how long Bun keeps a connection that moves no bytes, a whole number from `0`
 * (never) to 255, a request whose handler is still working included. Node and Deno do not close a
 * connection while its request is being handled, so they ignore it.
 */
export interface ServerEntrySelfHost {
  readonly gracefulSignals?: boolean | { readonly drainMs?: number; readonly delayMs?: number }
  readonly idleTimeoutSec?: number
}

/** What is wrong with a {@link ServerEntrySelfHost}, or `undefined` when it is valid. */
function selfHostProblem(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return "must be an object"
  const signals: unknown = Reflect.get(value, "gracefulSignals")
  if (signals !== undefined && typeof signals !== "boolean") {
    if (typeof signals !== "object" || signals === null) {
      return "gracefulSignals must be a boolean or { drainMs, delayMs }"
    }
    for (const key of ["drainMs", "delayMs"]) {
      const ms: unknown = Reflect.get(signals, key)
      if (ms !== undefined && !(typeof ms === "number" && Number.isFinite(ms) && ms >= 0)) {
        return `gracefulSignals.${key} must be a number of milliseconds, 0 or more`
      }
    }
  }
  const idle: unknown = Reflect.get(value, "idleTimeoutSec")
  if (
    idle !== undefined &&
    !(typeof idle === "number" && Number.isInteger(idle) && idle >= 0 && idle <= 255)
  ) {
    return "idleTimeoutSec must be a whole number of seconds from 0 to 255"
  }
  return undefined
}

/**
 * The header each edge platform sets to the caller's address, replacing any value the client sent.
 * That replacement is the whole trust: the same bundle served without the platform's edge in front
 * (`wrangler pages dev`, a self-hosted workerd) hands the header straight from the client, which is
 * why it is only believed on an explicit `clientIp: "platform"`.
 */
const PLATFORM_CLIENT_IP_HEADERS: Readonly<Partial<Record<BuildTarget, string>>> = {
  cloudflare: "cf-connecting-ip",
  vercel: "x-real-ip",
}

// A static path a host's policy refuses is not answered from disk: it falls through to the app, whose
// own copy of the policy refuses it the same way it refuses a page.
const HOST_ALLOWS_STATIC =
  ' && hostPolicy.allows(request.headers.get("host") ?? "", pathname, buildAssets)'
const STATIC_ALLOW =
  "      allow: (host: string, pathname: string) => hostPolicy.allows(host, pathname, buildAssets),"

/**
 * The `static: serveStatic([...])` option a self-hosting entry passes, the same on Bun, Node and Deno:
 * the client bundle under `/assets`, then only the files the build copied at the root. A path under
 * either that cannot be served answers 404 rather than rendering a page; any other reaches the app.
 */
function staticOption(hashed: boolean, hostPolicy: boolean, precompressed: boolean): string[] {
  return [
    "  static: serveStatic([",
    "    {",
    '      dir: new URL("./assets/", import.meta.url),',
    '      prefix: "/assets",',
    ...(hashed ? ["      hashedFiles: HASHED_FILES,"] : []),
    ...(precompressed ? ["      precompressed: ENCODED_ASSETS,"] : []),
    `      cacheControl: ${JSON.stringify(ONE_DAY)},`,
    ...(hostPolicy ? [STATIC_ALLOW] : []),
    "    },",
    "    {",
    "      dir: STATIC_ROOT,",
    '      prefix: "/",',
    "      files: PUBLIC_FILES,",
    "      immutable: false,",
    `      cacheControl: ${JSON.stringify(ONE_DAY)},`,
    ...(hostPolicy ? [STATIC_ALLOW] : []),
    "    },",
    "  ]),",
  ]
}

/** Where a self-hosting build writes its prerendered pages, beside `server.js`. */
const PRERENDERED_DIR = "_prerendered"

/**
 * Codegen the per-target **server entry** module (source text) for `buildServer` to bundle. It imports
 * the app's `adapter` (from `framework.ts`), the optional `backend` (from `backend.ts`), and the
 * generated `{ manifest, clientEntry }` (from `./server-manifest`), builds `createWebApp`, then wires
 * the right host:
 *   - `cloudflare` / `vercel`: `export default` the fetch handler (the platform serves /assets/* itself).
 *   - `deno`: a `@nifrajs/deno` server that serves the client bundle with Deno's file API.
 *   - `bun` / `node`: a self-hosting server that ALSO serves the client bundle from disk (those
 *     runtimes have a filesystem; the static `/assets/*` sit next to the entry).
 * `adapterImport`/`backendImport` are the specifiers the entry uses (relative to where it's written) -
 * `buildServer` writes the entry next to `serverEntry`, so they're resolved from there. Pure (string in,
 * string out) so the generation is unit-testable without a real build.
 */
export function generateServerEntry(options: {
  readonly target: BuildTarget
  /** Vercel-only runtime selection; Edge remains the default. */
  readonly vercelRuntime?: VercelRuntime
  /** Import specifier for the module exporting `adapter` (e.g. `"../framework.ts"`). */
  readonly adapterImport: string
  /** Import specifier for the module exporting `backend`, or `undefined` for a frontend-only app. */
  readonly backendImport?: string
  /** Import specifier for the module exporting `use`, or `undefined`. Must resolve to the
   * same edge-safe module as `adapterImport`. */
  readonly useImport?: string
  /** `createWebApp` options to import by name, each mapped to the specifier of the edge-safe module
   * that exports it. */
  readonly optionImports?: ServerEntryOptionImports
  /** Document `<title>` passed to `createWebApp`. */
  readonly title?: string
  /** Encoded root-relative public file paths copied into the deploy directory. */
  readonly publicFiles?: readonly string[]
  /** URL paths of the content-hashed client outputs (the build manifest's `assets`). When given, a
   * self-hosted entry caches only these immutably; otherwise every file under `/assets/` is. */
  readonly hashedFiles?: readonly string[]
  readonly precompressedAssets?: {
    readonly br: readonly string[]
    readonly gzip: readonly string[]
  }
  /** Trust the edge platform's client-address header for `c.clientIp`. See {@link ServerEntryClientIp}. */
  readonly clientIp?: ServerEntryClientIp
  /** How a self-hosted server stops and keeps idle connections. See {@link ServerEntrySelfHost}. */
  readonly selfHost?: ServerEntrySelfHost
  /** The server manifest exports `copyChunks` (the client build split copy tables by locale). */
  readonly copyChunks?: boolean
  /** `bun` / `node` only: the pages the build prerendered into `_prerendered/`, by request path, which
   * the app answers from their file (see `createWebApp`'s `prerenderedPages`). */
  readonly prerenderedPages?: Readonly<Record<string, ServerPrerenderedPage>>
  readonly routePreload?: BuildManifest["routePreload"]
}): string {
  const {
    target,
    adapterImport,
    backendImport,
    useImport,
    optionImports = {},
    title = "nifra",
    publicFiles = [],
    hashedFiles,
    precompressedAssets,
    clientIp,
    selfHost,
  } = options
  validateVercelRuntime(target, options.vercelRuntime)
  if (clientIp !== undefined && clientIp !== "platform") {
    throw new Error(
      `[nifra/web] generateServerEntry: clientIp must be "platform" or left out, got ${JSON.stringify(clientIp)}`,
    )
  }
  const clientIpHeader = clientIp === "platform" ? PLATFORM_CLIENT_IP_HEADERS[target] : undefined
  const selfHostIssue = selfHost === undefined ? undefined : selfHostProblem(selfHost)
  if (selfHostIssue !== undefined) {
    throw new Error(`[nifra/web] generateServerEntry: selfHost ${selfHostIssue}`)
  }
  const gracefulSignals =
    selfHost?.gracefulSignals === undefined || selfHost.gracefulSignals === false
      ? undefined
      : JSON.stringify(selfHost.gracefulSignals)
  const idleTimeoutSec = target === "bun" ? selfHost?.idleTimeoutSec : undefined
  // Identifiers come only from the fixed list, never from the caller's keys, so generated code names
  // nothing the list does not.
  const importedOptions = SERVER_ENTRY_OPTIONS.filter((name) => optionImports[name] !== undefined)
  const optionModules = new Map<string, string[]>()
  for (const name of importedOptions) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
    const from = optionImports[name] as string
    const names = optionModules.get(from)
    if (names === undefined) optionModules.set(from, [name])
    else names.push(name)
  }
  if (target === "static") {
    throw new Error("[nifra/web] generateServerEntry: `static` has no server entry (SSG only)")
  }
  // Each runtime serves the client bundle through its own `serveStatic`, on its fastest file API, with
  // the same mounts and answers: Deno's `node:fs` took 1.2-2.1x the instructions per file request.
  const prerendered = Object.entries(options.prerenderedPages ?? {})
  if (prerendered.length > 0 && target !== "bun" && target !== "node") {
    throw new Error(
      `[nifra/web] generateServerEntry: prerendered pages are served by the bun and node targets, not ${target}`,
    )
  }
  const webImports = ["createWebApp"]
  if (prerendered.length > 0) webImports.push("prerenderedPageReader")
  const lines: string[] = [`import { ${webImports.join(", ")} } from "@nifrajs/web"`]
  if (backendImport !== undefined) lines.push('import { inProcessClient } from "@nifrajs/client"')
  lines.push(`import { adapter } from ${JSON.stringify(adapterImport)}`)
  if (useImport !== undefined) lines.push(`import { use } from ${JSON.stringify(useImport)}`)
  for (const [from, names] of optionModules) {
    lines.push(`import { ${names.join(", ")} } from ${JSON.stringify(from)}`)
  }
  if (backendImport !== undefined) {
    lines.push(`import { backend } from ${JSON.stringify(backendImport)}`)
  }
  // A host policy is checked before the static files too, which takes the build's own file set.
  const hostPolicy = importedOptions.includes("hostPolicy")
  const manifestImports = [
    ...(hostPolicy ? ["buildAssets"] : []),
    "clientEntry",
    ...(options.copyChunks === true ? ["copyChunks"] : []),
    "cssLoading",
    "manifest",
    "styles",
    "routeStyles",
  ]
  lines.push(`import { ${manifestImports.join(", ")} } from "./server-manifest"`)
  // Cloudflare needs the fetch-handler shape; Bun serves through app.listen(), the rest call app.fetch.
  if (target === "cloudflare") lines.push('import { toFetchHandler } from "@nifrajs/core/server"')
  if (target === "bun") lines.push('import { serveStatic } from "@nifrajs/core/serve-static"')
  if (target === "node") lines.push('import { serve, serveStatic } from "@nifrajs/node"')
  if (target === "deno") lines.push('import { serve, serveStatic } from "@nifrajs/deno"')
  if (prerendered.length > 0) lines.push('import { fileURLToPath } from "node:url"')
  if (prerendered.length > 0) {
    const headers = Object.fromEntries(prerendered.map(([path, page]) => [path, page.headers]))
    const files = Object.fromEntries(prerendered.map(([path, page]) => [path, page.file]))
    lines.push(
      "",
      `// The pages the build prerendered into ${PRERENDERED_DIR}/, answered from their file after \`use\`.`,
      "const prerenderedPages = {",
      `  pages: ${JSON.stringify(headers)},`,
      "  read: prerenderedPageReader({",
      `    dir: fileURLToPath(new URL(${JSON.stringify(`./${PRERENDERED_DIR}/`)}, import.meta.url)),`,
      `    files: ${JSON.stringify(files)},`,
      "  }),",
      "}",
    )
  }
  lines.push(
    "",
    "const app = createWebApp({",
    "  adapter,",
    // A deploy bundle owns an immutable route manifest. Make the production module-preparation
    // policy explicit so a host that does not set NODE_ENV cannot turn every request into an import.
    "  cacheRouteModules: true,",
    ...(useImport !== undefined ? ["  use,"] : []),
    ...(prerendered.length > 0 ? ["  prerenderedPages,"] : []),
    ...importedOptions.map((name) => `  ${name},`),
    ...(hostPolicy ? ["  buildAssets,"] : []),
    "  manifest,",
    "  clientEntry,",
    "  styles,",
    "  routeStyles,",
    ...(options.routePreload === undefined
      ? []
      : [
          `  routePreload: Object.fromEntries(${JSON.stringify(Object.entries(options.routePreload))}),`,
        ]),
    "  cssLoading,",
    ...(options.copyChunks === true ? ["  copyChunks,"] : []),
    ...(backendImport !== undefined ? ["  api: inProcessClient(backend),"] : []),
    `  title: ${JSON.stringify(title)},`,
    // Core's own `{ header }` trust, so the mounted backend and every loader see the derived caller.
    ...(clientIpHeader !== undefined
      ? [`  server: { clientIp: { header: ${JSON.stringify(clientIpHeader)} } },`]
      : []),
    // Bun's listen() installs the handlers the app's own options ask for; the adapters take the same
    // `gracefulSignals` as a serve() option.
    ...(target === "bun" && gracefulSignals !== undefined
      ? [`  server: { gracefulSignals: ${gracefulSignals} },`]
      : []),
    "})",
    "",
  )

  if (target === "cloudflare") {
    // Cloudflare Pages advanced mode: `_routes.json` keeps static paths off the worker entirely, and
    // everything else falls through to this handler (SSR).
    //
    // That exclude list cannot always name every public file - Cloudflare caps `_routes.json` at 100
    // rules - so a static request CAN arrive here. Serve it from the ASSETS binding instead of letting
    // the router 404 it, which makes correctness independent of how much of the list fit: the exclude
    // list decides only how many static requests skip the worker, never which files exist.
    lines.push(
      `const PUBLIC_FILES = new Set(${JSON.stringify(publicFiles)})`,
      "const handler = toFetchHandler(app)",
      "type Assets = { readonly ASSETS?: { fetch(request: Request): Promise<Response> } }",
      "export default {",
      "  fetch(request: Request, env: Assets, ctx: ExecutionContext) {",
      "    const { pathname } = new URL(request.url)",
      "    // Only the build's own outputs: the hashed bundle prefix and the files it copied.",
      `    if (env?.ASSETS !== undefined && (pathname.startsWith("/assets/") || PUBLIC_FILES.has(pathname))${hostPolicy ? HOST_ALLOWS_STATIC : ""}) {`,
      "      return env.ASSETS.fetch(request)",
      "    }",
      "    return handler.fetch(request, env as never, ctx)",
      "  },",
      "}",
    )
    return `${lines.join("\n")}\n`
  }
  if (target === "vercel") {
    if (options.vercelRuntime === "node") {
      lines.push(
        ...nodeHandlerSource({
          fetch: "app.fetch(request)",
          failure: "server_failed",
          protocol: "https",
        }),
        "export default handle",
      )
      return `${lines.join("\n")}\n`
    }
    lines.push(
      "// Vercel Edge Function - Vercel serves /assets/* from its CDN; this only SSRs page routes.",
      'export const config = { runtime: "edge" }',
      "export default (req: Request): Response | Promise<Response> => app.fetch(req)",
    )
    return `${lines.join("\n")}\n`
  }

  // bun / node / deno self-host AND serve the client bundle from disk (it sits next to this entry).
  lines.push(
    "// The client bundle and public files live next to this entry; serve only manifest-approved paths.",
    'const STATIC_ROOT = new URL("./", import.meta.url)',
    `const PUBLIC_FILES = new Set(${JSON.stringify(publicFiles)})`,
    ...(precompressedAssets === undefined
      ? []
      : [`const ENCODED_ASSETS = ${JSON.stringify(precompressedAssets)}`]),
    ...(hashedFiles !== undefined
      ? [`const HASHED_FILES = new Set(${JSON.stringify(hashedFiles)})`]
      : []),
  )
  const hashed = hashedFiles !== undefined
  if (target === "node") {
    // The app itself with the adapter's own reader, not a `{ fetch }` wrapper around app.fetch: the
    // wrapper hid the node-direct lane, so every page built an undici Request and drained a Response,
    // and every file went through one too.
    lines.push(
      "await serve(app, {",
      "  port: Number(process.env.PORT ?? 3000),",
      ...(gracefulSignals !== undefined ? [`  gracefulSignals: ${gracefulSignals},`] : []),
      ...staticOption(hashed, hostPolicy, precompressedAssets !== undefined),
      "})",
    )
    return `${lines.join("\n")}\n`
  }
  if (target === "bun") {
    lines.push(
      "// listen() puts this in front of every route, so a file wins over a page at the same path.",
      "const server = app.listen(Number(Bun.env.PORT ?? 3000), {",
      ...(idleTimeoutSec !== undefined ? [`  idleTimeoutSec: ${idleTimeoutSec},`] : []),
      ...staticOption(hashed, hostPolicy, precompressedAssets !== undefined),
      "})",
      // The `${...}` here is literal OUTPUT (a template in the GENERATED file), not a template in this
      // source - split so biome's noTemplateCurlyInString doesn't flag it; the emitted line is unchanged.
      `console.log(\`nifra (Bun) → http://localhost:$${"{server.port}"}\`)`,
    )
    return `${lines.join("\n")}\n`
  }
  lines.push(
    "// serve() puts this in front of every route, so a file wins over a page at the same path.",
    "const server = await serve(app, {",
    "  // @ts-ignore - Deno global is present on the Deno runtime this output targets.",
    '  port: Number(Deno.env.get("PORT") ?? "3000"),',
    ...(gracefulSignals !== undefined ? [`  gracefulSignals: ${gracefulSignals},`] : []),
    ...staticOption(hashed, hostPolicy, precompressedAssets !== undefined),
    "})",
    `console.log(\`nifra (Deno) → http://localhost:$${"{server.port}"}\`)`,
  )
  return `${lines.join("\n")}\n`
}

/** Measure each emitted output file's raw + gzip size. Reads the file off disk and gzips it with
 * `Bun.gzipSync` (the over-the-wire weight). Async only because it reads files; the aggregation is the
 * pure {@link aggregateSizeReport}. */
async function measureOutputs(paths: readonly string[]): Promise<ChunkSize[]> {
  const chunks: ChunkSize[] = []
  for (const path of paths) {
    const bytes = await Bun.file(path).bytes()
    chunks.push({
      name: basename(path),
      bytes: bytes.byteLength,
      gzip: Bun.gzipSync(bytes).byteLength,
    })
  }
  return chunks
}

export interface BuildTargetOptions {
  /** Include the initial client asset graph per route in the size report. */
  readonly reportRouteAssets?: boolean
  /** Vercel-only: opt into Node.js 22 serverless SSR instead of the default Edge function. */
  readonly vercelRuntime?: VercelRuntime
  /** The `routes/` directory to discover (absolute path). */
  readonly routesDir: string
  /** Output directory for the assembled deploy dir (absolute path). Cleared and recreated, so the
   * build refuses one that is a filesystem root or is or contains the routes directory, the public
   * directory, an absolute entry module, or the working directory. */
  readonly outDir: string
  /** A scratch directory for intermediate codegen (the generated server entry + manifest) and the
   * server bundle, cleaned up after. Absolute path. Checked the same way as `outDir`. */
  readonly workDir: string
  /** The adapter's client runtime module (exports `mountRouter`), e.g. `"@nifrajs/web-react/client"`. */
  readonly clientModule: string
  /** Import specifier (resolvable from `workDir`) of the module exporting `adapter`. */
  readonly adapterImport: string
  /** Import specifier (resolvable from `workDir`) of the module exporting `backend`, or `undefined`. */
  readonly backendImport?: string
  /** Import specifier (resolvable from `workDir`) of the module exporting `use` (app-level middleware
   * applied before page routes are declared), or `undefined`. Must resolve to the same edge-safe
   * module as `adapterImport`. */
  readonly useImport?: string
  /** `createWebApp` options the server entry imports by name (`apiPrefix`, `mounts`, `csp`, ...), each
   * mapped to the specifier (resolvable from `workDir`) of the same edge-safe module as `adapterImport`. */
  readonly optionImports?: ServerEntryOptionImports
  /** Factory that builds the app for `static` prerendering, GIVEN the client build's manifest - so the
   * emitted hydration `<script src>` uses the REAL content-hashed entry (`client.entry`) plus the same
   * styles/route-preload the server targets use. A pre-built instance can't work here: the hash isn't known
   * until `buildClient` runs inside `buildTarget`, so a hardcoded entry 404s → pages render but never
   * hydrate. Required for `target: "static"` (SSG drives `app.fetch`). For `bun` and `node` it is
   * optional: given, the opted-in routes are prerendered into `_prerendered/` and the server answers
   * them from their file; the other targets ignore it. */
  readonly prerenderApp?: (client: BuildManifest) => PrerenderAppLike | Promise<PrerenderAppLike>
  /** `static` only: pages to prerender for this build whether or not their route exports `prerender`, by
   * path. A shell build uses it to ship the page the shell opens on without making a web build of the
   * same app serve that page as a snapshot. Refused for any other target. */
  readonly prerenderPaths?: readonly string[] | undefined
  /** Client-build plugins (e.g. the MDX/Vue/Solid Bun plugins). */
  readonly clientPlugins?: readonly BunPlugin[]
  /** Server-build plugins (e.g. the SSR variants). */
  readonly serverPlugins?: readonly BunPlugin[]
  /** Extra Bun.build resolve conditions for the CLIENT build. */
  readonly conditions?: readonly string[]
  /** Compile-time `define` replacements layered onto both builds. */
  readonly define?: Readonly<Record<string, string>>
  /** Project-root static directory copied to deploy root. `false` disables it. */
  readonly publicDir?: string | false
  /** Prefix of environment variables allowed into the client bundle (default `"PUBLIC_"`). */
  readonly publicEnvPrefix?: string
  /** Reviewed false positives of the secret scan over the bundle, `public/` and prerendered pages. */
  readonly secretExemptions?: readonly SecretExemption[]
  /**
   * Vite-only CSS output policy. `false` emits one aggregate stylesheet. The native Bun build does not
   * support this switch and fails closed if it is supplied instead of silently ignoring it.
   */
  readonly cssCodeSplit?: boolean
  /**
   * Activation policy for framework-owned SSR stylesheet links. Defaults to `"blocking"`; `"deferred"`
   * fetches with `media="print"` and promotes before hydration. With Vite, pair it with
   * `cssCodeSplit: false`; the native Bun build supports the activation policy but keeps its existing
   * CSS output strategy.
   */
  readonly cssLoading?: CssLoadingMode
  /** Document `<title>` for the generated server entry. */
  readonly title?: string
  /** Trust the edge platform's client-address header for `c.clientIp` (`cloudflare`, `vercel`). Off by
   * default, leaving an edge app with no caller address. See {@link ServerEntryClientIp}. */
  readonly clientIp?: ServerEntryClientIp
  /** How a `bun`, `node` or `deno` server stops and keeps idle connections. See
   * {@link ServerEntrySelfHost}. */
  readonly selfHost?: ServerEntrySelfHost
  /** The client entry for a server built with `optionImports.live`: that runtime's `clientEntry`. */
  readonly live?: LiveClientEntry | undefined
  /** A module whose default export is the `fetch` the client router reaches its server through: see
   * {@link BuildClientOptions.transport}. */
  readonly transport?: string | undefined
}

/** Minimal app surface `buildTarget`'s static path needs - a fetch handler (a built `createWebApp`). */
export interface PrerenderAppLike {
  fetch(req: Request): Response | Promise<Response>
}

/** The result of a target build - the deploy dir + the client manifest + an optional size report. */
export interface BuildTargetResult {
  /** The deploy target that was built. */
  readonly target: BuildTarget
  /** The assembled output directory. */
  readonly outDir: string
  /** The client build's manifest (entry URL, assets, per-route chunks/styles). */
  readonly client: BuildManifest
  /** A human-readable note on how to run/deploy the output. */
  readonly run: string
  /** Per-chunk size report over the emitted client (+ server) outputs. Always computed; the CLI prints
   * it only with `--report`. */
  readonly size: SizeReport
}

/**
 * Build a full deploy directory for `target` from a file-routed nifra app. Emits the client bundle to
 * `<outDir>/assets/*`, then per target:
 *   - `static`: prerenders opted-in routes (`prerenderRoutes`) to `<outDir>/<path>/index.html` (+
 *     `_data.json`); needs `prerenderApp`. No server.
 *   - `cloudflare`: a `_worker.js` (edge bundle) + a `_routes.json` excluding /assets/* from the worker.
 *   - `vercel`: Vercel's Build Output API v3 - `config.json`, the client bundle and public files under
 *     `static/`, and the edge function at `functions/index.func/index.js`; `vercel deploy --prebuilt`
 *     uploads it as it is when `outDir` is `.vercel/output`.
 *   - `deno`/`node`/`bun`: the self-hosting server bundle (`server.js`) next to the assets.
 * The server entry is GENERATED (`generateServerEntry`) and bundled (`buildServer`); the app supplies
 * only adapter/backend/routes. Returns the manifest + a size report. Throws on any build failure.
 */
/** The default (Bun) strategy - `buildClient`/`buildServer` from this module. */
export const bunBundler: Bundler = {
  buildClient: (input) => {
    const cssCodeSplit = normalizeCssCodeSplit(input.cssCodeSplit)
    if (cssCodeSplit === false) {
      throw new Error(
        "[nifra/web] cssCodeSplit: false is a Vite-only production option. Use buildTargetVite or remove it for the native Bun build.",
      )
    }
    return buildClient(
      (() => {
        const obj: {
          live: LiveClientEntry | undefined
          transport: string | undefined
          secretExemptions?: readonly SecretExemption[]
          publicEnvPrefix?: string
          publicDir?: string | false
          cssCodeSplit?: true
          define?: Readonly<Record<string, string>>
          conditions?: readonly string[]
          plugins?: BunPlugin[]
          routesDir: string
          outDir: string
          clientModule: string
          onRouteAssets: ((routes: readonly ClientRouteAssets[]) => void) | undefined
        } = {
          routesDir: input.routesDir,
          outDir: input.outDir,
          clientModule: input.clientModule,
          onRouteAssets: input.onRouteAssets,
          live: input.live,
          transport: input.transport,
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: plugin object conforms to Bun's BunPlugin interface at runtime
        if (input.plugins) obj.plugins = input.plugins as BunPlugin[]
        if (input.conditions) obj.conditions = input.conditions
        if (input.define) obj.define = input.define
        if (input.cssCodeSplit !== undefined) obj.cssCodeSplit = cssCodeSplit
        if (input.publicDir !== undefined) obj.publicDir = input.publicDir
        if (input.publicEnvPrefix !== undefined) obj.publicEnvPrefix = input.publicEnvPrefix
        if (input.secretExemptions !== undefined) obj.secretExemptions = input.secretExemptions
        return obj
      })(),
    )
  },
  buildServer: ({ plugins, root, ...fields }) =>
    buildServer(
      (() => {
        const obj: {
          root?: string
          plugins?: BunPlugin[]
          routesDir: string
          serverEntry: string
          outDir: string
          clientEntry: string
          target: "browser" | "node" | "bun"
          styles?: readonly string[]
          routeStyles?: Readonly<Record<string, readonly string[]>>
          copyChunks?: Readonly<Record<string, string>>
          buildAssets?: readonly string[]
          define?: Readonly<Record<string, string>>
          cssLoading?: CssLoadingMode
          generatedFiles?: readonly string[]
          publicEnvPrefix?: string
          providedBuiltins?: readonly string[]
        } = {
          ...fields,
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: plugin object conforms to Bun's BunPlugin interface at runtime
        if (plugins) obj.plugins = plugins as BunPlugin[]
        if (root !== undefined) obj.root = root
        return obj
      })(),
    ),
}

/** Refuse a public file that shares a path with a file the target writes into the same directory: the
 * build overwrites it, and the server would then answer that public path with its own bundle. */
function assertNoPublicCollision(
  plan: BuildTargetPlan,
  publicFiles: readonly string[],
  outDir: string,
): void {
  if (plan.kind !== "server" || plan.staticDir !== "") return
  const owned = [`/${plan.outputFile}`]
  if (plan.target === "cloudflare") owned.push("/_routes.json")
  // Compared case-insensitively: on a case-insensitive filesystem `Server.js` is the same file.
  const clashes = publicFiles.filter((file) => owned.includes(file.toLowerCase()))
  if (clashes.length > 0) {
    throw new Error(
      `[nifra/web] public file(s) ${clashes.join(", ")} would be overwritten by the ${plan.target} ` +
        `build's own output in ${outDir}. Rename or move them out of the public directory.`,
    )
  }
}

/** Prerender a self-hosting build's opted-in routes into `dir` and return the pages its server may
 * answer from their file: those whose render was not specific to its request. */
async function prerenderForServer(
  prerenderApp: NonNullable<BuildTargetOptions["prerenderApp"]>,
  client: BuildManifest,
  routesDir: string,
  dir: string,
  publicFiles: readonly string[],
  secrets: NonNullable<PrerenderOptions["secrets"]>,
): Promise<Record<string, ServerPrerenderedPage>> {
  const owned = `/${PRERENDERED_DIR}/`
  const clashes = publicFiles.filter((file) => file.toLowerCase().startsWith(owned))
  if (clashes.length > 0) {
    throw new Error(
      `[nifra/web] public file(s) ${clashes.join(", ")} sit under ${owned}, where the build writes its ` +
        "prerendered pages. Rename or move them out of the public directory.",
    )
  }
  let result: Awaited<ReturnType<typeof prerenderRoutes>>
  try {
    result = await prerenderRoutes({
      app: await prerenderApp(client),
      routes: discoverRoutes(routesDir).routes,
      outDir: dir,
      secrets,
    })
  } catch (error) {
    // Prerendering loads every route module at build time, which a server build never needed before:
    // one that cannot load there (a connection opened on import, an env var only production sets) costs
    // the speedup, not the build. A secret in a page still fails it.
    if (error instanceof SecretScanError) throw error
    rmSync(dir, { recursive: true, force: true })
    console.warn(
      `[nifra/web] prerendering failed, so the server renders every page on demand: ${
        error instanceof Error ? error.message : String(error)
      }`,
    )
    return {}
  }
  return servablePrerenderedPages(result.prerendered)
}

/** Build a full deploy dir for `target` using the default Bun bundler. See {@link buildTargetWith}. */
export async function buildTarget(
  target: BuildTarget,
  options: BuildTargetOptions,
): Promise<BuildTargetResult> {
  return buildTargetWith(target, options, bunBundler)
}

/**
 * The bundler-agnostic deploy orchestrator: everything `buildTarget` does EXCEPT the two bundling steps,
 * which come from `bundler`. `buildTarget` passes {@link bunBundler}; `buildTargetVite`
 * (`@nifrajs/web/build-vite`) passes the Vite strategy. One orchestrator, so the deploy-dir shape,
 * server-entry codegen, prerender and size report are identical across pipelines.
 */
export async function buildTargetWith(
  target: BuildTarget,
  options: BuildTargetOptions,
  bundler: Bundler,
): Promise<BuildTargetResult> {
  const { routesDir, outDir, workDir } = options
  // One without the other ships a client that posts to an endpoint the server lacks, or a live server
  // no client ever watches.
  if ((options.optionImports?.live === undefined) !== (options.live === undefined)) {
    throw new Error(
      "[nifra/web] buildTarget: `optionImports.live` and `live` go together - the server's runtime and the client entry that reaches it",
    )
  }
  // Before the client build, which a wrong value would otherwise run to completion first.
  const selfHostIssue =
    options.selfHost === undefined ? undefined : selfHostProblem(options.selfHost)
  if (selfHostIssue !== undefined)
    throw new Error(`[nifra/web] buildTarget: selfHost ${selfHostIssue}`)
  const requestedCssCodeSplit =
    options.cssCodeSplit === undefined ? undefined : normalizeCssCodeSplit(options.cssCodeSplit)
  const requestedCssLoading =
    options.cssLoading === undefined ? undefined : normalizeCssLoading(options.cssLoading)
  const targetPlan = planBuildTarget(parseBuildTarget(target), outDir, options.vercelRuntime)
  if (options.prerenderPaths !== undefined && targetPlan.kind !== "static") {
    throw new Error(
      `[nifra/web] prerenderPaths applies to the static target only, not ${target}: other targets prerender the routes that export \`prerender\``,
    )
  }
  const sources = [
    routesDir,
    process.cwd(),
    resolvePath(
      typeof options.publicDir === "string"
        ? options.publicDir
        : join(dirname(routesDir), "public"),
    ),
    ...[options.adapterImport, options.backendImport, options.useImport].filter(
      (file): file is string => file !== undefined && isAbsolute(file),
    ),
  ]
  assertDisposableDir("outDir", outDir, sources)
  assertDisposableDir("workDir", workDir, sources)
  // Before anything is cleared, so a refused build leaves the last deploy dir in place.
  if (targetPlan.target === "node" || targetPlan.target === "deno") {
    const refusal = adapterRefusal(targetPlan.target, workDir)
    if (refusal !== undefined) throw new Error(refusal)
  }
  const { rmSync } = await import("node:fs")
  rmSync(outDir, { recursive: true, force: true })
  rmSync(workDir, { recursive: true, force: true })
  const staticRoot = targetPlan.staticDir === "" ? outDir : `${outDir}/${targetPlan.staticDir}`
  const assetsDir = `${staticRoot}/assets`
  mkdirSync(assetsDir, { recursive: true })
  mkdirSync(workDir, { recursive: true })

  // (1) Client bundle → <static root>/assets/* (every target ships the same hashed client bundle).
  let routeAssets: readonly ClientRouteAssets[] | undefined
  let client = await bundler.buildClient(
    (() => {
      const obj: {
        root: string
        live: LiveClientEntry | undefined
        transport: string | undefined
        cssLoading?: CssLoadingMode
        cssCodeSplit?: boolean
        secretExemptions?: readonly SecretExemption[]
        publicEnvPrefix?: string
        define: { "process.env.NODE_ENV": string }
        publicDir: false
        conditions?: readonly string[]
        plugins?: readonly BunPlugin[]
        onRouteAssets: ((routes: readonly ClientRouteAssets[]) => void) | undefined
        routesDir: string
        outDir: string
        clientModule: string
      } = {
        onRouteAssets:
          options.reportRouteAssets === true
            ? (routes) => {
                routeAssets = routes
              }
            : undefined,
        routesDir,
        outDir: assetsDir,
        clientModule: options.clientModule,
        define: { "process.env.NODE_ENV": '"production"', ...(options.define ?? {}) },
        publicDir: false,
        root: resolvePath(dirname(routesDir)),
        live: options.live,
        transport: options.transport,
      }
      if (options.clientPlugins) obj.plugins = options.clientPlugins
      if (options.conditions) obj.conditions = options.conditions
      if (options.publicEnvPrefix !== undefined) obj.publicEnvPrefix = options.publicEnvPrefix
      if (options.secretExemptions !== undefined) obj.secretExemptions = options.secretExemptions
      if (requestedCssCodeSplit !== undefined) obj.cssCodeSplit = requestedCssCodeSplit
      if (requestedCssLoading !== undefined) obj.cssLoading = requestedCssLoading
      return obj
    })(),
  )
  // Bun's client builder has no CSS-loading field, but the server-side document policy is bundler
  // independent. Carry the requested policy into the result so static prerender callbacks and the
  // generated server entry see the same choice on both build strategies.
  if (requestedCssLoading !== undefined && client.cssLoading !== requestedCssLoading) {
    client = { ...client, cssLoading: requestedCssLoading }
  }
  const publicDir =
    options.publicDir === false
      ? undefined
      : resolvePath(options.publicDir ?? join(dirname(routesDir), "public"))
  const secretScan: {
    exemptions?: readonly SecretExemption[]
    env: Readonly<Record<string, string | undefined>>
    publicEnvPrefix: string
  } = {
    env: buildEnvironment(),
    publicEnvPrefix: options.publicEnvPrefix ?? "PUBLIC_",
  }
  if (options.secretExemptions !== undefined) secretScan.exemptions = options.secretExemptions
  if (publicDir !== undefined && existsSync(publicDir)) {
    assertNoSecrets({
      ...secretScan,
      artifacts: publicScanFiles(publicDir, originName(dirname(routesDir), publicDir)),
    })
  }
  const publicFiles =
    publicDir !== undefined && existsSync(publicDir)
      ? await copyPublicDir(publicDir, staticRoot)
      : []
  assertNoPublicCollision(targetPlan, publicFiles, outDir)
  if (publicFiles.length > 0) {
    client = { ...client, publicFiles }
  }
  // `buildClient` writes its first manifest before the target orchestration knows the activation policy
  // (the native Bun client builder has no CSS-loading option). Persist the target-level additions even
  // when the app has no public/ files; otherwise the returned manifest and the deploy artifact disagree.
  if (requestedCssLoading !== undefined || publicFiles.length > 0) {
    writeFileSync(`${assetsDir}/manifest.json`, JSON.stringify(client, null, 2))
  }

  // Server-only imports and lazy prerender modules can discover images after the client build.
  const emittedImages = new Set<string>()
  const collectImages = (): boolean => {
    const images = emitPluginImages(
      [...(options.clientPlugins ?? []), ...(options.serverPlugins ?? [])],
      assetsDir,
      "/assets/",
      emittedImages,
    )
    const assets = [...new Set([...client.assets, ...images])]
    if (assets.length === client.assets.length) return false
    client = { ...client, assets }
    writeFileSync(`${assetsDir}/manifest.json`, JSON.stringify(client, null, 2))
    return true
  }

  // A self-hosting server answers its prerendered pages from their file. The static target is all
  // prerendered pages; the edge targets keep rendering them on demand.
  const prerenderedPages =
    options.prerenderApp !== undefined &&
    (targetPlan.target === "bun" || targetPlan.target === "node")
      ? await prerenderForServer(
          options.prerenderApp,
          client,
          routesDir,
          `${staticRoot}/${PRERENDERED_DIR}`,
          publicFiles,
          secretScan,
        )
      : undefined
  collectImages()

  if (targetPlan.kind === "static") {
    if (options.prerenderApp === undefined) {
      throw new Error(
        "[nifra/web] buildTarget(static) requires `prerenderApp` (a factory `(client) => createWebApp`)",
      )
    }
    const manifest = discoverRoutes(routesDir)
    // Build the prerender app with the REAL content-hashed client entry (+ styles/preload) from the client
    // build above, so the hydration `<script src>` the prerendered HTML emits matches the emitted bundle.
    // A stale/placeholder entry here 404s → the pages render but never hydrate (inert controls).
    const app = await options.prerenderApp(client)
    collectImages()
    const result = await prerenderRoutes({
      app,
      routes: manifest.routes,
      outDir,
      secrets: secretScan,
      include: options.prerenderPaths,
    })
    if (result.prerendered.length === 0) {
      // A static build that renders nothing is almost always a misconfig (no `prerender = true` / no
      // getStaticPaths) - fail loudly rather than ship an empty dir the dev thinks is their site.
      throw new Error(
        "[nifra/web] buildTarget(static): no routes were prerendered - opt routes in with " +
          "`export const prerender = true` (static) or `getStaticPaths` (dynamic), or name pages for this build with `prerenderPaths`.",
      )
    }
    collectImages()
    rmSync(workDir, { recursive: true, force: true })
    const size = await targetSizeReport(client, assetsDir, routeAssets)
    return {
      target,
      outDir,
      client,
      run: targetPlan.run,
      size,
    }
  }

  // (2) Generate + bundle the server entry. It's written into workDir; the generated server-manifest
  // lands next to it (buildServer writes it there). The adapter/backend specifiers are resolved from
  // workDir, so the caller passes paths relative to it (or absolute).
  const precompressedAssets =
    targetPlan.target === "bun" || targetPlan.target === "node" || targetPlan.target === "deno"
      ? writePrecompressedAssets(assetsDir, client.assets)
      : undefined
  const serverEntryPath = `${workDir}/server-entry.ts`
  const bundleServer = async (): Promise<ServerBuild> => {
    writeFileSync(
      serverEntryPath,
      generateServerEntry(
        (() => {
          const obj: {
            routePreload: Readonly<Record<string, readonly string[]>>
            prerenderedPages?: Record<string, ServerPrerenderedPage>
            copyChunks?: true
            selfHost?: ServerEntrySelfHost
            clientIp?: "platform"
            precompressedAssets?: { br: string[]; gzip: string[] }
            hashedFiles: readonly string[]
            publicFiles?: string[]
            title?: string
            backendImport?: string
            optionImports?: Readonly<
              Partial<
                Record<
                  | "live"
                  | "apiPrefix"
                  | "apiStrip"
                  | "mounts"
                  | "csp"
                  | "nonce"
                  | "i18n"
                  | "hostPolicy"
                  | "keepAlive",
                  string
                >
              >
            >
            useImport?: string
            adapterImport: string
            vercelRuntime?: VercelRuntime
            target: "static" | "node" | "bun" | "deno" | "cloudflare" | "vercel"
          } = {
            target,
            adapterImport: options.adapterImport,
            hashedFiles: client.assets,
            routePreload: client.routePreload ?? client.routes,
          }
          if (options.vercelRuntime !== undefined) obj.vercelRuntime = options.vercelRuntime
          if (options.useImport !== undefined) obj.useImport = options.useImport
          if (options.optionImports !== undefined) obj.optionImports = options.optionImports
          if (options.backendImport !== undefined) obj.backendImport = options.backendImport
          if (options.title !== undefined) obj.title = options.title
          if (publicFiles.length > 0) obj.publicFiles = publicFiles
          if (!(precompressedAssets === undefined)) obj.precompressedAssets = precompressedAssets
          if (options.clientIp !== undefined) obj.clientIp = options.clientIp
          if (options.selfHost !== undefined) obj.selfHost = options.selfHost
          if (client.copyChunks !== undefined) obj.copyChunks = true
          if (prerenderedPages !== undefined) obj.prerenderedPages = prerenderedPages
          return obj
        })(),
      ),
    )
    return bundler.buildServer(
      (() => {
        const obj: {
          providedBuiltins?: string[]
          publicEnvPrefix?: string
          root: string
          generatedFiles: string[]
          cssLoading?: CssLoadingMode
          define: { Bun?: string; "globalThis.Bun"?: string; "process.env.NODE_ENV": string }
          plugins?: readonly BunPlugin[]
          buildAssets: string[]
          copyChunks?: Readonly<Record<string, string>>
          routeStyles?: Readonly<Record<string, readonly string[]>>
          styles?: readonly string[]
          routesDir: string
          serverEntry: string
          outDir: string
          clientEntry: string
          target: import("./build-plan.ts").ServerBuildTarget
        } = {
          routesDir,
          serverEntry: serverEntryPath,
          outDir: `${workDir}/server`,
          clientEntry: client.entry,
          target: targetPlan.serverTarget,
          buildAssets: buildAssetPaths(client),
          define: (() => {
            const obj: { Bun?: string; "globalThis.Bun"?: string; "process.env.NODE_ENV": string } =
              {
                "process.env.NODE_ENV": '"production"',
                ...(options.define ?? {}),
              }
            if (options.vercelRuntime === "node") {
              obj.Bun = "undefined"
              obj["globalThis.Bun"] = "undefined"
            }
            return obj
          })(),
          ...(client.cssLoading !== undefined
            ? { cssLoading: client.cssLoading }
            : requestedCssLoading !== undefined
              ? { cssLoading: requestedCssLoading }
              : {}),
          root: resolvePath(dirname(routesDir)),
          generatedFiles: [resolvePath(workDir, options.adapterImport)],
        }
        if (client.css !== undefined) obj.styles = client.css
        if (client.routeStyles !== undefined) obj.routeStyles = client.routeStyles
        if (client.copyChunks !== undefined) obj.copyChunks = client.copyChunks
        if (options.serverPlugins) obj.plugins = options.serverPlugins
        if (options.publicEnvPrefix !== undefined) obj.publicEnvPrefix = options.publicEnvPrefix
        if (targetPlan.target === "deno") obj.providedBuiltins = ["node:crypto"]
        return obj
      })(),
    )
  }
  let { worker, outputs } = await bundleServer()
  if (collectImages()) {
    // Bake SSR-only images into buildAssets/host-policy classification too, not only the disk files.
    ;({ worker, outputs } = await bundleServer())
    if (collectImages())
      throw new Error("[nifra/web] Image sources changed during the server build; rebuild")
  }
  // The deploy dir below ships `worker` alone: a code-split server would lose its chunks and fail at its
  // first import of one, never at build time.
  const chunks = outputs.filter(
    (file) => resolvePath(file) !== resolvePath(worker) && /\.[cm]?js$/.test(file),
  )
  if (chunks.length > 0) {
    throw new Error(
      `[nifra/web] the server build emitted code chunks besides its entry (${chunks.map(basename).join(", ")}), ` +
        `but the ${targetPlan.target} deploy ships the entry alone. Build the server as one file: no \`lazy\` or code splitting.`,
    )
  }

  // (3) Assemble the deploy dir for the target.
  const { cpSync } = await import("node:fs")
  if (targetPlan.target === "cloudflare") {
    cpSync(worker, `${outDir}/${targetPlan.outputFile}`)
    // The app's real patterns, so a directory is only collapsed into a glob once the route table
    // proves nothing can be served beneath it.
    // A host policy must see every file request, which Pages answers from the CDN before the worker
    // when the path is excluded, so with one nothing is: each file costs an invocation, and the
    // worker serves the allowed ones from ASSETS.
    const rules =
      options.optionImports?.hostPolicy === undefined
        ? cloudflareRouteRules(
            publicFiles,
            discoverRoutes(routesDir).routes.map((route) => route.pattern),
          )
        : { include: ["/*"], exclude: [], omitted: [] }
    writeFileSync(
      `${outDir}/_routes.json`,
      `${JSON.stringify({ version: 1, include: rules.include, exclude: rules.exclude }, null, 2)}\n`,
    )
    // Never cap silently: an omitted file still serves (the worker's ASSETS fallback), but it costs a
    // worker invocation, and that trade should be visible rather than inferred from a latency graph.
    if (rules.omitted.length > 0) {
      console.log(
        `[nifra/web] _routes.json holds ${rules.exclude.length} of ${publicFiles.length + 1} static rules ` +
          `(Cloudflare allows ${CF_MAX_ROUTE_RULES}). The other ${rules.omitted.length} file(s) are served by the ` +
          "worker via ASSETS instead of the CDN directly - correct, just one invocation each.",
      )
    }
  } else if (targetPlan.target === "vercel") {
    const fn = dirname(`${outDir}/${targetPlan.outputFile}`)
    mkdirSync(fn, { recursive: true })
    cpSync(worker, `${outDir}/${targetPlan.outputFile}`)
    const node = options.vercelRuntime === "node"
    writeFileSync(
      `${fn}/.vc-config.json`,
      `${JSON.stringify(
        node
          ? {
              runtime: "nodejs22.x",
              handler: "index.js",
              launcherType: "Nodejs",
              shouldAddHelpers: false,
              // Without it Vercel buffers the response, so streamed SSR and PPR holes arrive at once.
              supportsResponseStreaming: true,
            }
          : { runtime: "edge", entrypoint: "index.js" },
        null,
        2,
      )}\n`,
    )
    if (node) writeFileSync(`${fn}/package.json`, `${JSON.stringify({ type: "module" })}\n`)
    // Files the build wrote are served first; every other path is the SSR function's.
    writeFileSync(
      `${outDir}/config.json`,
      `${JSON.stringify({ version: 3, routes: [{ handle: "filesystem" }, { src: "/(.*)", dest: "/index" }] }, null, 2)}\n`,
    )
  } else {
    cpSync(worker, `${outDir}/${targetPlan.outputFile}`)
  }
  rmSync(workDir, { recursive: true, force: true })

  // Size report over the client assets + the server bundle (its parse cost matters on the edge).
  const serverPath = `${outDir}/${targetPlan.outputFile}`
  const size = await targetSizeReport(client, assetsDir, routeAssets, serverPath)
  return { target, outDir, client, run: targetPlan.run, size }
}

/** Map a client asset URL (`/assets/x-hash.js`) back to its on-disk path under `assetsDir`. The
 * `publicPath` prefix is always `/assets/` for these builds, so strip it and rejoin. */
const assetUrlToPath = (url: string, assetsDir: string): string =>
  `${assetsDir}/${url.slice("/assets/".length)}`

function writePrecompressedAssets(assetsDir: string, assets: readonly string[]) {
  const variants: { br: string[]; gzip: string[] } = { br: [], gzip: [] }
  for (const url of assets) {
    if (!/^\/assets\/[A-Za-z0-9._~-]+\.(?:[cm]?js|css|json|svg|wasm)$/.test(url)) continue
    const path = assetUrlToPath(url, assetsDir)
    const bytes = readFileSync(path)
    if (bytes.length < 1024) continue
    const algorithms = {
      // Once per build, so both run at their smallest rather than their fastest.
      br: brotliCompressSync(bytes),
      gzip: gzipSync(bytes, { level: 9 }),
    }
    for (const encoding of ["br", "gzip"] as const) {
      const encoded = algorithms[encoding]
      if (encoded.length >= bytes.length) continue
      writeFileSync(path + staticEncodingSuffix(encoding), encoded, { flag: "wx" })
      variants[encoding].push(url)
    }
  }
  return variants.br.length + variants.gzip.length > 0 ? variants : undefined
}

async function targetSizeReport(
  client: BuildManifest,
  assetsDir: string,
  routes: readonly ClientRouteAssets[] | undefined,
  serverPath?: string,
): Promise<SizeReport> {
  const urls = client.assets.filter((url) => !isImageAssetUrl(url))
  const paths = urls.map((url) => assetUrlToPath(url, assetsDir))
  if (serverPath !== undefined) paths.push(serverPath)
  const chunks = await measureOutputs(paths)
  const report = aggregateSizeReport(chunks)
  if (routes === undefined) return report
  const gzip = new Map(urls.map((url, index) => [url, chunks[index]?.gzip ?? 0]))
  const sum = (files: readonly string[]) =>
    files.reduce((total, file) => total + (gzip.get(file) ?? 0), 0)
  return {
    ...report,
    routes: routes.map((route) => ({
      ...route,
      javascriptGzip: route.hydrationUnknown === true ? null : sum(route.javascript),
      stylesheetsGzip: sum(route.stylesheets),
    })),
  }
}
