/**
 * `@nifrajs/web/build-vite` - the **Vite/Rollup production build**: the escape hatch, not the default.
 *
 * nifra's production default is Bun (`@nifrajs/web/build`), and stays so - it is faster and Bun-native,
 * which is what nifra competes on. This exists for the one case that default cannot serve: an app whose
 * client depends on a Vite-only transform with no Bun equivalent. For those, `buildClientVite` /
 * `buildServerVite` produce the SAME artifacts as the Bun build - the same `BuildManifest`, the same
 * `ServerBuild` - through Vite instead, and `buildTargetVite` assembles the same per-target deploy dir.
 *
 * Crucially this is NOT a second orchestrator. `buildTarget`'s deploy assembly, server-entry codegen,
 * prerender and size report are bundler-agnostic; they live in `build.ts` behind `buildTargetWith`, which
 * takes a {@link Bundler} strategy. This file only supplies the Vite strategy - the two bundling steps -
 * so a change to how a deploy dir is shaped happens in one place for both pipelines.
 *
 * And it does not arrive without the client-leak guards: `buildClientVite` wires `viteLeakGuard()`, so
 * server-only code or a `node:` builtin reaching the browser fails the Vite build with the identical
 * error the Bun build raises. A second production pipeline without those guards is exactly the hole the
 * bundler-neutral module graph was built to close.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join, relative, resolve as resolvePath } from "node:path"
import { singleCopyPackageNames } from "@nifrajs/core/single-copy"
import {
  type BuildClientOptions,
  type BuildServerOptions,
  type BuildTargetOptions,
  type BuildTargetResult,
  buildTargetWith,
  copyPublicDir,
  publicEnvDefines,
} from "./build.ts"
import type { BuildManifest, BuildTarget, Bundler, ServerBuild } from "./build-plan.ts"
import {
  assertCssLoadingCompatible,
  type CssLoadingMode,
  DEFAULT_CSS_LOADING,
  normalizeCssCodeSplit,
  normalizeCssLoading,
} from "./css-contract.ts"
import { discoverRoutes } from "./fs.ts"
import {
  clientEntryFiles,
  pageStyles,
  serverLoaderRoutes,
  writeClientEntry,
  writeClientManifest,
  writeServerManifest,
} from "./internal/build-steps.ts"
import { clientPreloads } from "./internal/client-preloads.ts"
import { loadCopySplit } from "./internal/copy-split.ts"
import { viteDedupePackages } from "./internal/identity-policy.ts"
import { emitPluginImages } from "./internal/image-assets.ts"
import { assertIdentityParity } from "./internal/parity.ts"
import { clientReportRoutes } from "./internal/report-hydration.ts"
import { emittedScanFiles, formatSecretFindings, scanForSecrets } from "./internal/secret-scan.ts"
import { vitePublicEnvPrefix } from "./internal/server-boundary.ts"
import { clientRouteAssets } from "./internal/size-report.ts"
import { unsupportedBuiltin } from "./internal/target-compat.ts"
import { importVite, isViteUnresolved } from "./internal/vite-import.ts"
import { normalizeRolldownPlugins } from "./internal/vite-plugin-compat.ts"
import { scopedName } from "./plugins/css-modules.ts"
import { reproduciblePath } from "./plugins/kit.ts"
import {
  viteAssetUrlGuard,
  viteBareBuiltinExternal,
  viteLeakGuard,
  viteServerZoneGuard,
} from "./plugins/vite-leak-guard.ts"
import { viteServerFnStub } from "./plugins/vite-server-fn.ts"

// ---------------------------------------------------------------------------------------------------
// Structural Vite typings - no hard `vite` dependency (mirrors vite.ts). Only the build API is used.
// ---------------------------------------------------------------------------------------------------

/** One entry in Vite's `.vite/manifest.json`: its emitted file + transitive CSS + imported chunks. */
interface ViteManifestEntry {
  readonly file: string
  readonly isEntry?: boolean
  readonly css?: readonly string[]
  readonly assets?: readonly string[]
  readonly imports?: readonly string[]
}
type ViteBuildManifest = Readonly<Record<string, ViteManifestEntry>>

interface ViteModule {
  readonly rolldownVersion?: string
  build(config: Record<string, unknown>): Promise<unknown>
  loadEnv(mode: string, envDir: string, prefixes: string): Record<string, string>
}

