#!/usr/bin/env bun
/**
 * `nifra` - the zero-config CLI for a nifra app. Reads `backend/framework.ts` + `backend/app.ts` +
 * `routes/` from the project root (see {@link loadApp}) and wires the right `@nifrajs/web`
 * entrypoint:
 *
 *   nifra dev      true-HMR dev server (Bun native HMR + nifra SSR)         - @nifrajs/web/dev
 *   nifra build    emit a complete target-specific deploy directory        - @nifrajs/web/build
 *   nifra start    run the default Bun build                               - dist/server.js
 *
 * Bun-only (it runs the framework's TS + Bun plugins directly). The *output* runs anywhere.
 */
import { existsSync, readFileSync, realpathSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { RenderAdapter } from "@nifrajs/web"
import { formatBuildLog } from "@nifrajs/web/diagnostic"
import { discoverRoutes } from "@nifrajs/web/fs"
import { DEFAULT_DEV_PORT } from "@nifrajs/web/internal/runtime-contract"
import { formatShadowedPages, shadowedPages } from "@nifrajs/web/route-manifest"
import type { BunPlugin } from "bun"
import { adapterFile, BACKEND_APP_FILE } from "./app-files.ts"
import type { CommandSpec } from "./command-catalog.ts"
import { applyEnvFiles, forgetAutoLoadedEnv, REFLECT_ENV, takeEnvFileFlags } from "./env-file.ts"
import { FRAMEWORK_WEB_OPTIONS, type LoadedApp, loadApp, type NifraFramework } from "./load.ts"
import { PROJECT_COMMANDS, runThroughLocalCli } from "./local-cli.ts"
import { chooseBuildPipeline, describePipeline } from "./pipeline-guard.ts"
import {
  type BuiltClient,
  builtClientOptions,
  frameworkMountPaths,
  frameworkOptionImports,
  frameworkWebAppOptions,
} from "./web-app-options.ts"

export interface Flags {
  readonly port: number
  /** `--out <dir>`; without it `dist`, or `.vercel/output` for a Vercel build. */
  readonly out: string | undefined
  readonly poll: boolean
  /** `nifra build --target <t>`: emit a full deploy dir for this target. Without it, use `target` from
   * `nifra.config.ts`, else `bun`; a configured adapter must be selected by its id. */
  readonly target: string | undefined
  /** `nifra build|dev --transport <module>`: the module whose default export is the `fetch` the client
   * reaches its server through, for this run only. It overrides `transport` from the framework config,
   * so one app can ship a web build and a native-shell build. */
  readonly transport: string | undefined
  /** `nifra build --target static --prerender <paths>`: comma-separated page paths to prerender for this
   * build whether or not their route exports `prerender`. */
  readonly prerender: string | undefined
  /** `nifra build --report`: print a per-chunk size + gzip table after the build. */
  readonly report: boolean
  /** `nifra build --vite`: force the client + server through Vite/Rollup. Without a flag the pipeline is
   * chosen per app (`chooseBuildPipeline`) - Bun unless the app's only transforms are `vitePlugins`. */
  readonly vite: boolean
  /** `nifra dev --bun`: force the Bun-pipeline dev server. Rarely needed - `dev` and `build` share one
   * rule, so Bun is already the default unless `vitePlugins` are the app's ONLY transforms.
   *
   * `nifra build --bun`: force the Bun build. Refuses when that would drop the app's `vitePlugins`. */
  readonly bun: boolean
  /** `nifra dev --allow-duplicate-identity`: downgrade the Vite dev server's identity-parity check from
   * a hard failure to a loud warning so a duplicate coming from a linked sibling repo doesn't take dev
   * down while you fix the resolution. Dev only - `nifra build` always fails hard on a duplicate. */
  readonly allowDuplicateIdentity: boolean
  /** `nifra dev --no-indicator`: no in-page issues badge; browser errors still reach the dev feed. */
  readonly noIndicator: boolean
}

/** Forward a re-exec'd Bun child's output without relying on Windows inheriting a pipe-of-a-pipe. */
async function forwardChildOutput(
  stream: ReadableStream<Uint8Array>,
  sink: { write(chunk: Uint8Array): unknown },
  observe?: (chunk: Uint8Array) => void,
): Promise<void> {
  const reader = stream.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      observe?.(value)
      await sink.write(value)
    }
  } finally {
    reader.releaseLock()
  }
}

/** The last `max` bytes of a stream, decoded: what a crashed child printed last. */
function streamTail(max: number): { push(chunk: Uint8Array): void; text(): string } {
  let chunks: Uint8Array[] = []
  let size = 0
  return {
    push(chunk) {
      chunks.push(chunk)
      size += chunk.length
      while (size - (chunks[0]?.length ?? 0) >= max && chunks.length > 1) {
        size -= chunks.shift()?.length ?? 0
      }
    },
    text() {
      const all = new Uint8Array(size)
      let offset = 0
      for (const chunk of chunks) {
        all.set(chunk, offset)
        offset += chunk.length
      }
      chunks = [all]
      return new TextDecoder().decode(all.subarray(Math.max(0, size - max)))
    },
  }
}

