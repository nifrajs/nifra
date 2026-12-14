/**
 * Shared project-tool execution for stdio, run, and render.
 *
 * This module owns child-process limits, warm-worker lifecycle, source fingerprinting, and cached app
 * loading. It has no JSON-RPC transport or root-trust policy, so those seams remain independently
 * replaceable.
 */

import { type Dirent, realpathSync } from "node:fs"
import { mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { BACKEND_APP_FILE, CONFIG_FILE, FRAMEWORK_FILE } from "./app-files.ts"
import {
  type CommandCatalogEntry,
  type CommandSpec,
  commandCatalog,
  commandMcpInputSchema,
  commandMcpName,
  findCommandSpec,
  toCommandCatalogEntry,
} from "./command-catalog.ts"
import { collectContractProof } from "./contract-proof.ts"
import { loadDocsCorpus } from "./docs-search.ts"
import { loadExamplesCorpus } from "./examples.ts"
import type { AppLoader, IntrospectedApp, LoadAppOptions, LoadedApp } from "./load.ts"
import type { BrowseReport } from "./mcp-browse.ts"
import {
  type CommandMcpToolOptions,
  dirError,
  openApiHandler,
  redactProjectError,
  resolveProjectDir,
} from "./mcp-context.ts"
import { docsTools } from "./mcp-docs-tools.ts"
import {
  CHILD_INPUT_MAX_BYTES,
  CHILD_OUTPUT_MAX_BYTES,
  CHILD_TIMEOUT_MS,
  type EscalatingStop,
  escalatingStop,
  forwardTerminalSignals,
  OWN_PROCESS_GROUP,
  readBoundedStream,
  signalProcessGroup,
  stopGroupAndWait,
  stopGroupOnExit,
  timeoutMessage,
  validateLocalPort,
} from "./mcp-io.ts"
import { mcpProjectPathError, resolveMcpProjectPath } from "./mcp-path.ts"
import type { McpTool, McpToolContext } from "./mcp-protocol.ts"
import { withToolMeta } from "./mcp-tool-meta.ts"
import { loadTypesCorpus } from "./types-search.ts"

const CODEFRAME_SOURCE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro|mdx)$/i

type GatePaths = Pick<typeof import("node:path"), "isAbsolute" | "relative" | "resolve">

/** The files a stack the caller supplies may show a codeframe from: project source, never a dotfile
 * or anything under a dot directory (`.env`, `.git/`, `.nifra/`), and never a file outside the root -
 * which on Windows includes one on another drive, where `relative` answers with an absolute path. */
export function explainSourceGate(
  root: string,
  paths: GatePaths = { isAbsolute, relative, resolve },
): (file: string) => boolean {
  // The codeframe reads a native realpath, which expands a Windows short name (`RUNNER~1`); the root
  // has to be spelled the same way or every file looks like it sits outside it.
  let base = paths.resolve(root)
  try {
    base = realpathSync.native(base)
  } catch {}
  return (file) => {
    const inside = paths.relative(base, file)
    return (
      CODEFRAME_SOURCE.test(file) &&
      !paths.isAbsolute(inside) &&
      !inside.split(/[\\/]/).some((segment) => segment.startsWith("."))
    )
  }
}

/** Path to a sibling child entry (`mcp-run` / `mcp-render` / `mcp-ws`), resolved next to this module (`.ts` in
 * dev, `.js` once built). Each runs in a FRESH subprocess per call so the project's current code loads. */

export function toMcpTool(
  source: CommandSpec<unknown, unknown> | CommandCatalogEntry,
  options: CommandMcpToolOptions,
): McpTool {
  const spec = "run" in source ? source : findCommandSpec(source.name)
  if (spec === undefined) throw new Error(`missing command spec for ${source.name}`)
  const entry = "run" in source ? undefined : source
  const { cwd } = options
  const loadAppCached = options.loadAppCached ?? createCachedAppLoader(cwd)
  const pathFields = [
    "config",
    "out",
    "lockfile",
    "before",
    "after",
    "baseline",
    "file",
    "since",
  ] as const
  const catalogEntry = entry ?? toCommandCatalogEntry(spec)
  return {
    name: commandMcpName(catalogEntry.name),
    description: catalogEntry.summary,
    inputSchema: commandMcpInputSchema(catalogEntry),
    handler: async (args: Record<string, unknown>, context: McpToolContext) => {
      const raw = { ...args }
      for (const field of catalogEntry.cliOnlyFields) {
        if (raw[field] !== undefined)
          return JSON.stringify(
            { ok: false, error: `${field} is available only from the nifra CLI` },
            null,
            2,
          )
      }
      const dir = raw.dir
      if (dir !== undefined && typeof dir !== "string") return dirError(undefined)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
      const target = resolveProjectDir(cwd, dir as string | undefined)
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
      if (target === null) return dirError(dir as string | undefined)
      for (const field of pathFields) {
        const value = raw[field]
        if (typeof value !== "string") continue
        const safe = resolveMcpProjectPath(target, value)
        if (safe === null)
          return JSON.stringify({ ok: false, error: mcpProjectPathError(field, value) }, null, 2)
        raw[field] = safe
      }
      if (Array.isArray(raw.files)) {
        const safeFiles: string[] = []
        for (const value of raw.files) {
          if (typeof value !== "string") continue
          const safe = resolveMcpProjectPath(target, value)
          if (safe === null)
            return JSON.stringify(
              { ok: false, error: mcpProjectPathError("files", value) },
              null,
              2,
            )
          safeFiles.push(safe)
        }
        raw.files = safeFiles
      }
      delete raw.dir
      let input: unknown
      try {
        input = spec.input.parse(raw)
      } catch (error) {
        return JSON.stringify(
          { ok: false, error: await redactProjectError(target, error) },
          null,
          2,
        )
      }
      const commandContext: {
        loadApp?: AppLoader
        cwd: string
        signal: AbortSignal
        progress: () => void
      } = {
        cwd: target,
        signal: context.signal,
        progress: () => context.reportProgress?.(0.5, 1),
      }
      if (target === cwd) commandContext.loadApp = loadAppCached
      let output: unknown
      try {
        output = await spec.run(input, commandContext)
      } catch (error) {
        throw new Error(await redactProjectError(target, error))
      }
      const value = spec.json?.(output, input) ?? output
      return typeof value === "string" ? value : JSON.stringify(value, null, 2)
    },
  }
}

