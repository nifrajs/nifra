import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { reservedKeyFor } from "@nifrajs/client"
import type { AssuranceConfig, AssuranceReport } from "@nifrajs/core/assurance"
import { type ProjectEvidenceSnapshot, snapshotProjectEvidence } from "@nifrajs/core/evidence"
import { SINGLE_COPY_REGISTER_SPECIFIER } from "@nifrajs/core/single-copy"
import type { CapabilityProjectReport } from "../capabilities-tool.ts"
import type { SourceFinding, StaticRouteFinding, TypedClientFinding } from "../check-scan.ts"
import {
  IDENT,
  movedExportSites,
  parseSimpleFetchCall,
  REMOVED_IMPORTS,
  SIMPLE_REWRITE_METHODS,
} from "../check-scan.ts"
import {
  type Diagnostic,
  type DiagnosticSuggestion,
  diagnostic,
  diagnosticWithCompatibility,
} from "../diagnostics.ts"
import type { DuplicateInstallFinding } from "../doctor.ts"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import { createWebAppProbe, withApiKindHint } from "../internal/nifra-project.ts"
import { unsupportedTypeScriptDiagnostic } from "../internal/typescript-import.ts"
import { linkLockUpdate, staleLinkLockMessage } from "../lock-links.ts"
import { zoneFolderOf } from "../typecheck-coverage.ts"
import { compareSemverSpec, isFixedGroup } from "../upgrade.ts"
import { versionDriftMessage } from "../version-drift.ts"
import { MISSING_EXPECTATION_REASON } from "./comment-markers.ts"
import type { CheckRule, RuleContext } from "./index.ts"

/** Legacy rule name → stable NF- code. Exported so `nifra.check.json` rule overrides can be keyed
 * by either name and still hit both diagnostic views. */
export const LEGACY_RULE_CODES: Readonly<Record<string, string>> = Object.freeze({
  typecheck: "NF-C001",
  "typed-client": "NF-C002",
  "untyped-client": "NF-C003",
  "server-only-import": "NF-C004",
  "removed-import": "NF-C005",
  "interpolated-sql": "NF-C006",
  "response-route": "NF-C007",
  "undeclared-dependency": "NF-C008",
  "duplicate-install": "NF-C009",
  "version-skew": "NF-C046",
  "stale-workspace-dist": "NF-C010",
  pipeline: "NF-C011",
  "server-manifest-drift": "NF-C012",
  "manifest-drift": "NF-C013",
  "capability-assurance": "NF-C014",
  "capability-config": "NF-C015",
  "check-config": "NF-C016",
  "contract-drift": "NF-K001",
})

const TITLES: Readonly<Record<string, string>> = Object.freeze({
  typecheck: "TypeScript contract check",
  "typed-client": "Typed client check",
  "untyped-client": "Untyped client check",
  "server-only-import": "Server-only import check",
  "removed-import": "Removed import check",
  "interpolated-sql": "Interpolated SQL check",
  "response-route": "Raw response route advisory",
  "undeclared-dependency": "Undeclared dependency check",
  "duplicate-install": "Duplicate install check",
  "version-skew": "Identity-sensitive version skew",
  "stale-workspace-dist": "Stale workspace build check",
  pipeline: "Build pipeline check",
  "server-manifest-drift": "Server manifest drift check",
  "manifest-drift": "Trust manifest drift check",
  "capability-assurance": "Capability assurance check",
  "capability-config": "Assurance configuration check",
  "check-config": "Check configuration check",
  "contract-drift": "Contract snapshot drift",
})

/** The order used by the original human/legacy result. Structured diagnostics keep registry order. */
export const LEGACY_RULE_ORDER: readonly string[] = Object.freeze([
  "check-config",
  "typecheck",
  "typed-client",
  "removed-import",
  "untyped-client",
  "server-only-import",
  "interpolated-sql",
  "response-route",
  "undeclared-dependency",
  "duplicate-install",
  "version-skew",
  "stale-workspace-dist",
  "pipeline",
  "server-manifest-drift",
  "capability-assurance",
  "manifest-drift",
  "capability-config",
  "contract-drift",
])

const FETCH_HINT =
  "hand-rolled fetch() to your own API - call it through client<typeof app> (from @nifrajs/client) so the compiler catches drift; for a call no typed client covers (a foreign handler, a static file), add a `// nifra-expect NF-C002: <reason>` comment"
const STREAM_HINT =
  "hand-rolled EventSource/WebSocket to your own API - subscribe through client<typeof app> (`.subscribe()` for `app.sse()` routes, `.ws()` for `app.ws()` routes) so the compiler catches drift; for a stream no typed client covers, add a `// nifra-expect NF-C002: <reason>` comment"
const SERVER_IMPORT_HINT =
  "server-only code in browser code (a route's frontend half, frontend/ or shared/) - reach it from the route's backend half (x.backend.ts) or a *.fn.ts server function; a dynamic import() is bundled too"
const RESPONSE_ROUTE_HINT =
  "route handler returns a raw Response - the typed client infers `data: never`, so drift detection is lost for this route. Return a plain object (it's serialized for you); for a stream use a typed SSE route (`app.sse(...)`), which keeps typed events; for a file or other binary body return `bytes(body, { type, filename })` from @nifrajs/core/binary (the client reads it as a Blob); for a Response you must build yourself, wrap it as `raw<T>(response)` from the same module to keep `data` typed. For a redirect, add `{ response: t.… }` or a `// nifra-expect NF-C007: <reason>` comment to mark it and silence this"
const PIPELINE_DOC_HINT =
  "nifra runs one bundler per phase - `vitePlugins` feed Vite, `clientPlugins`/`serverPlugins` feed Bun, and the file `nifra build` imports the adapter from is bundled into the server. See the Gotchas section of the Dev & HMR guide."
const UNDECLARED_DEP_HINT =
  "imported package is not declared in package.json dependencies - run bun add to declare it"
const SQL_COMPILER_MISSING_HINT =
  "the interpolated-SQL rule did NOT run - it parses source with the TypeScript compiler, which is an optional peer and is not installed here. This report says nothing about SQL injection either way. Install it with `bun add -d typescript`"
const SQL_INTERPOLATION_EXAMPLE = "$" + "{value}"
const INTERPOLATED_SQL_HINT = `SQL built by interpolating a value into the statement text - the value becomes statement, not a parameter, so anything the caller controls can end the literal and continue as SQL. Pass it as a bound parameter (\`?\` / \`$1\` and an argument), or use your driver's tagged template (sql\`… ${SQL_INTERPOLATION_EXAMPLE} …\`), which binds the substitutions for you`
const MANIFEST_DRIFT_HINT =
  "server-manifest.ts is out of sync with routes/ - re-run the build to regenerate it (a disk-less worker bakes this route table, so the drift is a silent edge break), then commit it"
const TRUST_MANIFEST_DRIFT_HINT =
  "nifra.manifest.json is missing, invalid, or out of sync - run `nifra manifest emit`, review it, and commit the regenerated trust artifact"