const HELP = `nifra - zero-config dev/build/start for a nifra app

Usage:
  nifra dev     [--port <n>] [--poll]    Start the true-HMR dev server (Bun). Default port ${DEFAULT_DEV_PORT}.
                                         An app whose ONLY transforms are \`vitePlugins\` uses Vite (the
                                         Bun pipeline cannot run them); everything else uses Bun.
                [--vite]                 Force the Vite middleware/HMR pipeline.
                [--bun]                  Force Bun.serve native HMR (React Fast Refresh included, state
                                         preserved), no Vite in the process. CSS Modules, plain CSS,
                                         Tailwind and the app's own \`clientPlugins\`/\`serverPlugins\` run
                                         through the same Bun transforms production uses.
                [--allow-duplicate-identity]  Downgrade the Vite dev server's identity-parity check to a
                                         loud warning instead of a hard failure, so a duplicate React/
                                         adapter copy from a linked sibling repo doesn't take dev down
                                         while you fix the resolution. Dev only - \`nifra build\` still fails.
                [--no-indicator]         No in-page issues badge. Browser errors still reach
                                         \`nifra errors\` and the agent tools.
  nifra errors  [--since <n>] [--category <c>] [--request <id>]  What the running dev server caught:
                                         SSR/loader/API/build/browser/hydration errors, each a structured
                                         diagnostic. Finds the server itself; reads the log a crashed
                                         one left. Exits 1 while current-code errors are open.
  nifra logs    [--since <n>] [--level <l>] [--grep <s>]  The dev server's console, server and
                                         browser, each line tagged with its request.
  nifra explain [<message>] [--stack <s>] [--name <n>]  A structured diagnostic for an error: its
                                         code, the frame in your source, and the cause and fix when
                                         nifra knows them. No message: the dev server's latest error.
                                         A rule code (NF-C007): what that check rule reports and how
                                         to fix it.
  nifra cdn-check <url>                  Check a deployed page behind a CDN: served from cache, no
                                         internal or CDN-only headers reaching the visitor, and soft
                                         navigations and slot swaps get their own answer, not the
                                         cached document. Exits 1 on a failure.
  nifra db schema [<table>]              The development database declared as \`devDatabase\` in
                                         nifra.config.ts: tables, columns, keys, indexes.
  nifra db query "<sql>" [--explain [--analyze]]  One read-only SELECT (or its plan), in a fresh
                                         process killed at devDatabase.timeoutMs. Rows capped, secrets
                                         masked. Postgres: a superuser connection is refused.
  nifra db role                          Print the SQL for a read-only Postgres role. Runs nothing.
  nifra db audit [--limit <n>]           What nifra db ran (.nifra/db-audit.jsonl), never the rows.
  nifra build   [--out <dir>] [--report]  Emit a complete deploy directory.
                [--transport <module>]     Reach the server through this module's fetch (a native shell).
                [--prerender <paths>]      With --target static: also prerender these pages (comma-separated,
                                         such as /,/about) whether or not their route exports prerender.
                [--target <t>]             Target a FULL deploy dir for <t>:
                                         bun | node | deno | cloudflare | vercel | static, or an installed
                                         public adapter selected by deploymentAdapter in nifra.config.ts. Packages
                                         buildClient + buildServer (+ prerender for static, bun and
                                         node, whose server answers those pages from file) so an app
                                         no longer hand-writes build-<target>.ts + _worker.ts +
                                         _routes.json. The server entry is generated from your
                                         backend/framework.ts (adapter) + backend/app.ts + routes/.
                                         --report prints chunk sizes and initial client assets by route.
                                         Vercel defaults to Edge; export vercelRuntime = "node" from
                                         nifra.config.ts for ordinary Node.js 22 serverless SSR.
                [--vite | --bun]         Force the bundler. Without a flag it follows your config: Bun
                                         (faster, Bun-native) unless your ONLY transforms are
                                         \`vitePlugins\`, which the Bun build cannot run - then Vite,
                                         and it says so. --bun is refused in exactly that case rather
                                         than dropping the transforms silently.
  nifra start   [--port <n>] [--out <dir>]  Run the Bun build at <out>/server.js. Default port ${DEFAULT_DEV_PORT}.
  nifra context                          Print this project's route INDEX (API + page routes) + conventions
                                         for an AI agent's prompt. Per-route schemas: nifra mcp's
                                         nifra_context (path/kind slice) or nifra routes --json.
  nifra routes  [--json]                 List every route the app serves with its method(s): page
                                         routes (routes/) + the in-process backend's API routes,
                                         marking which API routes are auto-mounted under apiPrefix.
                                         --json for agents (see POST /api/x is/isn't served, not via 405).
  nifra routes  --graph [--json]         Render the public route surface as a Mermaid graph, or as
                                         stable JSON for contract explorers.
  nifra routes --modes [--target <t>]    Show each page route's RENDER MODE (static | isr | ssr),
                                         hydration, and cache policy in one table. With --target, gate
                                         against it: a route the target can't honour (an ssr route on a
                                         static build, ISR where there's no revalidation) exits nonzero
                                         with the consequence - run in CI so it fails the build, not prod.
  nifra routes --hooks [--json]          List the hooks each backend route and each prefix's unmatched
               [--since <file>]          paths actually run: kind, plugin name, and where it was
                                         registered (app, group, merge, mount). --since diffs against a
                                         saved --json report.
  nifra init-agents [--force] [--json]   Retrofit an EXISTING app with the agent files a new app ships:
                                         .mcp.json + .cursor/mcp.json (register this project's nifra MCP),
                                         each agent's pointer to AGENTS.md (CLAUDE.md, GEMINI.md,
                                         .cursor/rules/nifra.mdc, .github/copilot-instructions.md), and
                                         AGENTS.md's "## MCP server" and (with routes/) "## Project
                                         structure" sections. No-clobber by default (skips a file you've
                                         customized); --force overwrites the owned files. AGENTS.md is
                                         only appended to, never overwritten.
  nifra init-agents --sync-mcp [--json]  Move an existing app's MCP launch to the nifra the project
                                         installs: rewrites only the @nifrajs/cli@x.y.z version in
                                         .mcp.json, .cursor/mcp.json, CLAUDE.md and AGENTS.md's MCP
                                         section - every other byte stays as it is - and drops it
                                         when the project declares @nifrajs/cli, so the launch runs
                                         that install from then on. Creates nothing.
                                         At a workspace root with one nifra member, the two registries'
                                         launch also names that member (\`mcp app\`). Run in a member,
                                         it also re-pins the files above it, up to the repository
                                         root, whose every nifra launch serves that member.
  nifra mcp [dir]                        Start an MCP server (stdio) exposing this project to a coding
                                         agent. The project root is [dir] when given, else resolved from
                                         cwd (marker walk-up + the client's MCP roots); tools refuse
                                         with a fix when no nifra project is found - never a silent
                                         wrong-project answer. Tools: nifra_context, nifra_routes,
                                         nifra_run (backend), nifra_render (SSR a page), nifra_docs,
                                         nifra_example (verified snippets), nifra_scaffold (route→file),
                                         nifra_check (drift gate + fixes), nifra_levels (verification
                                         ladder), nifra_doctor (deps), nifra_errors + nifra_logs (what
                                         the running dev server saw), nifra_db_schema + nifra_db_query +
                                         nifra_db_role (the declared dev database, read-only),
                                         nifra_explain (structured errors), nifra_inspect (request
                                         traces), nifra_learn (guided build path).
  nifra docs-mcp [--port <n>]            Serve the PUBLIC docs MCP over HTTP (nifra_docs, nifra_example,
                                         nifra_types, nifra_learn, nifra_frontend, nifra_runtime, nifra_gallery) -
                                         self-host on a VPS so any remote agent can learn nifra. Default :8787.
  nifra learn   [<step>]                 Print the guided build-an-app path (the human view of nifra_learn):
                                         no arg for the step index, a number for one step's goal/do/verify.
  nifra frontend [<adapter>] [<symptom>] [--json]
                                         Print the frontend gotcha catalog (the human view of nifra_frontend).
  nifra runtime  [<runtime>] [<symptom>] [--json]
                                         Print where Bun, Node, Deno and Workers differ (the human view of
                                         nifra_runtime): cause, fix and how to verify, with measured versions.
  nifra check   [--json] [--sarif] [--lints-only] [--incremental] [--timings]
                                         Gate: typecheck + lints (hand-rolled fetch(), untyped client("…"),
                                         backend code in browser code). Run as "done"; --json for agents;
                                         --sarif emits the same stable diagnostics as SARIF 2.1.0 for external
                                         review tools; --lints-only skips tsc for a near-instant inner-loop pass.
                                         --incremental reuses local compiler state; --timings reports phase times.
                                         With a contracts.lock.json, both modes import backend/app.ts
                                         (running its top-level code) to compare the routes it serves.
  nifra verify   [--release] [--json]    Run the shared repository verification gate. --release runs the
                                         full build, test, coverage, corpus, consumer, and cross-runtime gate.
  nifra fix     [--code <NF-code>]       Apply a registered diagnostic recipe, then print the remaining
                                         structured diagnostics.
  nifra sync-manifest                    Regenerate a committed web server-manifest.ts from routes/ WITHOUT
                                         a full build - clears server-manifest drift after a route add/rename
                                         (a new hydrating component still needs a full build).
  nifra snapshot [--out <file>]          Write the backend's API contract (routes + schemas) as plain
                                         JSON - the baseline for \`nifra diff\`. Default api-snapshot.json.
  nifra diff    [<baseline>] [--json]    Breaking-change gate: re-snapshot the contract and compare
                                         against the committed baseline. Direction-aware (a new required
                                         request field or a removed response field breaks; widening a
                                         request enum or adding a response field doesn't) and fails
                                         closed. Exits non-zero on any breaking change - run it in CI.
  nifra sdk     --lang <python|go> [--out <file>] [--strict]
                                         Generate a deterministic non-TypeScript SDK from backend/app.ts.
  nifra assure  [--config <file>] [--json]  Route-assurance report. Human table by default; --json emits
                                         the {ok, routes, findings} report for agents.
  nifra assure  --bundle [--json] [--strict] [--out <file>] [--hydration] [--interact]
                                         Emit one structured assurance {version, gates, verdict} bundle
                                         (always JSON). Records every applicable gate as pass, fail, or
                                         skip and exits non-zero unless its verdict is green. --strict,
                                         --hydration, --interact and --out imply --bundle.
  nifra contracts snapshot [--out <file>] Write the deterministic route contract lock.
  nifra contracts check [--out <file>] [--json]  Check the current routes against the lock.
  nifra replay <file>                     Replay a token-only verification metadata file.
  nifra capabilities snapshot [--out <file>] [--config <file>]
                                         Write the deterministic, token-only capability lockfile, but
                                         only after provenance + idempotency assurance passes.
  nifra capabilities check [--lockfile <file>] [--config <file>] [--json]
                                         CI gate: fail on raw effect-import bypasses, declaration/evidence
                                         drift, unsafe GET/HEAD writes, idempotency gaps, or lockfile drift.
  nifra capabilities explain <METHOD> <path> [--config <file>] [--json]
                                         Explain one route's declared capability tokens and static provenance.
  nifra manifest emit [--out <file>] [--config <file>] [--sign <key-ref>]
                                         Emit a deterministic route trust artifact after assurance passes;
                                         optionally write an Ed25519 signature via the configured KMS signer.
  nifra manifest diff <before> <after> [--json]
                                         Hash-verify and compare two manifests; fail on contract, assurance,
                                         capability, or response-classification regressions.
  nifra levels  [--json] [--min <n>] [--config <file>]
                                         Compute the verification ladder (L0 typed contract → L1 route
                                         assurance → L2 capability lockfile → L3 route manifest → L4
                                         invariant-tested); --min <n> fails the exit code below level n.
  nifra prove    [--json] [--file <path>] [--min <n>] [--run]
                                         Plan cumulative verification gates. With --run, execute them
                                         and bind the results to the source and build digests.
  nifra doctor  [--json] [--auto-fix]    Flag undeclared imports and multiple physical copies of
                [--strict] [--target]     @nifrajs/core/React identity-sensitive dependencies;
                                         print production readiness, with --strict making absent
                                         applicable guarantees fail. --auto-fix writes safe local-
                                         version dependency fixes.
  nifra upgrade <version>                Upgrade to <version>, running every release recipe between the
                [--write] [--no-verify]  installed version and it, oldest first: move removed packages,
                [--list] [--json]        apply exact imports, pin every matching dependency (keeping
                [--exact]                ^/~, or exact with --exact; a peer range only when it
                [--from <version>]       excludes the target), then verify with nifra check. --from
                                         names the installed version when the pins no longer do,
                                         such as after bumping them by hand.
                [--allow-downgrade]      Dry-run by default; --write applies, then verifies (--no-verify
                [--allow-linked-skew]    to skip) and prints how hook scope changed (--no-hooks to skip)
                [--no-hooks]             once the target is installed, else prints the install command
                                         to run first. --list shows the targets with each newer
                                         release's notes. A version newer than this CLI prints the
                                         command for that release's CLI. Fail-closed on an unknown
                                         version, a rollback (--allow-downgrade overrides), or a
                                         linked repository that loads its own nifra at another
                                         version (--allow-linked-skew overrides). Deterministic +
                                         idempotent. Leaves bun.lock alone.
  nifra migrate layout [--write] [--zones] [--json]
                                         Move an app onto the frontend/backend split: split each route
                                         into x.tsx + x.backend.ts, fold _middleware.ts into
                                         _layout.backend.ts, move backend.ts/framework.ts under backend/,
                                         and zone the other modules into frontend/, backend/ or shared/
                                         (--zones keeps them in place and lists them in package.json
                                         "nifra.zones"). Dry-run by default; --write applies.
  nifra scaffold hole <route> <name> [--shared] [--interactive] [--timeout <ms>] [--server] [--json]
                                         Add a partially prerendered hole to a route whose
                                         backend half exports shellLoader - its definition and <Hole> in
                                         the page, its loader and output schema in the backend half. A
                                         Vue or Svelte page gets the code to paste; --server writes a
                                         React server component for the hole.
  nifra types   [--check] [--json]       Generate each route's ./+types module under .nifra/types: its
                                         params, the data its output schemas let through, and api typed
                                         by backend/app.ts, plus routes.d.ts, the table href() checks
                                         links against. dev, build and check refresh them too;
                                         --check fails when one is stale.
  nifra schemas [--write] [--check] [--json]
                                         Draft loaderOutput/actionOutput from each loader's and
                                         action's return type for review; --write adds the missing
                                         ones (marked nifra:generated) and refreshes generated ones.
                                         Lists the returned fields a hand-written schema drops;
                                         --check fails on a missing, stale or any-typed one.
  nifra port    [--target <t>] [--json]  Portability linter: print a feature × deploy-target capability
                [--ci] [--strict]        matrix (in-memory stores, in-process cron/WebSocket, Bun/Deno
                                         globals, node: builtins) with file:line evidence. --target auto-
                                         detected from build/deploy scripts, wrangler.toml, vercel config,
                                         or installed adapter metadata (base runtime only);
                                         --ci (or any --target) exits nonzero when a used feature is
                                         unsupported on the target; --strict also fails on caveats.
  nifra i18n check [entry]               Check i18n catalogs: coverage, missing + unused keys, ICU syntax,
                [--json] [--strict]      placeholder + tag parity, plural cases, script purity,
                                         untranslated messages. IMPORTS the entry (default: the first
                                         i18n.ts in ., lib/, src/, src/lib/, app/), which exports
                                         \`locales\` + \`catalogs\` (+ optional \`ignore\`), or a
                                         \`copy\` from defineCopy(), whose tables it finds in the
                                         source. Exits 1 on errors; --strict also on warnings.

Reads nifra.config.ts (adapter + clientModule + plugins; or backend/framework.ts), backend/app.ts
(optional), and routes/ from the current directory. Run from your project root.

Port: \`dev\` and \`start\` share the default ${DEFAULT_DEV_PORT}. Override with \`--port <n>\` (alias \`-p\`) or the
\`PORT\` env var (\`--port\` wins over \`PORT\`, which wins over the default).

Env: \`--env-file <path>\` works on EVERY command and may be repeated (later files win). Commands that
reflect your app import it, so an app that validates its environment at module scope needs that
environment present - without it the app aborts before nifra runs a single check. A variable already
set in the process environment is never overwritten by a file.
  e.g. \`nifra check --env-file .env.local\``

const SHORT_HELP = `nifra - develop, build, and verify a nifra app

Develop      dev, build, start, scaffold, target, db
Verify       check, review, assure, doctor, fix, smoke
Contracts    routes, types, schemas, openapi, contracts
Agents       mcp, docs-mcp, learn, context, runtime
             nifra init-agents configures editor and agent discovery
             nifra init-agents --sync-mcp refreshes MCP registrations

Run nifra <command> --help for command options or nifra help --all for the full catalog.

nifra check accepts --lints-only to skip typechecking.
With a contracts.lock.json, both modes import backend/app.ts (running its top-level code).`

async function fullHelp(): Promise<string> {
  const { renderCommandCatalogHelp } = await import("./command-catalog.ts")
  return `${HELP}\n\n${renderCommandCatalogHelp()}`
}

// Kept in lockstep with packages/cli/package.json by check:publish's version-consistency gate.
const CLI_VERSION = "5.19.0"

// A render adapter + nifra server are opaque to the CLI (it just forwards them); cast at the seam.
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: loaded framework adapter conforms to RenderAdapter contract
const asAdapter = (v: unknown): RenderAdapter => v as RenderAdapter
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: plugin object conforms to Bun's BunPlugin interface at runtime
const asBunPlugins = (v: readonly unknown[]): BunPlugin[] => v as BunPlugin[]

const asComponentPlugins = (
  value: readonly unknown[],
): NonNullable<
  import("@nifrajs/web/server-components/build").ComponentPipelineOptions["plugins"]
> =>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Trusted config forwards the pinned Vite plugin ABI; this does not accept request data.
  value as NonNullable<
    import("@nifrajs/web/server-components/build").ComponentPipelineOptions["plugins"]
  >

/**
 * Render an error for the CLI, unwrapping the detail a bare `.message` drops.
 *
 * `Bun.build` reports a bundling failure as an `AggregateError` whose `.message` is a generic
 * "Bundle failed" and whose `.errors` hold the real causes - the unresolved import, the plugin that
 * threw, each with a file and line. `buildClient`/`buildServer` catch a RETURNED `{ success: false }`
 * and print `result.logs`, but a `Bun.build` that THROWS (a plugin `onLoad`/`onResolve` that throws, a
 * resolution failure) rejects before that check runs, so the AggregateError reaches the CLI whole and a
 * catch printing only `.message` throws the causes away. That is the difference between "Bundle failed"
 * and "Could not resolve ./db from routes/x.tsx". So unwrap an AggregateError - directly, or one carried
 * as a `.cause` - into a line per underlying error.
 */
export function formatCliError(err: unknown): string {
  const aggregate =
    err instanceof AggregateError
      ? err
      : err instanceof Error && err.cause instanceof AggregateError
        ? err.cause
        : undefined
  if (aggregate !== undefined && aggregate.errors.length > 0) {
    const outer = err instanceof Error ? err.message : ""
    const head = outer !== "" && outer !== "Bundle failed" ? outer : "build failed"
    // `formatBuildLog`, not `String(e)`: a Bun BuildMessage/ResolveMessage keeps its file and line in
    // `position`, which `String` drops. Multi-line entries are indented to stay under the head.
    // Deduplicated because Bun can repeat one cause across `.errors`.
    const details = [...new Set(aggregate.errors.map((e) => formatBuildLog(e).trim()))].map(
      (line) => `  - ${line.replace(/\n/g, "\n    ")}`,
    )
    return [head, ...details].join("\n")
  }
  if (err instanceof Error) return err.message
  return String(err)
}