export function catalogProjectTools(
  cwd: string,
  loadAppCached: AppLoader = createCachedAppLoader(cwd),
): McpTool[] {
  return commandCatalog
    .filter((entry) => entry.transports.includes("mcp"))
    .map((entry) => {
      const spec = findCommandSpec(entry.name)
      if (spec === undefined) throw new Error(`missing command spec for ${entry.name}`)
      return toMcpTool(spec, { cwd, loadAppCached })
    })
}

export function projectTools(
  cwd: string,
  loadAppCached: AppLoader = createCachedAppLoader(cwd),
): McpTool[] {
  const warmRun = createWarmHandler("mcp-run", cwd, "run")
  const warmRender = createWarmHandler("mcp-render", cwd, "render")
  const catalogTools = catalogProjectTools(cwd, loadAppCached)
  const legacyTools: McpTool[] = [
    {
      name: "nifra_verify",
      description:
        "Run the shared repository verification plan. Set release=true for the full release plan; the response preserves the declarative gate order and each gate's remediation. A gate whose script the project's package.json does not declare is reported as undeclared and not run; the result passes when every gate that ran passed.",
      inputSchema: {
        type: "object",
        properties: {
          release: {
            type: "boolean",
            description: "Run the full release plan instead of the default plan.",
          },
          dir: {
            type: "string",
            description: "Project subdirectory to resolve the repository from.",
          },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const raw = args as { release?: unknown; dir?: unknown }
        if (raw.release !== undefined && typeof raw.release !== "boolean") {
          return JSON.stringify({ ok: false, error: "release must be a boolean" }, null, 2)
        }
        if (raw.dir !== undefined && typeof raw.dir !== "string") {
          return JSON.stringify({ ok: false, error: "dir must be a string" }, null, 2)
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
        const target = resolveProjectDir(cwd, raw.dir as string | undefined)
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
        if (target === null) return dirError(raw.dir as string | undefined)
        const { collectReleaseVerification } = await import("./release-verification.ts")
        return JSON.stringify(
          await collectReleaseVerification(target, {
            mode: raw.release === true ? "release" : "default",
          }),
          null,
          2,
        )
      },
    },
    {
      name: "nifra_contract_proof",
      description:
        "Compare the current route contract with its snapshot and join each changed route to its route-assurance and capability evidence. Returns hasBreaking as the gate. The typed-contract check is lazy and runs only when check is true.",
      inputSchema: {
        type: "object",
        properties: {
          baseline: {
            type: "string",
            description:
              "Snapshot path relative to the selected project directory. Defaults to api-snapshot.json.",
          },
          check: {
            type: "boolean",
            description: "Also run the typed-contract check. Default false to keep the diff lazy.",
          },
          dir: {
            type: "string",
            description: "Project subdirectory to inspect.",
          },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const raw = args as { baseline?: unknown; check?: unknown; dir?: unknown }
        if (raw.dir !== undefined && typeof raw.dir !== "string") {
          return JSON.stringify({ ok: false, error: "dir must be a string" }, null, 2)
        }
        if (raw.baseline !== undefined && typeof raw.baseline !== "string") {
          return JSON.stringify({ ok: false, error: "baseline must be a string" }, null, 2)
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
        const dir = raw.dir as string | undefined
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
        const baseline = raw.baseline as string | undefined
        const target = resolveProjectDir(cwd, dir)
        if (target === null) return dirError(dir)
        if (baseline !== undefined && baseline.trim() === "") {
          return JSON.stringify({ ok: false, error: "baseline must not be empty" }, null, 2)
        }
        const safeBaseline =
          baseline === undefined ? undefined : resolveMcpProjectPath(target, baseline)
        if (baseline !== undefined && safeBaseline === null) {
          return JSON.stringify(
            { ok: false, error: mcpProjectPathError("baseline", baseline) },
            null,
            2,
          )
        }
        try {
          return JSON.stringify(
            await collectContractProof(
              target,
              (() => {
                const obj: { check?: boolean; baselinePath?: string } = {}
                if (!(safeBaseline === undefined || safeBaseline === null))
                  obj.baselinePath = safeBaseline
                if (!(raw.check === undefined)) obj.check = raw.check === true
                return obj
              })(),
            ),
            null,
            2,
          )
        } catch (error) {
          return JSON.stringify(
            { ok: false, error: await redactProjectError(target, error) },
            null,
            2,
          )
        }
      },
    },
    {
      name: "nifra_explain",
      description:
        "Turn a nifra error into a STRUCTURED diagnostic instead of eyeballing a stack trace: a stable `code`, the top frame in YOUR source, a codeframe around the offending line, and - when nifra recognises the failure - the plain-language `cause` + `fix` + docs anchor. Pass `error` (and `stack` if you have it, e.g. from nifra_run/nifra_test output or a failing build) to explain a specific failure. With no `error`, returns the running dev server's most recent error of any kind (SSR, loader, API, build, browser, hydration) with its request id - the server is found automatically; `port`/`dir` pick one when several run. nifra_errors lists them all. Returns the same JSON the dev overlay renders. Pass a rule code such as `NF-C007` as `error` (no `stack`) to get that `nifra check` rule's title, why it matters, its fix and its docs page.",
      inputSchema: {
        type: "object",
        properties: {
          error: {
            type: "string",
            description:
              "The error message to explain (copy it from nifra_run/nifra_test output or a failing build), or a rule code such as NF-C007.",
          },
          stack: {
            type: "string",
            description:
              "The error's stack trace, if you have it - enables the source codeframe and the top user frame.",
          },
          name: {
            type: "string",
            description:
              "The error's class name (e.g. TypeError, SchemaError), if known - sharpens classification.",
          },
          port: {
            type: "number",
            description:
              "The dev server's port, when the workspace runs several. Optional: the project's `nifra dev` server is found automatically.",
          },
          dir: {
            type: "string",
            description: "The app directory, when the workspace runs more than one dev server.",
          },
        },
        additionalProperties: false,
      },
      handler: async (args, context) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { error, stack, name, port, dir } = args as {
          error?: string
          stack?: string
          name?: string
          port?: number
          dir?: string
        }
        const { explainRule, RULE_CODE_SHAPE } = await import("./rule-explain.ts")
        if (stack === undefined && error !== undefined && RULE_CODE_SHAPE.test(error.trim()))
          return JSON.stringify(await explainRule(error.trim()), null, 2)
        if (error !== undefined || stack !== undefined) {
          const { buildDiagnostic } = await import("@nifrajs/web/diagnostic")
          const e = new Error(error ?? "")
          if (name !== undefined) e.name = name
          if (stack !== undefined) e.stack = stack
          return JSON.stringify(
            buildDiagnostic(e, { root: cwd, showSource: explainSourceGate(cwd) }),
            null,
            2,
          )
        }
        const target = resolveProjectDir(cwd, dir)
        if (target === null) return dirError(dir)
        if (port !== undefined && validateLocalPort(port) === undefined) {
          return JSON.stringify(
            { code: "NIFRA_INVALID_PORT", message: "port must be an integer from 1 to 65535." },
            null,
            2,
          )
        }
        const { explainLatest } = await import("./dev-feed-tool.ts")
        try {
          return JSON.stringify(await explainLatest(target, port, context.signal), null, 2)
        } catch (cause) {
          return JSON.stringify(
            {
              code: "NIFRA_NONE",
              message: `could not read the dev server's errors - ${cause instanceof Error ? cause.message : String(cause)}`,
            },
            null,
            2,
          )
        }
      },
    },
    {
      name: "nifra_inspect",
      description:
        "Inspect recent requests on the running dev server after nifra_run or a browser request. Traces include status, durationMs, bytes when known, ISR status, errorIds and logCount. Page traces can include routeTiming with the matched pattern and phase totals in milliseconds: pageLoader, layoutLoaders, validation, serialization, and render. Parallel loader times can overlap. Pass requestId to nifra_errors or nifra_logs to follow a trace. Narrow with path, requestId, since or limit. Pass port or dir to pick a server. A port this project did not start can fall back to the @nifrajs/devtools plugin.",
      inputSchema: {
        type: "object",
        properties: {
          port: {
            type: "number",
            description:
              "The dev server's port. Optional: the project's server is found automatically.",
          },
          path: { type: "string", description: "Only traces whose path starts with this prefix." },
          requestId: { type: "string", description: "Only the trace with this request id." },
          since: {
            type: "number",
            description: "Only traces after this cursor (the `cursor` an earlier call returned).",
          },
          limit: { type: "number", description: "Return only the most recent N traces." },
          dir: {
            type: "string",
            description: "The app directory, when the workspace runs more than one dev server.",
          },
        },
        additionalProperties: false,
      },
      handler: async (args, context) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { port, path, requestId, since, limit, dir } = args as {
          port?: number
          path?: string
          requestId?: string
          since?: number
          limit?: number
          dir?: string
        }
        const target = resolveProjectDir(cwd, dir)
        if (target === null) return dirError(dir)
        if (port !== undefined && validateLocalPort(port) === undefined) {
          return JSON.stringify(
            {
              requests: [],
              code: "NIFRA_INVALID_PORT",
              note: "port must be an integer from 1 to 65535.",
            },
            null,
            2,
          )
        }
        const { inspectRequests } = await import("./dev-feed-tool.ts")
        try {
          const result = await inspectRequests(
            target,
            { port, path, requestId, since, limit },
            context.signal,
          )
          return JSON.stringify(result, null, 2)
        } catch (cause) {
          return JSON.stringify(
            {
              requests: [],
              note: `Could not read the dev server's request traces - ${cause instanceof Error ? cause.message : String(cause)}`,
            },
            null,
            2,
          )
        }
      },
    },
    {
      name: "nifra_openapi",
      description:
        'Return this project\'s backend OpenAPI 3.1 document generated from backend/app.ts route schemas via @nifrajs/schema. Use `format:"json"` for machine edits (default) or `format:"yaml"` for humans. Pass `path` (a route prefix like /api/orders, mirroring nifra_routes) to narrow a large backend to operations under that prefix instead of the whole document. Frontend-only apps return a valid empty paths object.',
      inputSchema: {
        type: "object",
        properties: {
          format: {
            type: "string",
            enum: ["json", "yaml"],
            description: "Output format (default: json).",
          },
          path: {
            type: "string",
            description:
              "Only operations whose path starts with this prefix (omit for the whole document).",
          },
        },
        additionalProperties: false,
      },
      handler: (args) => openApiHandler(args, loadAppCached),
    },
    {
      name: "nifra_run",
      description:
        "Run HTTP requests through this project's backend and return structured results: status, headers, parsed body, `logs` (what the handler printed, per request, secrets redacted) and `errors` (a Diagnostic with codeframe, cause and fix for a thrown error or the unhandled error behind a bare 500). Use it to verify code after editing: by default the backend is re-loaded in a fresh process each call. Pass warm:true to reuse a hot worker while source files are unchanged; it restarts automatically when files change. Each request: { method?, path, body?, headers? }.",
      inputSchema: {
        type: "object",
        properties: {
          requests: {
            type: "array",
            items: {
              type: "object",
              properties: {
                method: { type: "string" },
                path: { type: "string" },
                body: {},
                headers: { type: "object" },
              },
              required: ["path"],
            },
          },
          entry: {
            type: "string",
            description: "Backend entry file (default: backend/app.ts | app.ts).",
          },
          warm: {
            type: "boolean",
            description:
              "Reuse a hot backend worker while source files are unchanged. Default false for maximum isolation.",
          },
        },
        required: ["requests"],
        additionalProperties: false,
      },
      handler: (args, context) => runHandler(cwd, args, context, warmRun),
    },
    {
      name: "nifra_render",
      description:
        "SSR a page route (routes/) through this project's CURRENT web app and return { status, headers, body: the rendered HTML }. The page half of nifra_run: use it to verify a page renders and its loader ran after an edit. No build needed (a placeholder client entry is used; the SSR HTML renders regardless). Each request: { path, headers? }. By default re-loaded in a fresh process each call; pass warm:true to reuse a hot worker while source files are unchanged (it restarts automatically when files change), mirroring nifra_run.",
      inputSchema: {
        type: "object",
        properties: {
          requests: {
            type: "array",
            items: {
              type: "object",
              properties: {
                path: { type: "string" },
                headers: { type: "object" },
              },
              required: ["path"],
            },
          },
          warm: {
            type: "boolean",
            description:
              "Reuse a hot web-app worker while source files are unchanged. Default false for maximum isolation.",
          },
        },
        required: ["requests"],
        additionalProperties: false,
      },
      handler: (args, context) => renderHandler(cwd, args, context, warmRender),
    },
    {
      name: "nifra_ws",
      description:
        'Verify a WebSocket route against this project by starting the backend on an ephemeral localhost port, opening a real Bun WebSocket, sending string frames, and returning structured evidence: { ok, opened, sent, received, close?, error? }. Use after adding or editing app.ws() routes. Pass path including query, e.g. "/chat?token=secret". By default expects one message when no messages are sent, or one response per sent message; set expectMessages:0 to verify connect-only routes.',
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description:
              'App-local WebSocket path, optionally with query, e.g. "/chat?token=secret".',
          },
          messages: {
            type: "array",
            items: { type: "string" },
            description: "String frames to send after the socket opens (max 50).",
          },
          expectMessages: {
            type: "number",
            description:
              "How many inbound messages must be observed before success (default: messages.length, or 1 with no sent messages; max 50).",
          },
          timeoutMs: {
            type: "number",
            description: "Bounded verification timeout in milliseconds (default 3000, max 30000).",
          },
          entry: {
            type: "string",
            description: "Backend entry file (default: backend/app.ts | app.ts).",
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      handler: (args, context) => wsHandler(cwd, args, context),
    },
    {
      name: "nifra_test",
      description:
        "Run `bun test` for this project and return bounded structured results: { ok, command, durationMs, exitCode, timedOut, summary, stdout, stderr }. Pass `pattern` to narrow to a test file/path; pass `timeoutMs` (default 30000, max 300000). Use after editing code, alongside nifra_run/nifra_render for behavioral checks.",
      inputSchema: {
        type: "object",
        properties: {
          pattern: {
            type: "string",
            description:
              "Optional test file/path pattern inside the project, passed as an argv item to `bun test`.",
          },
          timeoutMs: {
            type: "number",
            description: "Timeout in milliseconds (default 30000, max 300000).",
          },
          dir: {
            type: "string",
            description:
              'Run the tests in this subdirectory (relative to the project root), e.g. "app". Use it when the MCP server\'s root is a monorepo but you want to test just one app. Default: the project root.',
          },
        },
        additionalProperties: false,
      },
      handler: async (args, context) => {
        const { collectTestResult } = await import("./test-tool.ts")
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const opts = args as { dir?: string }
        const target = resolveProjectDir(cwd, opts.dir)
        if (target === null) return dirError(opts.dir)
        return JSON.stringify(
          await collectTestResult(target, args, { signal: context.signal }),
          null,
          2,
        )
      },
    },
    // nifra_docs + nifra_example are project-independent (corpus-backed); the shared factory keeps their
    // definitions identical to the CLI HTTP server and the site's edge worker.
    ...docsTools(loadDocsCorpus, loadExamplesCorpus, loadTypesCorpus),
    {
      name: "nifra_scaffold",
      description:
        'Map a URL path to the CORRECT routes/ files and get a contract-correct route pair: the page and its .backend.ts half (loader + output schema). Agents routinely place file routes wrong - this applies the convention for you: ":id"/"[id]" → [id], "*rest" → [...rest], "/" → index. Pass path (e.g. "/users/:id"). Returns both files + the route contract + stubs (the page is ready-to-write for react/preact/solid/vanilla; for vue/svelte use nifra_example for the page body).',
      inputSchema: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: 'The URL path for the new page route, e.g. "/users/:id" or "/blog/*slug".',
          },
          write: {
            type: "boolean",
            description:
              "When true, create both files if a verified ready-to-write page stub exists. Refuses overwrite.",
          },
          hole: {
            type: "object",
            description:
              "Add a partially prerendered hole to the existing route at `path` instead of a new page: its definition and <Hole> in the page, its loader in the backend half. The route's backend half must export shellLoader. A Vue or Svelte page gets the snippet to paste.",
            properties: {
              name: {
                type: "string",
                description:
                  "1 to 32 lowercase letters, digits and single hyphens, starting with a letter.",
              },
              shared: {
                type: "boolean",
                description: "The same for every visitor, cached on its own revalidate.",
              },
              interactive: {
                type: "boolean",
                description: "Ships its props and hydrates as its own root.",
              },
              timeout: {
                type: "integer",
                description: "The hole's deadline in milliseconds, 1 to 30000.",
              },
              server: {
                type: "boolean",
                description: "Show a React server component, built by the coordinated compiler.",
              },
            },
            required: ["name"],
            additionalProperties: false,
          },
          variant: {
            type: "string",
            enum: ["default", "stateful"],
            description:
              'Stub flavour. "default" is the plain page stub. "stateful" (vanilla only) emits a reactive island - bindIsland state, data-bind-* markup and a keyed bindList - whose binding names, binding hosts and list keys NF-C047/C048/C022 check statically. Use it for a small app with local state (a list a human edits) instead of reaching for a framework.',
          },
        },
        required: ["path"],
        additionalProperties: false,
      },
      handler: async (args) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { path, write, variant, hole } = args as {
          path?: string
          write?: boolean
          hole?: {
            name?: string
            shared?: boolean
            interactive?: boolean
            timeout?: number
            server?: boolean
          }
          variant?: "default" | "stateful"
        }
        if (typeof path !== "string" || path.length === 0) return "scaffold: `path` is required."
        if (hole !== undefined) {
          if (typeof hole.name !== "string") return "scaffold: `hole.name` is required."
          const { frameworkFromClientModule } = await import("./scaffold.ts")
          const { holeRouteFiles, renderHoleScaffold, routeTypeScript, scaffoldHole } =
            await import("./scaffold-hole.ts")
          const framework = frameworkFromClientModule(
            (await loadAppCached()).framework.clientModule,
          )
          const { page, backend } = holeRouteFiles(path, framework)
          const loaded = await routeTypeScript(cwd, [page, backend])
          if (loaded.unsupported !== undefined) return loaded.unsupported.message
          if (loaded.compiler === undefined)
            return "scaffold: a hole is placed through the route's syntax tree, so it needs TypeScript (`bun add -d typescript`)."
          try {
            const result = await scaffoldHole(
              cwd,
              path,
              hole.name,
              framework,
              {
                shared: hole.shared,
                interactive: hole.interactive,
                timeout: hole.timeout,
                server: hole.server,
              },
              loaded.compiler,
              write === true,
            )
            return renderHoleScaffold(hole.name, framework, result)
          } finally {
            await loaded.session?.close()
          }
        }
        const flavour = variant === "stateful" ? "stateful" : "default"
        const { frameworkFromClientModule, renderScaffold, writeScaffoldRoute } = await import(
          "./scaffold.ts"
        )
        const app = await loadAppCached()
        const framework = frameworkFromClientModule(app.framework.clientModule)
        if (write !== true) return renderScaffold(path, framework, flavour)
        const result = await writeScaffoldRoute(cwd, path, framework, flavour)
        const status = result.written
          ? `Written: \`${result.file}\` and \`${result.backend.file}\``
          : `Not written: ${result.reason ?? "no write performed"}`
        return `${status}\n\n${renderScaffold(path, framework, flavour)}`
      },
    },
    {
      name: "nifra_hydrate",
      description: "Run the hydration assurance gate and return stable NF-H diagnostics.",
      inputSchema: {
        type: "object",
        properties: {
          dir: { type: "string", description: "Project subdirectory to inspect." },
          interact: { type: "boolean", description: "Run declared hydration probes." },
        },
        additionalProperties: false,
      },
      handler: async (args, context) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const opts = args as { dir?: string; interact?: boolean }
        const target = resolveProjectDir(cwd, opts.dir)
        if (target === null) return dirError(opts.dir)
        const { runHydrationAssurance } = await import("./assure-hydration.ts")
        return JSON.stringify(
          await runHydrationAssurance(
            target,
            { interact: opts.interact === true },
            { signal: context.signal },
          ),
          null,
          2,
        )
      },
    },
  ]
  return [...catalogTools, ...legacyTools].map(withToolMeta)
}