const CAPABILITY_HINT =
  "effect/capability assurance failed - align the route declaration with approved adapter provenance; never bypass an owned effect seam"

const TSC_LINE = /^(.+?)\((\d+),\d+\):\s*(?:error|warning)\s+TS\d+:\s*(.+)$/
const UNTYPED_CLIENT_HINT =
  'client("…") without a type argument - write client<typeof app>("…") (or client(contract, url)) so the compiler can catch drift'

type LegacySeverity = "error" | "warning" | "info"

interface LegacyFields {
  readonly severity: LegacySeverity
  readonly file?: string
  readonly line?: number
  readonly message: string
  readonly evidence?: readonly string[]
  readonly chain?: readonly string[]
  readonly modules?: readonly string[]
  readonly fix?: string
  /** A recipe for this one finding, when the rule's findings are not all mechanically fixable. */
  readonly recipe?: Diagnostic["fix"]
  /** Withholds the rule's canonical recipe from a finding it does not address. */
  readonly noRecipe?: true
  readonly suggestion?: DiagnosticSuggestion
  readonly verify?: string
  readonly includeCode?: boolean
}

function canonicalRecipe(rule: string): Diagnostic["fix"] {
  if (rule === "stale-workspace-dist")
    return { recipe: "workspace-dist.rebuild", command: "nifra fix --code NF-C010" }
  if (rule === "server-manifest-drift")
    return { recipe: "manifest.sync", command: "nifra sync-manifest" }
  if (rule === "contract-drift")
    return { recipe: "contracts.snapshot", command: "nifra contracts snapshot" }
  return undefined
}

/** Build the stable structured diagnostic and attach only the data the legacy renderer needs. */
function legacyDiagnostic(rule: string, fields: LegacyFields): Diagnostic {
  const code = LEGACY_RULE_CODES[rule]
  if (code === undefined) throw new Error(`unknown legacy rule ${rule}`)
  const evidence = fields.evidence ?? fields.chain
  const fix = fields.noRecipe ? undefined : (fields.recipe ?? canonicalRecipe(rule))
  const canonical: {
    verify?: string
    fix?: import("../diagnostics.ts").DiagnosticFix
    evidence?: readonly string[]
    line?: number
    file?: string
    code: string
    severity: "error" | "info" | "warn"
    message: string
  } = {
    code,
    severity: fields.severity === "warning" ? "warn" : fields.severity,
    message: fields.message,
  }
  if (!(fields.file === undefined)) canonical.file = fields.file
  if (!(fields.line === undefined)) canonical.line = fields.line
  if (!(evidence === undefined)) canonical.evidence = Object.freeze([...evidence])
  if (!(fix === undefined)) canonical.fix = fix
  if (!(fields.verify === undefined)) canonical.verify = fields.verify
  const compatibility: {
    includeCode?: true
    modules?: readonly string[]
    chain?: readonly string[]
    suggestion?: DiagnosticSuggestion
    fix?: string
    rule: string
  } = {
    rule,
  }
  if (!(fields.fix === undefined)) compatibility.fix = fields.fix
  if (!(fields.suggestion === undefined)) compatibility.suggestion = fields.suggestion
  if (!(fields.chain === undefined)) compatibility.chain = fields.chain
  if (!(fields.modules === undefined)) compatibility.modules = fields.modules
  if (fields.includeCode === true) compatibility.includeCode = true
  return diagnosticWithCompatibility(canonical, compatibility)
}

const bySite = (a: SourceFinding, b: SourceFinding): number =>
  codeUnitOrder(a.file, b.file) || a.line - b.line

function oneLineDiff(file: string, line: number, before: string, after: string): string {
  return `--- ${file}:${line}\n+++ ${file}:${line}\n@@\n-${before}\n+${after}`
}

function untypedClientSuggestion(f: SourceFinding): DiagnosticSuggestion {
  const replacement = f.snippet.replace(/(?<![.\w])client\s*\(/, "client<typeof app>(")
  return replacement === f.snippet
    ? {
        kind: "manual",
        title: "Add the app type argument to the client factory",
        steps: [
          'Change `client("...")` to `client<typeof app>("...")`.',
          "Make sure the backend app type is imported or otherwise in scope.",
        ],
      }
    : {
        kind: "edit",
        title: "Insert `<typeof app>` into the client factory call",
        diff: oneLineDiff(f.file, f.line, f.snippet, replacement),
        steps: ["Make sure the backend app type is imported or otherwise in scope."],
      }
}

function routeKey(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`
}

function typedClientCall(method: string, path: string): string {
  const segs = path.split("/").filter((seg) => seg !== "")
  let chain = "api"
  if (segs.length === 0) chain += ".index"
  else {
    for (const seg of segs) {
      // The proxy answers a reserved name (`post`, `index`, `then`...) itself, so that segment is
      // appended by a call instead of a property read.
      if (reservedKeyFor(seg) !== undefined) chain += `(${JSON.stringify(seg)})`
      else chain += IDENT.test(seg) ? `.${seg}` : `[${JSON.stringify(seg)}]`
    }
  }
  return `${chain}.${method.toLowerCase()}()`
}

function staticRouteMap(routes: readonly StaticRouteFinding[]): Map<string, StaticRouteFinding[]> {
  const out = new Map<string, StaticRouteFinding[]>()
  for (const route of routes) {
    if (route.path.includes(":") || route.path.includes("*")) continue
    const key = routeKey(route.method, route.path)
    const bucket = out.get(key)
    if (bucket === undefined) out.set(key, [route])
    else bucket.push(route)
  }
  return out
}

function ownFetchEditSuggestion(
  f: SourceFinding,
  routes: Map<string, StaticRouteFinding[]>,
): DiagnosticSuggestion | undefined {
  const call = parseSimpleFetchCall(f.snippet)
  if (call === undefined || !SIMPLE_REWRITE_METHODS.has(call.method)) return undefined
  const matches = routes.get(routeKey(call.method, call.path))
  if (matches === undefined || matches.length !== 1) return undefined
  const replacementCall = typedClientCall(call.method, call.path)
  const replacement = `${f.snippet.slice(0, call.start)}${replacementCall}${f.snippet.slice(call.end)}`
  if (replacement === f.snippet) return undefined
  const route = matches[0]
  if (route === undefined) return undefined
  return {
    kind: "edit",
    title: "Rewrite simple own-API fetch to the typed nifra client",
    diff: oneLineDiff(f.file, f.line, f.snippet, replacement),
    steps: [
      `Matched ${route.method} ${route.path} at ${route.file}:${route.line}.`,
      "Use an in-scope typed client named `api` (`client<typeof app>(baseUrl)` or the route loader/action `api`).",
      "Update downstream `Response` handling to branch on `{ ok, data, error }` if this variable is used later.",
    ],
  }
}

function ownFetchSuggestion(
  f: SourceFinding,
  routes: Map<string, StaticRouteFinding[]>,
): DiagnosticSuggestion {
  const exact = ownFetchEditSuggestion(f, routes)
  if (exact !== undefined) return exact
  return {
    kind: "manual",
    title: "Replace own-API fetch with the typed nifra client",
    steps: [
      "Call `nifra_routes` or read `nifra://routes` for the exact typed-client call form.",
      "Create `const api = client<typeof app>(baseUrl)` from `@nifrajs/client`.",
      "Replace the relative `fetch()` call with the generated `api...get/post/...` call and branch on `{ ok, data, error }`.",
    ],
  }
}

