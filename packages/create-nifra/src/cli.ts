#!/usr/bin/env node
/**
 * Scaffold a new nifra app:  `bun create nifra <directory>`  (or `npm create nifra <dir>`).
 *
 *   bun create nifra my-app                      # api backend (default)
 *   bun create nifra my-app --template site      # SSR site, deployed to Bun
 *   bun create nifra my-app --template batteries # api + jobs + cache + storage + cursor pagination
 *   bun create nifra my-app --target vercel      # site, deployed to Vercel
 *
 * Copies the bundled template, restores `.gitignore` (npm strips a literal one from packages), and sets
 * the app's `package.json` name. A site deploys to ONE target (`--target`, default `bun`; `--docker`
 * adds a Dockerfile for bun/node): `nifra build` generates its server entry, and the scaffold writes
 * only that target's config and scripts. Refuses to overwrite.
 */
import { realpathSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { parseArgs as parseNodeArgs } from "node:util"
import { AUTH_CHOICES, AUTH_PRESETS } from "./auth.ts"
import { DB_CHOICES, DB_PRESETS, type Orm } from "./db.ts"
import { type ScaffoldResult, scaffold, type TemplateName } from "./scaffold/project.ts"
import { type DeployTarget, TARGETS } from "./scaffold/targets.ts"

export {
  type Framework,
  githubDeployWorkflow,
  type ScaffoldOptions,
  type ScaffoldResult,
  scaffold,
  TEMPLATE_DEV_URLS,
  type TemplateName,
} from "./scaffold/project.ts"

/** The next-steps lines after `bun run dev`, per deploy target. */
function targetSteps(target: DeployTarget, docker: boolean): string[] {
  const spec = TARGETS[target]
  if (docker) return ["bun run build", "bun run deploy       # docker build + run"]
  return [
    "bun run build",
    ...(spec.deploy !== undefined
      ? [`bun run deploy       # ${spec.deploy}`]
      : ["bun run start        # run the build locally, one process"]),
  ]
}

interface ParsedArgs {
  readonly target?: string
  readonly template?: TemplateName
  readonly framework?: string
  readonly deployTarget?: string
  readonly docker?: boolean
  readonly ci?: string
  readonly shell?: string
  readonly db?: string
  readonly auth?: string
  readonly force?: boolean
  readonly link?: string
  readonly help?: boolean
}

/** The first migration, in the scripts each ORM's preset writes: only Drizzle has a generate step,
 * Prisma's migrate creates and applies in one, and Kysely migrations are written by hand. */
const MIGRATION_STEPS: Readonly<Record<Orm, readonly string[]>> = {
  drizzle: [
    "bun run db:generate  # SQL from backend/db/schema.ts",
    "bun run db:migrate   # apply it",
  ],
  prisma: ["bun run db:migrate   # create + apply a migration from prisma/schema.prisma"],
  kysely: ["bun run db:migrate   # apply backend/db/migrations"],
}

/** Parse `[dir] [--template|-t <t>] [--framework|-f <fw>] [--target <t>] [--docker] [--ci|-c github]
 *  [--db <preset>] [--auth <preset>] [--force] [--link <path>]`.
 * `--framework`/`--target`/`--docker`/`--ci` all default the template to `site`. Throws on the retired
 * `--deploy`. */
export function parseArgs(argv: readonly string[]): ParsedArgs {
  const endOfOptions = argv.indexOf("--")
  const options = endOfOptions === -1 ? argv : argv.slice(0, endOfOptions)
  if (options.some((arg) => arg === "-d" || arg === "--deploy" || arg.startsWith("--deploy="))) {
    throw new Error("--deploy is now --target (bun | node | deno | cloudflare | vercel)")
  }
  const { values, positionals } = parseNodeArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      template: { type: "string", short: "t" },
      framework: { type: "string", short: "f" },
      target: { type: "string" },
      docker: { type: "boolean" },
      ci: { type: "string", short: "c" },
      shell: { type: "string" },
      db: { type: "string" },
      auth: { type: "string" },
      link: { type: "string" },
      force: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  })
  if (positionals.length > 1) throw new Error("Expected one project directory")
  for (const [option, value] of Object.entries(values)) {
    if (value === "") throw new Error(`--${option} needs a value`)
  }
  const [target] = positionals
  const {
    template: templateFlag,
    target: deployTarget,
    framework,
    docker,
    ci,
    shell,
    db,
    auth,
    link,
    force,
    help,
  } = values
  // `--framework`/`--target`/`--docker`/`--ci` imply the site template unless one was named explicitly.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: scaffold validates template against TEMPLATES and rejects unknown names
  const template = (templateFlag ??
    (framework !== undefined ||
    deployTarget !== undefined ||
    docker ||
    ci !== undefined ||
    shell !== undefined
      ? "site"
      : undefined)) as TemplateName | undefined
  const parsed: { -readonly [K in keyof ParsedArgs]: ParsedArgs[K] } = {}
  if (target !== undefined) parsed.target = target
  if (template !== undefined) parsed.template = template
  if (framework !== undefined) parsed.framework = framework
  if (deployTarget !== undefined) parsed.deployTarget = deployTarget
  if (docker) parsed.docker = docker
  if (ci !== undefined) parsed.ci = ci
  if (shell !== undefined) parsed.shell = shell
  if (db !== undefined) parsed.db = db
  if (auth !== undefined) parsed.auth = auth
  if (link !== undefined) parsed.link = link
  if (force) parsed.force = force
  if (help) parsed.help = help
  return parsed
}