type ChildName = "mcp-run" | "mcp-render" | "mcp-ws" | "mcp-browse"

function childPath(name: ChildName): string {
  return fileURLToPath(new URL(import.meta.url)).replace(/mcp-exec\.(ts|js)$/, `${name}.$1`)
}

/** Spawn `bun <child> <cwd>`, pipe `input` to its stdin, return its stdout (or a stderr-backed error). */
/**
 * How long a child gets before it is killed.
 *
 * A child loads the app, which runs its module side effects - a database pool, a Redis client, a
 * metrics interval. Any of those keeps the child's event loop alive after the work is done, and the
 * parent is sitting in `await proc.exited`. The children now exit explicitly, so this is the backstop
 * rather than the fix: without it a single wedged child blocks an agent indefinitely, and the caller
 * has no way to tell "still working" from "never returning".
 *
 * Generous enough for a cold start that compiles route modules, short enough that a hang is reported
 * within one attention span rather than after minutes of polling.
 */
export async function spawnChild(
  child: ChildName,
  cwd: string,
  input: unknown,
  label: string,
  signal?: AbortSignal,
  timeoutMs = CHILD_TIMEOUT_MS,
): Promise<string> {
  if (signal?.aborted) return `${label} cancelled before it started.`
  let encodedInput: string
  try {
    encodedInput = JSON.stringify(input)
  } catch {
    return `${label} input is not serializable.`
  }
  if (Buffer.byteLength(encodedInput, "utf8") > CHILD_INPUT_MAX_BYTES)
    return `${label} input exceeded ${CHILD_INPUT_MAX_BYTES} bytes.`
  if (signal?.aborted) return `${label} cancelled${cancellationSuffix(signal)}.`
  const proc = Bun.spawn([process.execPath, childPath(child), cwd], {
    cwd,
    // Explicit: without `env`, Bun passes the environment it started with, missing `--env-file` values.
    env: process.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    detached: OWN_PROCESS_GROUP,
  })
  stopGroupOnExit(proc)
  const stopper = escalatingStop((name) => signalProcessGroup(proc, name))
  let killed = false
  const kill = (): void => {
    if (killed) return
    killed = true
    stopper.stop()
  }
  const abort = (): void => kill()
  signal?.addEventListener("abort", abort, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    kill()
  }, timeoutMs)
  let outputExceeded = false
  try {
    if (signal?.aborted) kill()
    else {
      proc.stdin.write(encodedInput)
      await proc.stdin.end()
    }
    const [out, err] = await Promise.all([
      readBoundedStream(proc.stdout, CHILD_OUTPUT_MAX_BYTES, () => {
        outputExceeded = true
        kill()
      }),
      readBoundedStream(proc.stderr, CHILD_OUTPUT_MAX_BYTES, () => {
        outputExceeded = true
        kill()
      }),
    ])
    await proc.exited
    if (signal?.aborted) {
      const reason = cancellationSuffix(signal)
      return `${label} cancelled${reason}.`
    }
    if (outputExceeded) {
      return `${label} output exceeded ${CHILD_OUTPUT_MAX_BYTES} bytes and was terminated.`
    }
    // A killed child may still have flushed a complete result before the timer fired; prefer real
    // output over the timeout message so a slow-but-successful render is not reported as a failure.
    const text = out.text.trim()
    if (timedOut && text === "") return timeoutMessage(label, timeoutMs)
    return text || `${label} failed:\n${err.text.trim() || "(no output)"}`
  } finally {
    clearTimeout(timer)
    stopper.dispose()
    signal?.removeEventListener("abort", abort)
  }
}