/** Load the app's Vite. Resolved from `root` so it's the project's copy, not this package's. */
async function loadVite(): Promise<ViteModule> {
  try {
    return await importVite<ViteModule>()
  } catch (cause) {
    // The two failures must not be conflated - see `isViteUnresolved`.
    const message = cause instanceof Error ? cause.message : String(cause)
    const unresolved = isViteUnresolved(cause)
    throw new Error(
      unresolved
        ? "[nifra/web] the Vite production build needs `vite` installed in this project (it is an " +
            "optional peer dependency, so it is not installed for you). Add it, or use the default Bun " +
            `build. Underlying error: ${message}`
        : `[nifra/web] \`vite\` resolved but failed to load, so the Vite production build cannot run: ${message}. ` +
            "This is vite (or a native dependency of it) failing on this runtime, not a nifra build error - " +
            "check that the installed vite works here, or use the default Bun build.",
      { cause },
    )
  }
}

// Vite derives `isProduction` from the process-global NODE_ENV even when an explicit `mode` is supplied.
// Programmatic builds therefore have to pin it, but two overlapping calls must never observe each other's
// mode. Serialize only this unavoidable Vite window; the previous value is captured after acquiring the
// lock and restored before the next build starts. Rejections release the lock too.
let nodeEnvBuildTail: Promise<void> = Promise.resolve()