function ownStreamSuggestion(): DiagnosticSuggestion {
  return {
    kind: "manual",
    title: "Replace own-API EventSource/WebSocket with the typed nifra client",
    steps: [
      "Call `nifra_routes` or read `nifra://routes` for the exact typed-client call form.",
      "Create `const api = client<typeof app>(baseUrl)` from `@nifrajs/client`.",
      'Replace `new EventSource("/…")` with the generated `api.…subscribe(onEvent)` call for the matching `app.sse()` route.',
      'Replace `new WebSocket("/…")` with the generated `api.….ws()` handle for the matching `app.ws()` route.',
    ],
  }
}

function serverImportSuggestion(
  specifier: string,
  chain: readonly string[],
  fallback: boolean,
): DiagnosticSuggestion {
  const sink = chain[chain.length - 1] ?? specifier
  const chainStep =
    chain.length > 2
      ? fallback
        ? `Server-only code reaches this route through \`${chain.join(" → ")}\` (the deeper chain couldn't be resolved precisely - trace it from \`${specifier}\`).`
        : `Server-only code reaches this route transitively: \`${chain.join(" → ")}\`. The sink is \`${sink}\`; break the chain at the first hop (\`${specifier}\`) or move the sink behind the server boundary.`
      : undefined
  return {
    kind: "manual",
    title: "Move server-only code behind the route's backend half",
    steps: [
      ...(chainStep === undefined ? [] : [chainStep]),
      `Remove the import of "${specifier}" from this module: it is browser code, bundled for the browser.`,
      "Do the backend work in the route's backend half (`x.backend.ts` - its `loader` or `action`) and pass the result as loader data, or call a server function (`*.fn.ts`).",
      "Code both sides need belongs in `shared/`, which may import only shared code and third-party packages.",
      "A dynamic `import()` does not keep code off the client: the build bundles its target as a lazy chunk.",
    ],
  }
}

function responseRouteSuggestion(): DiagnosticSuggestion {
  return {
    kind: "manual",
    title: "Preserve typed-client response inference",
    steps: [
      "Prefer returning a plain object from JSON routes; nifra serializes it for you.",
      "For a stream, use a typed SSE route - `app.sse(...)` (or `sse(c, run)` from `@nifrajs/core/server`) - which keeps typed events instead of collapsing the client to `data: never`.",
      "If this route must return a raw Response (redirect, file), declare an explicit response schema, or add a `// nifra-expect NF-C007: <reason>` comment above the return to mark it intentional and silence this advisory.",
    ],
  }
}

const typecheckRule: CheckRule = {
  code: LEGACY_RULE_CODES.typecheck!,
  title: TITLES.typecheck!,
  async scan(ctx) {
    const tc = ctx.project.check.typecheck
    const findings: Diagnostic[] = []
    if (tc.missingTypeScript === true) {
      findings.push(
        legacyDiagnostic("typecheck", {
          severity: "error",
          file: "tsconfig.json",
          message:
            "tsconfig.json is present but no `typescript` install was found from this directory upward - the typecheck gate did NOT run",
          fix: "bun add -d typescript",
          suggestion: {
            kind: "command",
            title: "Install TypeScript so the contract gate can run",
            command: ["bun", "add", "-d", "typescript"],
          },
        }),
      )
    }
    if (tc.sourcesWithoutTsconfig !== undefined) {
      findings.push(
        legacyDiagnostic("typecheck", {
          severity: "error",
          file: "tsconfig.json",
          message: `${tc.sourcesWithoutTsconfig} TypeScript file(s) but no tsconfig.json in this directory - the typecheck gate did NOT run`,
          fix: "add a tsconfig.json that includes the project's sources",
          suggestion: {
            kind: "manual",
            title: "Add a tsconfig.json so the contract gate can run",
            steps: [
              "Create tsconfig.json in the directory `nifra check` runs from, with `include` covering the project's TypeScript sources.",
              "In a monorepo, run `nifra check` from each app that has its own tsconfig.json.",
              "Run `nifra_check` again: the typecheck now runs `tsc --noEmit -p tsconfig.json`.",
            ],
          },
        }),
      )
    }
    if (tc.ran && !tc.ok) {
      const lines = (tc.output ?? "").split("\n")
      let matched = false
      for (const line of lines) {
        const match = TSC_LINE.exec(line.trim())
        if (match === null) continue
        matched = true
        findings.push(
          legacyDiagnostic("typecheck", {
            severity: "error",
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
            file: match[1] as string,
            line: Number(match[2]),
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
            message: match[3] as string,
            suggestion: {
              kind: "manual",
              title: "Fix the TypeScript contract error",
              steps: [
                "Open the reported file and line.",
                "Align the handler, route schema, or typed-client call with the compiler error.",
                "Run `nifra_check` again after the edit.",
              ],
            },
          }),
        )
      }
      if (!matched) {
        findings.push(
          legacyDiagnostic("typecheck", {
            severity: "error",
            message: tc.output || "typecheck failed",
            suggestion: {
              kind: "manual",
              title: "Fix the TypeScript contract error",
              steps: ["Run `tsc --noEmit` locally for the full compiler output."],
            },
          }),
        )
      }
    }
    findings.push(...outsideProgramFindings(tc.outsideProgram ?? []))
    if (tc.routeTableOutsideProgram !== undefined)
      findings.push(routeTableFinding(tc.routeTableOutsideProgram))
    return findings
  },
}

/** The route table exists but no program loads it: every `to` and `search` stays loose, silently. */
function routeTableFinding(file: string): Diagnostic {
  return legacyDiagnostic("typecheck", {
    severity: "warning",
    file,
    message: `${file} is outside tsc's program, so navigate, redirect and Link accept any target and search: no route imports its ./+types module, and no tsconfig names the table`,
    fix: `Add "${file}" to tsconfig.json "files" (a "files" entry is not filtered by "exclude"), or import a route's ./+types module from a file the program holds`,
    suggestion: {
      kind: "manual",
      title: "Load the generated route table",
      steps: [
        `Add "${file}" to the "files" array in tsconfig.json, or in another tsconfig the typecheck runs.`,
        'List it under "files", not "include": an "exclude" that names ".nifra" would drop it from "include".',
        "Run `nifra check` again; links and redirects are now checked against the app's routes.",
      ],
    },
  })
}