// A client build, a browser launch and up to 50 steps outlast the default child deadline.
const BROWSE_TIMEOUT_MS = 180_000

export async function runBrowseChild(
  cwd: string,
  input: unknown,
  signal?: AbortSignal,
): Promise<BrowseReport | { readonly ok: false; readonly error: string }> {
  // This process owns the build directory: a cancelled or timed-out child is killed without cleaning up.
  const workDir = await mkdtemp(join(tmpdir(), "nifra-browse-run-"))
  let text: string
  try {
    text = await spawnChild(
      "mcp-browse",
      cwd,
      { browse: input, workDir },
      "browse",
      signal,
      BROWSE_TIMEOUT_MS,
    )
  } finally {
    await rm(workDir, { recursive: true, force: true })
  }
  let parsed: BrowseReport | { error: string }
  try {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: our own child prints only these two shapes; other text throws here.
    parsed = JSON.parse(text) as BrowseReport | { error: string }
  } catch {
    // Not the child's JSON: a timeout or crash message from the parent.
    return { ok: false, error: text }
  }
  return "error" in parsed ? { ok: false, error: parsed.error } : parsed
}

const WARM_RUN_SOURCE = /\.(?:[cm]?[jt]sx?|json)$/
// Pruned while walking, not filtered after: a scan that descends into node_modules on every warm call
// costs more than the cold start the worker saves.
const WARM_RUN_SKIPPED_DIR = /^(?:\..*|node_modules|dist(?:-[a-z0-9]+)?|build|coverage)$/
const WARM_RUN_EXTRA_FILES = ["bun.lock", "bun.lockb"] as const
const MAX_WARM_PENDING = 64
const WARM_RUN_STAT_CONCURRENCY = 32