async function withSerializedNodeEnv<T>(mode: string, run: () => Promise<T>): Promise<T> {
  const previousBuild = nodeEnvBuildTail
  let release!: () => void
  nodeEnvBuildTail = new Promise<void>((resolve) => {
    release = resolve
  })
  await previousBuild

  const previous = process.env.NODE_ENV
  process.env.NODE_ENV = mode
  try {
    return await run()
  } finally {
    // An env value is always a string when set; `undefined` means the key was absent, so remove it rather
    // than assign `undefined` (which `exactOptionalPropertyTypes` rejects and which would stringify anyway).
    if (previous === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = previous
    release()
  }
}

/** Options for {@link buildClientVite} - the Bun {@link BuildClientOptions} minus Bun-plugin specifics,
 * plus the Vite plugin list the app injects for its transforms. */
export interface BuildClientViteOptions extends Omit<BuildClientOptions, "plugins"> {
  /** Vite plugins for the app's client transforms (e.g. `react()`, `vue()`). */
  readonly vitePlugins?: readonly unknown[]
  /** Vite project root (default: the parent of `routesDir`). Manifest keys are relative to it. */
  readonly root?: string
  /**
   * Vite's CSS output strategy (default `true`). Set to `false` to emit one aggregate stylesheet for
   * the whole client, preventing lazy-route prefetch from attaching additional stylesheets.
   */
  readonly cssCodeSplit?: boolean
  /**
   * Activation policy for framework-owned SSR stylesheet links (default `"blocking"`). `"deferred"`
   * fetches with `media="print"` and the generated client promotes the links before mounting. It must
   * be paired with `cssCodeSplit: false`; split lazy chunks can otherwise attach CSS during prefetch.
   */
  readonly cssLoading?: CssLoadingMode
}

const VITE_CONFIG_NAMES = [
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.cts",
]

/**
 * Build the client bundle with Vite, emitting the SAME {@link BuildManifest} `buildClient` (Bun) does:
 * a content-hashed entry, per-route chunk lists, aggregate + per-route CSS, and copied `public/` files.
 *
 * The route→chunk and route→CSS mappings come from Vite's own `.vite/manifest.json` (`build.manifest`),
 * which records each entry's emitted `file` and its transitive `css` - exactly the two facts the Bun path
 * reconstructs from Bun's metafile. `viteLeakGuard()` runs during the build, so a client leak fails here
 * with the same error as the Bun build rather than shipping.
 */
export async function buildClientVite(options: BuildClientViteOptions): Promise<BuildManifest> {
  const { routesDir, outDir, clientModule } = options
  const cssCodeSplit = normalizeCssCodeSplit(options.cssCodeSplit)
  const cssLoading = normalizeCssLoading(options.cssLoading ?? DEFAULT_CSS_LOADING)
  assertCssLoadingCompatible(cssCodeSplit, cssLoading)
  const root = resolvePath(options.root ?? dirname(routesDir))
  await assertIdentityParity(root)
  const resolve = options.resolve ?? ((file: string) => `${routesDir}/${file}`)
  const publicPath = options.publicPath ?? "/assets/"
  mkdirSync(outDir, { recursive: true })

  const routeManifest = discoverRoutes(routesDir)
  const copySplit =
    (options.copySplit ?? options.minify !== false)
      ? await loadCopySplit(root, { skip: [outDir] })
      : undefined
  const { dir: entryDir, file: entryFile } = writeClientEntry(
    routesDir,
    ".nifra-vite-client-",
    routeManifest,
    {
      clientModule,
      resolve,
      serverLoaderRoutes:
        options.resolve === undefined &&
        !options.vitePlugins?.length &&
        options.minify !== false &&
        !VITE_CONFIG_NAMES.some((name) => existsSync(join(root, name)))
          ? serverLoaderRoutes(routesDir, routeManifest)
          : undefined,
      copyChunks: copySplit !== undefined,
      live: options.live,
      transport: options.transport === undefined ? undefined : resolvePath(options.transport),
    },
  )

  // Each an additional entry, giving the per-route chunk + CSS mapping below.
  const routeFiles = clientEntryFiles(routeManifest)

  // Vite manifest keys are the input path RELATIVE TO ROOT - precompute them so the lookup below is exact
  // (survives same-basename collisions like `index.tsx` + `blog/index.tsx`).
  const keyOf = (absPath: string): string => relative(root, absPath).replaceAll("\\", "/")
  const entryKey = keyOf(entryFile)
  const input: Record<string, string> = { _nifra: entryFile }
  const fileKey = new Map<string, string>() // route/layout file → its manifest key
  for (const file of routeFiles) {
    const abs = resolvePath(resolve(file))
    // FLAT input names (no `/`), so Vite emits `routes_index_tsx-HASH.js` in `outDir` directly, not a
    // nested `routes/…` dir - the deploy assembly + size report map asset URLs by basename and expect a
    // flat layout. The manifest LOOKUP below is keyed by the src path (`keyOf`), independent of this name.
    input[keyOf(abs).replace(/[^\w]/g, "_")] = abs
    fileKey.set(file, keyOf(abs))
  }

  // Pin Vite's MODE to match the NODE_ENV we define. @vitejs/plugin-react picks the JSX runtime by mode -
  // `jsx` (production) vs `jsxDEV` (development) - so if mode and NODE_ENV disagree, the transform emits
  // `jsxDEV` calls while `react/jsx-dev-runtime` guards `jsxDEV` behind `NODE_ENV !== "production"` and
  // leaves it undefined → `jsxDEV is not a function` at SSR. Vite's default mode follows the ambient
  // NODE_ENV (e.g. "test" under `bun test`), so it MUST be set explicitly, not left to default.
  const mode = options.minify === false ? "development" : "production"
  const buildEnv = (typeof Bun !== "undefined" ? Bun.env : undefined) ?? process.env
  const publicDefines = publicEnvDefines(options.publicEnvPrefix ?? "PUBLIC_", buildEnv)
  const vite = await loadVite()
  // A worker is bundled by its own sub-build the main graph never sees, so it gets its own guard; the
  // main guard then accepts the worker chunks that guard verified.
  const verified = new Set<string>()
  const exemptions = options.secretExemptions
  const guardOptions: {
    secrets: {
      exemptions?: readonly import("./zones.ts").SecretExemption[]
      env: { [x: string]: string | undefined; NODE_ENV?: string; TZ?: string }
    }
    publicEnvPrefix?: string
    appRoot: string
    routesDir: string
    root: string
    outDir: string
    generatedFiles: string[]
    verified: Set<string>
  } = {
    appRoot: dirname(routesDir),
    routesDir,
    root,
    outDir: resolvePath(outDir),
    generatedFiles: [entryFile],
    verified,
    secrets: (() => {
      const obj: {
        exemptions?: readonly import("./zones.ts").SecretExemption[]
        env: { [x: string]: string | undefined; NODE_ENV?: string; TZ?: string }
      } = {
        env: { ...vite.loadEnv(mode, root, ""), ...buildEnv },
      }
      if (exemptions) obj.exemptions = exemptions
      return obj
    })(),
  }
  if (options.publicEnvPrefix !== undefined) guardOptions.publicEnvPrefix = options.publicEnvPrefix
  // nifra copies `public/` after the build; the main guard scans it with the bundle.
  const publicDir = options.publicDir === false ? undefined : (options.publicDir ?? "public")
  const leakGuard = viteLeakGuard({
    ...guardOptions,
    secrets: (() => {
      const obj: {
        publicDir?: string
        exemptions?: readonly import("./zones.ts").SecretExemption[]
        env: { [x: string]: string | undefined; NODE_ENV?: string; TZ?: string }
      } = {
        ...guardOptions.secrets,
      }
      if (publicDir !== undefined) obj.publicDir = publicDir
      return obj
    })(),
  })
  const assetUrlGuard = viteAssetUrlGuard(guardOptions)
  const workerGuards: { readonly leak?: string | undefined }[] = []
  try {
    await withSerializedNodeEnv(mode, () =>
      vite.build({
        root,
        base: publicPath,
        mode,
        // Override Vite's independent `VITE_*` boundary; Nifra has one public-env policy.
        envPrefix: vitePublicEnvPrefix(options.publicEnvPrefix),
        logLevel: "silent",
        // Nifra owns publicDir copying so direct and target builds share symlink confinement and
        // deploy-root placement. Vite's automatic copy would put root files inside /assets.
        publicDir: false,
        define: {
          ...publicDefines,
          "process.env.NODE_ENV": JSON.stringify(mode),
          ...(options.define ?? {}),
        },
        resolve: (() => {
          const obj: { conditions?: string[]; dedupe: string[] } = {
            dedupe: [...viteDedupePackages(), ...singleCopyPackageNames(root)],
          }
          if (options.conditions) obj.conditions = [...options.conditions]
          return obj
        })(),
        css: {
          modules: {
            // Keep production Vite builds on the same deterministic CSS Modules contract as the Bun
            // build and the Vite dev server. A class name is private to the pipeline, but the map from
            // local keys to scoped values must not change when an app switches its build pipeline.
            generateScopedName: (name: string, filename: string): string =>
              scopedName(reproduciblePath(filename), name),
          },
        },
        // First, so a bare built-in is named before Vite turns it into an anonymous stub.
        // The asset URL guard last, so it reads each module after any framework plugin made it JavaScript.
        plugins: [
          viteBareBuiltinExternal(),
          ...(copySplit === undefined
            ? []
            : [
                {
                  name: "nifra-copy-split",
                  // Before a framework plugin compiles the module: the tables are read from its source.
                  enforce: "pre" as const,
                  transform(code: string, id: string) {
                    const out = copySplit.rewrite(id, code)
                    // Lines do not move, so the module's map stays the source's.
                    return out === undefined ? undefined : { code: out, map: null }
                  },
                },
              ]),
          ...normalizeRolldownPlugins(
            options.vitePlugins ?? [],
            vite.rolldownVersion !== undefined,
          ),
          assetUrlGuard,
        ],
        worker: {
          plugins: () => {
            const guard = viteLeakGuard(guardOptions)
            const urlGuard = viteAssetUrlGuard(guardOptions)
            workerGuards.push(guard, urlGuard)
            return [viteBareBuiltinExternal(), viteServerFnStub(), guard, urlGuard]
          },
        },
        build: {
          outDir,
          emptyOutDir: false, // buildTargetWith owns outDir lifecycle; never let Vite wipe sibling files
          manifest: true,
          cssCodeSplit,
          minify: options.minify !== false,
          rollupOptions: {
            // Keep `node:` builtins as external specifiers so the leak guard sees `node:crypto` and can
            // name it. Left to itself, rolldown-vite SILENTLY rewrites a `node:` import to a
            // `__vite-browser-external` stub for "browser compatibility" - the code builds, ships, and the
            // builtin is a no-op at runtime, which is a worse footgun than Bun's polyfill and invisible
            // without this. External here means the guard fails the build (below) with the exact builtin.
            external: [/^node:/],
            input,
            // The leak guard is a Rollup plugin - last, so it sees the final graph.
            plugins: [viteServerFnStub(), leakGuard],
            output: {
              entryFileNames: "[name]-[hash].js",
              chunkFileNames: "[name]-[hash].js",
              assetFileNames: "[name]-[hash][extname]",
            },
          },
        },
      }),
    )
  } catch (error) {
    // Re-raise the guard's own message. The plugin already threw it, but a plugin error is reported
    // through the bundler, which builds its own error to do so - and on some Bun + rolldown pairings
    // that construction fails, replacing a precise "node:crypto reached the client bundle" with an
    // internal complaint naming nothing. Raising it here puts the message beyond anything that can
    // rewrite it; the bundler's error is kept as `cause` for the rest of the context.
    const leak =
      assetUrlGuard.leak ??
      leakGuard.leak ??
      workerGuards.find((guard) => guard.leak !== undefined)?.leak
    if (leak !== undefined) throw new Error(leak, { cause: error })
    throw error
  } finally {
    rmSync(entryDir, { recursive: true, force: true })
  }

  const viteManifestDir = join(outDir, ".vite")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
  const viteManifest = JSON.parse(
    readFileSync(join(viteManifestDir, "manifest.json"), "utf8"),
  ) as ViteBuildManifest
  // Vite's source-keyed build manifest is an internal mapping input, not a deploy artifact.
  rmSync(viteManifestDir, { recursive: true, force: true })
  const url = (file: string): string => `${publicPath}${file}`

  const bootstrap = viteManifest[entryKey]
  if (bootstrap === undefined) {
    throw new Error(
      `[nifra/web] Vite build produced no manifest entry for the bootstrap (${entryKey}). ` +
        "The client build did not emit the generated entry.",
    )
  }

  // routes: each route id → its layout chain + own chunk URLs (per-file entry chunks, like the Bun path).
  const chunkFor = (file: string): string | undefined => {
    const key = fileKey.get(file)
    const entry = key !== undefined ? viteManifest[key] : undefined
    return entry !== undefined ? url(entry.file) : undefined
  }
  const chainFiles = (route: (typeof routeManifest.routes)[number]): string[] => [
    ...route.layoutIds.map((id) => routeManifest.layouts[id]?.file ?? ""),
    route.file,
  ]
  const routes: Record<string, string[]> = {}
  for (const route of routeManifest.routes) {
    routes[route.id] = chainFiles(route)
      .map(chunkFor)
      .filter((u): u is string => u !== undefined)
  }
  if (routeManifest.notFound) {
    const c = chunkFor(routeManifest.notFound.file)
    routes._404 = c !== undefined ? [c] : []
  }

  // CSS per route. A manifest entry's `css` lists only that chunk's own stylesheets, so a page also
  // needs those of every chunk it imports statically (a component two routes share gets a chunk of
  // its own) and the bootstrap's, which every page loads (a stylesheet the client module imports).
  // The bootstrap's come first: the whole-app stylesheet before any route-scoped one.
  const stylesFor = (files: readonly string[]): readonly string[] => {
    const urls = new Set<string>()
    const seen = new Set<string>()
    const visit = (key: string | undefined): void => {
      if (key === undefined || seen.has(key)) return
      seen.add(key)
      const entry = viteManifest[key]
      for (const css of entry?.css ?? []) urls.add(url(css))
      for (const imported of entry?.imports ?? []) visit(imported)
    }
    visit(entryKey)
    for (const file of files) visit(fileKey.get(file))
    return [...urls]
  }
  // CSS aggregate - every stylesheet the app emits, the always-safe fallback. With native Vite
  // `cssCodeSplit: false`, the aggregate is a standalone manifest asset and is not listed in any
  // JavaScript entry's `css` array. Collect both shapes so the framework manifest never loses the only
  // stylesheet in a single-file build.
  const allCss = new Set<string>()
  for (const entry of Object.values(viteManifest)) {
    if (entry.file.endsWith(".css")) allCss.add(url(entry.file))
    for (const css of entry.css ?? []) allCss.add(url(css))
  }
  const css = [...allCss]
  // A single aggregate stylesheet is deliberately the route fallback. A per-route `[]` map would
  // suppress it in `createWebApp` and produce unstyled SSR on every route.
  const routeStyles = css.length > 0 && cssCodeSplit ? pageStyles(routeManifest, stylesFor) : {}

  // assets - every emitted file + stylesheet across the manifest (chunks, entries, css).
  const assets = new Set<string>()
  for (const entry of Object.values(viteManifest)) {
    assets.add(url(entry.file))
    for (const css of entry.css ?? []) assets.add(url(css))
    for (const asset of entry.assets ?? []) assets.add(url(asset))
  }

  // The leak guard scanned the bundle; the copy it no longer holds is scanned here.
  const copy = copySplit?.chunks(publicPath)
  if (copy !== undefined && copy.files.length > 0) {
    const secrets = formatSecretFindings(
      scanForSecrets({
        artifacts: copy.files.flatMap((file) => emittedScanFiles(file.name, file.text)),
        env: guardOptions.secrets.env,
        publicEnvPrefix: options.publicEnvPrefix ?? "PUBLIC_",
        exemptions: exemptions ?? [],
      }),
    )
    if (secrets !== undefined) throw new Error(secrets)
    for (const file of copy.files) writeFileSync(join(outDir, file.name), file.text)
  }
  const copyChunks = copy?.urls ?? {}
  for (const chunk of Object.values(copyChunks)) assets.add(chunk)
  for (const image of emitPluginImages(options.vitePlugins ?? [], outDir, publicPath))
    assets.add(image)

  const publicFiles =
    publicDir !== undefined && existsSync(publicDir) ? await copyPublicDir(publicDir, outDir) : []

  const imports = new Map<string, string[]>()
  for (const entry of Object.values(viteManifest)) {
    const dependencies: string[] = []
    for (const key of entry.imports ?? []) {
      const dependency = viteManifest[key]
      if (dependency !== undefined) dependencies.push(url(dependency.file))
    }
    imports.set(url(entry.file), dependencies)
  }
  const entry = url(bootstrap.file)
  const assetUrls = [...assets]
  const manifest = writeClientManifest(
    {
      entry,
      assets: assetUrls,
      routes,
      routePreload: clientPreloads(entry, routes, assetUrls, imports),
      cssCodeSplit,
      cssLoading,
    },
    { publicFiles, css, routeStyles, copyChunks },
    { routesDir, publicDir, outDir },
  )
  options.onRouteAssets?.(
    clientRouteAssets(manifest, clientReportRoutes(routesDir, routeManifest.routes), imports),
  )
  return manifest
}

/** Options for {@link buildServerVite} - the same surface as `buildServer` minus Bun-plugin specifics. */
export interface BuildServerViteOptions
  extends Pick<
    BuildServerOptions,
    | "routesDir"
    | "serverEntry"
    | "outDir"
    | "styles"
    | "routeStyles"
    | "copyChunks"
    | "buildAssets"
    | "cssLoading"
    | "resolve"
    | "manifestFile"
    | "minify"
    | "generatedFiles"
    | "publicEnvPrefix"
    | "providedBuiltins"
  > {
  /** The content-hashed client entry URL baked into the generated server manifest. */
  readonly clientEntry: string
  readonly vitePlugins?: readonly unknown[]
  readonly conditions?: readonly string[]
  readonly define?: Readonly<Record<string, string>>
  /** The runtime the worker targets. `browser` selects the edge resolution conditions. */
  readonly target?: "browser" | "node" | "bun"
  /** Vite project root (default: the parent of `routesDir`). */
  readonly root?: string
}

interface EdgeBundleChunk {
  readonly type?: string
  readonly imports?: readonly string[]
  readonly dynamicImports?: readonly string[]
  readonly moduleIds?: readonly string[]
}

interface EdgeBuiltinGuardContext {
  getModuleInfo(id: string): {
    readonly importedIds?: readonly string[]
    readonly dynamicallyImportedIds?: readonly string[]
  } | null
  /** Takes an `Error`, never a string - see {@link EdgeGuardPlugin.leak}. */
  error(error: Error): never
}

interface EdgeGuardPlugin {
  readonly name: string
  /**
   * The finding that failed the build, or `undefined` when the bundle was clean.
   *
   * Recorded as well as thrown, for the same reason as the client leak guard: a plugin error is reported
   * through the bundler, which builds its own error to do so, and on some Bun + rolldown pairings that
   * construction fails and replaces the message with an internal one naming nothing. The caller owns
   * this build, so it re-raises this from its own code where nothing can rewrite it.
   */
  leak?: string
  generateBundle(
    this: EdgeBuiltinGuardContext,
    options: unknown,
    bundle: Readonly<Record<string, EdgeBundleChunk>>,
  ): void
}

/** Fail closed if Rollup would leave a Node builtin import in a workerd/edge worker. */
function edgeBuiltinGuard(provided: ReadonlySet<string>): EdgeGuardPlugin {
  const plugin: EdgeGuardPlugin = {
    name: "nifra:edge-node-builtin-guard",
    generateBundle(_options, bundle) {
      const builtins = new Set<string>()
      const importers = new Set<string>()
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk") continue
        for (const specifier of [...(output.imports ?? []), ...(output.dynamicImports ?? [])]) {
          if (unsupportedBuiltin(specifier, "browser", provided)) builtins.add(specifier)
        }
        for (const id of output.moduleIds ?? []) {
          const info = this.getModuleInfo(id)
          const imports = [...(info?.importedIds ?? []), ...(info?.dynamicallyImportedIds ?? [])]
          if (imports.some((specifier) => unsupportedBuiltin(specifier, "browser", provided)))
            importers.add(id)
        }
      }
      if (builtins.size === 0) return
      const leak =
        `[nifra/web] Node built-in(s) reached an edge server bundle: ${[...builtins].sort().join(", ")}. ` +
        `Imported by: ${[...importers].sort().join(", ") || "unknown module"}. ` +
        "Move the import behind a Node/Bun target or replace it with an edge-compatible API."
      // Record, then throw - see `leak`.
      plugin.leak = leak
      this.error(new Error(leak))
    },
  }
  return plugin
}

