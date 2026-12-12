/**
 * The `nifra_browse` / `nifra browse` engine and its child-process entry: build the client into a
 * temporary directory, serve the app on a loopback port, drive it in a real browser, tear it all down.
 * No dev server is involved, and nothing in the project's own build output is touched.
 *
 * The browser comes from the project: `@nifrajs/e2e` and `playwright` are its dev dependencies.
 */

import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { serveStatic } from "@nifrajs/core/serve-static"
import { createWebApp, type RenderAdapter } from "@nifrajs/web"
import { buildClient } from "@nifrajs/web/build"
import { captureInto, createDevFeed, type DevFeed, runWithDevRequest } from "@nifrajs/web/dev-feed"
import type { Diagnostic } from "@nifrajs/web/diagnostic"
import { discoverRoutes } from "@nifrajs/web/fs"
import type { BunPlugin } from "bun"
import {
  type BrowseEngine,
  type BrowseInput,
  type BrowseRun,
  parseBrowseInput,
  runBrowse,
} from "./browse.ts"
import { type LoadedApp, loadApp } from "./load.ts"
import {
  CHILD_INPUT_MAX_BYTES,
  CHILD_OUTPUT_MAX_BYTES,
  readBoundedStream,
  redirectConsoleToStderr,
  serializeBoundedJson,
} from "./mcp-io.ts"
import { chooseBuildPipeline } from "./pipeline-guard.ts"
import { builtClientOptions, frameworkWebAppOptions } from "./web-app-options.ts"

export interface BrowseProblem {
  readonly kind: string
  readonly message: string
}

export interface BrowseReport extends BrowseRun {
  /** Console errors, uncaught errors, failed requests and 4xx/5xx answers the page saw. */
  readonly problems: readonly BrowseProblem[]
  /** How many later problems were not kept once `problems` was full; absent when none were lost. */
  readonly droppedProblems?: number
  /** What failed on the server while the steps ran, secrets redacted. */
  readonly serverErrors: readonly Diagnostic[]
  readonly buildMs: number
}

type EngineFactory = (init: {
  baseUrl: string
  cookies: never[]
  hydration: "auto"
}) => Promise<BrowseEngine>

export type BrowserEngineLoader = (
  cwd: string,
  onProblem: (problem: BrowseProblem) => void,
) => Promise<EngineFactory>

const MAX_PROBLEMS = 50
const MAX_PROBLEM_CHARS = 1_000
const MAX_SERVER_ERRORS = 10

const errString = (err: unknown): string =>
  err instanceof Error ? `${err.name}: ${err.message}` : String(err)

/** The Playwright engine of the project under `cwd`. */
export const loadProjectEngine: BrowserEngineLoader = async (cwd, onProblem) => {
  let entry: string
  try {
    entry = Bun.resolveSync("@nifrajs/e2e/playwright", cwd)
    // Where the engine itself will import it from.
    Bun.resolveSync("playwright", dirname(entry))
  } catch {
    throw new Error(
      "browse needs @nifrajs/e2e and playwright in this project: " +
        "`bun add -d @nifrajs/e2e playwright`, then `bunx playwright install chromium`",
    )
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the resolved module is @nifrajs/e2e/playwright, which exports this factory.
  const loaded = (await import(pathToFileURL(entry).href)) as {
    playwrightEngine(options: { onProblem: (problem: BrowseProblem) => void }): EngineFactory
  }
  return loaded.playwrightEngine({ onProblem })
}

/** The app as `nifra build` would serve it: hashed client assets, styles and `public/`. */
async function serveBuilt(
  app: LoadedApp,
  outDir: string,
  feed: DevFeed,
): Promise<{ baseUrl: string; stop: () => Promise<void> }> {
  const { framework: fw, routesDir, backend } = app
  const { plugin } = await import("bun")
  const { cssModulesBunPlugin } = await import("@nifrajs/web/plugins/css-modules")
  plugin(cssModulesBunPlugin("ssr"))
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: loadApp checked the plugin slots; these are Bun plugins.
  for (const item of app.resolvedPlugins.serverPlugins) plugin(item as BunPlugin)

  const client = await buildClient({
    routesDir,
    outDir,
    clientModule: fw.clientModule,
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: loadApp checked the plugin slots; these are Bun plugins.
    plugins: app.resolvedPlugins.clientPlugins as BunPlugin[],
    publicDir: false,
    live: fw.live?.clientEntry,
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: an unset transport must stay absent from the build options.
    ...(fw.transport === undefined ? {} : { transport: resolve(app.cwd, fw.transport) }),
    ...(fw.conditions ? { conditions: fw.conditions } : {}),
    ...(fw.define ? { define: fw.define } : {}),
    ...(fw.publicEnvPrefix === undefined ? {} : { publicEnvPrefix: fw.publicEnvPrefix }),
    ...(fw.secretExemptions === undefined ? {} : { secretExemptions: fw.secretExemptions }),
    ...(fw.cssCodeSplit === undefined ? {} : { cssCodeSplit: fw.cssCodeSplit }),
    ...(fw.cssLoading === undefined ? {} : { cssLoading: fw.cssLoading }),
  })
  const web = createWebApp({
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: loadApp refused a config whose adapter is not an adapter object.
    adapter: fw.adapter as RenderAdapter,
    manifest: discoverRoutes(routesDir),
    ...frameworkWebAppOptions(fw, backend),
    // The Bun build reports no CSS loading mode; `nifra build` restores the configured one the same way.
    ...builtClientOptions(
      fw.cssLoading === undefined ? client : { ...client, cssLoading: fw.cssLoading },
    ),
    onLoaderError: (error, { route }) => {
      feed.recordError(error, { category: "page", route })
    },
  })

  let requests = 0
  const assets = serveStatic({ dir: outDir, prefix: "/assets/", fallthrough: true })
  const files =
    fw.publicDir === false
      ? undefined
      : serveStatic({
          dir: resolve(app.cwd, fw.publicDir ?? "public"),
          prefix: "/",
          fallthrough: true,
          immutable: false,
        })
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const found = (await assets(request)) ?? (await files?.(request))
      if (found !== undefined) return found
      requests += 1
      const context = {
        feedId: feed.id,
        requestId: `browse${requests}`,
        method: request.method,
        path: new URL(request.url).pathname,
      }
      return runWithDevRequest(context, () => web.fetch(request))
    },
  })
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    stop: async () => {
      await server.stop(true)
    },
  }
}