async function warmRunFingerprint(cwd: string): Promise<string> {
  const parts: string[] = []
  const pending = [{ path: "", directory: true }]
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[]
    try {
      entries = await readdir(resolve(cwd, dir), { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const rel = dir === "" ? entry.name : `${dir}/${entry.name}`
      const directory = entry.isDirectory()
      if (
        directory
          ? WARM_RUN_SKIPPED_DIR.test(entry.name)
          : entry.name.startsWith(".") || !WARM_RUN_SOURCE.test(entry.name)
      )
        continue
      pending.push({ path: rel, directory })
    }
  }
  // Share a bound across the whole tree so a wide workspace cannot enqueue every stat at once.
  for (let start = 0; start < pending.length; ) {
    const batch = pending.slice(start, start + WARM_RUN_STAT_CONCURRENCY)
    start += batch.length
    await Promise.all(
      batch.map(async ({ path, directory }) => {
        if (directory) return walk(path)
        try {
          const info = await stat(resolve(cwd, path))
          if (info.isFile()) parts.push(`${path}:${info.mtimeMs}:${info.size}`)
        } catch {
          // A file can disappear while an agent is editing. The next call scans the settled tree.
        }
      }),
    )
  }
  const extra = await Promise.all(
    WARM_RUN_EXTRA_FILES.map(async (rel) => `${rel}:${await fileFingerprint(resolve(cwd, rel))}`),
  )
  parts.push(...extra)
  return cacheToken(parts.sort().join("|"))
}

function boundedAppend(current: string, next: string, max = 12_000): string {
  const combined = `${current}${next}`
  return combined.length <= max ? combined : combined.slice(combined.length - max)
}

type PipeSubprocess = ReturnType<typeof Bun.spawn> & {
  readonly stdin: { write(input: string | Uint8Array): unknown }
  readonly stdout: ReadableStream<Uint8Array>
  readonly stderr: ReadableStream<Uint8Array>
}

const liveWarmWorkers = new Set<WarmWorker>()
let warmWorkersClosed = false

/** Stop every warm worker and start no more, once the MCP client has closed stdin. A live worker
 * holds the process open, so the server would otherwise never exit. */
export function closeWarmWorkers(): void {
  warmWorkersClosed = true
  for (const worker of liveWarmWorkers) worker.stop()
}

/** A persistent `mcp-run`/`mcp-render` `--worker` subprocess: the backend/web app is loaded ONCE and
 * reused across newline-delimited `{ id, input }` requests, replying `{ id, output }`. The same machinery
 * powers both `nifra_run warm` and `nifra_render warm` - `child` selects which engine, `label` shapes the
 * cancellation message. The owning handler ({@link createWarmHandler}) fingerprints the source tree and
 * replaces the worker when a file changes, so warm reuse never serves a stale result. Exported for the
 * concurrency test that proves a single per-request cancel doesn't tear down the shared worker. */
export class WarmWorker {
  private readonly proc: PipeSubprocess
  private readonly pending = new Map<
    number,
    {
      readonly resolve: (text: string) => void
      readonly reject: (err: Error) => void
      readonly cleanup: () => void
    }
  >()
  private readonly stopper: EscalatingStop
  private readonly releaseSignals: () => void
  private stdoutBuffer = ""
  private stdoutBufferBytes = 0
  private stderrBuffer = ""
  private nextId = 0
  private closed = false

  constructor(
    child: "mcp-run" | "mcp-render",
    cwd: string,
    readonly fingerprint: string,
    private readonly label: string,
  ) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    this.proc = Bun.spawn([process.execPath, childPath(child), cwd, "--worker"], {
      cwd,
      // Explicit: without `env`, Bun passes the environment it started with, missing `--env-file` values.
      env: process.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      // Its own process group, stopped as a group: a process the app started dies with the worker.
      detached: OWN_PROCESS_GROUP,
    }) as PipeSubprocess
    this.stopper = escalatingStop((name) => signalProcessGroup(this.proc, name))
    this.releaseSignals = forwardTerminalSignals(() => stopGroupAndWait(this.proc))
    liveWarmWorkers.add(this)
    void this.readStdout()
    void this.readStderr()
    void this.proc.exited.then((code) => {
      this.closed = true
      this.releaseSignals()
      // The worker is gone but the group may not be: whatever it started still gets SIGTERM, then
      // SIGKILL after the grace period.
      this.stopper.stop()
      liveWarmWorkers.delete(this)
      const err = new Error(
        `warm ${this.label} worker exited (${code})${this.stderrBuffer ? `:\n${this.stderrBuffer}` : ""}`,
      )
      for (const pending of this.pending.values()) {
        pending.cleanup()
        pending.reject(err)
      }
      this.pending.clear()
    })
  }

  stop(): void {
    if (!this.closed) this.stopper.stop()
  }

  async request(input: unknown, signal?: AbortSignal): Promise<string> {
    if (this.closed) throw new Error(`warm ${this.label} worker is closed`)
    if (signal?.aborted) return `${this.label} cancelled before it started.`
    if (this.pending.size >= MAX_WARM_PENDING)
      throw new Error(`warm ${this.label} worker request limit reached`)
    const id = ++this.nextId
    let encodedInput: string
    try {
      encodedInput = JSON.stringify({ id, input })
    } catch {
      throw new Error(`warm ${this.label} input is not serializable`)
    }
    if (Buffer.byteLength(encodedInput, "utf8") > CHILD_INPUT_MAX_BYTES)
      throw new Error(`warm ${this.label} input exceeded ${CHILD_INPUT_MAX_BYTES} bytes`)
    if (signal?.aborted) return `${this.label} cancelled${cancellationSuffix(signal)}.`
    return new Promise((resolve, reject) => {
      const abort = (): void => {
        // Per-request cancel: drop just THIS id and resolve its cancellation. The worker is shared
        // across concurrent requests (`pending` is id-keyed for exactly this reason), so killing the
        // process here would reject every OTHER in-flight request via the `exited` handler and force a
        // cold rebuild. Leave it hot - `createWarmHandler` already replaces it on file change.
        this.pending.delete(id)
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        const reason = cancellationSuffix(signal)
        resolve(`${this.label} cancelled${reason}.`)
      }
      // Same backstop as the cold path: a worker wedged mid-request would otherwise leave this
      // promise unsettled forever. Drop the id and replace the worker - unlike a per-request cancel,
      // a timeout means the worker itself is suspect, so the next call should start from a fresh one.
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        signal?.removeEventListener("abort", abort)
        this.stop()
        resolve(timeoutMessage(this.label, CHILD_TIMEOUT_MS))
      }, CHILD_TIMEOUT_MS)
      const cleanup = (): void => {
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
      }
      signal?.addEventListener("abort", abort, { once: true })
      this.pending.set(id, { resolve, reject, cleanup })
      // JSON serialization above can run user-defined `toJSON` hooks. Recheck after installing the
      // listener and pending entry so an abort during that synchronous work cannot enqueue a request
      // after cancellation, and so an already-aborted signal does not retain the listener.
      if (signal?.aborted) {
        abort()
        return
      }
      try {
        this.proc.stdin.write(`${encodedInput}\n`)
      } catch (err) {
        this.pending.delete(id)
        cleanup()
        reject(err instanceof Error ? err : new Error(String(err)))
      }
    })
  }

  private async readStdout(): Promise<void> {
    const decoder = new TextDecoder()
    const reader = this.proc.stdout.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value !== undefined && value.byteLength > CHILD_OUTPUT_MAX_BYTES) {
        this.stderrBuffer = boundedAppend(
          this.stderrBuffer,
          `warm ${this.label} worker stdout exceeded ${CHILD_OUTPUT_MAX_BYTES} bytes\n`,
        )
        this.stop()
        return
      }
      const text = decoder.decode(value, { stream: true })
      this.stdoutBuffer += text
      this.stdoutBufferBytes += Buffer.byteLength(text, "utf8")
      if (this.stdoutBufferBytes > CHILD_OUTPUT_MAX_BYTES) {
        this.stderrBuffer = boundedAppend(
          this.stderrBuffer,
          `warm ${this.label} worker stdout exceeded ${CHILD_OUTPUT_MAX_BYTES} bytes\n`,
        )
        this.stop()
        return
      }
      let start = 0
      let nl = this.stdoutBuffer.indexOf("\n", start)
      while (nl !== -1) {
        const rawLine = this.stdoutBuffer.slice(start, nl)
        start = nl + 1
        this.stdoutBufferBytes -= Buffer.byteLength(rawLine, "utf8") + 1
        const line = rawLine.trim()
        nl = this.stdoutBuffer.indexOf("\n", start)
        if (line !== "") this.handleLine(line)
      }
      if (start > 0) {
        this.stdoutBuffer = this.stdoutBuffer.slice(start)
        if (this.stdoutBuffer.length === 0) this.stdoutBufferBytes = 0
      }
    }
  }

  private async readStderr(): Promise<void> {
    const decoder = new TextDecoder()
    const reader = this.proc.stderr.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      this.stderrBuffer = boundedAppend(this.stderrBuffer, decoder.decode(value, { stream: true }))
    }
  }

  private handleLine(line: string): void {
    let message: unknown
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
      message = JSON.parse(line) as unknown
    } catch {
      this.stderrBuffer = boundedAppend(
        this.stderrBuffer,
        `invalid warm ${this.label} worker line: ${line}\n`,
      )
      this.stop()
      return
    }
    if (
      message === null ||
      typeof message !== "object" ||
      Array.isArray(message) ||
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
      typeof (message as { id?: unknown }).id !== "number" ||
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
      !Number.isSafeInteger((message as { id: number }).id)
    ) {
      this.stderrBuffer = boundedAppend(
        this.stderrBuffer,
        `invalid warm ${this.label} worker response envelope\n`,
      )
      this.stop()
      return
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
    const response = message as { id: number; output?: unknown }
    const pending = this.pending.get(response.id)
    if (pending === undefined) return
    if (!Object.hasOwn(response, "output")) {
      this.pending.delete(response.id)
      pending.cleanup()
      pending.reject(new Error(`warm ${this.label} worker response is malformed`))
      this.stop()
      return
    }
    let output: string
    try {
      output = JSON.stringify(response.output, null, 2)
    } catch {
      this.pending.delete(response.id)
      pending.cleanup()
      pending.reject(new Error(`warm ${this.label} worker response is not serializable`))
      this.stop()
      return
    }
    if (Buffer.byteLength(output, "utf8") > CHILD_OUTPUT_MAX_BYTES) {
      this.pending.delete(response.id)
      pending.cleanup()
      pending.reject(new Error(`warm ${this.label} worker response exceeded the size limit`))
      this.stop()
      return
    }
    this.pending.delete(response.id)
    pending.cleanup()
    pending.resolve(output)
  }
}