/** A failed command's message on stderr and, for a `--json` caller parsing stdout, as JSON there. */
/** One catalog command's usage: its lines from {@link HELP} when it has them, else the catalog's. */
function commandHelp<Input, Output>(spec: CommandSpec<Input, Output>, usage: string): string {
  const name = spec.name.replace(/^db-/, "db ")
  const lines: string[] = []
  let inside = false
  for (const line of HELP.split("\n")) {
    if (line.startsWith(`  nifra ${name} `) || line === `  nifra ${name}`) inside = true
    else if (!inside || !/^ {3,}\S/.test(line)) {
      if (lines.length > 0) break
      continue
    }
    lines.push(line)
  }
  if (lines.length > 0) return ["Usage:", ...lines].join("\n")
  return `Usage:\n  nifra ${name}${usage === "" ? "" : ` ${usage}`}  ${spec.summary}`
}

function manualBooleanFlag(args: readonly string[], name: string): boolean {
  let enabled = false
  for (const arg of args) {
    if (arg === "--") break
    if (arg === name) enabled = true
    else if (arg.startsWith(`${name}=`)) enabled = arg.slice(name.length + 1) === "true"
  }
  return enabled
}

function reportFailure(err: unknown, argv: readonly string[]): void {
  const message = formatCliError(err)
  console.error(message)
  if (manualBooleanFlag(argv, "--json"))
    console.log(JSON.stringify({ ok: false, error: message }, null, 2))
}

async function dev(app: LoadedApp, flags: Flags): Promise<void> {
  if (app.framework.componentPipeline !== undefined) {
    if (flags.bun)
      throw new Error(
        "[nifra/components] Components require the Vite 8 pipeline; Bun remains a server runtime",
      )
    const { devServerComponents } = await import("@nifrajs/web/server-components/build")
    if (
      app.resolvedPlugins.clientPlugins.length > 0 ||
      app.resolvedPlugins.serverPlugins.length > 0
    )
      throw new Error(
        "[nifra/components] Use Vite equivalents for client/server Bun plugins in the component pipeline",
      )
    await devServerComponents({
      ...app.framework.componentPipeline,
      root: app.cwd,
      port: flags.port,
      plugins: asComponentPlugins(app.resolvedPlugins.vitePlugins),
    })
    return
  }
  if (flags.vite && flags.bun) {
    throw new Error("[nifra] `nifra dev` takes `--vite` or `--bun`, not both.")
  }
  // Default to Bun for the dev phase too. An app whose only transforms are Vite plugins stays on Vite so
  // its transform is never silently dropped; `--vite`/`--bun` make that choice explicit.
  // ONE rule for both phases - `chooseBuildPipeline` decides `dev` exactly as it decides `build`, so a
  // project cannot end up bundled by one toolchain in dev and the other in production. An earlier
  // version of this kept apps declaring `vitePlugins` on Vite for dev even when they also shipped Bun
  // equivalents, on the theory that the framework plugins were the safer HMR path. Measurement killed
  // it: Vue, Solid and Svelte all render correctly on the Bun pipeline, so the hedge bought nothing
  // and cost an app the guarantee that dev and production bundle the same way. (Svelte used to render
  // ONLY on Bun, which made the hedge actively harmful; it now renders on either - see the note at the
  // Vite branch for what the adapter had to be given to make that true.)
  const decision = chooseBuildPipeline(
    app.resolvedPlugins,
    flags.vite ? "vite" : flags.bun ? "bun" : undefined,
    "dev",
  )
  if (decision.pipeline === "bun") {
    // Bun's dev-server bundler takes plugins only via bunfig `[serve.static]`, read at process
    // start - so the boundary plugins (zone guard, server-fn stubs) are delivered by
    // generating a config and re-execing this same command once with `--config=`. The child proves
    // it IS the configured child with a per-launch random token (matched against the file the
    // parent just wrote, consumed on first read). A fixed sentinel here would be a secret-leak
    // switch: any inherited environment could set it, skip the generation, and serve the app with
    // no boundary plugins at all. An unprovable token acts as a parent - fail closed.
    const { consumeLaunchToken, writeBunDevConfig } = await import("./dev-bun-config.ts")
    if (!consumeLaunchToken(app.cwd, process.env.NIFRA_BUN_DEV_TOKEN)) {
      // Re-exec depth backstop: token verification makes recursion terminate (the direct child
      // always verifies), so hitting this means filesystem/env sabotage - refuse over fork-looping.
      const depth = Number(process.env.NIFRA_BUN_DEV_DEPTH ?? "0")
      if (depth >= 3) {
        throw new Error(
          "[nifra] `nifra dev --bun` could not verify its generated dev config after several " +
            "relaunches. Something is rewriting `.nifra/dev-bun/` or the environment between " +
            "launches; refusing to serve without the client-boundary plugins.",
        )
      }
      const { publicEnvDefines } = await import("@nifrajs/web/build")
      const { bunfigPath, launchToken } = await writeBunDevConfig(
        app.cwd,
        app.configPath,
        app.framework.define,
        app.framework.publicEnvPrefix,
        publicEnvDefines(app.framework.publicEnvPrefix ?? "PUBLIC_", process.env),
      )
      // Bun 1.4 on Windows may discard the script-relative portion of argv when `--config` is
      // present. Keep a second, authenticated copy of the user vector in the child's environment so
      // the configured process cannot silently fall back to `nifra`'s help and exit 0. The launch token
      // is still the proof boundary; these arguments are only a transport, never authorization.
      const childCliArgv = [...(await cliArgv())]
      const child = Bun.spawn(
        [
          process.execPath,
          `--config=${bunfigPath}`,
          // The app's `conditions` reach SSR here or nowhere: bunfig has no key for them (a top-level,
          // `[run]`, `[serve.static]` or `[bundle]` `conditions` is parsed and ignored), and the re-exec
          // is the only point where this process's resolver is still configurable. Without it a package
          // with an `exports` map resolves to a DIFFERENT file on the server than in the client bundle,
          // which is the two-toolchains-one-module failure the pipeline guard exists to prevent.
          //
          // One flag per condition. `--conditions=a,b` is accepted and matches nothing: Bun takes the
          // whole string as a single condition name, so the comma form fails silently.
          ...(app.framework.conditions ?? []).map((condition) => `--conditions=${condition}`),
          // Reuse the actual loaded module rather than trusting either runtime's reconstructed
          // `argv[1]` spelling. This also works when a package-bin shim launches the CLI. `cliArgv()`
          // is important here: Bun 1.4 on Windows can omit the script from Bun.argv, making the
          // command start at index 1 instead of index 2. Slicing at a fixed index would silently drop
          // `dev`, causing the child to load this module and exit successfully without starting it.
          fileURLToPath(import.meta.url),
          ...childCliArgv,
        ],
        {
          // On Windows, inheriting the parent's already-piped stdout/stderr can make a nested Bun
          // process exit successfully without exposing either its banner or its error. Use explicit
          // pipes and forward them from this process instead; the caller still observes one CLI stream,
          // while the child gets real handles it can write to on every platform.
          stdin: "inherit",
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            NIFRA_BUN_DEV_TOKEN: launchToken,
            NIFRA_BUN_DEV_DEPTH: String(depth + 1),
            NIFRA_BUN_DEV_ARGS: JSON.stringify(childCliArgv),
            // The child is the process that renders, so it is the one that needs dev-shaped runtimes.
            // A library ships its dev build behind the `development` export condition with a `NODE_ENV`
            // fallback for resolvers that set no conditions - which is Bun's runtime, where SSR runs,
            // so on the server that fallback is the only signal there is. It has to be in place before
            // the app's config is read, because reading it imports the adapter and through it the
            // framework runtime; setting it inside the dev server would already be a step too late.
            // Preserved if the caller pinned one.
            NODE_ENV: process.env.NODE_ENV ?? "development",
          },
        },
      )
      // The child's last words, kept so a crash leaves a record `nifra errors` can read after the fact.
      const stderrTail = streamTail(16 * 1024)
      const forwarded = Promise.all([
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ReadableStream<Uint8Array>, Bun.stdout per upstream guard/contract
        forwardChildOutput(child.stdout as ReadableStream<Uint8Array>, Bun.stdout),
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ReadableStream<Uint8Array>, Bun.stderr, stderrTa per upstream guard/contract
        forwardChildOutput(child.stderr as ReadableStream<Uint8Array>, Bun.stderr, stderrTail.push),
      ])
      let interrupted = false
      const forward = (): void => {
        interrupted = true
        child.kill("SIGINT")
      }
      process.on("SIGINT", forward)
      process.on("SIGTERM", forward)
      try {
        const [code] = await Promise.all([child.exited, forwarded])
        process.exitCode = code
        if (code !== 0 && !interrupted) {
          try {
            const { recordDevCrash } = await import("@nifrajs/web/dev-feed")
            recordDevCrash(app.cwd, code, stderrTail.text())
          } catch {
            // The crash is already on the terminal; failing to persist it must not mask the exit code.
          }
        }
      } finally {
        process.off("SIGINT", forward)
        process.off("SIGTERM", forward)
      }
      return
    }
    // The verified child no longer needs the transport or its launch proof. Remove both from the
    // long-lived dev process so command-line values (which may include an env-file path) are not
    // inherited by an app-spawned subprocess or exposed through its environment diagnostics.
    delete process.env.NIFRA_BUN_DEV_ARGS
    delete process.env.NIFRA_BUN_DEV_TOKEN
    delete process.env.NIFRA_BUN_DEV_DEPTH
    // SSR runs in THIS process, on Bun's runtime - a different loader from the dev-server bundler the
    // bunfig above configures. Both halves have to agree, so the runtime gets the same transforms:
    //
    //   - CSS Modules. The scoped name is a pure function of file path + class name, so the `"ssr"` form
    //     produces the identical map the client bundle emits (and no stylesheet - that ships from the
    //     client build). Without it `styles.box` is `undefined` on the server: the SSR markup carries no
    //     class, the page paints unstyled, and hydration then reports a className mismatch.
    //   - the app's `serverPlugins` - the SSR counterpart of the `clientPlugins` the generated bunfig
    //     delivers, exactly as `nifra build`'s prerender pass registers them.
    //
    // Registered BEFORE `createDevServer`, because a Bun runtime plugin only affects modules loaded
    // after it - and `createApp` imports the route modules.
    const { plugin } = await import("bun")
    const { cssModulesBunPlugin } = await import("@nifrajs/web/plugins/css-modules")
    plugin(cssModulesBunPlugin("ssr"))
    for (const p of asBunPlugins(app.resolvedPlugins.serverPlugins)) plugin(p)
    // "After" has one consequence an adapter has to respect. Reading the app's config is what PRODUCES
    // these plugins, so the config's import graph - which includes the adapter - is already loaded when
    // they register. An adapter must therefore not import an asset its own plugin compiles at module
    // scope; it has to defer to first render, which happens after this point. `@nifrajs/web-svelte`
    // loads its `Chain.svelte` that way for exactly this reason, and says so at the import.
    const { createDevServer } = await import("@nifrajs/web/dev")
    const { createWebApp } = await import("@nifrajs/web")
    const { framework: fw, routesDir, outDir, backend } = app
    const server = await createDevServer(
      (() => {
        const obj: {
          createApp: (
            clientEntry: string,
            importQuery: string,
            dev: import("@nifrajs/web/dev").DevAppHooks,
          ) => import("@nifrajs/core").Server<
            Record<string, never>,
            { readonly env: unknown },
            never
          >
          transport?: string
          indicator: boolean
          allowedHosts: readonly string[]
          live: import("@nifrajs/web").LiveClientEntry | undefined
          define?: Readonly<Record<string, string>>
          conditions?: readonly string[]
          publicDir?: string | false
          routesDir: string
          outDir: string
          clientModule: string
          port: number
          plugins: BunPlugin[]
        } = {
          routesDir,
          outDir,
          clientModule: fw.clientModule,
          port: flags.port,
          plugins: asBunPlugins(app.resolvedPlugins.clientPlugins),
          indicator: showsIndicator(flags, fw),
          allowedHosts: fw.dev?.allowedHosts ?? [],
          live: fw.live?.clientEntry,
          ...transportOption(flags, fw, app.cwd),
          createApp: (clientEntry, importQuery, dev) =>
            createWebApp({
              adapter: asAdapter(fw.adapter),
              manifest: discoverRoutes(routesDir, { importQuery }),
              clientEntry,
              ...frameworkWebAppOptions(fw, backend),
              onLoaderError: dev.onLoaderError,
              routeTiming: dev.routeTiming,
            }),
        }
        if (fw.publicDir !== undefined) obj.publicDir = fw.publicDir
        if (fw.conditions) obj.conditions = fw.conditions
        if (fw.define) obj.define = fw.define
        return obj
      })(),
    )
    console.log(`nifra dev (bun) → http://localhost:${server.port}`)
    console.log(`  ${describePipeline(decision)}`)
    return
  }
  // Preflight: the Vite fallback needs `vite` resolvable from the project. Run via `bunx @nifrajs/cli dev` the CLI
  // sits in an isolated install where the project's peer deps don't resolve, so the vite import below fails
  // with an opaque ERR_MODULE_NOT_FOUND. Surface the real fix instead.
  try {
    Bun.resolveSync("vite", app.cwd)
  } catch {
    throw new Error(
      "[nifra] `nifra dev` needs `vite` installed in this project. Run it via your workspace-local " +
        "script (`bun run dev`), not `bunx @nifrajs/cli dev` (which can't resolve the project's peers).",
    )
  }
  const { createViteDevServer } = await import("@nifrajs/web/vite")
  const { framework: fw, routesDir, cwd, backend } = app
  // No Bun SSR plugins here. `nifra dev` runs the VITE pipeline, and Vite now resolves and compiles
  // route modules for SSR too (via `ssrLoadModule`), so `.vue`/`.svelte`/Solid are handled by the
  // app's `vitePlugins` on both halves.
  //
  // Registering Bun's SFC plugins alongside was the structural intermix: two toolchains compiling the
  // same file in one process, with only one of them governed by Vite's `resolve.dedupe`. That is what
  // made an app's hand-written React alias fail to reach SSR, and it is the condition being removed -
  // not a redundancy worth keeping "just in case".
  //
  // Svelte is the case that proves the rule, and the discarded attempts are recorded so they are not
  // retried. The adapter package stays `ssr.external` (its context must be the ONE instance the
  // Bun-imported adapter provides), so BUN loads it - and `@nifrajs/web-svelte` renders through its own
  // `Chain.svelte`, which needs a compiler that this pipeline does not put in the runtime. Registering
  // the app's `serverPlugins` here, scoped to that package's directory, compiles it against a SECOND
  // Svelte runtime and the first `setContext` dies (`context.function` null); externalizing the
  // adapter's framework peer as well gets further and then dies on `context.function[FILENAME]`,
  // because `svelteBunPlugin` and `vite-plugin-svelte` do not emit the same dev-mode component shape.
  // Both attempts add a compiler. The fix removes one instead: `createViteDevServer` publishes its
  // `ssrLoadModule` via `setSsrModuleLoader`, and the adapter loads `Chain.svelte` AND `svelte/server`
  // through it - one toolchain, one runtime, context intact across the whole tree.
  const { createWebApp } = await import("@nifrajs/web")
  const server = await createViteDevServer(
    (() => {
      const obj: {
        createApp: (
          clientEntry: string,
          load: (absolutePath: string) => Promise<unknown>,
          dev: import("@nifrajs/web/dev").DevAppHooks,
        ) => import("@nifrajs/core").Server<Record<string, never>, { readonly env: unknown }, never>
        define?: Readonly<Record<string, string>>
        conditions?: readonly string[]
        transport?: string
        indicator: boolean
        live: import("@nifrajs/web").LiveClientEntry | undefined
        allowDuplicateIdentity?: true
        poll: boolean
        port: number
        publicEnvPrefix?: string
        publicDir?: string | false
        root: string
        routesDir: string
        clientModule: string
        plugins: readonly unknown[]
      } = {
        root: cwd,
        routesDir,
        clientModule: fw.clientModule,
        plugins: app.resolvedPlugins.vitePlugins,
        poll: flags.poll,
        port: flags.port,
        indicator: showsIndicator(flags, fw),
        live: fw.live?.clientEntry,
        ...transportOption(flags, fw, cwd),
        createApp: (clientEntry, load, dev) =>
          createWebApp({
            adapter: asAdapter(fw.adapter),
            manifest: discoverRoutes(routesDir, { load }),
            clientEntry,
            ...frameworkWebAppOptions(fw, backend),
            onLoaderError: dev.onLoaderError,
            routeTiming: dev.routeTiming,
          }),
      }
      if (fw.publicDir !== undefined) obj.publicDir = fw.publicDir
      if (fw.publicEnvPrefix !== undefined) obj.publicEnvPrefix = fw.publicEnvPrefix
      if (flags.allowDuplicateIdentity) obj.allowDuplicateIdentity = true
      if (fw.conditions) obj.conditions = fw.conditions
      if (fw.define) obj.define = fw.define
      return obj
    })(),
  )
  console.log(`nifra dev (vite) → http://localhost:${server.port}`)
  console.log(`  ${describePipeline(decision)}`)
}

