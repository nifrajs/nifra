#!/usr/bin/env bun
/**
 * Check the same code blocks the docs and LLM corpus ship. Standalone snippets compile in one
 * batch. Multi-file tutorials in doc-projects.ts compile separately and run their smoke checks.
 * Only illustrative fragments and unavailable integrations should use // doc-check: skip - reason.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { basename, resolve } from "node:path"
import { Glob } from "bun"
import ts from "typescript"
import { evaluateDocConsts } from "./doc-code-consts.ts"
import { checkProject, projects } from "./doc-projects.ts"

const ROOT = resolve(import.meta.dir, "..")
// Keep normalized paths under site/ so workspace dependencies resolve and diagnostic paths match.
const WORK = resolve(ROOT, "site", ".tmp-doc-check")

interface Sample {
  readonly page: string
  readonly name: string
  readonly code: string
}

/** Each doc-page const the page can show as code, evaluated the way gen-llms.ts reads it for the
 * corpus (doc-code-consts.ts), so the samples checked here are the examples it ships. */
export function extractConsts(src: string, file = "page.tsx"): Map<string, string> {
  return new Map(evaluateDocConsts(file, src).values)
}

/** A snippet that references `@nifrajs/*` - the universe this gate cares about. The two gates below
 * (`isCheckable`'s JSX and skip-marker filters) only ever NARROW this set; a snippet with no `@nifrajs/*`
 * import is out of scope entirely (a plain `Bun.serve` or migration-from snippet has no API to drift). */