function cancellationSuffix(signal: AbortSignal | undefined): string {
  const reason = signal?.reason
  return typeof reason === "string" && reason.length > 0 ? `: ${reason.slice(0, 512)}` : ""
}

/** A warm handler that reuses a hot {@link WarmWorker} across calls and falls back to a one-shot fresh
 * subprocess on any worker failure. Shared by `nifra_run` (`child: "mcp-run"`, `label: "run"`) and
 * `nifra_render` (`child: "mcp-render"`, `label: "render"`) - the only differences are the engine and the
 * message label, so there's a single source for the reuse + auto-restart-on-file-change logic. */
export function createWarmHandler(
  child: "mcp-run" | "mcp-render",
  cwd: string,
  label: string,
): (input: unknown, signal?: AbortSignal) => Promise<string> {
  let worker: WarmWorker | undefined
  const shuttingDown = `${label} cancelled: the MCP server is shutting down.`
  return async (input, signal) => {
    const fingerprint = await warmRunFingerprint(cwd)
    if (warmWorkersClosed) return shuttingDown
    let current = worker
    if (current === undefined || current.fingerprint !== fingerprint) {
      current?.stop()
      current = new WarmWorker(child, cwd, fingerprint, label)
      worker = current
    }
    try {
      return await current.request(input, signal)
    } catch {
      // A source change can replace the shared worker while this request is in flight. Only clear
      // the slot if this request still owns it; an old request must never tear down the replacement.
      current.stop()
      if (worker === current) worker = undefined
      if (signal?.aborted) {
        const reason = cancellationSuffix(signal)
        return `${label} cancelled${reason}.`
      }
      if (warmWorkersClosed) return shuttingDown
      return spawnChild(child, cwd, input, label, signal)
    }
  }
}