async function browse(
  cwd: string,
  input: BrowseInput,
  loadEngine: BrowserEngineLoader,
  ownedDir: string | undefined,
): Promise<BrowseReport> {
  const app = await loadApp(cwd, "dist")
  const vite =
    app.framework.componentPipeline !== undefined ||
    app.framework.cssCodeSplit === false ||
    chooseBuildPipeline(app.resolvedPlugins, undefined, "build").pipeline === "vite"
  if (vite) throw new Error("browse builds with Bun's bundler; this app builds with Vite")

  const problems: BrowseProblem[] = []
  let dropped = 0
  // Loaded before the build, so a missing browser is reported without waiting for one.
  const factory = await loadEngine(cwd, ({ kind, message }) => {
    if (problems.length < MAX_PROBLEMS) {
      problems.push({ kind, message: message.slice(0, MAX_PROBLEM_CHARS) })
    } else {
      dropped += 1
    }
  })

  // A directory the caller owns is removed by the caller, which still can when this process is killed.
  const workDir = ownedDir ?? (await mkdtemp(join(tmpdir(), "nifra-browse-")))
  const feed = createDevFeed({ root: cwd, persist: false })
  const detach = captureInto(feed)
  try {
    const started = performance.now()
    const served = await serveBuilt(app, join(workDir, "assets"), feed)
    try {
      const buildMs = Math.round(performance.now() - started)
      const engine = await factory({ baseUrl: served.baseUrl, cookies: [], hydration: "auto" })
      try {
        const run = await runBrowse(engine, served.baseUrl, input)
        const serverErrors = feed
          .errors()
          .errors.slice(0, MAX_SERVER_ERRORS)
          .map((entry) => entry.diagnostic)
        return {
          ...run,
          problems,
          ...(dropped > 0 ? { droppedProblems: dropped } : {}),
          serverErrors,
          buildMs,
        }
      } finally {
        await engine.close()
      }
    } finally {
      await served.stop()
    }
  } finally {
    detach()
    if (ownedDir === undefined) await rm(workDir, { recursive: true, force: true })
  }
}

/** Never throws: a bad input, a failed build or a missing browser comes back as `{ error }`. */
export async function browseApp(
  cwd: string,
  value: unknown,
  loadEngine: BrowserEngineLoader = loadProjectEngine,
  ownedDir?: string,
): Promise<BrowseReport | { error: string }> {
  const parsed = parseBrowseInput(value)
  if ("error" in parsed) return parsed
  try {
    return await browse(cwd, parsed.input, loadEngine, ownedDir)
  } catch (err) {
    return { error: errString(err) }
  }
}

// Child-process entry: read the input from stdin, run, print JSON. Guarded so a test can import it.
if (import.meta.main) {
  redirectConsoleToStderr()
  const cwd = process.argv[2] ?? process.cwd()
  // SSR resolves the framework runtime from `process.cwd()`; see `mcp-render.ts`.
  if (cwd !== process.cwd()) process.chdir(cwd)
  let output: unknown
  const input = await readBoundedStream(Bun.stdin.stream(), CHILD_INPUT_MAX_BYTES)
  if (input.truncated) {
    output = { error: `input exceeded ${CHILD_INPUT_MAX_BYTES} bytes` }
  } else {
    try {
      // The parent sends `{ browse, workDir }`; it owns `workDir` and removes it after this process ends.
      const request: unknown = JSON.parse(input.text)
      const { browse: value, workDir } =
        typeof request === "object" && request !== null
          ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: an object is checked just above; both fields are read as unknown.
            (request as { browse?: unknown; workDir?: unknown })
          : {}
      output = await browseApp(
        cwd,
        value,
        loadProjectEngine,
        typeof workDir === "string" ? workDir : undefined,
      )
    } catch {
      output = { error: "invalid input: expected a JSON object" }
    }
  }
  await Bun.write(
    Bun.stdout,
    serializeBoundedJson(output, CHILD_OUTPUT_MAX_BYTES, 2) ??
      JSON.stringify({ error: `output exceeded ${CHILD_OUTPUT_MAX_BYTES} bytes` }),
  )
  // The loaded app may hold a database pool or a timer open.
  process.exit(0)
}