/** One finding per zone folder: the fix (tsconfig `include`) is per folder, not per file. */
function outsideProgramFindings(files: readonly string[]): Diagnostic[] {
  const byFolder = new Map<string, { readonly first: string; readonly group: string[] }>()
  for (const file of files) {
    const folder = zoneFolderOf(file) ?? file
    const entry = byFolder.get(folder)
    if (entry === undefined) byFolder.set(folder, { first: file, group: [file] })
    else entry.group.push(file)
  }
  return [...byFolder].map(([folder, { first, group }]) => {
    const shown = group.slice(0, 3).join(", ")
    const more = group.length > 3 ? ` and ${group.length - 3} more` : ""
    return legacyDiagnostic("typecheck", {
      severity: "error",
      file: first,
      message: `${group.length} file(s) under ${folder}/ are outside tsc's program, so the typecheck passed without reading them: ${shown}${more}`,
      evidence: group,
      fix: `Add "${folder}" to tsconfig.json "include" (or list the files), then run \`nifra check\` again`,
      suggestion: {
        kind: "manual",
        title: "Bring the folder into the TypeScript program",
        steps: [
          `Add "${folder}" to the "include" array in tsconfig.json, or in another tsconfig the typecheck runs: one tsconfig.json references, or one listed under "tsconfigs" in nifra.check.json.`,
          'Files kept out on purpose: name them in the tsconfig "exclude", or under "typecheck": { "ignore": [...] } in nifra.check.json.',
          "Run `nifra check` again; the newly checked files may report type errors.",
        ],
      },
    })
  })
}

/**
 * One NF-C002 finding. A `// nifra-expect NF-C002: <reason>` comment keeps it in the report as `info`,
 * carrying the comment as evidence; the same comment without a reason silences nothing.
 */
function typedClientDiagnostic(
  finding: TypedClientFinding,
  hint: string,
  kind: string,
  suggestion: DiagnosticSuggestion,
): Diagnostic {
  const reason = finding.expected?.reason
  if (reason !== undefined) {
    return legacyDiagnostic("typed-client", {
      severity: "info",
      file: finding.file,
      line: finding.line,
      message: `${finding.snippet} - ${kind} is expected here`,
      evidence: [`nifra-expect NF-C002: ${reason}`],
    })
  }
  const unreasoned = finding.expected === undefined ? "" : `; ${MISSING_EXPECTATION_REASON}`
  return legacyDiagnostic("typed-client", {
    severity: "error",
    file: finding.file,
    line: finding.line,
    message: `${finding.snippet} - ${hint}${unreasoned}`,
    fix: hint,
    suggestion,
  })
}

const typedClientRule: CheckRule = {
  code: LEGACY_RULE_CODES["typed-client"]!,
  title: TITLES["typed-client"]!,
  async scan(ctx) {
    const routes = staticRouteMap(ctx.project.routes)
    const fetchFindings = [...ctx.project.sourceFindings.fetches]
      .sort(bySite)
      .map((finding) =>
        typedClientDiagnostic(
          finding,
          FETCH_HINT,
          "own-API fetch",
          ownFetchSuggestion(finding, routes),
        ),
      )
    const streamFindings = [...ctx.project.sourceFindings.streams]
      .sort(bySite)
      .map((finding) =>
        typedClientDiagnostic(finding, STREAM_HINT, "own-API stream", ownStreamSuggestion()),
      )
    return [...fetchFindings, ...streamFindings].sort(
      (a, b) => codeUnitOrder(a.file ?? "", b.file ?? "") || (a.line ?? 0) - (b.line ?? 0),
    )
  },
}

const removedImportRule: CheckRule = {
  code: LEGACY_RULE_CODES["removed-import"]!,
  title: TITLES["removed-import"]!,
  async scan(ctx) {
    return [...ctx.project.sourceFindings.removedImports].sort(bySite).map((finding) => {
      const moved = movedExportSites(finding.snippet)[0]
      if (moved !== undefined) {
        const names = moved.moved.map((binding) => `\`${binding.split(/\s+/)[0]}\``).join(", ")
        return legacyDiagnostic("removed-import", {
          severity: "error",
          file: finding.file,
          line: finding.line,
          message: `${finding.snippet} - ${names} moved from "${moved.from}" to "${moved.to}"`,
          fix: `import ${names} from "${moved.to}" - \`nifra fix --code NF-C005\` rewrites it`,
          recipe: { recipe: "imports.moved-export", command: "nifra fix --code NF-C005" },
        })
      }
      const entry = REMOVED_IMPORTS.find(
        (candidate) =>
          finding.snippet.includes(`"${candidate.specifier}`) ||
          finding.snippet.includes(`'${candidate.specifier}`),
      )
      const replacement = entry?.replacement ?? "see the changelog"
      return legacyDiagnostic("removed-import", {
        severity: "error",
        file: finding.file,
        line: finding.line,
        message: `${finding.snippet} - removed in nifra ${entry?.since ?? "2.0"}: ${replacement}`,
        fix: replacement,
      })
    })
  },
}

const untypedClientRule: CheckRule = {
  code: LEGACY_RULE_CODES["untyped-client"]!,
  title: TITLES["untyped-client"]!,
  async scan(ctx) {
    return [...ctx.project.sourceFindings.untypedClients].sort(bySite).map((finding) =>
      legacyDiagnostic("untyped-client", {
        severity: "error",
        file: finding.file,
        line: finding.line,
        message: `${finding.snippet} - ${UNTYPED_CLIENT_HINT}`,
        fix: UNTYPED_CLIENT_HINT,
        suggestion: untypedClientSuggestion(finding),
      }),
    )
  },
}

const serverOnlyImportRule: CheckRule = {
  code: LEGACY_RULE_CODES["server-only-import"]!,
  title: TITLES["server-only-import"]!,
  async scan(ctx) {
    const inWebApp = createWebAppProbe(ctx.root)
    const findings: Diagnostic[] = []
    // No component module got a receipt, so each is judged as an ordinary import: say why.
    const components = ctx.project.check.componentCheckUnsupported
    if (components !== undefined)
      findings.push(unsupportedTypeScriptDiagnostic(components.version, components.message))
    for (const finding of [...ctx.project.importGraph].sort(bySite)) {
      const chain = finding.chain
      const sink = chain[chain.length - 1] ?? finding.specifier
      const dir = finding.file.slice(0, Math.max(finding.file.lastIndexOf("/"), 0))
      const found = legacyDiagnostic("server-only-import", {
        severity: "error",
        file: finding.file,
        line: finding.line,
        message: (inWebApp(dir) ? (text: string) => text : withApiKindHint)(
          `${finding.snippet} - server-only "${sink}" reaches the browser bundle via ${chain.join(" → ")}${finding.fallback ? " (direct edge - couldn't resolve the transitive chain precisely)" : ""}; ${SERVER_IMPORT_HINT}`,
        ),
        fix: SERVER_IMPORT_HINT,
        chain,
        modules: finding.modules,
        suggestion: serverImportSuggestion(finding.specifier, chain, finding.fallback),
      })
      findings.push(found)
    }
    return findings
  },
}