/**
 * `nifra build --target <t>` - package the engine (buildClient + buildServer + prerender) into one
 * command that emits a full deploy dir, so an app no longer hand-writes build-bun.ts + _worker.ts +
 * _routes.json per target. The adapter is imported from `backend/framework.ts` (the edge-bundlable
 * file - never `nifra.config.ts`, which pulls in Vite plugins), and the backend from
 * `backend/app.ts` when present; `buildTarget` generates the per-target server entry from those +
 * the app's `routes/`.
 */
/**
 * Refuse a `use` the generated server entry cannot import.
 *
 * `nifra build` emits `import { use } from <frameworkFile>` (backend/framework.ts, the
 * edge-bundlable file), but `loadApp` prefers `nifra.config.ts` - so an app with BOTH files whose
 * `use` lives only in `nifra.config.ts` makes `fw.use` defined while `backend/framework.ts` exports
 * nothing of that name, and the build dies later with an opaque bundler error pointing at generated
 * code. Refuse it here with the exact move instead, in the spirit of `assertPipelineSeparation`
 * (load.ts).
 *
 * Detected by importing `frameworkFile` and checking the named export, not by comparing paths
 * alone: a split app legitimately DEFINES `use` in backend/framework.ts and re-exports it from
 * nifra.config.ts (exactly how `adapter` reaches both readers), and a path compare would refuse
 * that correct layout. The import is cheap - backend/framework.ts is already in the loaded config's
 * module graph in that layout.
 */
export async function assertUseIsEdgeExported(
  use: NifraFramework["use"],
  configPath: string,
  frameworkFile: string,
): Promise<void> {
  if (use === undefined || configPath === frameworkFile) return
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: dynamic module import returns untyped namespace; exports are verified at load boundary
  const mod = (await import(frameworkFile).catch(() => ({}))) as { use?: unknown }
  if (typeof mod.use === "function") return
  throw new Error(
    `[nifra] \`use\` is exported from ${configPath} but not from ${frameworkFile}. ` +
      "`nifra build` generates a server entry that imports `use` from backend/framework.ts (the " +
      "edge-bundled file), so this build would fail later with an opaque bundler error inside generated code.\n\n" +
      "  - Define `use` in backend/framework.ts and re-export it from nifra.config.ts " +
      '(`export { use } from "./backend/framework.ts"`) so `nifra dev` sees it too.',
  )
}

/**
 * Refuse a forwarded framework field (`apiPrefix`, `mounts`, `csp`, ...) the generated server entry
 * would not see, or would see with a different value.
 *
 * `nifra dev` reads these from the loaded config (`nifra.config.ts` when it exists) while the
 * server entry imports them from backend/framework.ts. A field set only in nifra.config.ts would be
 * missing from production, and one defined separately in each file could differ - dev mounting the
 * backend at one path while production mounts it at another. Identity is required, which a
 * re-export satisfies.
 */
export async function assertFrameworkOptionsEdgeExported(
  fw: NifraFramework,
  configPath: string,
  frameworkFile: string,
): Promise<void> {
  if (configPath === frameworkFile) return
  const set = FRAMEWORK_WEB_OPTIONS.filter((name) => fw[name] !== undefined)
  if (set.length === 0) return
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: dynamic module import returns untyped namespace; exports are verified at load boundary
  const mod = (await import(frameworkFile).catch(() => ({}))) as Record<string, unknown>
  const drifted = set.filter((name) => mod[name] !== fw[name])
  if (drifted.length === 0) return
  const names = drifted.map((name) => `\`${name}\``).join(", ")
  throw new Error(
    `[nifra] ${names} ${drifted.length === 1 ? "is" : "are"} exported from ${configPath} but not, or not as the same value, from ${frameworkFile}. ` +
      "`nifra build` generates a server entry that imports these from backend/framework.ts, so production " +
      "would serve a different app than `nifra dev`.\n\n" +
      `  - Define ${drifted.length === 1 ? "it" : "them"} in backend/framework.ts and re-export from nifra.config.ts ` +
      `(\`export { ${drifted.join(", ")} } from "./backend/framework.ts"\`).`,
  )
}

/**
 * Refuse a build whose page routes sit under a mount: each would ship as a route that can never render.
 * Read from the config and `routes/` alone; the server also checks its own mount table at startup,
 * which covers a mount added inside `use`.
 */
/** `nifra dev` shows the in-page issues badge unless `--no-indicator` or `dev.indicator: false` turns it off. */
export function showsIndicator(
  flags: Pick<Flags, "noIndicator">,
  fw: Pick<NifraFramework, "dev">,
): boolean {
  return !flags.noIndicator && fw.dev?.indicator !== false
}

export function assertNoShadowedPages(app: LoadedApp): void {
  const paths = frameworkMountPaths(app.framework, app.backend !== undefined)
  if (paths.length === 0) return
  const shadowed = shadowedPages(discoverRoutes(app.routesDir), paths)
  if (shadowed.length === 0) return
  throw new Error(`[nifra] build blocked: ${formatShadowedPages(shadowed)}`)
}

/**
 * A production build must not ship a workspace-linked package whose `default`-condition artifact is
 * missing or older than its source. The `"bun": "./src"` / `"default": "./dist"` split means Bun (this
 * build, the tests) reads live source while the deployed app and any node consumer read `dist/` - so a
 * green `nifra build` can bundle stale or absent dist and the drift never shows in a diff. The doctor
 * reports the same skew as an advisory during development; at build time it is a hard failure, because
 * this is the artifact that ships. No-op outside a workspace: tarball-installed deps cannot drift.
 */
async function assertFreshWorkspaceDists(cwd: string): Promise<void> {
  const pkgPath = resolve(cwd, "package.json")
  if (!existsSync(pkgPath)) return
  let rootPackage: Record<string, unknown>
  try {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
    rootPackage = JSON.parse(readFileSync(pkgPath, "utf8")) as Record<string, unknown>
    // nifra-expect NF-S001: not a security gate. An unreadable/non-JSON package.json is a separate
    // build problem; returning here skips the freshness check rather than masking a denial.
  } catch {
    return // an unreadable/!JSON package.json is a separate problem; don't mask it as a stale-dist failure
  }
  const { collectStaleWorkspaceDists } = await import("./doctor.ts")
  const stale = await collectStaleWorkspaceDists(cwd, rootPackage)
  if (stale.length === 0) return
  const lines = stale.map((f) =>
    f.missing
      ? `  ${f.package}: ${f.distFile} was never built (source ${f.sourceFile})`
      : `  ${f.package}: ${f.distFile} is ${f.behindSeconds}s behind ${f.sourceFile}`,
  )
  throw new Error(
    `[nifra] build blocked: ${stale.length} workspace-linked package(s) ship a stale or missing dist artifact, so the deployed app would serve code this build did not produce:\n${lines.join(
      "\n",
    )}\nBuild the offending package(s) (\`bun run build\` in each) so every export target exists and is at least as new as its source, then rebuild.`,
  )
}

