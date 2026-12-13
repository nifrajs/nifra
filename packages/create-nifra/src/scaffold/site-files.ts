/**
 * A site scaffold's mechanical files: the adapter re-export, the manifest, the tsconfig. These were
 * five copies each whose only real difference was which framework they name, and keeping five copies
 * is how `.vercel` came to be excluded from four tsconfigs and not the fifth.
 */
import { type FrameworkSpec, NIFRA_DEP_RANGE } from "./frameworks.ts"
import { type DeployTarget, deployScript, TARGETS } from "./targets.ts"

/** JSON as these files are written: two-space indent, trailing newline. */
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`

/**
 * `backend/framework.ts` - the file the generated server entry imports the adapter from. It stays
 * edge-bundlable: CLI-only tooling (Vite plugins, compilers) lives in `nifra.config.ts`.
 */
export function renderFrameworkModule(framework: FrameworkSpec): string {
  return `// The frontend adapter for this app. \`create-nifra --framework <react|preact|vue|solid|svelte>\` swaps
// this one line (and the routes + build config); the server entry \`nifra build\` generates imports the
// adapter from here, so it stays framework-agnostic.
import { ${framework.adapter} } from "${framework.package}"

export const adapter = ${framework.adapter}

// Where backend/app.ts is served over HTTP. "" keeps it loader-only: loaders and actions call it
// in-process. Set "/api" to serve it to the browser too.
export const apiPrefix = ""
`
}

/** Nifra packages every site depends on, whatever it renders with and wherever it deploys. */
const NIFRA_RUNTIME = ["client", "core", "middleware", "schema", "web"]

/** The deploy shape a site's manifest is written for. */
export interface SiteTarget {
  readonly target: DeployTarget
  readonly docker: boolean
  /** The app name, for the Docker image tag. */
  readonly name: string
}

export function renderPackageJson(framework: FrameworkSpec, site: SiteTarget): string {
  const spec = TARGETS[site.target]
  const dependencies: Record<string, string> = {}
  for (const name of [...NIFRA_RUNTIME, ...(spec.runtime ?? [])].sort()) {
    dependencies[`@nifrajs/${name}`] = NIFRA_DEP_RANGE
  }
  dependencies[framework.package] = NIFRA_DEP_RANGE
  Object.assign(dependencies, framework.runtimeDependencies)
  const deploy = deployScript(site.target, site.name, site.docker)

  return json({
    name: "nifra-site",
    version: "0.0.0",
    type: "module",
    private: true,
    scripts: (() => {
      const scripts: Record<string, string> = {
        dev: "nifra dev",
        // The gate is part of the default build, not an extra command the user has to remember.
        // Keep these commands identical to the `check` script below so build and check agree.
        build: "nifra check && nifra assure && nifra build",
      }
      if (spec.start !== undefined) scripts.start = spec.start
      if (deploy !== undefined) scripts.deploy = deploy
      scripts.check = "nifra check && nifra assure"
      return scripts
    })(),
    dependencies,
    devDependencies: {
      "@nifrajs/cli": NIFRA_DEP_RANGE,
      "@types/bun": "^1.4.2",
      ...framework.devDependencies,
      typescript: "^6.0.3",
      vite: "^8.3.4",
    },
  })
}

/** Directories a build writes and a typecheck must not read. */
const EXCLUDE = ["node_modules", "dist", ".nifra", ".nifra-build", ".vercel", ".wrangler"]

export function renderTsconfig(framework: FrameworkSpec): string {
  const ts = framework.typescript
  return json({
    compilerOptions: (() => {
      const opts: Record<string, unknown> = {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ES2022", "DOM", "DOM.Iterable"],
      }
      if (ts.jsx !== undefined) opts.jsx = ts.jsx
      if (ts.jsxImportSource !== undefined) opts.jsxImportSource = ts.jsxImportSource
      opts.strict = true
      opts.noUncheckedIndexedAccess = true
      opts.skipLibCheck = true
      opts.noEmit = true
      opts.verbatimModuleSyntax = true
      // The `--db` modules import their siblings as `./schema.ts`, the way Bun runs them.
      opts.allowImportingTsExtensions = true
      opts.types = ["bun", ...(ts.types ?? [])]
      // Merges the generated `.nifra/types` tree in, so a route imports its types as `./+types/<name>`.
      opts.rootDirs = [".", "./.nifra/types"]
      return opts
    })(),
    include: ts.include ?? ["**/*.ts", "**/*.tsx"],
    exclude: EXCLUDE,
  })
}