function importsFramework(code: string): boolean {
  return /\bfrom\s+['"]@nifrajs\//.test(code)
}

/** A snippet worth typechecking: it references the framework, isn't a JSX UI fragment, and isn't opted
 * out. JSX UI snippets are excluded because a per-framework JSX runtime would be needed to compile them;
 * the explicit `// doc-check: skip - <reason>` marker excludes illustrative fragments + third-party
 * integration snippets (see the header). Everything else is a self-contained example we DO compile. */
export function isCheckable(code: string): boolean {
  return (
    importsFramework(code) &&
    !/<\/[A-Za-z]|\/>/.test(code) && // no JSX (generics like `client<typeof app>` have no `</` or `/>`)
    !/doc-check:\s*skip/.test(code) // explicit opt-out
  )
}

/** Skipped = a framework snippet that is NOT a JSX UI block (those are out-of-scope, not "skipped") and
 * carries the explicit `doc-check: skip` marker. Counted so the gate reports its real coverage. */
function isSkippedFragment(code: string): boolean {
  return importsFramework(code) && !/<\/[A-Za-z]|\/>/.test(code) && /doc-check:\s*skip/.test(code)
}

function collectSamples(root: string) {
  const samples: Sample[] = []
  const pages = new Map<string, Map<string, string>>()
  let skipped = 0
  for (const file of new Glob("site/routes/docs/*.tsx").scanSync(root)) {
    const page = basename(file)
    const blocks = extractConsts(readFileSync(resolve(root, file), "utf8"), file)
    const project = projects.find((entry) => entry.page === page)
    if (project) pages.set(page, blocks)
    for (const [name, code] of blocks) {
      if (project && Object.hasOwn(project.files, name)) continue
      if (isCheckable(code)) samples.push({ page, name, code })
      else if (isSkippedFragment(code)) skipped++
    }
  }
  return { samples, pages, skipped }
}

const ROUTE_TYPES_IMPORT = /\bfrom\s+["']\.\/\+types\/([^"'/]+)["']/g

// A route's `./+types` module is generated from its files. Here the sample is the backend half, so a
// `Route.Loader` return is checked against the sample's own schema. The params are the route name's
// own (`[id]` gives `id`); `api` stays untyped, as the sandbox has no `backend/app.ts` to register.
function routeTypesStandIn(name: string): string {
  const own = [...name.matchAll(/\[{1,2}(?:\.\.\.)?([A-Za-z_]\w*)\]{1,2}/g)].map(
    ([, param]) => `readonly ${param}: string`,
  )
  return [
    'import type { LoaderArgs as Args, OutputOf, RouteActionReturn, RouteLoaderReturn } from "@nifrajs/client"',
    'import type { BoundaryLoadersOf } from "@nifrajs/web"',
    'type Backend = typeof import("../sample")',
    "export namespace Route {",
    `  export type Params = { ${own.join("; ")} } & Record<string, string>`,
    '  export type LoaderData = OutputOf<Backend, "loaderOutput">',
    '  export type ActionData = OutputOf<Backend, "actionOutput">',
    '  export type LoaderArgs = Omit<Args<unknown>, "api" | "params"> & { readonly api: any; readonly params: Params }',
    "  export type ActionArgs = LoaderArgs",
    "  export type Loader = (args: LoaderArgs) => RouteLoaderReturn<Backend>",
    "  export type Action = (args: ActionArgs) => RouteActionReturn<Backend>",
    "  export type ComponentProps = { readonly data: LoaderData; readonly actionData?: ActionData; readonly params: Params }",
    "  export type BoundaryLoaders = BoundaryLoadersOf<unknown, Backend>",
    "}",
    "",
  ].join("\n")
}

function loadRepoOptions(): ts.CompilerOptions {
  const host: ts.ParseConfigFileHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
  const parsed = ts.getParsedCommandLineOfConfigFile(`${ROOT}/tsconfig.json`, {}, host)
  if (!parsed) throw new Error("could not read tsconfig.json")
  return {
    ...parsed.options,
    noEmit: true,
    skipLibCheck: true,
    // Doc snippets are illustrative - an unused local or param isn't a drift failure.
    noUnusedLocals: false,
    noUnusedParameters: false,
  }
}

export function main(root = ROOT): void {
  const { samples, pages, skipped } = collectSamples(root)
  if (samples.length === 0) {
    // A moved docs directory or an extractor that stopped matching would otherwise pass this gate.
    console.error(
      `✗ doc samples: no checkable sample under ${root}/site/routes/docs - nothing was checked`,
    )
    process.exit(1)
  }

  mkdirSync(WORK, { recursive: true })
  const work = mkdtempSync(resolve(WORK, "run-"))
  try {
    const options = loadRepoOptions()
    let checked = 0
    for (const project of projects) {
      const blocks = pages.get(project.page)
      if (!blocks) throw new Error(`Missing documentation project: ${project.page}`)
      checkProject(resolve(work, project.page), project, blocks, options)
      checked += Object.keys(project.files).length
    }
    const partial = checkStandalone(resolve(work, "standalone"), samples, options)
    console.log(
      `✓ doc samples: ${samples.length - partial} standalone, ${partial} with app imports, ${checked} modules in ${projects.length} executable projects, ${skipped} skipped`,
    )
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

// These modules are supplied by the reader. A new missing import must fail, even on the same page.
const appImports = [
  "agents.tsx PROTOCOLS ./agent",
  "auth.tsx GUARD ../backend/auth",
  "capabilities.tsx ROOT ./routes.ts",
  "contract.tsx STATIC_EMIT ./server",
  "database.tsx DECORATE ./db",
  "frameworks.tsx SWAP ./server-manifest",
  "i18n.tsx NEGOTIATE ../shared/catalogs",
  "native-shells.tsx FUNCTIONS ./todos.fn.ts",
  "rendering.tsx BUILD ./server",
  "rendering.tsx ISR ./server-manifest",
  "server-functions.tsx DECLARE ./db/write.ts",
  "server-functions.tsx MOUNT ./todos.fn.ts",
  "testing.tsx BASIC ../src/app",
  "testing.tsx MOCK ./app.ts",
  "testing.tsx VALIDATE_RESPONSES ./app",
]

function checkStandalone(work: string, samples: Sample[], options: ts.CompilerOptions): number {
  const unused = new Set(appImports)
  const byFile = new Map<string, Sample>()
  for (const s of samples) {
    // One directory per sample, so each resolves `./+types/<name>` to a stand-in of its own.
    const dir = `${work}/${s.page.replace(/\W/g, "_")}__${s.name}`
    mkdirSync(dir, { recursive: true })
    const fileName = `${dir}/sample.ts`
    writeFileSync(fileName, s.code)
    for (const [, name = ""] of s.code.matchAll(ROUTE_TYPES_IMPORT)) {
      mkdirSync(`${dir}/+types`, { recursive: true })
      writeFileSync(`${dir}/+types/${name}.d.ts`, routeTypesStandIn(name))
    }
    byFile.set(fileName, s)
  }

  const program = ts.createProgram([...byFile.keys()], options)
  // Only diagnostics located IN a snippet file - a package's own source compiling alongside is ignored.
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .filter((d) => d.file && byFile.has(d.file.fileName))

  const failed = new Set<string>()
  for (const d of diagnostics) {
    const fileName = d.file?.fileName ?? ""
    const s = byFile.get(fileName)
    if (s === undefined) continue
    if (d.code === 2307 && d.file && d.start !== undefined && d.length !== undefined) {
      const specifier = d.file.text.slice(d.start + 1, d.start + d.length - 1)
      if (unused.delete(`${s.page} ${s.name} ${specifier}`)) continue
    }
    if (!failed.has(fileName)) {
      console.error(`\n✗ ${s.page} › ${s.name}`)
      failed.add(fileName)
    }
    const where =
      d.file && d.start !== undefined
        ? `:${d.file.getLineAndCharacterOfPosition(d.start).line + 1}`
        : ""
    console.error(`    ${where} ${ts.flattenDiagnosticMessageText(d.messageText, "\n      ")}`)
  }

  if (failed.size > 0) {
    throw new Error(`${failed.size}/${samples.length} documented samples failed to compile`)
  }
  if (unused.size) throw new Error(`Remove stale doc import exceptions: ${[...unused].join(", ")}`)
  return appImports.length
}

// Guard so a test can import the pure helpers without running (and process.exit-ing) the whole check.
if (import.meta.main) main()