const interpolatedSqlRule: CheckRule = {
  code: LEGACY_RULE_CODES["interpolated-sql"]!,
  title: TITLES["interpolated-sql"]!,
  async scan(ctx) {
    const findings: Diagnostic[] = []
    if (ctx.project.check.unsupportedTypeScriptVersion !== undefined) {
      findings.push(unsupportedTypeScriptDiagnostic(ctx.project.check.unsupportedTypeScriptVersion))
    } else if (!ctx.project.check.sqlCompilerAvailable) {
      findings.push(
        legacyDiagnostic("interpolated-sql", {
          severity: "warning",
          message: SQL_COMPILER_MISSING_HINT,
          fix: SQL_COMPILER_MISSING_HINT,
          suggestion: {
            kind: "command",
            title: "Install TypeScript so the SQL rule can run",
            // Keep the one-element command array used by the legacy renderer for exact output.
            command: ["bun add -d typescript"],
          },
        }),
      )
    }
    for (const finding of [...ctx.project.sourceFindings.interpolatedSql].sort(bySite)) {
      if (finding.expected !== undefined) {
        findings.push(
          legacyDiagnostic("interpolated-sql", {
            severity: "info",
            file: finding.file,
            line: finding.line,
            message: `${finding.snippet} - interpolated SQL is expected here`,
            evidence: [`nifra-expect NF-C006: ${finding.expected}`],
          }),
        )
        continue
      }
      findings.push(
        legacyDiagnostic("interpolated-sql", {
          severity: "error",
          file: finding.file,
          line: finding.line,
          message: `${finding.snippet} - ${INTERPOLATED_SQL_HINT}`,
          fix: "bind the value as a parameter instead of interpolating it into the statement",
          suggestion: {
            kind: "manual",
            title: "Bind the value instead of interpolating it",
            steps: [
              "Replace the interpolation with a placeholder your driver understands (`?` for SQLite/MySQL, `$1` for Postgres).",
              "Pass the value as an argument alongside the statement, so the driver binds it.",
              `Or switch to the driver's tagged template (sql\`… ${SQL_INTERPOLATION_EXAMPLE} …\`): the tag receives substitutions separately and binds them.`,
              "An identifier that genuinely cannot be bound (a table or column name) must be checked against an allowlist you control, never taken from the request.",
              "If the statement is dynamic but every value is already bound (generating `($1),($2),…` for a batch insert), mark it with a `// nifra-expect NF-C006: <reason>` comment on the line above - the reason is required.",
            ],
          },
        }),
      )
    }
    return findings
  },
}

const responseRouteRule: CheckRule = {
  code: LEGACY_RULE_CODES["response-route"]!,
  title: TITLES["response-route"]!,
  async scan(ctx) {
    return [...ctx.project.sourceFindings.responseRoutes].sort(bySite).map((finding) =>
      legacyDiagnostic("response-route", {
        severity: "warning",
        file: finding.file,
        line: finding.line,
        message: `${finding.snippet} - ${RESPONSE_ROUTE_HINT}`,
        fix: RESPONSE_ROUTE_HINT,
        suggestion: responseRouteSuggestion(),
      }),
    )
  },
}

function copyLines(finding: DuplicateInstallFinding): string[] {
  return finding.copies.map(
    (copy) =>
      `${finding.package}@${copy.version} at ${copy.absolutePath ?? copy.path} - pulled in by ${copy.importers.join(", ")}${copy.links === undefined ? "" : ` through the symlink ${copy.links.join(", ")}`}`,
  )
}

const provenanceSteps = (group: readonly DuplicateInstallFinding[]): string[] =>
  group.flatMap((finding) =>
    finding.provenance === undefined
      ? []
      : [
          `Planted links${group.length === 1 ? "" : ` (${finding.package})`}: ${finding.provenance} Try this before the fixes below.`,
        ],
  )

/** One fix for duplicates that share a cause and topology, so a linked sibling repository that
 * duplicates every package reads as one finding instead of one paragraph per package. */
function duplicateSuggestion(group: readonly DuplicateInstallFinding[]): DiagnosticSuggestion {
  const names = group.map((finding) => `"${finding.package}"`).join(", ")
  return {
    kind: "manual",
    title:
      group.length === 1
        ? `Resolve ${group[0]?.package} to one loaded copy`
        : `Resolve each of ${group.length} packages to one loaded copy`,
    diff: [
      "package.json:",
      `  "nifra": { "singleCopy": [${names}] }`,
      "bunfig.toml:",
      `  preload = ["${SINGLE_COPY_REGISTER_SPECIFIER}"]`,
      "  [test]",
      `  preload = ["${SINGLE_COPY_REGISTER_SPECIFIER}"]`,
    ].join("\n"),
    steps: [
      ...group.flatMap(copyLines).map((line) => `Copy: ${line}`),
      ...provenanceSteps(group),
      "Fix 1 - deduplicate: align workspace dependency and peer ranges on one compatible version, remove stale nested installs, and reinstall from the workspace root so every importer resolves one physical copy.",
      "Fix 2 - declare single-copy: apply the package.json and bunfig.toml config printed above; nifra then rewrites every duplicate to this app's copy.",
      "Re-run `nifra check`; the gate stays failing until one fix lands.",
    ],
  }
}

/** A version skew has one fix, one version: a singleCopy declaration never redirects across versions. */
function skewSuggestion(group: readonly DuplicateInstallFinding[]): DiagnosticSuggestion {
  const newest = group
    .flatMap((finding) => finding.versions)
    .reduce<string | undefined>(
      (best, version) =>
        best === undefined || compareSemverSpec(version, best) > 0 ? version : best,
      undefined,
    )
  const align = group.every((finding) => isFixedGroup(finding.package))
    ? `Upgrade each install that is behind to one nifra version (the newest here is ${newest}): \`nifra upgrade ${newest}\` in this app, and in a linked repository on its own, then install in each.`
    : "Align dependency and peer ranges on one version in every install root that carries a copy, then install in each."
  return {
    kind: "manual",
    title:
      group.length === 1
        ? `Install ${group[0]?.package} at one version`
        : `Install each of ${group.length} packages at one version`,
    steps: [
      ...group.flatMap(copyLines).map((line) => `Copy: ${line}`),
      ...provenanceSteps(group),
      align,
      "A singleCopy declaration does not cover this: it only collapses copies of one version.",
      "Re-run `nifra check`; the gate stays failing until every copy is at one version.",
    ],
  }
}