/** The `nifra_run` handler: run requests through the project's CURRENT backend, return structured results. */
export async function runHandler(
  cwd: string,
  args: Record<string, unknown>,
  context: McpToolContext,
  warmRun: (input: unknown, signal?: AbortSignal) => Promise<string>,
): Promise<string> {
  const requests = Array.isArray(args.requests) ? args.requests : []
  if (requests.length === 0) {
    return 'No requests provided. Pass { "requests": [{ "path": "/..." }] }.'
  }
  const input = { requests, entry: args.entry }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  if ((args as { warm?: boolean }).warm === true) {
    context.reportProgress(0.2, 1)
    return warmRun(input, context.signal)
  }
  return spawnChild("mcp-run", cwd, input, "run", context.signal)
}

/** The `nifra_render` handler: SSR page routes through the project's CURRENT web app, return the HTML.
 * By default a fresh subprocess loads the current code each call; `warm:true` reuses a hot worker (like
 * `nifra_run`) that auto-restarts when a source file changes. */
export async function renderHandler(
  cwd: string,
  args: Record<string, unknown>,
  context: McpToolContext,
  warmRender: (input: unknown, signal?: AbortSignal) => Promise<string>,
): Promise<string> {
  const requests = Array.isArray(args.requests) ? args.requests : []
  if (requests.length === 0) {
    return 'No requests provided. Pass { "requests": [{ "path": "/..." }] }.'
  }
  const input = { requests }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  if ((args as { warm?: boolean }).warm === true) {
    context.reportProgress(0.2, 1)
    return warmRender(input, context.signal)
  }
  return spawnChild("mcp-render", cwd, input, "render", context.signal)
}