/**
 * Build the SSR worker with Vite, emitting the SAME {@link ServerBuild} `buildServer` (Bun) does: a
 * self-contained worker bundle whose path is returned as `worker`.
 *
 * Like `buildServer`, it codegens the statically-analyzable `server-manifest` next to the entry (so no
 * `node:fs` route scan runs on a disk-less edge), then bundles. `ssr.noExternal` bundles the app + adapter
 * + `@nifrajs/*` into ONE file (the self-contained worker), while `node:` builtins stay external on the
 * `node`/`bun` targets that provide them. `NIFRA_SSR_BUNDLED` is defined so the web-react adapter uses the
 * bundled, deduped react-dom rather than re-rooting to a disk copy at runtime - the same tag `buildServer`
 * sets, and the reason a bundled SSR output does not hit the dual-React crash.
 *
 * The client-leak guards are deliberately NOT run here: a server bundle's `node:` imports are legitimate.
 */
export async function buildServerVite(options: BuildServerViteOptions): Promise<ServerBuild> {
  const { routesDir, serverEntry, outDir, clientEntry, styles, routeStyles, cssLoading } = options
  const root = resolvePath(options.root ?? dirname(routesDir))
  mkdirSync(outDir, { recursive: true })

  const target = options.target ?? "browser"
  const edge = target === "browser"
  // Same conditions as buildServer: the edge target needs workerd/edge-light so react-dom resolves its
  // edge server build; node/bun resolve their own via the target condition.
  const conditions = options.conditions ?? (edge ? ["workerd", "edge-light", "browser"] : [target])

  const manifestFile = writeServerManifest(options, {
    clientEntry,
    styles,
    routeStyles,
    cssLoading,
    copyChunks: options.copyChunks,
    buildAssets: options.buildAssets,
  })

  // Pin the mode to match NODE_ENV - the react plugin's JSX runtime (jsx vs jsxDEV) follows it, and a
  // mismatch throws `jsxDEV is not a function` at SSR (see buildClientVite for the full reasoning).
  const mode = options.minify === false ? "development" : "production"
  const vite = await loadVite()
  const edgeGuard = edgeBuiltinGuard(new Set(options.providedBuiltins))
  const zoneGuard = viteServerZoneGuard(
    (() => {
      const obj: {
        publicEnvPrefix?: string
        appRoot: string
        routesDir: string
        generatedFiles: string[]
      } = {
        appRoot: root,
        routesDir: resolvePath(routesDir),
        generatedFiles: [serverEntry, manifestFile, ...(options.generatedFiles ?? [])].map((file) =>
          resolvePath(file),
        ),
      }
      if (options.publicEnvPrefix !== undefined) obj.publicEnvPrefix = options.publicEnvPrefix
      return obj
    })(),
  )
  try {
    await withSerializedNodeEnv(mode, () =>
      vite.build({
        root,
        mode,
        logLevel: "silent",
        define: {
          "process.env.NODE_ENV": JSON.stringify(mode),
          // Tag the bundle so @nifrajs/web-react uses the bundled+deduped react-dom (no runtime re-root →
          // no second React core). Layered after any caller define so it cannot be overridden.
          ...(options.define ?? {}),
          "process.env.NIFRA_SSR_BUNDLED": '"1"',
          "globalThis.__NIFRA_EDGE_RUNTIME__": edge ? "true" : "false",
        },
        resolve: {
          dedupe: ["react", "react-dom", ...singleCopyPackageNames(root)],
          conditions: [...conditions],
        },
        plugins: normalizeRolldownPlugins(
          options.vitePlugins ?? [],
          vite.rolldownVersion !== undefined,
        ),
        build: {
          outDir,
          emptyOutDir: false,
          minify: options.minify !== false,
          ssr: serverEntry,
          rollupOptions: {
            // Keep builtins external so Node/Bun use their native implementations. Edge builds add a
            // generateBundle guard below, so an external specifier can never silently ship to workerd.
            external: [/^node:/],
            plugins: [...(edge ? [edgeGuard] : []), zoneGuard],
            // ONE self-contained `server.js`. `inlineDynamicImports` forces the ENTRY chunk to absorb
            // every module - the app, the adapter, react/react-dom, @nifrajs/* - so no second chunk is
            // emitted. It is NOT redundant with `ssr.noExternal`: `noExternal` decides what gets bundled,
            // this decides how many files it lands in. Without it the `node` SSR target splits vendor deps
            // (verified: a React app emits `assets/react-<hash>.js`), and the deploy assembly copies only
            // the entry, so the server dies at boot with ERR_MODULE_NOT_FOUND on a path that was never
            // written. bun/deno/edge happen not to split today, which is exactly why the node regression
            // went unnoticed - relying on a bundler's default chunking is not a contract.
            // (Under rolldown-vite this option logs a cosmetic deprecation, silenced by `logLevel: silent`.)
            output: { entryFileNames: "server.js", inlineDynamicImports: true },
          },
          // Bundle the app + adapter + @nifrajs/* into one self-contained worker (like Bun's eager output),
          // rather than externalizing node_modules the way a default Vite SSR build does.
          ssrEmitAssets: false,
        },
        ssr: (() => {
          const obj: { target?: string; noExternal: boolean } = {
            noExternal: true,
          }
          if (edge) obj.target = "webworker"
          return obj
        })(),
      }),
    )
  } catch (error) {
    // Re-raise the guard's own message from here, where no bundler error-reporting path can rewrite it
    // (see the same handling in buildClientVite).
    const leak = zoneGuard.leak ?? edgeGuard.leak
    if (leak !== undefined) throw new Error(leak, { cause: error })
    throw error
  }

  const worker = join(outDir, "server.js")
  if (!existsSync(worker)) {
    throw new Error(`[nifra/web] Vite SSR build produced no ${worker}`)
  }
  return { worker, outputs: [worker] }
}