function duplicateDiagnostic(group: readonly DuplicateInstallFinding[]): Diagnostic | undefined {
  const first = group[0]
  if (first === undefined) return undefined
  const context = `${first.topology === undefined ? "" : `. Topology: ${first.topology}`}${first.scope === undefined ? "" : `. Scope: ${first.scope}`}`
  const skew = first.cause === "version-skew"
  const names = group.map((finding) => finding.package)
  return legacyDiagnostic(skew ? "version-skew" : "duplicate-install", {
    severity: "error",
    message:
      group.length === 1
        ? `${first.package} identity preflight found ${first.cause} - ${first.explanation}${context}`
        : `${group.length} packages share one identity preflight finding, ${first.cause} - ${names.join(", ")} ${skew ? "each resolve to multiple versions and physical paths" : "are each loaded from more than one physical path"}, so module state and symbols are not shared${context}`,
    fix:
      group.length === 1 || skew
        ? first.remediation
        : `Deduplicate so each resolves to a single physical path, or declare them single-copy: add "nifra": { "singleCopy": [${names.map((name) => `"${name}"`).join(", ")}] } to package.json and preload "${SINGLE_COPY_REGISTER_SPECIFIER}" from bunfig.toml.`,
    evidence: group.flatMap(copyLines),
    suggestion: skew ? skewSuggestion(group) : duplicateSuggestion(group),
  })
}

/**
 * The identity preflight's findings of one cause as diagnostics. Duplicates with one cause and one
 * layout (every package a linked sibling repo installs again) have one fix, so they are one finding;
 * `identityPreflight` in --json keeps each package.
 */
function identityDiagnostics(
  ctx: RuleContext,
  cause: DuplicateInstallFinding["cause"],
): readonly Diagnostic[] {
  const doctor = ctx.project.packages.doctor
  if (!doctor.ran) return []
  const groups = new Map<string, DuplicateInstallFinding[]>()
  for (const finding of doctor.duplicateInstalls) {
    if (finding.cause !== cause) continue
    const key = [finding.topology ?? "", finding.scope ?? ""].join("\0")
    groups.set(key, [...(groups.get(key) ?? []), finding])
  }
  return [...groups.values()].flatMap((group) => duplicateDiagnostic(group) ?? [])
}

const doctorRules: readonly CheckRule[] = Object.freeze([
  {
    code: LEGACY_RULE_CODES["undeclared-dependency"]!,
    title: TITLES["undeclared-dependency"]!,
    async scan(ctx: RuleContext) {
      const doctor = ctx.project.packages.doctor
      if (!doctor.ran) return []
      return doctor.findings.map((finding) =>
        legacyDiagnostic("undeclared-dependency", {
          severity: "error",
          file: finding.file,
          line: finding.line,
          message: `imports ${finding.package} which is not declared in package.json - ${UNDECLARED_DEP_HINT}`,
          fix: `add ${finding.package} to package.json dependencies`,
          suggestion: {
            kind: "command",
            title: `Declare ${finding.package} in package.json`,
            command: ["bun", "add", finding.package],
          },
        }),
      )
    },
  },
  {
    code: LEGACY_RULE_CODES["duplicate-install"]!,
    title: TITLES["duplicate-install"]!,
    async scan(ctx: RuleContext) {
      return identityDiagnostics(ctx, "duplicate-path")
    },
  },
  // Its own code so a severity override that quiets same-version duplicates never quiets a skew,
  // which no declaration can cover.
  {
    code: LEGACY_RULE_CODES["version-skew"]!,
    title: TITLES["version-skew"]!,
    async scan(ctx: RuleContext) {
      return identityDiagnostics(ctx, "version-skew")
    },
  },
  {
    code: LEGACY_RULE_CODES["stale-workspace-dist"]!,
    title: TITLES["stale-workspace-dist"]!,
    async scan(ctx: RuleContext) {
      const doctor = ctx.project.packages.doctor
      if (!doctor.ran) return []
      return doctor.staleDists.map((finding) => {
        const rebuild =
          finding.buildScript === undefined
            ? `${finding.packageDir} declares no build script - build it the way that package expects`
            : `cd ${finding.packageDir} && bun run ${finding.buildScript}   (or \`nifra fix --code NF-C010\`)`
        return legacyDiagnostic("stale-workspace-dist", {
          severity: "warning",
          message: finding.missing
            ? `${finding.package} was never built - ${finding.distFile} is missing, but its export map serves it to Vite SSR/node consumers while Bun reads src - ${rebuild}`
            : `${finding.package} has a stale build artifact - ${finding.behindSeconds}s older than ${finding.sourceFile}, and Vite SSR/node consumers read the artifact while Bun reads src - ${rebuild}`,
          fix: rebuild,
          evidence: [finding.package, finding.distFile, finding.sourceFile, finding.packageDir],
          suggestion: {
            kind: "manual",
            title: `Rebuild ${finding.package}`,
            steps: [
              rebuild,
              "Only workspace-linked installs drift; npm tarballs are immutable and never flagged.",
            ],
          },
        })
      })
    },
  },
])

/** Read from the doctor result check already collected; it spawns nothing and edits nothing. */
const versionDriftRule: CheckRule = {
  code: "NF-D002",
  title: "Mixed nifra versions",
  async scan(ctx) {
    const drift = ctx.project.packages.doctor.versionDrift
    if (drift === undefined) return []
    return [
      diagnostic({
        code: "NF-D002",
        severity: "info",
        message: versionDriftMessage(drift),
        evidence: drift.versions.map(({ version }) => version),
        fix: { recipe: "upgrade.align-versions", command: `nifra upgrade ${drift.highest}` },
        verify: "nifra doctor",
      }),
    ]
  },
}

/** Read from the doctor result check already collected, like {@link versionDriftRule}. */
const staleLinkLockRule: CheckRule = {
  code: "NF-D003",
  title: "Stale file: dependencies in bun.lock",
  async scan(ctx) {
    const stale = ctx.project.packages.doctor.staleLinkLocks
    if (stale === undefined) return []
    return [
      diagnostic({
        code: "NF-D003",
        severity: "warn",
        file: stale.lock,
        message: staleLinkLockMessage(stale),
        evidence: stale.entries.map((entry) => `${entry.package} (file:${entry.path})`),
        fix: { recipe: "lock.refresh-file-links", command: linkLockUpdate(stale.entries) },
        verify: "nifra doctor",
      }),
    ]
  },
}

const pipelineRule: CheckRule = {
  code: LEGACY_RULE_CODES.pipeline!,
  title: TITLES.pipeline!,
  async scan(ctx) {
    return (ctx.project.packages.doctor.pipeline?.findings ?? []).map((finding) =>
      legacyDiagnostic(
        "pipeline",
        (() => {
          const obj: {
            message: string
            fix: string
            suggestion: { kind: "manual"; title: string; steps: string[] }
            line?: number
            severity: "error" | "warning"
            file: string
          } = {
            severity: finding.severity,
            file: finding.file,
            message: finding.message,
            fix: finding.fix,
            suggestion: { kind: "manual", title: finding.fix, steps: [PIPELINE_DOC_HINT] },
          }
          if (!(finding.line === undefined)) obj.line = finding.line
          return obj
        })(),
      ),
    )
  },
}