/** Build the requested runtime and transactionally add files from a selected deployment adapter. */
async function buildForTarget(
  app: LoadedApp,
  flag: string | undefined,
  flags: Flags,
): Promise<string> {
  const {
    buildWithDeploymentAdapter,
    isBuildTarget,
    parseBuildTarget,
    renderSizeReport,
    validateVercelRuntime,
  } = await import("@nifrajs/web/build")
  const { framework: fw } = app
  const configuredAdapter = fw.deploymentAdapter
  const adapter = configuredAdapter?.adapter
  if (adapter !== undefined && flag === undefined && fw.target === undefined) {
    throw new Error(
      `[nifra] deploymentAdapter "${adapter.id}" is configured; set target = "${adapter.id}" or pass --target ${adapter.id} to select it`,
    )
  }
  const requestedTarget = flag ?? fw.target ?? "bun"
  const adapterSelected = adapter !== undefined && requestedTarget === adapter.id
  if (!isBuildTarget(requestedTarget) && !adapterSelected) {
    if (adapter === undefined) {
      try {
        parseBuildTarget(
          requestedTarget,
          flag === undefined ? "target in nifra.config.ts" : "--target",
        )
      } catch (error) {
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} (no deploymentAdapter is configured in nifra.config.ts)`,
        )
      }
    }
    throw new Error(
      `[nifra] target "${requestedTarget}" does not match the configured deployment adapter "${adapter?.id}"`,
    )
  }
  const target = adapterSelected
    ? adapter.baseTarget
    : parseBuildTarget(
        requestedTarget,
        flag === undefined ? "target in nifra.config.ts" : "--target",
      )
  if (adapterSelected && app.configPath === adapterFile(app.cwd)) {
    throw new Error(
      "[nifra] deploymentAdapter is build-time config, but this file is also the generated server's runtime import. " +
        "Add backend/framework.ts for adapter and clientModule, keep deploymentAdapter in nifra.config.ts, and re-export the runtime fields there.",
    )
  }
  if (flags.vite && flags.bun) {
    throw new Error("[nifra] `nifra build` takes `--vite` or `--bun`, not both.")
  }
  validateVercelRuntime(target, fw.vercelRuntime)
  if (fw.componentPipeline !== undefined) {
    const componentPipeline = fw.componentPipeline
    // The component pipeline already owns its Vercel Node handler; this selector is ordinary SSR only.
    if (fw.vercelRuntime !== undefined)
      throw new Error(
        "[nifra/components] vercelRuntime selects ordinary SSR only; omit it for the component pipeline",
      )
    if (flags.bun)
      throw new Error(
        "[nifra/components] Components require the Vite 8 pipeline; Bun remains a server runtime",
      )
    if (target === "static")
      throw new Error(
        "[nifra/components] Component owners require private per-request execution; choose bun, node, deno, cloudflare, or vercel",
      )
    if (
      app.resolvedPlugins.clientPlugins.length > 0 ||
      app.resolvedPlugins.serverPlugins.length > 0
    )
      throw new Error(
        "[nifra/components] Use Vite equivalents for client/server Bun plugins in the component pipeline",
      )
    const { buildServerComponents } = await import("@nifrajs/web/server-components/build")
    const outDir =
      target === "vercel" && flags.out === undefined
        ? resolve(app.cwd, ".vercel/output")
        : app.outDir
    const buildComponents = (output: string) =>
      buildServerComponents({
        ...componentPipeline,
        target,
        root: app.cwd,
        outDir: output,
        plugins: asComponentPlugins(app.resolvedPlugins.vitePlugins),
      })
    let result: Awaited<ReturnType<typeof buildComponents>>
    let adapterRun: string | undefined
    if (adapterSelected && adapter !== undefined) {
      const packaged = await buildWithDeploymentAdapter({
        adapter,
        appRoot: app.cwd,
        outDir,
        options: configuredAdapter?.options,
        secretExemptions: fw.secretExemptions,
        componentPipeline: true,
        protectedPaths: [
          app.routesDir,
          resolve(app.cwd, BACKEND_APP_FILE),
          adapterFile(app.cwd),
          ...(fw.publicDir === false ? [] : [resolve(fw.publicDir ?? resolve(app.cwd, "public"))]),
        ],
        build: async (stagingOutDir) => {
          const built = await buildComponents(stagingOutDir)
          await assertFreshWorkspaceDists(app.cwd)
          return built
        },
      })
      result = packaged.result
      adapterRun = packaged.run
    } else {
      result = await buildComponents(outDir)
      await assertFreshWorkspaceDists(app.cwd)
    }
    console.log(
      adapterRun === undefined
        ? `[nifra/components] Built ${fw.componentPipeline.adapter} for ${target} (${result.build}) in ${outDir}`
        : `[nifra/components] Built ${componentPipeline.adapter} for ${adapter!.id} (base ${target}, ${result.build}) in ${outDir}\n  from output directory: ${adapterRun}`,
    )
    return outDir
  }
  const cssCodeSplitRequested = fw.cssCodeSplit === false
  const hasBunTransforms =
    app.resolvedPlugins.clientPlugins.length > 0 || app.resolvedPlugins.serverPlugins.length > 0
  if (cssCodeSplitRequested && flags.bun) {
    throw new Error(
      "[nifra] `cssCodeSplit: false` is a Vite-only production option, but `nifra build --bun` was requested. " +
        "Drop `--bun` (Nifra will select Vite automatically) or remove the aggregate CSS setting.",
    )
  }
  if (cssCodeSplitRequested && hasBunTransforms) {
    throw new Error(
      "[nifra] `cssCodeSplit: false` requires the Vite production pipeline, but this app also declares " +
        "Bun client/server plugins. Use `--vite` with Vite equivalents, or remove the aggregate CSS setting; " +
        "switching pipelines would silently drop the Bun transforms.",
    )
  }
  // Which bundler builds this app. Default is Bun; an app whose ONLY transforms are `vitePlugins` gets
  // Vite instead, because the Bun build cannot run them and would silently omit the work. `--vite`/`--bun`
  // force it, and the one forced combination that would drop transforms throws.
  let decision = chooseBuildPipeline(
    app.resolvedPlugins,
    flags.vite ? "vite" : flags.bun ? "bun" : undefined,
  )
  if (cssCodeSplitRequested && decision.pipeline === "bun") {
    // With no Bun transforms, aggregate CSS is a Vite-only request that can be honored safely by
    // selecting the same pipeline the user would otherwise have to force explicitly.
    decision = {
      pipeline: "vite",
      why: "auto",
      reason: "auto: this app requested Vite's aggregate CSS output (`cssCodeSplit: false`)",
    }
  }
  const useVite = decision.pipeline === "vite"
  // Same deploy-dir output - buildTargetVite delegates to the same orchestrator as buildTarget - so only
  // the bundler and the plugin FORMAT (Vite plugins, not Bun) differ.
  const buildTarget = useVite
    ? (await import("@nifrajs/web/build-vite")).buildTargetVite
    : (await import("@nifrajs/web/build")).buildTarget
  const { routesDir, cwd, backend } = app
  // `vercel deploy --prebuilt` uploads `.vercel/output` from the project root, so that is where a
  // Vercel build goes unless `--out` says otherwise.
  const outDir =
    target === "vercel" && flags.out === undefined ? resolve(cwd, ".vercel/output") : app.outDir
  // The server entry must import the adapter from `backend/framework.ts` (edge-safe), not the
  // loaded config, so a multi-target app's Vite-plugin config never reaches the edge bundle
  // (load.ts header).
  const frameworkFile = adapterFile(cwd)
  const backendFile = resolve(cwd, BACKEND_APP_FILE)
  await assertUseIsEdgeExported(fw.use, app.configPath, frameworkFile)
  await assertFrameworkOptionsEdgeExported(fw, app.configPath, frameworkFile)
  assertNoShadowedPages(app)
  // Plugin FORMAT differs by pipeline: the Bun build takes Bun plugins (clientPlugins/serverPlugins); the
  // Vite build takes the app's Vite plugins (fw.vitePlugins) for BOTH halves. buildTargetWith forwards
  // whatever it's given straight to the chosen bundler, which casts to its own plugin type.
  const plugins = useVite
    ? {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: plugin object conforms to Bun's BunPlugin interface at runtime
        clientPlugins: app.resolvedPlugins.vitePlugins as BunPlugin[],
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: plugin object conforms to Bun's BunPlugin interface at runtime
        serverPlugins: app.resolvedPlugins.vitePlugins as BunPlugin[],
      }
    : {
        clientPlugins: asBunPlugins(app.resolvedPlugins.clientPlugins),
        serverPlugins: asBunPlugins(app.resolvedPlugins.serverPlugins),
      }
  const workDir = resolve(cwd, ".nifra-build")
  const buildOptions: {
    prerenderApp?: (client: BuiltClient) => { fetch(req: Request): Response | Promise<Response> }
    prerenderPaths: string[] | undefined
    transport?: string
    reportRouteAssets: boolean
    live: import("@nifrajs/web").LiveClientEntry | undefined
    selfHost?: import("@nifrajs/web/build").ServerEntrySelfHost
    vercelRuntime?: "edge" | "node"
    clientIp?: "platform"
    cssLoading?: import("@nifrajs/web").CssLoadingMode
    cssCodeSplit?: boolean
    secretExemptions?: readonly import("@nifrajs/web/zones").SecretExemption[]
    publicEnvPrefix?: string
    publicDir?: string | false
    define?: Readonly<Record<string, string>>
    conditions?: readonly string[]
    clientPlugins: BunPlugin[]
    serverPlugins: BunPlugin[]
    backendImport?: string
    optionImports?: Partial<
      Record<
        | "apiPrefix"
        | "apiStrip"
        | "mounts"
        | "csp"
        | "nonce"
        | "serverComponents"
        | "i18n"
        | "hostPolicy"
        | "live"
        | "keepAlive",
        string
      >
    >
    useImport?: string
    routesDir: string
    workDir: string
    clientModule: string
    adapterImport: string
  } = {
    routesDir,
    workDir,
    clientModule: fw.clientModule,
    adapterImport: frameworkFile,
    ...frameworkOptionImports(fw, frameworkFile),
    ...plugins,
    reportRouteAssets: flags.report,
    live: fw.live?.clientEntry,
    ...transportOption(flags, fw, cwd),
    prerenderPaths: prerenderPaths(flags, target),
  }
  if (fw.use) buildOptions.useImport = frameworkFile
  if (backend !== undefined && existsSync(backendFile)) buildOptions.backendImport = backendFile
  if (fw.conditions) buildOptions.conditions = fw.conditions
  if (fw.define) buildOptions.define = fw.define
  if (fw.publicDir !== undefined) buildOptions.publicDir = fw.publicDir
  if (fw.publicEnvPrefix !== undefined) buildOptions.publicEnvPrefix = fw.publicEnvPrefix
  if (fw.secretExemptions !== undefined) buildOptions.secretExemptions = fw.secretExemptions
  if (fw.cssCodeSplit !== undefined) buildOptions.cssCodeSplit = fw.cssCodeSplit
  if (fw.cssLoading !== undefined) buildOptions.cssLoading = fw.cssLoading
  if (fw.clientIp !== undefined) buildOptions.clientIp = fw.clientIp
  if (fw.vercelRuntime !== undefined) buildOptions.vercelRuntime = fw.vercelRuntime
  if (fw.selfHost !== undefined) buildOptions.selfHost = fw.selfHost
  if (target === "static" || (!useVite && (target === "bun" || target === "node")))
    buildOptions.prerenderApp = await buildPrerenderApp(app)
  let result: Awaited<ReturnType<typeof buildTarget>>
  let adapterRun: string | undefined
  if (adapterSelected && adapter !== undefined) {
    const packaged = await buildWithDeploymentAdapter({
      adapter,
      appRoot: cwd,
      outDir,
      options: configuredAdapter?.options,
      secretExemptions: fw.secretExemptions,
      protectedPaths: [
        routesDir,
        workDir,
        frameworkFile,
        backendFile,
        ...(fw.publicDir === false ? [] : [resolve(fw.publicDir ?? resolve(cwd, "public"))]),
      ],
      build: async (stagingOutDir) => {
        const built = await buildTarget(target, { ...buildOptions, outDir: stagingOutDir })
        await assertFreshWorkspaceDists(cwd)
        return built
      },
    })
    result = packaged.result
    adapterRun = packaged.run
  } else {
    result = await buildTarget(target, { ...buildOptions, outDir })
    await assertFreshWorkspaceDists(cwd)
  }
  // A production build must not certify itself green while a workspace-linked dependency ships a dist
  // artifact older than (or absent next to) its source: the `bun`->src condition let this compile read
  // live source, but the deployed app and every node consumer read `dist/`. Gate here, after the compile
  // proved the source is buildable, so the failure names the package to rebuild rather than a bundle error.
  console.log(
    adapterRun === undefined
      ? `nifra build (${target}, ${decision.pipeline}) → ${result.run}`
      : `nifra build (${adapter!.id}, base ${target}, ${decision.pipeline}) → ${outDir}\n  from output directory: ${adapterRun}`,
  )
  // The pipeline is stated on every build, not only the surprising ones - an auto-selected Vite build
  // must never look like the default, and a default Bun build must not leave the question open either.
  console.log(`  ${describePipeline(decision)}`)
  if (flags.report) console.log(`\n${renderSizeReport(result.size)}`)
  return outDir
}

/** Build the app FACTORY for the prerender pass of the `static`, `bun` and `node` targets. Registers the
 * framework's SSR Bun plugins (so `.vue`/`.svelte`/Solid routes import) once, then return a factory that
 * `createWebApp`s the app for the client build's manifest. The client entry MUST be the real content-hashed
 * bundle (`client.entry`) - it's the hydration `<script src>` the prerendered HTML emits, so a placeholder
 * would 404 and the pages would render but never hydrate (inert controls). Styles/route-preload are wired
 * from the same manifest so the static HTML matches the deployed app. */
async function buildPrerenderApp(
  app: LoadedApp,
): Promise<(client: BuiltClient) => { fetch(req: Request): Response | Promise<Response> }> {
  const { plugin } = await import("bun")
  const { createWebApp } = await import("@nifrajs/web")
  const { framework: fw, routesDir, backend } = app
  for (const p of asBunPlugins(app.resolvedPlugins.serverPlugins)) plugin(p)
  return (client) =>
    createWebApp({
      adapter: asAdapter(fw.adapter),
      manifest: discoverRoutes(routesDir),
      ...frameworkWebAppOptions(fw, backend),
      ...builtClientOptions(client),
    })
}

async function start(app: LoadedApp, flags: Flags): Promise<void> {
  const serverFile = resolve(app.outDir, "server.js")
  if (!existsSync(serverFile)) {
    // A Cloudflare Pages build emits `_worker.js` (a Workers bundle), not a self-hosting `server.js` - so
    // `nifra start` on a dir built for cloudflare would otherwise fail with a bare "no server.js". Name the
    // actual mismatch and the fix.
    if (existsSync(resolve(app.outDir, "_worker.js"))) {
      throw new Error(
        `[nifra] ${app.outDir} holds a Cloudflare Pages worker bundle (_worker.js), not a self-hosting ` +
          "server. Run `nifra build --target bun` then `nifra start`, or serve this dir with `wrangler pages`.",
      )
    }
    throw new Error(
      `[nifra] no ${serverFile} - run \`nifra build\` or \`nifra build --target bun\` first.`,
    )
  }
  Bun.env.PORT = String(flags.port)
  await import(serverFile)
}

