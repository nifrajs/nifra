/**
 * Elysia 2 compiles ahead of time: `elysia/plugin/aot/bun` turns an app into a bundle with its
 * handlers and validators already generated, and the runners start that bundle.
 *
 *   bun bench/elysia/build.ts <app> <bun|node|deno>
 */
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { bundleDir, type ElysiaApp, isElysiaApp, isRuntime, type Runtime } from "./paths.mjs"
import { aotPlugin } from "./plugin.ts"

const APPS = {
  http: { from: "../../elysia/apps.ts", factory: "httpApp" },
  realworld: { from: "../../elysia/apps.ts", factory: "realworldApp" },
  "realworld-body": { from: "../../elysia/apps.ts", factory: "realworldBodyApp" },
  quote: { from: "../../elysia/apps.ts", factory: "quoteApp" },
  worst: { from: "../../http/worst-case/_elysia-app.ts", factory: "makeWorstElysiaApp" },
  realtime: { from: "../../realtime/elysia-app.ts", factory: undefined },
} as const satisfies Record<ElysiaApp, unknown>

function appModule(app: ElysiaApp, runtime: Runtime): string {
  const { from, factory } = APPS[app]
  if (factory === undefined) return `export { default } from "${from}"\n`
  const [adapter, options] =
    runtime === "node"
      ? ['import { node } from "@elysia/node"\n', "{ adapter: node() }"]
      : runtime === "deno"
        ? [
            'import { WebStandardAdapter } from "elysia/adapter/web-standard"\n',
            "{ adapter: WebStandardAdapter }",
          ]
        : ["", ""]
  return `${adapter}import { ${factory} } from "${from}"\nexport default ${factory}(${options})\n`
}

function mainModule(app: ElysiaApp, runtime: Runtime): string {
  const port = "Number(process.argv[2])"
  // Every Deno row is served through the same ingress.
  if (runtime === "deno")
    return `import { serveFetch } from "../../http/deno-ingress.ts"\nimport app from "./app.ts"\nserveFetch(app.fetch.bind(app), ${port})\n`
  const ready = app === "realtime" ? `, () => console.log("READY " + ${port})` : ""
  return `import app from "./app.ts"\napp.listen(${port}${ready})\n`
}

const [app, runtime] = process.argv.slice(2)
if (!isElysiaApp(app) || !isRuntime(runtime))
  throw new Error(
    `usage: bun bench/elysia/build.ts <${Object.keys(APPS).join("|")}> <bun|node|deno>`,
  )

const dir = bundleDir(app, runtime)
mkdirSync(dir, { recursive: true })
const entry = join(dir, "app.ts")
const main = join(dir, "main.ts")
writeFileSync(entry, appModule(app, runtime))
writeFileSync(main, mainModule(app, runtime))

const target = runtime === "bun" ? "bun" : "node"
const result = await Bun.build({
  entrypoints: [main],
  outdir: dir,
  target,
  // `strip: true` fails the build if any route would still compile at runtime.
  plugins: [aotPlugin(entry, { target, strip: true })],
})
if (!result.success)
  throw new AggregateError(result.logs, `elysia ${app} (${runtime}) did not build`)
process.exit(0)