const serverManifestRule: CheckRule = {
  code: LEGACY_RULE_CODES["server-manifest-drift"]!,
  title: TITLES["server-manifest-drift"]!,
  async scan(ctx) {
    return ctx.project.packages.manifestDrift.map((finding) => {
      const parts: string[] = []
      if (finding.missing.length > 0)
        parts.push(`missing from manifest: ${finding.missing.join(", ")}`)
      if (finding.extra.length > 0) parts.push(`stale in manifest: ${finding.extra.join(", ")}`)
      return legacyDiagnostic("server-manifest-drift", {
        severity: "error",
        file: finding.file,
        message: `${finding.file} drifted from routes/ (${parts.join("; ")}) - ${MANIFEST_DRIFT_HINT}`,
        fix: MANIFEST_DRIFT_HINT,
        evidence: [...finding.missing, ...finding.extra],
        suggestion: {
          kind: "manual",
          title: "Regenerate the committed server manifest",
          steps: [
            "Re-run your build (`nifra build --target <t>` or your build script) - it regenerates server-manifest.ts from the current routes/.",
            "Commit the updated server-manifest.ts.",
          ],
        },
      })
    })
  },
}

function capabilityContext(ctx: RuleContext):
  | {
      readonly config: AssuranceConfig
      readonly project?: CapabilityProjectReport
      readonly routeAssurance?: AssuranceReport
      readonly evidence?: ProjectEvidenceSnapshot
    }
  | undefined {
  const assurance = ctx.project.policies.assurance
  if (assurance === undefined || !assurance.present || assurance.error !== undefined)
    return undefined
  if (assurance.config === undefined) return undefined
  const obj: {
    evidence?: ProjectEvidenceSnapshot
    routeAssurance?: AssuranceReport
    project?: CapabilityProjectReport
    config: AssuranceConfig
  } = {
    config: assurance.config,
  }
  if (!(assurance.capability === undefined)) obj.project = assurance.capability
  if (!(assurance.routeAssurance === undefined)) obj.routeAssurance = assurance.routeAssurance
  if (!(assurance.evidence === undefined)) obj.evidence = assurance.evidence
  return obj
}

const capabilityAssuranceRule: CheckRule = {
  code: LEGACY_RULE_CODES["capability-assurance"]!,
  title: TITLES["capability-assurance"]!,
  async scan(ctx) {
    const context = capabilityContext(ctx)
    const project = context?.project
    const config = context?.config
    if (project === undefined || config?.capabilities === undefined) return []
    const findings: Diagnostic[] = []
    for (const finding of project.report.findings) {
      const violation =
        finding.code === "forbidden-effect-import"
          ? project.violations.find(
              (candidate) => candidate.method === finding.method && candidate.path === finding.path,
            )
          : undefined
      const truncation =
        finding.code === "provenance-truncated"
          ? project.truncations.find(
              (candidate) => candidate.method === finding.method && candidate.path === finding.path,
            )
          : undefined
      const seamFix =
        finding.code === "unmatched-provenance-seam"
          ? "Write the seam exactly as the code imports it, or delete the rule."
          : undefined
      const mountFix =
        finding.code === "opaque-mount-undeclared"
          ? 'merge() a nifra server() instead of mounting it, or add { opaque: "<why it cannot be analyzed>" } to the mount.'
          : undefined
      const ownFix = seamFix ?? mountFix
      findings.push(
        legacyDiagnostic("capability-assurance", {
          severity: "error",
          ...(violation === undefined
            ? truncation === undefined
              ? {}
              : { chain: truncation.chain }
            : { file: violation.module, chain: violation.chain }),
          message: `${finding.message}${ownFix === undefined ? ` - ${CAPABILITY_HINT}` : ""}`,
          fix: ownFix ?? CAPABILITY_HINT,
          suggestion:
            mountFix !== undefined
              ? {
                  kind: "manual",
                  title: "Analyze the mounted routes, or state why they cannot be",
                  steps: [
                    "If the child is a nifra server() you own, merge() it so its routes join the analyzed app.",
                    'If its effects live in code nifra cannot follow (a handler closure from another package), add { opaque: "<reason>" } to the mount.',
                    "A declared opaque mount is listed as a known gap on every run; it no longer fails assurance.",
                  ],
                }
              : seamFix === undefined
                ? {
                    kind: "manual",
                    title: "Restore declared effect provenance",
                    steps: [
                      "Route effectful work through an import listed in capabilities.provenance.imports.",
                      "Declare the exact capability token on the route; do not widen unrelated routes in the same file.",
                      "For domain writes, add the adapter the capability definition requires: `schema.idempotency` for the `request` tier, `.use(durableCommand({ journal }))` from @nifrajs/middleware for the `durable` tier.",
                      "Run `nifra capabilities snapshot` only after assurance passes, then review the lockfile diff.",
                    ],
                  }
                : {
                    kind: "manual",
                    title: "Point the provenance rule at a module that exists",
                    steps: [
                      "Copy the specifier from the import statement itself - it is matched as written, with no extension or index resolution.",
                      "Use a trailing `/*` when the seam is a directory of modules (`@myorg/db/*`).",
                      "For a routeModules entry, give the project-relative path of the file that implements the route.",
                      "Delete the rule if the seam it governed is gone; leaving it in place proves nothing.",
                    ],
                  },
        }),
      )
    }
    return findings
  },
}