const USAGE = `usage: bun create nifra <directory> [--template api|site|isr|batteries] [--framework react|preact|vue|solid|svelte] [--target bun|node|deno|cloudflare|vercel] [--docker] [--ci github] [--shell tauri] [--db ${DB_CHOICES.join("|")}] [--auth ${AUTH_CHOICES.join("|")}] [--force] [--link <path-to-nifra-repo>]`

/**
 * Run the CLI for `argv` and return the exit code + the message to print - no `process.exit`, `console`,
 * or `process.argv`, so the whole flow (parse → scaffold → next-steps) is unit-testable in-process.
 */
export async function run(argv: readonly string[]): Promise<{ code: 0 | 1; message: string }> {
  let parsed: ParsedArgs
  try {
    parsed = parseArgs(argv)
  } catch (err) {
    return { code: 1, message: `✗ ${err instanceof Error ? err.message : String(err)}` }
  }
  const { target, force } = parsed
  if (parsed.help) return { code: 0, message: USAGE }
  if (target === undefined) return { code: 1, message: USAGE }

  let result: ScaffoldResult
  try {
    // parseArgs leaves out every flag not given, so what it parsed is scaffold's options as they are.
    result = await scaffold({ ...parsed, target })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    // Without --force a copy failure is almost always "destination exists" - say so plainly. With it,
    // that advice is wrong, and the error itself is the only clue.
    const friendly =
      !force && /exist/i.test(msg)
        ? `refusing to scaffold: "${target}" already exists. Use --force to overwrite.`
        : msg
    return { code: 1, message: `✗ ${friendly}` }
  }

  const steps: string[] = [`cd ${target}`, "bun install", "bun run dev"]
  if (result.ci !== undefined) {
    // CI deploys on push - surface the workflow + the secrets to set first.
    steps[2] = "bun run dev          # local preview"
    if (result.ciSecrets !== undefined && result.ciSecrets.length > 0) {
      steps.push(`# set repo secrets: ${result.ciSecrets.join(", ")}`)
    }
    steps.push(
      "git push             # CI builds + deploys on push to main (.github/workflows/deploy.yml)",
    )
  } else if (result.deploy !== undefined) {
    steps[2] = "bun run dev          # local preview"
    steps.push(...targetSteps(result.deploy.target, result.deploy.docker))
  }
  if (result.shell === "tauri") {
    steps.push(
      "bunx tauri icon path/to/icon.png  # the app icon set; then `bun run shell:dev` opens the desktop shell (needs `bun run dev` for the server)",
    )
  }
  if (result.db !== undefined) {
    // After install: set the connection string. When auth is wired, generate its tables into the schema
    // FIRST, then create + apply the migration so the auth tables are included.
    // The Neon preset reads DIRECT_URL for migrations ahead of DATABASE_URL, so the example's placeholder
    // would win over a configured DATABASE_URL; both must name the same branch.
    const urls =
      result.db === "drizzle-neon" ? "DATABASE_URL + DIRECT_URL (same Neon branch)" : "DATABASE_URL"
    steps.push(
      `cp .env.example .env # then set ${urls}${result.auth ? " + BETTER_AUTH_SECRET" : ""}`,
    )
    if (result.auth !== undefined) {
      steps.push("bunx @better-auth/cli@latest generate --config backend/auth.ts # the auth tables")
    }
    steps.push(...MIGRATION_STEPS[DB_PRESETS[result.db].orm])
  }
  // Tag the chosen framework + deploy target + db + auth, e.g. "(Vue, Drizzle + libSQL, better-auth)".
  const tags = [
    ...(result.framework !== undefined ? [result.framework] : []),
    ...(result.deploy !== undefined ? [result.deploy.label] : []),
    ...(result.shell !== undefined ? ["Tauri shell"] : []),
    ...(result.db !== undefined ? [DB_PRESETS[result.db].label] : []),
    ...(result.auth !== undefined ? [AUTH_PRESETS[result.auth].label] : []),
  ]
  if (result.link !== undefined) {
    steps.push(
      `# @nifrajs/* packages linked from ${result.link} - move the app and update file: paths if you relocate it`,
    )
  }
  const header =
    tags.length > 0 ? `✓ Created ${target} (${tags.join(", ")})` : `✓ Created ${target}`
  return {
    code: 0,
    message: `\n${header}\n\nNext steps:\n${steps.map((s) => `  ${s}`).join("\n")}\n`,
  }
}

/**
 * True when this module is the program entry point. `import.meta.main` covers Bun, Deno, and Node ≥ 24;
 * on older Node it's `undefined`, so fall back to comparing the resolved entry path - otherwise
 * `npx create-nifra` / `npm create nifra` would silently no-op (the block below never runs).
 */
function isMainModule(): boolean {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: import.meta.main is a runtime boolean on Bun/Deno/Node 24+ and undefined elsewhere
  const meta = import.meta as { main?: boolean }
  const metaMain = meta.main
  if (metaMain !== undefined) return metaMain
  const entry = process.argv[1]
  if (entry === undefined) return false
  try {
    // realpath resolves the npm/npx bin symlink so it matches `import.meta.url` (which is realpath-based).
    return pathToFileURL(realpathSync(entry)).href === import.meta.url
  } catch {
    return false
  }
}

if (isMainModule()) {
  const { code, message } = await run(process.argv.slice(2))
  ;(code === 0 ? console.log : console.error)(message)
  process.exit(code)
}