const VALUE_FLAGS: Readonly<Record<string, "port" | "out" | "target" | "transport" | "prerender">> =
  {
    "--port": "port",
    "-p": "port",
    "--out": "out",
    "--target": "target",
    "--transport": "transport",
    "--prerender": "prerender",
  }

type SwitchField = "poll" | "report" | "vite" | "bun" | "allowDuplicateIdentity" | "noIndicator"

const SWITCH_FLAGS: Readonly<Record<string, SwitchField>> = {
  "--poll": "poll",
  "--report": "report",
  "--vite": "vite",
  "--bun": "bun",
  "--allow-duplicate-identity": "allowDuplicateIdentity",
  "--no-indicator": "noIndicator",
}

/** The `transport` build option: `--transport` for this run, else the framework config's. */
function transportOption(
  flags: Pick<Flags, "transport">,
  fw: { readonly transport?: string },
  cwd: string,
): { transport?: string } {
  const module = flags.transport ?? fw.transport
  return module === undefined ? {} : { transport: resolve(cwd, module) }
}

/** `--prerender /,/about` as page paths, which only a static build can honour. */
function prerenderPaths(flags: Pick<Flags, "prerender">, target: string): string[] | undefined {
  if (flags.prerender === undefined) return undefined
  if (target !== "static") {
    throw new Error(
      `[nifra] --prerender applies to \`--target static\` (this build is ${target}): other targets prerender the routes that export \`prerender\``,
    )
  }
  return flags.prerender
    .split(",")
    .map((path) => path.trim())
    .filter((path) => path !== "")
}

/** The flags of `nifra dev`, `build` and `start`, as `--flag value` or `--flag=value`. Anything else is
 * refused: an ignored `--target=vercel` would build the default target and exit 0. */
export function parseFlags(args: readonly string[]): Flags {
  // Port precedence: `--port`/`-p` (most specific) > `PORT` env > the framework default. The default is
  // the SAME uncommon port for `nifra dev` and `nifra start` (DEFAULT_DEV_PORT) so a project's URL is
  // stable across commands and doesn't collide with the usual 3000/5173/8080 crowd.
  let port = Number(Bun.env.PORT ?? DEFAULT_DEV_PORT)
  let out: string | undefined
  let target: string | undefined
  let transport: string | undefined
  let prerender: string | undefined
  const switches: Record<SwitchField, boolean> = {
    poll: Bun.env.CHOKIDAR_USEPOLLING === "1",
    report: false,
    vite: false,
    bun: false,
    allowDuplicateIdentity: false,
    noIndicator: false,
  }
  for (let i = 0; i < args.length; i++) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
    const arg = args[i] as string
    const equals = arg.startsWith("--") ? arg.indexOf("=") : -1
    const name = equals === -1 ? arg : arg.slice(0, equals)
    const valueField = Object.hasOwn(VALUE_FLAGS, name) ? VALUE_FLAGS[name] : undefined
    if (valueField !== undefined) {
      const value = equals === -1 ? args[++i] : arg.slice(equals + 1)
      if (value === undefined || value === "" || (equals === -1 && value.startsWith("-")))
        throw new Error(`[nifra] ${name} needs a value`)
      if (valueField === "port") port = Number(value)
      else if (valueField === "out") out = value
      else if (valueField === "transport") transport = value
      else if (valueField === "prerender") prerender = value
      else target = value
      continue
    }
    const switchField = Object.hasOwn(SWITCH_FLAGS, name) ? SWITCH_FLAGS[name] : undefined
    if (switchField !== undefined) {
      const value = equals === -1 ? "true" : arg.slice(equals + 1)
      if (value !== "true" && value !== "false")
        throw new Error(`[nifra] ${name} takes no value (or =true / =false)`)
      switches[switchField] = value === "true"
      continue
    }
    throw new Error(
      arg.startsWith("-")
        ? `[nifra] unknown option: ${arg} - see \`nifra help\``
        : `[nifra] unexpected argument: ${arg} - see \`nifra help\``,
    )
  }
  if (!Number.isFinite(port) || port < 0 || port > 65535) {
    throw new Error(`[nifra] invalid --port: ${port}`)
  }
  return { port, out, target, transport, prerender, ...switches }
}

/**
 * `assure` uses the structured-bundle lane only when explicitly asked. A bare `--json` is NOT a
 * request for the bundle - it keeps the legacy `{ ok, routes, findings }` report machine-readable, so a
 * pre-bundle consumer is never silently handed the `{ gates, verdict }` shape. `--bundle` (or a
 * bundle-only flag) opts in; `--bundle --json` still yields the bundle, which is always JSON.
 */
export function assureBundleRequested(argv: readonly string[]): boolean {
  return (
    argv.includes("--bundle") ||
    argv.includes("--strict") ||
    argv.includes("--hydration") ||
    argv.includes("--interact") ||
    argv.includes("--out")
  )
}

/**
 * A command that reflects the project imports it, and an app that validates its environment at module
 * scope calls `process.exit` from inside that import. Nothing is throwable at that point, so the whole
 * output is the app's own abort message with no hint that a nifra command triggered it. Name the cause
 * on the way out and point at the flag that supplies the environment.
 */
function installReflectionExitHint(): (command: string | undefined) => void {
  let inFlight: string | undefined
  process.on("exit", (code) => {
    if (inFlight === undefined || code === 0) return
    process.stderr.write(
      `\n[nifra] \`nifra ${inFlight}\` reflects this project by importing it, and the import exited ` +
        `with code ${code} before the command produced a result - the message above came from your app, not nifra.\n` +
        `        If it is the app's environment validation, supply the environment and re-run:\n` +
        `        nifra ${inFlight} --env-file .env.local\n`,
    )
  })
  return (command) => {
    inFlight = command
  }
}

/** Commands that import the app only to read what it declares, never sending it a request, so the
 * app may skip connecting to its services. `assure` qualifies without its bundle lane, which renders. */
const READ_ONLY_COMMANDS: ReadonlySet<string> = new Set([
  "capabilities",
  "check",
  "context",
  "contracts",
  "diff",
  "doctor",
  "manifest",
  "openapi",
  "routes",
  "sync-manifest",
])

const HELD_OPEN_GRACE_MS = 2_000

/**
 * A command that imports the app for its answer has already answered when the app's own work - a
 * database or Redis client reconnecting, an interval - would keep the process alive indefinitely.
 * A process that exits on its own never reaches this unref'd timer; a held one is ended with a note.
 */
function exitIfHeldOpen(command: string): void {
  setTimeout(() => {
    process.stderr.write(
      `[nifra] \`nifra ${command}\` has finished, but something the app started when it was imported ` +
        `(an open connection or a timer) is keeping the process alive, so nifra is exiting.` +
        (process.env[REFLECT_ENV] === command
          ? ` To skip that work while nifra only reads the app, check process.env.${REFLECT_ENV}, which is set to "${command}".\n`
          : "\n"),
    )
    process.exit(typeof process.exitCode === "number" ? process.exitCode : 0)
  }, HELD_OPEN_GRACE_MS).unref()
}

/** Set on the copy of `nifra mcp` that serves without `.env` files, so it does not restart again. */
const MCP_WITHOUT_ENV_FILES = "NIFRA_MCP_WITHOUT_ENV_FILES"

/** Parsed arguments for the project-independent `nifra frontend` command. */
export interface FrontendCommandInput {
  readonly adapter?: string | undefined
  readonly symptom?: string | undefined
  readonly json: boolean
}

/** Parse frontend positionals separately from flags so `--json` never becomes a symptom. */
export function frontendCommandInput(
  argv: readonly string[],
  parseAdapter: (value: string | undefined) => string | undefined,
): FrontendCommandInput {
  const unknown = argv.find(
    (arg) => arg.startsWith("-") && arg !== "--json" && arg !== "--help" && arg !== "-h",
  )
  if (unknown !== undefined)
    throw new Error(`[nifra] unknown option: ${unknown} - see \`nifra help\``)
  const positional = argv.filter((arg) => !arg.startsWith("-"))
  const first = positional[0]
  const maybeAdapter = parseAdapter(first)
  const adapter = maybeAdapter === undefined ? undefined : first
  const symptom = (maybeAdapter === undefined ? positional : positional.slice(1)).join(" ")
  return {
    adapter,
    symptom: symptom.length > 0 ? symptom : undefined,
    json: argv.includes("--json"),
  }
}

/** Dispatch a CLI invocation, including project-independent agent and documentation commands. */
const MANUAL_HELP_COMMANDS = new Set([
  "mcp",
  "docs-mcp",
  "learn",
  "frontend",
  "runtime",
  "verify",
  "init-agents",
  "sdk",
])

function manualHelp(command: string): string {
  return HELP.split(/\n(?= {2}nifra )/)
    .filter((section) => section.startsWith(`  nifra ${command} `))
    .map((section) => section.trimEnd())
    .join("\n")
}

function manualFlagValue(argv: readonly string[], name: string): string | undefined {
  for (const [index, arg] of argv.entries()) {
    if (arg.startsWith(`${name}=`)) return arg.slice(name.length + 1)
    if (arg === name) {
      const value = argv[index + 1]
      return value === undefined || value.startsWith("-") ? "" : value
    }
  }
  return undefined
}