const manifestRule: CheckRule = {
  code: LEGACY_RULE_CODES["manifest-drift"]!,
  title: TITLES["manifest-drift"]!,
  async scan(ctx) {
    const context = capabilityContext(ctx)
    if (context === undefined || context.config.manifest === undefined) return []
    const { config, project, routeAssurance: knownAssurance } = context
    const capabilityReport = project?.report
    let assurance = knownAssurance
    let evidence = context.evidence
    try {
      if (assurance === undefined) {
        const { evaluateRouteAssurance } = await import("@nifrajs/core/assurance")
        assurance = evaluateRouteAssurance(
          config.source,
          config.policy,
          (() => {
            const obj: {
              definitions?: readonly import("@nifrajs/core/capabilities").CapabilityDefinition[]
            } = {}
            if (!(config.capabilities === undefined))
              obj.definitions = config.capabilities.definitions
            return obj
          })(),
        )
      }
      evidence ??= snapshotProjectEvidence(
        config.source,
        (() => {
          const obj: {
            capabilities?: import("@nifrajs/core/capabilities").CapabilityAssuranceReport
            assurance: AssuranceReport
          } = {
            assurance,
          }
          if (!(capabilityReport === undefined)) obj.capabilities = capabilityReport
          return obj
        })(),
      )
      const manifest = config.manifest
      if (manifest === undefined) return []
      const path = resolve(ctx.root, manifest.path ?? "nifra.manifest.json")
      let message: string | undefined
      if (!assurance.ok || (capabilityReport !== undefined && !capabilityReport.ok)) {
        message =
          "the configured assurance policy is failing, so a trusted manifest cannot be built"
      } else if (!existsSync(path)) {
        message = "the configured trust manifest is missing"
      } else {
        try {
          const { buildNifraManifest, parseNifraManifest, serializeNifraManifest } = await import(
            "@nifrajs/core/manifest"
          )
          const current = await buildNifraManifest(
            (() => {
              const obj: {
                capabilities?: import("@nifrajs/core/capabilities").CapabilityAssuranceReport
                evidence: ProjectEvidenceSnapshot
                assurance: AssuranceReport
              } = {
                evidence,
                assurance,
              }
              if (!(capabilityReport === undefined)) obj.capabilities = capabilityReport
              return obj
            })(),
          )
          const storedText = await Bun.file(path).text()
          const stored = await parseNifraManifest(storedText, path)
          const expectedText = `${serializeNifraManifest(current)}\n`
          if (storedText !== expectedText || stored.contentHash !== current.contentHash) {
            message = "the configured trust manifest does not match live route reflection"
          }
        } catch (error) {
          message = `the configured trust manifest is invalid: ${error instanceof Error ? error.message : String(error)}`
        }
      }
      if (message === undefined) return []
      return [
        legacyDiagnostic("manifest-drift", {
          severity: "error",
          file: path,
          message: `${message} - ${TRUST_MANIFEST_DRIFT_HINT}`,
          fix: TRUST_MANIFEST_DRIFT_HINT,
          suggestion: {
            kind: "command",
            title: "Regenerate the signed-manifest input artifact",
            command: ["nifra", "manifest", "emit"],
            steps: [
              "Review the route, assurance, capability, and classification delta before committing it.",
            ],
          },
        }),
      ]
    } catch {
      // A config-load failure is owned and reported by capability-config. Do not duplicate it as a
      // manifest failure, because there is no trustworthy input from which to compare a manifest.
      return []
    }
  },
}

const capabilityConfigRule: CheckRule = {
  code: LEGACY_RULE_CODES["capability-config"]!,
  title: TITLES["capability-config"]!,
  async scan(ctx) {
    const assurance = ctx.project.policies.assurance
    if (assurance === undefined || !assurance.present) return []
    if (assurance.error === undefined && assurance.config !== undefined) return []
    const error = assurance.error
    return [
      legacyDiagnostic("capability-config", {
        severity: "error",
        file: "nifra.assurance.ts",
        message: `capability assurance config could not be evaluated: ${error instanceof Error ? error.message : String(error ?? "configuration unavailable")}`,
        suggestion: {
          kind: "manual",
          title: "Repair the assurance config",
          steps: [
            "Ensure nifra.assurance.ts default-exports defineAssuranceConfig({ source, policy, capabilities }).",
            "Fix configuration/import errors; the provenance firewall fails closed when its policy cannot load.",
          ],
        },
      }),
    ]
  },
}

const checkConfigRule: CheckRule = {
  code: LEGACY_RULE_CODES["check-config"]!,
  title: TITLES["check-config"]!,
  async scan(ctx) {
    const { checkConfigError, checkConfigWarnings } = ctx.project.check
    const findings: Diagnostic[] = []
    if (checkConfigError !== undefined) {
      findings.push(
        legacyDiagnostic("check-config", {
          severity: "warning",
          file: "nifra.check.json",
          message: `nifra.check.json could not be parsed (${checkConfigError}) - its external-mount allowlist was ignored`,
          fix: "Fix the JSON syntax in nifra.check.json",
        }),
      )
    }
    for (const warning of checkConfigWarnings) {
      findings.push(
        legacyDiagnostic("check-config", {
          severity: "warning",
          file: "nifra.check.json",
          message: `nifra.check.json: ${warning}`,
          fix: "Fix the entry in nifra.check.json",
        }),
      )
    }
    return findings
  },
}

const contractRule: CheckRule = {
  code: LEGACY_RULE_CODES["contract-drift"]!,
  title: TITLES["contract-drift"]!,
  async scan(ctx) {
    const { trackedStore } = ctx.project.check.contracts
    const store =
      trackedStore === undefined
        ? []
        : [
            legacyDiagnostic("contract-drift", {
              severity: "error",
              message: trackedStore,
              includeCode: true,
              // `nifra fix` picks recipes by code, and a contract snapshot leaves the files tracked.
              noRecipe: true,
              verify: "git ls-files -- ':(glob)**/.blood/**'",
            }),
          ]
    return [...store, ...(await scanContractLock(ctx))]
  },
}

const scanContractLock: CheckRule["scan"] = async (ctx) => {
  const contract = ctx.project.check.contracts
  if (!contract.present) {
    return [
      diagnostic({
        code: LEGACY_RULE_CODES["contract-drift"]!,
        severity: "info",
        message: "no contract lock; run `nifra contracts snapshot` to enable drift detection",
        verify: "nifra contracts snapshot",
      }),
    ]
  }
  // `vacuous` describes the routes as they are now, so it only stands in for drift when the lock has
  // none: a lock whose schemas were all deleted is drift, not an empty contract.
  if (contract.vacuous && contract.error === undefined && contract.diagnostics.length === 0) {
    return [
      diagnostic({
        code: LEGACY_RULE_CODES["contract-drift"]!,
        severity: "info",
        message:
          "no route schemas declared - the trust manifest is vacuous: every contract hash is the empty-schema digest, so drift detection guards nothing. Declare route schemas (body/query/params/response) so the lock has a contract to protect.",
        verify: "nifra check --lints-only",
      }),
    ]
  }
  if (contract.error !== undefined) {
    return [
      legacyDiagnostic("contract-drift", {
        severity: "error",
        message: `contract lock could not be checked: ${contract.error}`,
        includeCode: true,
        verify: "nifra contracts snapshot",
      }),
    ]
  }
  return contract.diagnostics.map((finding) =>
    legacyDiagnostic(
      "contract-drift",
      (() => {
        const obj: {
          message: string
          fix: string
          includeCode: true
          verify: string
          evidence?: string[]
          severity: "error"
        } = {
          severity: "error",
          message: finding.message,
          fix: "run `nifra contracts snapshot` after reviewing the contract change",
          includeCode: true,
          verify: "nifra check --lints-only",
        }
        if (!(finding.route === undefined)) obj.evidence = [finding.route]
        return obj
      })(),
    ),
  )
}

/** Built-in rules that used to be formatted imperatively in check-diagnostics.ts. */
export const legacyRules: readonly CheckRule[] = Object.freeze([
  typecheckRule,
  typedClientRule,
  untypedClientRule,
  serverOnlyImportRule,
  removedImportRule,
  interpolatedSqlRule,
  responseRouteRule,
  ...doctorRules,
  versionDriftRule,
  staleLinkLockRule,
  pipelineRule,
  serverManifestRule,
  manifestRule,
  capabilityAssuranceRule,
  capabilityConfigRule,
  checkConfigRule,
  contractRule,
])