/** The `nifra_ws` handler: verify WebSocket routes through a fresh app subprocess. */
export async function wsHandler(
  cwd: string,
  args: Record<string, unknown>,
  context: McpToolContext,
): Promise<string> {
  return spawnChild("mcp-ws", cwd, args, "websocket", context.signal)
}
type LoadAppForCache = (
  cwd: string,
  outDirName?: string,
  options?: LoadAppOptions,
) => Promise<LoadedApp>

export interface CachedAppLoaderOptions {
  readonly loadApp?: LoadAppForCache
  readonly fingerprint?: (cwd: string) => Promise<string>
}

const APP_FINGERPRINT_FILES = [CONFIG_FILE, FRAMEWORK_FILE, BACKEND_APP_FILE] as const

function cacheToken(input: string): string {
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `mcp=${(hash >>> 0).toString(36)}`
}

async function fileFingerprint(path: string): Promise<string> {
  try {
    const s = await stat(path)
    return `${s.mtimeMs}:${s.size}`
  } catch (err) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: reads optional Node error code on caught error; undefined is handled safely
    if (err && typeof err === "object" && (err as { code?: string }).code === "ENOENT") {
      return "missing"
    }
    throw err
  }
}

/** `mtime:size` of the app's config, framework and backend entry files: what notices an edit. */
export async function appFingerprint(cwd: string): Promise<string> {
  return (
    await Promise.all(
      APP_FINGERPRINT_FILES.map(
        async (file) => `${file}:${await fileFingerprint(resolve(cwd, file))}`,
      ),
    )
  ).join("|")
}

/** Cache LoadedApp inside one MCP server process, invalidating when config/backend mtimes change. */
export function createCachedAppLoader(
  cwd: string,
  options: CachedAppLoaderOptions = {},
): AppLoader {
  const loadAppCached =
    options.loadApp ??
    (async (root: string, outDirName?: string, loadOptions?: LoadAppOptions) => {
      const mod = await import("./load.ts")
      return mod.loadApp(root, outDirName, loadOptions)
    })
  const fingerprint = options.fingerprint ?? appFingerprint
  let cached:
    | {
        readonly outDirName: string
        readonly fingerprint: string
        readonly app: LoadedApp
      }
    | undefined

  const whole = async (outDirName = "dist"): Promise<LoadedApp> => {
    const nextFingerprint = await fingerprint(cwd)
    if (
      cached !== undefined &&
      cached.outDirName === outDirName &&
      cached.fingerprint === nextFingerprint
    ) {
      return cached.app
    }
    const app = await loadAppCached(cwd, outDirName, {
      importQuery: cacheToken(nextFingerprint),
    })
    cached = { outDirName, fingerprint: nextFingerprint, app }
    return app
  }
  const backend = async (): Promise<IntrospectedApp> => {
    const { hasAppConfig, loadBackendApp } = await import("./load.ts")
    if (hasAppConfig(cwd)) return whole()
    // The fingerprint names backend/app.ts, so an edit loads a fresh module and no edit reuses it.
    return loadBackendApp(cwd, { importQuery: cacheToken(await fingerprint(cwd)) })
  }
  return Object.assign(whole, { backend })
}