function rejectUnknownManualFlags(
  args: readonly string[],
  valueFlags: readonly string[],
  booleanFlags: readonly string[],
): void {
  const valueSet = new Set(valueFlags)
  const boolSet = new Set(booleanFlags)
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]
    if (arg === undefined || arg === "--") break
    if (!arg.startsWith("-")) continue
    const eq = arg.indexOf("=")
    const name = eq === -1 ? arg : arg.slice(0, eq)
    if (name === "--help" || name === "-h") continue
    if (boolSet.has(name)) {
      if (eq !== -1 && arg.slice(eq + 1) !== "true" && arg.slice(eq + 1) !== "false") {
        throw new Error(`[nifra] ${name} takes no value`)
      }
      continue
    }
    if (valueSet.has(name)) {
      if (eq !== -1) {
        if (arg.slice(eq + 1) === "") throw new Error(`[nifra] ${name} needs a value`)
        continue
      }
      const next = args[index + 1]
      if (next === undefined || next.startsWith("-")) {
        throw new Error(`[nifra] ${name} needs a value`)
      }
      index++
      continue
    }
    throw new Error(`[nifra] unknown option: ${arg} - see \`nifra help\``)
  }
}

async function main(): Promise<void> {
  const { argv: rawArgv, files: envFiles } = takeEnvFileFlags(await cliArgv())
  const helpCommand = rawArgv[0]
  if (
    helpCommand !== undefined &&
    ((MANUAL_HELP_COMMANDS.has(helpCommand) &&
      (rawArgv.includes("--help") || rawArgv.includes("-h"))) ||
      (helpCommand === "db" && (rawArgv[1] === "--help" || rawArgv[1] === "-h")))
  ) {
    console.log(manualHelp(helpCommand))
    return
  }
  // `nifra mcp` keeps none of the `.env` values Bun loaded at startup. Decided before the
  // `--env-file`s below, which the caller names explicitly and which stay.
  const forgotten =
    rawArgv[0] === "mcp" && process.env[MCP_WITHOUT_ENV_FILES] !== "1"
      ? await forgetAutoLoadedEnv()
      : []
  // Applied before any command runs: a reflecting command imports the app on its first await, and the
  // app reads its environment at module scope, so the variables must already be in place by then.
  if (envFiles.length > 0) await applyEnvFiles(process.cwd(), envFiles)
  const argv = rawArgv
  const command = argv[0]
  if (command === undefined || command === "--help" || command === "-h" || command === "help") {
    if (command === undefined && isBunDevReexecChild()) {
      throw new Error(
        "[nifra] the configured Bun dev child lost its command arguments; refusing to serve without " +
          "the verified dev configuration. Re-run `nifra dev`.",
      )
    }
    console.log(argv.includes("--all") ? await fullHelp() : SHORT_HELP)
    return
  }
  if (command === "--version" || command === "-v") {
    console.log(`nifra (@nifrajs/cli) ${CLI_VERSION}`)
    return
  }
  if (
    PROJECT_COMMANDS.has(command) &&
    !argv.includes("--help") &&
    !argv.includes("-h") &&
    !isBunDevReexecChild()
  ) {
    const exitCode = await runThroughLocalCli({
      cwd: process.cwd(),
      version: CLI_VERSION,
      args: await cliArgv(),
    })
    if (exitCode !== undefined) {
      process.exitCode = exitCode
      return
    }
  }
  // `mcp` runs a long-lived stdio server and loads the project lazily per-tool - it must not go through
  // the eager `loadApp` below (which would fail fast on a project that's API-only / not yet built).
  if (command === "mcp") {
    try {
      rejectUnknownManualFlags(argv.slice(1), [], [])
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
      return
    }
    // Bun passes what it loaded to every subprocess whatever `process.env` says now, so the session
    // moves to a copy of this process that never loads `.env` files.
    if (forgotten.length > 0) {
      const { handOffSession } = await import("./mcp-delegate.ts")
      const exitCode = await handOffSession(
        [process.execPath, "--no-env-file", ...process.argv.slice(1)],
        { cwd: process.cwd(), env: { ...process.env, [MCP_WITHOUT_ENV_FILES]: "1" } },
      )
      if (exitCode !== undefined) {
        process.exitCode = exitCode
        return
      }
    }
    const { runMcpServer } = await import("./mcp.ts")
    // `nifra mcp [dir]` - an explicit project directory pins the root (for clients configured outside
    // the project); otherwise the server resolves it from cwd + the client's MCP roots.
    const dirArg = argv[1] !== undefined && !argv[1].startsWith("-") ? argv[1] : undefined
    await runMcpServer(process.cwd(), CLI_VERSION, dirArg)
    return
  }
  // `docs-mcp` runs the PUBLIC docs MCP over HTTP - project-independent (serves the bundled corpus), so
  // it self-hosts anywhere Bun runs (a VPS behind a reverse proxy, a container). Long-lived; no loadApp.
  if (command === "docs-mcp") {
    try {
      rejectUnknownManualFlags(argv.slice(1), ["--port", "-p"], [])
      const { handleMcpHttp } = await import("./mcp-http.ts")
      const portArg =
        manualFlagValue(argv, "--port") ?? manualFlagValue(argv, "-p") ?? Bun.env.PORT ?? "8787"
      const port = /^\d+$/.test(portArg) ? Number(portArg) : Number.NaN
      if (!Number.isInteger(port) || port < 0 || port > 65535) {
        throw new Error(`[nifra] invalid --port: ${portArg}`)
      }
      const server = Bun.serve({ port, fetch: handleMcpHttp })
      console.log(`nifra docs MCP (HTTP) → ${server.url}`)
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    return
  }
  // `learn` prints the guided build-an-app path (the human head of `nifra_learn`). Project-independent:
  // the path is static, so no project needs to load. `nifra learn` for the index, `nifra learn 3` for a step.
  if (command === "learn") {
    try {
      rejectUnknownManualFlags(argv.slice(1), [], [])
      const { renderLearnResult } = await import("./learn.ts")
      const stepArg = argv[1]
      console.log(
        renderLearnResult(
          stepArg !== undefined && /^\d+$/.test(stepArg) ? Number(stepArg) : undefined,
        ),
      )
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    return
  }
  // `frontend` prints the client-side footgun catalog (the human head of `nifra_frontend`).
  // Project-independent and static. `nifra frontend` for the index, `nifra frontend vue "lost reactivity"`
  // to filter by adapter and/or symptom (either arg may be omitted; an adapter is recognized by name).
  if (command === "frontend") {
    const { selectFrontendGuidance, renderFrontendResult, parseAdapter } = await import(
      "./frontend-guidance.ts"
    )
    const input = frontendCommandInput(argv.slice(1), parseAdapter)
    console.log(
      input.json
        ? JSON.stringify(selectFrontendGuidance(input), null, 2)
        : renderFrontendResult(input),
    )
    return
  }
  // `runtime` prints the Bun/Node/Deno/Workers differences catalog (the human head of `nifra_runtime`).
  // Project-independent and static. `nifra runtime` for the index, `nifra runtime deno "path guard"` to
  // filter by runtime and/or symptom (either arg may be omitted; a runtime is recognized by name).
  if (command === "runtime") {
    const { selectRuntimeDifferences, renderRuntimeResult, parseRuntime } = await import(
      "./runtime-differences.ts"
    )
    const input = frontendCommandInput(argv.slice(1), parseRuntime)
    const query = { runtime: input.adapter, symptom: input.symptom }
    console.log(
      input.json
        ? JSON.stringify(selectRuntimeDifferences(query), null, 2)
        : renderRuntimeResult(query),
    )
    return
  }
  // `nifra db <sub>` is the catalog's `db-<sub>` command, projected to MCP as `nifra_db_<sub>`.
  const dbSub =
    command === "db" && argv[1] !== undefined && !argv[1].startsWith("-") ? argv[1] : undefined
  const { findCommandSpec, commandUsage, bindCommandArgv } = await import("./command-catalog.ts")
  if (command === "db" && (dbSub === undefined || findCommandSpec(`db-${dbSub}`) === undefined)) {
    throw new Error("[nifra] usage: nifra db schema|query|role|audit - see `nifra help`")
  }
  const catalogSpec = findCommandSpec(dbSub === undefined ? command : `db-${dbSub}`)
  if (catalogSpec?.transports.includes("cli")) {
    const commandArgs = argv.slice(dbSub === undefined ? 1 : 2)
    if (commandArgs.includes("--help") || commandArgs.includes("-h")) {
      console.log(commandHelp(catalogSpec, commandUsage(catalogSpec)))
      return
    }
    const markReflecting = installReflectionExitHint()
    if (READ_ONLY_COMMANDS.has(command) || (command === "assure" && !assureBundleRequested(argv))) {
      process.env[REFLECT_ENV] = command
    }
    try {
      let input: unknown
      try {
        input = bindCommandArgv(catalogSpec, commandArgs)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        throw new Error(
          `[nifra] ${message}\n\n${commandHelp(catalogSpec, commandUsage(catalogSpec))}`,
        )
      }
      markReflecting(command)
      const output = await catalogSpec.run(input, { cwd: process.cwd(), cliVersion: CLI_VERSION })
      markReflecting(undefined)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows validated object value to a string-keyed record for property inspection
      const asRecord = output as Record<string, unknown>
      const jsonFlag =
        typeof input === "object" && input !== null ? Reflect.get(input, "json") : undefined
      const wantsJson =
        asRecord.json === true ||
        (typeof jsonFlag === "boolean" ? jsonFlag : argv.includes("--json"))
      if (wantsJson) {
        const value = catalogSpec.json?.(output, input) ?? output
        console.log(typeof value === "string" ? value : JSON.stringify(value, null, 2))
      } else {
        console.log(catalogSpec.render(output, input).join("\n"))
      }
      if (catalogSpec.exitCode !== undefined) {
        process.exitCode = catalogSpec.exitCode(output, input)
      } else if (catalogSpec.success !== undefined && !catalogSpec.success(output, input)) {
        process.exitCode = 1
      }
    } catch (err) {
      // A thrown error is nifra's own reporting path, not a silent abort: clear the sentinel so the
      // hint stays reserved for the case where the process died inside the app import.
      markReflecting(undefined)
      reportFailure(err, argv)
      const candidate =
        typeof err === "object" && err !== null && "exitCode" in err
          ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
            (err as { readonly exitCode?: unknown }).exitCode
          : undefined
      process.exitCode =
        typeof candidate === "number" &&
        Number.isInteger(candidate) &&
        candidate >= 0 &&
        candidate <= 255
          ? candidate
          : 1
    }
    exitIfHeldOpen(command)
    return
  }
  if (command === "verify") {
    try {
      const commandArgs = argv.slice(1)
      rejectUnknownManualFlags(commandArgs, [], ["--release", "--json"])
      const { runReleaseVerification } = await import("./release-verification.ts")
      const ok = await runReleaseVerification(process.cwd(), {
        mode: manualBooleanFlag(commandArgs, "--release") ? "release" : "default",
        json: manualBooleanFlag(commandArgs, "--json"),
      })
      if (!ok) process.exitCode = 1
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    return
  }
  // `init-agents` retrofits the agent files (.mcp.json, CLAUDE.md, AGENTS.md, …) into the cwd. It's a
  // pure file-writing command independent of the app loading, so dispatch it before the eager `loadApp`
  // (an existing app might be API-only or not yet built). It always succeeds unless a write throws.
  if (command === "init-agents") {
    try {
      const commandArgs = argv.slice(1)
      rejectUnknownManualFlags(commandArgs, [], ["--force", "--sync-mcp", "--json"])
      const { runInitAgents } = await import("./init-agents.ts")
      await runInitAgents(process.cwd(), {
        json: manualBooleanFlag(commandArgs, "--json"),
        force: manualBooleanFlag(commandArgs, "--force"),
        syncMcp: manualBooleanFlag(commandArgs, "--sync-mcp"),
      })
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    return
  }
  if (command === "sdk") {
    try {
      const commandArgs = argv.slice(1)
      rejectUnknownManualFlags(commandArgs, ["--lang", "--out"], ["--strict", "--json"])
      const language = manualFlagValue(argv, "--lang")
      const out = manualFlagValue(argv, "--out")
      if (language !== "python" && language !== "go") {
        throw new Error("[nifra] sdk needs --lang python or --lang go")
      }
      if (out === "") {
        throw new Error("[nifra] --out needs a file path")
      }
      const { runSdk } = await import("./sdk.ts")
      await runSdk(
        process.cwd(),
        (() => {
          const obj: { strict?: true; out?: string; language: "python" | "go" } = {
            language,
          }
          if (out !== undefined) obj.out = out
          if (manualBooleanFlag(commandArgs, "--strict")) obj.strict = true
          return obj
        })(),
      )
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    exitIfHeldOpen(command)
    return
  }
  // `upgrade` is a pure cwd file-transformer (package.json pins + import moves) driven by a per-release
  // recipe, then verified with `nifra check`. Dispatch before the eager `loadApp` - it must run on any
  // repo (API-only, not built, or mid-upgrade with edits that don't yet typecheck under dry-run).
  if (command === "upgrade") {
    if (argv.includes("--help") || argv.includes("-h")) {
      console.log(manualHelp(command))
      return
    }
    const { parseUpgradeArgs, runUpgrade } = await import("./upgrade.ts")
    try {
      const ok = await runUpgrade(process.cwd(), {
        ...parseUpgradeArgs(argv.slice(1)),
        cliVersion: CLI_VERSION,
      })
      if (!ok) process.exitCode = 1
    } catch (err) {
      reportFailure(err, argv)
      process.exitCode = 1
    }
    exitIfHeldOpen(command)
    return
  }
  // `port` is a pure cwd-based portability linter (scans source, doesn't run the app) - like `check`/
  // `doctor`, dispatch before the eager `loadApp` so it runs on an API-only / not-yet-built project.
  if (command !== "dev" && command !== "build" && command !== "start") {
    console.error(`[nifra] unknown command: ${command}\n`)
    console.error(SHORT_HELP)
    process.exitCode = 1
    return
  }
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(manualHelp(command))
    return
  }
  const flags = parseFlags(argv.slice(1))
  try {
    const cwd = process.cwd()
    const provenance =
      command === "build" && existsSync(resolve(cwd, BACKEND_APP_FILE))
        ? await import("./build-provenance.ts")
        : undefined
    const buildInputs = await provenance?.fingerprintBuildInputs(
      cwd,
      resolve(cwd, flags.out ?? "dist"),
    )
    const app = await loadApp(cwd, flags.out)
    if (command !== "start" && process.env.NIFRA_BUN_DEV_TOKEN === undefined) {
      const { unservedRoutesWarning } = await import("./introspect.ts")
      const unserved = unservedRoutesWarning(app)
      if (unserved !== undefined) console.warn(unserved)
    }
    if (command !== "start") {
      const { refreshRouteTypes, watchRouteTypes } = await import("./route-types.ts")
      refreshRouteTypes(app.cwd)
      // A relaunched `nifra dev --bun` child runs beside its parent, which already watches.
      if (command === "dev" && process.env.NIFRA_BUN_DEV_TOKEN === undefined)
        watchRouteTypes(app.cwd)
    }
    if (command === "dev") await dev(app, flags)
    else if (command === "build") {
      const outDir = await buildForTarget(app, flags.target, flags)
      if (
        provenance !== undefined &&
        buildInputs !== undefined &&
        !(await provenance.recordBuildProvenance(cwd, outDir, buildInputs))
      ) {
        console.warn("[nifra] source changed during the build. Rebuild before running nifra prove.")
      }
    } else await start(app, flags)
  } finally {
    // `dev` and `start` keep serving after they return; a build is over.
    if (command === "build") exitIfHeldOpen(command)
  }
}

/**
 * Bun 1.4 on Windows can report `import.meta.main === false` for a module launched after a `--config`
 * re-exec, even though that module is the process entry. Treat the runtime flag as authoritative when
 * it is true, but recover from that false negative by comparing the runtime's entry path with this file.
 * The comparison is deliberately realpath-based so a package-bin symlink is accepted while an imported
 * copy of the CLI remains inert (tests import `parseFlags` from this module).
 */
function isMainModule(): boolean {
  if (import.meta.main) return true
  const target = fileURLToPath(import.meta.url)
  /**
   * Bun's `--config`/`--conditions` flags can sit before the script in the child argv. `argv[1]` is
   * therefore a runtime flag on Bun 1.4/Windows, not the entry module. `Bun.main` is the authoritative
   * runtime answer when available; the bounded argv fallback covers Bun releases that do not expose it.
   * Only non-flag entries are considered and every match must resolve to this exact file, so an
   * unresolved or arbitrary flag can never turn an imported CLI module into a running CLI.
   */
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  const bunMain = (Bun as { main?: unknown }).main
  const argvEntries = (argv: readonly string[]): string[] => {
    const entries: string[] = []
    for (const value of argv.slice(1)) {
      if (value === "--") break
      if (value.startsWith("-")) continue
      entries.push(value)
      // The script is before the user's command/flags. A small bound keeps a caller's arbitrary
      // arguments from becoming an entry-point probe while covering a config plus a few conditions.
      if (entries.length === 4) break
    }
    return entries
  }
  const entries = [
    ...(typeof bunMain === "string" ? [bunMain] : []),
    ...argvEntries(Bun.argv),
    ...argvEntries(process.argv),
  ]
  const canonical = (value: string): Set<string> => {
    const paths = new Set<string>()
    const add = (path: string): void => {
      const slashed = path
        .replaceAll("\\", "/")
        .replace(/^\/\/\?\/UNC\//i, "//")
        .replace(/^\/\/\?\//, "")
      paths.add(process.platform === "win32" ? slashed.toLowerCase() : slashed)
    }
    try {
      add(resolve(value))
    } catch {
      return paths
    }
    for (const resolver of [realpathSync.native, realpathSync]) {
      try {
        add(resolver(value))
      } catch {
        // A virtual/synthetic argv entry has no realpath; it is not safe evidence of main-ness.
      }
    }
    return paths
  }
  const targetPaths = canonical(target)
  for (const entry of entries) {
    if (entry !== "" && [...canonical(entry)].some((path) => targetPaths.has(path))) return true
  }
  return false
}

/**
 * Bun 1.4 on Windows can omit the script path from both argv vectors when a TS file is launched by
 * `Bun.spawn`. The command token is a safe last-resort discriminator: a test importing this module
 * sees test-file paths and runner flags, not an exact Nifra command, while a direct CLI invocation
 * has one of the manual or catalogued command names below.
 */
async function isCliCommandToken(value: string): Promise<boolean> {
  if (
    value === "dev" ||
    value === "build" ||
    value === "start" ||
    MANUAL_HELP_COMMANDS.has(value) ||
    value === "upgrade" ||
    value === "db" ||
    value === "help" ||
    value === "--help" ||
    value === "-h" ||
    value === "--version" ||
    value === "-v"
  )
    return true
  if (!/^[a-z][a-z0-9-]*$/.test(value)) return false
  const { findCommandSpec } = await import("./command-catalog.ts")
  return findCommandSpec(value) !== undefined
}

async function findCliCommand(values: readonly string[]): Promise<number> {
  // Most Bun/Node argv vectors reserve index 0 for the runtime and index 1 for the script. Bun 1.4
  // on Windows can omit the script for a directly spawned TS entry, leaving the command at index 0.
  // Accept that one exact-token shape while keeping arbitrary imported-module argv inert.
  for (const [index, value] of values.entries()) {
    if (values[index - 1] === "--env-file" && !value.startsWith("-")) continue
    if (await isCliCommandToken(value)) return index
  }
  return -1
}

/**
 * The command vector from one runtime argv: the command, then its arguments. Arguments typed before
 * the command (`nifra --json check`) follow the command's own, ahead of any `--`, rather than being
 * dropped. Env-file flags go first instead, so they keep command-line order and a later file still
 * wins. A leading one also belongs to the CLI when Bun omits the script path.
 */
export function commandArgv(values: readonly string[], commandIndex: number): readonly string[] {
  const command = values.slice(commandIndex)
  const runtimeEnvFile = values
    .slice(0, 2)
    .findIndex((value) => value === "--env-file" || value.startsWith("--env-file="))
  // With no env-file flag ahead of it, index 1 is the script, or a runtime flag whose neighbours
  // are the runtime's own.
  if (runtimeEnvFile === -1 && (values[1] === undefined || values[1].startsWith("-")))
    return command

  const envFiles: string[] = []
  let others: string[] = []
  let scriptAhead = runtimeEnvFile !== -1
  for (let index = scriptAhead ? runtimeEnvFile : 2; index < commandIndex; index++) {
    const value = values[index] ?? ""
    if (value === "--env-file") envFiles.push(...values.slice(index, ++index + 1))
    else if (value.startsWith("--env-file=")) envFiles.push(value)
    else if (scriptAhead && !value.startsWith("-")) {
      // The script path: it and the runtime flags before it are not the caller's.
      scriptAhead = false
      others = []
    } else others.push(value)
  }
  const separator = command.indexOf("--")
  const end = separator === -1 ? command.length : separator
  return [...envFiles, ...command.slice(0, end), ...others, ...command.slice(end)]
}

async function cliArgv(): Promise<readonly string[]> {
  const reexec = await reexecCliArgv()
  if (reexec !== undefined) return reexec
  for (const values of [Bun.argv, process.argv]) {
    const commandIndex = await findCliCommand(values)
    if (commandIndex >= 0) return commandArgv(values, commandIndex)
  }
  return Bun.argv.slice(2)
}

/**
 * Recover the original command vector when Bun's Windows `--config` launch drops it from both public
 * argv arrays. This is deliberately narrow: only a positive re-exec marker can enable the channel, the
 * first item must be a real Nifra command, and malformed/oversized data is ignored so an inherited
 * environment can never turn an imported CLI module into an arbitrary command runner.
 */
async function reexecCliArgv(): Promise<readonly string[] | undefined> {
  if (!isBunDevReexecChild()) return undefined
  const encoded = process.env.NIFRA_BUN_DEV_ARGS
  if (encoded === undefined || encoded.length > 64 * 1024) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(encoded)
  } catch {
    return undefined
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > 128) return undefined
  if (
    !parsed.every(
      (value) => typeof value === "string" && value.length <= 16 * 1024 && !value.includes("\0"),
    )
  ) {
    return undefined
  }
  // commandArgv puts env-file flags ahead of the command.
  let at = 0
  while (at < parsed.length) {
    if (parsed[at] === "--env-file") at += 2
    else if (String(parsed[at]).startsWith("--env-file=")) at++
    else break
  }
  const command = parsed[at]
  if (typeof command !== "string") return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
  return (await isCliCommandToken(command)) ? (parsed as string[]) : undefined
}

async function hasCliCommandToken(): Promise<boolean> {
  return (await findCliCommand(Bun.argv)) >= 0 || (await findCliCommand(process.argv)) >= 0
}

/**
 * Bun 1.4/Windows can load the explicit script after a `--config` re-exec while reporting neither a
 * usable `import.meta.main` nor the script in its public argv vectors. The child still carries the
 * parent-generated launch proof and a positive depth; accepting that narrow marker lets it enter
 * `main()`, where `consumeLaunchToken()` remains the fail-closed gate before the configured server can
 * run. A forged marker only causes the normal token-mismatch relaunch/error path - it cannot bypass the
 * boundary plugin proof.
 */
function isBunDevReexecChild(): boolean {
  const depth = Number(process.env.NIFRA_BUN_DEV_DEPTH)
  return (
    process.env.NIFRA_BUN_DEV_TOKEN !== undefined &&
    process.env.NIFRA_BUN_DEV_TOKEN !== "" &&
    Number.isSafeInteger(depth) &&
    depth > 0
  )
}

// Only run the CLI when invoked as the entry (`bun cli.ts …`), not when a test imports it for the
// exported `parseFlags`.
if (isMainModule() || isBunDevReexecChild() || (await hasCliCommandToken())) {
  // Keep the entry module alive until the async CLI has completed. Bun 1.4 on Windows can otherwise
  // terminate a process created by Bun.spawn while its first dynamic import is pending, leaving an
  // exit-0 child with no output. Imported test modules never enter this branch, so the CLI's top-level
  // await cannot start a server merely because a test imports a helper from this file.
  try {
    await main()
  } catch (err) {
    reportFailure(err, await cliArgv())
    process.exitCode = 1
  }
}