/**
 * The Vite build STRATEGY - plugged into `buildTargetWith`. `plugins` arriving through the shared
 * orchestrator are the app's Vite plugins (the escape hatch's whole reason), cast to Vite's plugin type.
 */
export const viteBundler: Bundler = {
  buildClient: (input) =>
    buildClientVite(
      (() => {
        const obj: {
          live: import("./index.ts").LiveClientEntry | undefined
          transport: string | undefined
          root?: string
          secretExemptions?: readonly import("./zones.ts").SecretExemption[]
          publicEnvPrefix?: string
          publicDir?: string | false
          cssLoading?: CssLoadingMode
          cssCodeSplit?: boolean
          define?: Readonly<Record<string, string>>
          conditions?: readonly string[]
          vitePlugins?: readonly unknown[]
          routesDir: string
          outDir: string
          clientModule: string
          onRouteAssets:
            | ((routes: readonly import("./build-plan.ts").ClientRouteAssets[]) => void)
            | undefined
        } = {
          routesDir: input.routesDir,
          outDir: input.outDir,
          clientModule: input.clientModule,
          onRouteAssets: input.onRouteAssets,
          live: input.live,
          transport: input.transport,
        }
        if (input.plugins) obj.vitePlugins = input.plugins
        if (input.conditions) obj.conditions = input.conditions
        if (input.define) obj.define = input.define
        if (input.cssCodeSplit !== undefined) obj.cssCodeSplit = input.cssCodeSplit
        if (input.cssLoading !== undefined) obj.cssLoading = input.cssLoading
        if (input.publicDir !== undefined) obj.publicDir = input.publicDir
        if (input.publicEnvPrefix !== undefined) obj.publicEnvPrefix = input.publicEnvPrefix
        if (input.secretExemptions !== undefined) obj.secretExemptions = input.secretExemptions
        if (input.root) obj.root = input.root
        return obj
      })(),
    ),
  buildServer: ({ plugins, root, ...fields }) =>
    buildServerVite(
      (() => {
        const obj: {
          -readonly [K in keyof Parameters<typeof buildServerVite>[0]]: Parameters<
            typeof buildServerVite
          >[0][K]
        } = {
          ...fields,
        }
        if (plugins) obj.vitePlugins = plugins
        if (root) obj.root = root
        return obj
      })(),
    ),
}

/**
 * Build a full deploy dir for `target` using the Vite/Rollup pipeline - the escape hatch for apps that
 * need a Vite-only transform in production. Identical output shape to {@link import("./build.ts").buildTarget}
 * (same deploy dir, same server entry, same prerender + size report), because both delegate to the ONE
 * `buildTargetWith` orchestrator; only the two bundling steps differ.
 *
 * Pass the app's Vite plugins via `clientPlugins` / `serverPlugins` (the shared option names) - here they
 * are Vite plugins, not Bun plugins.
 */
export function buildTargetVite(
  target: BuildTarget,
  options: BuildTargetOptions,
): Promise<BuildTargetResult> {
  return buildTargetWith(target, options, viteBundler)
}
