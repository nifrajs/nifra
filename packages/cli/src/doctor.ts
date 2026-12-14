/**
 * `nifra doctor` - catches the Bun-workspace footgun the typed-client lint can't: a package that's
 * IMPORTED in source but NOT declared in `package.json`. Bun resolves it at runtime (via hoisting or a
 * workspace), so tests pass and `bun install` reports "no changes" - false confidence - yet `tsc` fails
 * and a fresh or standalone install can't resolve it. doctor diffs every bare import specifier against
 * the package's declared dependencies and flags the gap, with a stable `--json` shape for agents/CI.
 *
 * Scope is intentionally per-package: it checks the `package.json` at `cwd`, because a dependency must be
 * declared by the package that imports it (for `tsc` and for that package to install on its own) even
 * when a monorepo would hoist it. Relative paths, runtime builtins (node core, `node:`/`bun:`, `bun`),
 * the package's own name, and tsconfig `paths` aliases are excluded - none of them are npm deps.
 *
 * The diff is against DECLARED dependency sets only; what happens to be installed on disk is never
 * consulted. That is the point: a package pulled in transitively by some other dependency resolves fine
 * locally while no manifest declares it, so resolvability is not evidence of declaration. The scan
 * therefore also covers `*.test.ts`/`*.spec.ts`, which `nifra check` skips - `tsc` compiles them, so an
 * undeclared import there fails a clean `bun install --frozen-lockfile` build just the same.
 */
import { type Dirent, existsSync } from "node:fs"
import { readdir, realpath, stat } from "node:fs/promises"
import { builtinModules } from "node:module"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"
import { discoverRoutes } from "@nifrajs/web/fs"
import {
  collectIdentityParity,
  displayPath,
  type IdentityParityCopy,
  type IdentityParityFinding,
  identityParityBasis,
  resolvedInstalledCopy,
} from "@nifrajs/web/internal/parity"
import {
  codePositionMask,
  IGNORED,
  type SourceFinding,
  stripComments,
  walkSource,
} from "./check-scan.ts"
import {
  type HandBuiltManifest,
  handBuiltManifestMessage,
  handBuiltManifests,
  type ManifestList,
  manifestListsIn,
} from "./hand-built-manifest.ts"
import { collectStaleMcpPins, type StaleMcpPin } from "./init-agents.ts"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { createSpecifierResolver } from "./internal/project-specifiers.ts"
import { isRecord } from "./internal/record.ts"
import {
  bunLockDir,
  type StaleLinkLock,
  staleLinkLockMessage,
  staleLinkLocks,
} from "./lock-links.ts"
import { detectToolingDrift, syncMcpCommand, type ToolingDrift } from "./mcp-root.ts"
import { collectPipelineReport, type PipelineReport } from "./pipeline-report.ts"
import { type ResolvedTarget, resolveTarget } from "./port.ts"
import { isFixedGroup, resolvePackageFrom } from "./upgrade.ts"
import { collectVersionDrift, type VersionDrift, versionDriftMessage } from "./version-drift.ts"
import { buildScriptName } from "./workspace-link.ts"

// Runtime-provided modules that are never an npm dependency: Node core (bare + `node:` form) and Bun's
// own `bun` module. `node:`/`bun:`-prefixed specifiers are filtered in packageOf by prefix.
const BUILTINS: ReadonlySet<string> = new Set<string>([
  ...builtinModules,
  ...builtinModules.map((m) => `node:${m}`),
  "bun",
])

// The four specifier-bearing forms: static import/re-export with a source, side-effect import, dynamic
// import, and CJS require. Anchored with `(?<![.\w$])` so `myimport`/`.import`/`foorequire` never match.
// Comments are stripped before these run (see stripComments) - else a doc-comment usage example would be
// flagged as a real import.
// The clause before `from` is spelled out rather than scanned lazily: a lazy scan restarts at every
// `export const` line and is quadratic on a long module with no string literal.
const IMPORT_PATTERNS: readonly RegExp[] = [
  /(?<![.\w$])(?:import|export)\b\s*(?:type\b\s*)?(?:[\w$]+\s*,?\s*)?(?:\*\s*(?:as\b\s*[\w$]+\s*)?|\{[^{}'"]*\}\s*)?from\s*['"]([^'"]+)['"]/g,
  /(?<![.\w$])import\s+['"]([^'"]+)['"]/g,
  /(?<![.\w$])import\s*\(\s*['"]([^'"]+)['"]/g,
  /(?<![.\w$])require\s*\(\s*['"]([^'"]+)['"]/g,
]

const NPM_PACKAGE_NAME = /^(?:@[A-Za-z0-9._-]+\/)?[A-Za-z0-9._-]+$/
const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const

const isNpmPackageName = (name: string): boolean =>
  NPM_PACKAGE_NAME.test(name) &&
  name.split("/").every((part) => part !== "" && part !== "." && part !== "..")

/**
 * Resolve an import specifier to the npm package name it would install as, or `undefined` when it isn't
 * an npm dependency at all (a relative/absolute path, a runtime builtin, or a malformed scope like the
 * `@/…` path-alias convention). `@scope/name/sub` → `@scope/name`; `name/sub` → `name`.
 */
export function packageOf(spec: string): string | undefined {
  if (spec === "" || spec.startsWith(".") || spec.startsWith("/")) return undefined
  if (spec.startsWith("node:") || spec.startsWith("bun:")) return undefined
  if (spec.startsWith("@")) {
    const [scope, name] = spec.split("/")
    if (!scope || scope === "@" || !name) return undefined // `@/alias`, `@foo` - not a real package
    const pkg = `${scope}/${name}`
    return isNpmPackageName(pkg) ? pkg : undefined
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
  const name = spec.split("/")[0] as string
  if (!isNpmPackageName(name)) return undefined
  return BUILTINS.has(name) ? undefined : name
}

/** Build a predicate matching tsconfig `paths` aliases (e.g. `@/*`, `~/utils`), which resolve to local
 * source, not npm packages - so doctor must not flag them. */
export function aliasMatcher(
  paths: Readonly<Record<string, unknown>> | undefined,
): (spec: string) => boolean {
  const prefixes = Object.keys(paths ?? {})
    .map((k) => k.replace(/\/?\*$/, ""))
    .filter((p) => p !== "")
  return (spec) => prefixes.some((p) => spec === p || spec.startsWith(`${p}/`))
}

/**
 * Scan one file for bare imports whose resolved package is neither `declared` nor a path `alias`. Pure +
 * line-accurate. Deduped per (package, line): the `snippet` carries the undeclared package name.
 */
export function scanUndeclaredImports(
  file: string,
  content: string,
  declared: ReadonlySet<string>,
  isAlias: (spec: string) => boolean,
): SourceFinding[] {
  const out: SourceFinding[] = []
  const seen = new Set<string>()
  const code = stripComments(content) // so doc-comment usage examples aren't read as real imports
  const positions = codePositionMask(content)
  for (const rx of IMPORT_PATTERNS) {
    rx.lastIndex = 0
    for (let m = rx.exec(code); m !== null; m = rx.exec(code)) {
      // The specifier regex must run over quoted literals, but its import/require token must begin in
      // executable code. Otherwise documentation and code-generator strings look like real imports.
      if (positions[m.index] === " ") continue
      const spec = m[1] ?? ""
      if (isAlias(spec)) continue
      const pkg = packageOf(spec)
      if (pkg === undefined || declared.has(pkg)) continue
      const line = content.slice(0, m.index).split("\n").length
      const key = `${pkg}@${line}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ file, line, snippet: pkg })
    }
  }
  return out.sort((a, b) => a.line - b.line || codeUnitOrder(a.snippet, b.snippet))
}

export interface DoctorFinding {
  readonly file: string
  readonly line: number
  /** The undeclared package name - add it to `package.json` dependencies. */
  readonly package: string
}

export interface DoctorResult {
  readonly ok: boolean
  /** `false` when no `package.json` was found at cwd - doctor can't run (reported, not a crash). */
  readonly ran: boolean
  readonly findings: readonly DoctorFinding[]
  /** Packages that resolve to more than one physical install across this workspace. */
  readonly duplicateInstalls: readonly DuplicateInstallFinding[]
  /**
   * Duplicate installs the app declared single-copy (`"nifra": { "singleCopy": [...] }`), which nifra
   * collapses to one copy at resolve time. Reported so the topology stays visible, never folded into
   * `ok`: the copies exist on disk but cannot both load. Absent on an older result shape.
   */
  readonly deduplicatedInstalls?: readonly DuplicateInstallFinding[]
  /**
   * Which tree the identity scan actually looked at, in the same words the build/dev preflight uses.
   * Both run the same seam now; printing the basis is what lets a reader confirm that instead of
   * having to trust it. Absent on an older result shape.
   */
  readonly identityBasis?: string
  /**
   * The identity scan stopped at the workspace-enumeration cap, so "no duplicates" means "none in the
   * part that was scanned". Never folded into `ok` - a huge workspace is not a defect - but it is
   * always printed, because an unqualified clean bill from a partial scan is the failure mode this
   * whole report exists to avoid.
   */
  readonly identityScanTruncated?: boolean
  /** Workspace-linked deps whose `default`-condition artifact lags their `bun`-condition source.
   * Advisory (never folded into `ok`): while actively editing a linked package its dist is always
   * momentarily behind - the finding matters when a dev server starts against it. */
  readonly staleDists: readonly StaleDistFinding[]
  /**
   * The running CLI is a different feature version than the `@nifrajs/cli` (or `@nifrajs/core`) the
   * project installs. Advisory (never folded into `ok`): a stale global/bunx binary answering about a
   * project it does not match is an environment problem, not a defect in the project - but every
   * answer it gives (types, checks, docs) reads as authoritative. Present only when `cliVersion` was
   * supplied and the feature versions disagree. Computed by {@link detectToolingDrift}.
   */
  readonly toolingDrift?: ToolingDrift
  /**
   * More than one version of the fixed release group across pins, installs and the running CLI.
   * Advisory (never folded into `ok`); its fix is `nifra upgrade <highest>`. Computed by
   * {@link collectVersionDrift}.
   */
  readonly versionDrift?: VersionDrift
  /**
   * `buildManifest(...)` calls whose spelled-out file list reaches a page but not its backend half, so
   * that page runs without its loader, action and guards. Advisory (never folded into `ok`).
   */
  readonly handBuiltManifests?: readonly HandBuiltManifest[]
  /**
   * Agent files whose MCP launch pins an `@nifrajs/cli` other than the one the project installs, so
   * the agent's server answers for a release the code no longer builds with. Advisory (never folded
   * into `ok`). Present only when at least one file is stale. Computed by {@link collectStaleMcpPins}.
   */
  readonly staleMcpPins?: {
    /** The installed version a pin moves to, or `null` when the project declares `@nifrajs/cli` and
     * the launch should drop its pin. */
    readonly target: string | null
    readonly files: readonly StaleMcpPin[]
  }
  /**
   * `file:` entries of the project's bun.lock whose recorded dependencies the linked package.json no
   * longer declares: Bun 1.4.2 never refreshes them, so it installs a second copy under the linked package.
   * Advisory (never folded into `ok`). `lock` is the lockfile, relative to the project.
   */
  readonly staleLinkLocks?: { readonly lock: string; readonly entries: readonly StaleLinkLock[] }
  /**
   * Route files that export `keepAlive` in an app where nothing names its sign-in cookie: no
   * `identityCookies`, `rotateIdentityEpoch()` or `identityChanged()`, and either no `@nifrajs/auth`,
   * Better Auth or Auth.js dependency or a source file (`renamedIn`: the app's, or one in a wrapper
   * package the app owns) that gives the session cookie a name of its own. A sign-out there may
   * leave the previous visitor's kept pages. Advisory (never folded into `ok`).
   */
  readonly keepAliveIdentity?: { readonly routes: readonly string[]; readonly renamedIn?: string }
  /**
   * Route files that export `keepAlive` in an app that reaches a known auth library only through a
   * package of its own, such as a workspace wrapper (`via`, from the app's dependency down). The
   * runtime still recognizes that library's session cookie by its default name or, for Better Auth,
   * by the `<prefix>.session_token` suffix, so this is information, not a warning.
   */
  readonly keepAliveIdentityCovered?: {
    readonly routes: readonly string[]
    readonly package: string
    readonly via: readonly string[]
  }
  /** Static production-readiness evidence for the selected deploy target. */
  readonly readiness?: DoctorReadiness
  /** The explicit source boundary used by the dependency scan. */
  readonly scanScope?: DoctorScanScope
  /**
   * Which bundler this app's `dev`/`build` phases run on, read statically, plus the config hazards
   * that exist only because there are two. Absent when the directory is not a nifra app.
   *
   * Reported by doctor rather than only by `dev`/`build` because the answer governs how the rest of a
   * project is read - which plugin slot is live, whether `conditions` reach the client bundle, which
   * toolchain compiles a component - and asking for it should not require starting a server.
   */
  readonly pipeline?: PipelineReport
  /** Dependencies written by `--auto-fix` / MCP `autoFix:true`. */
  readonly fixed?: readonly DoctorAppliedFix[]
  /** Findings that were safe to report but not safe to write automatically. */
  readonly skippedFixes?: readonly DoctorSkippedFix[]
}

export interface DoctorScanScope {
  readonly kind: "standalone" | "workspace-production"
  readonly includeTests: boolean
  readonly excluded: readonly string[]
}

export type DoctorReadinessStatus = "configured" | "absent" | "not-applicable"

export interface DoctorReadinessItem {
  readonly id:
    | "request-timeout"
    | "admission"
    | "request-id-tracing"
    | "health-route"
    | "log-redaction"
    | "graceful-lifecycle"
  readonly label: string
  readonly status: DoctorReadinessStatus
  readonly evidence?: string
}

export interface DoctorReadiness {
  readonly target: string
  readonly targetSource: ResolvedTarget["source"] | null
  readonly strict: boolean
  /** True when every applicable rule has static evidence. */
  readonly ok: boolean
  readonly items: readonly DoctorReadinessItem[]
}

export interface DuplicateInstallCopy extends IdentityParityCopy {}
export interface DuplicateInstallFinding extends Omit<IdentityParityFinding, "copies"> {
  readonly copies: readonly DuplicateInstallCopy[]
}

export interface DoctorAppliedFix {
  readonly package: string
  readonly field: "dependencies"
  readonly version: string
  readonly source: "ancestor-package-json" | "installed-package-json"
}

export interface DoctorSkippedFix {
  readonly package: string
  readonly reason: string
  readonly command: readonly string[]
}

/** Read + parse a JSON file, or `undefined` if it's missing/unparseable (doctor degrades, never throws). */
async function readJson(path: string): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await Bun.file(path).text()
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: JSON.parse returns unknown; parsed payload shape is validated by callers/schema
    const parsed = JSON.parse(text) as unknown
    return typeof parsed === "object" && parsed !== null
      ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows validated object value to a string-keyed record for property inspection
        (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined
  }
}

const depNames = (pkg: Record<string, unknown>, field: string): string[] => {
  const deps = pkg[field]
  return typeof deps === "object" && deps !== null
    ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Object.keys returns string[]; keys are known from the typed source object
      Object.keys(deps as Record<string, unknown>)
    : []
}

const MAX_WORKSPACE_IMPORTERS = 2_048
function workspacePatterns(pkg: Record<string, unknown>): string[] {
  const raw = pkg.workspaces
  const entries = Array.isArray(raw)
    ? raw
    : isRecord(raw) && Array.isArray(raw.packages)
      ? raw.packages
      : []
  return entries
    .filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
    .sort()
}

/** Discover package roots declared by npm/Bun's workspace manifest shapes plus nested package
 * boundaries (scaffold templates and benchmark fixtures are commonly real standalone packages even
 * when they are not workspace members). Bounded so a hostile tree cannot make doctor unbounded. */
async function workspaceImporters(
  cwd: string,
  rootPackage: Record<string, unknown>,
  includeNestedPackages = false,
): Promise<Array<{ root: string; package: Record<string, unknown> }>> {
  const manifests = new Set<string>([join(cwd, "package.json")])
  for (const pattern of workspacePatterns(rootPackage)) {
    const packagePattern = `${pattern.replace(/\/$/, "")}/package.json`
    for await (const rel of new Bun.Glob(packagePattern).scan({ cwd, dot: false })) {
      if (rel.split(/[\\/]/).includes("node_modules")) continue
      manifests.add(join(cwd, rel))
      // A pathological workspace pattern should not make doctor unbounded. Duplicate detection is
      // skipped, while the existing source/declaration diagnostic still runs normally.
      if (manifests.size > MAX_WORKSPACE_IMPORTERS) return []
    }
  }
  if (includeNestedPackages) {
    for await (const rel of new Bun.Glob("**/package.json").scan({ cwd, dot: false })) {
      const segments = rel.split(/[\\/]/)
      if (
        segments.some((segment) =>
          ["node_modules", "dist", "build", ".git", ".nifra", ".next", "coverage"].includes(
            segment,
          ),
        )
      ) {
        continue
      }
      manifests.add(join(cwd, rel))
      if (manifests.size > MAX_WORKSPACE_IMPORTERS) return []
    }
  }

  const out: Array<{ root: string; package: Record<string, unknown> }> = []
  for (const manifest of [...manifests].sort()) {
    const pkg = await readJson(manifest)
    if (pkg !== undefined) out.push({ root: dirname(manifest), package: pkg })
  }
  return out
}

interface DoctorPackageScope {
  readonly root: string
  readonly relativeRoot: string
  readonly declared: ReadonlySet<string>
  readonly isAlias: (specifier: string) => boolean
}

const declaredPackages = (pkg: Record<string, unknown>): ReadonlySet<string> => {
  const declared = new Set<string>()
  if (typeof pkg.name === "string") declared.add(pkg.name)
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of depNames(pkg, field)) declared.add(name)
  }
  return declared
}

/** Build per-package declaration scopes for a workspace. Longest roots are first so nested packages
 * own their source; files outside a workspace package remain owned by the root manifest. */
async function doctorPackageScopes(
  cwd: string,
  rootPackage: Record<string, unknown>,
): Promise<readonly DoctorPackageScope[]> {
  const importers = await workspaceImporters(cwd, rootPackage, true)
  const packages = importers.length > 0 ? importers : [{ root: cwd, package: rootPackage }]
  // The nearest tsconfig, read as TypeScript does: comments, trailing commas and `extends` included.
  const resolver = createSpecifierResolver()
  const scopes = packages.map(
    (entry): DoctorPackageScope => ({
      root: entry.root,
      relativeRoot: relative(cwd, entry.root).split("\\").join("/"),
      declared: declaredPackages(entry.package),
      isAlias: aliasMatcher(
        Object.fromEntries(resolver.pathPatterns(entry.root).map((pattern) => [pattern, []])),
      ),
    }),
  )
  return scopes.sort((a, b) => b.relativeRoot.length - a.relativeRoot.length)
}

const scopeForFile = (scopes: readonly DoctorPackageScope[], file: string): DoctorPackageScope =>
  scopes.find(
    (scope) =>
      scope.relativeRoot !== "" &&
      (file === scope.relativeRoot || file.startsWith(`${scope.relativeRoot}/`)),
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to DoctorPackageScope per upstream guard/contract
  ) ?? (scopes.find((scope) => scope.relativeRoot === "") as DoctorPackageScope)

/* Identity-sensitive install resolution is owned by @nifrajs/web/internal/parity. */

/** Find identity-sensitive dependencies that resolve to multiple physical directories. Two copies at
 * the same version still fail: module identity (React hooks, Nifra symbols/registries) is path-based.
 *
 * `cwd` is where the user ran the check; the scan is anchored at the workspace root above it (see
 * The shared parity seam resolves the governing workspace root, while paths are still REPORTED
 * relative to `cwd` so the findings read the way the user's terminal does. */
export async function collectDuplicateInstalls(
  cwd: string,
  rootPackage: Record<string, unknown>,
): Promise<DuplicateInstallFinding[]> {
  return (await collectAllDuplicateInstalls(cwd, rootPackage)).duplicates
}

const asDuplicateInstall = (finding: IdentityParityFinding): DuplicateInstallFinding => ({
  ...finding,
  copies: finding.copies.map((copy): DuplicateInstallCopy => ({ ...copy })),
})

/**
 * Both halves of the identity scan: what still breaks, and what a declaration already collapses -
 * plus the basis they were decided on.
 *
 * The basis travels with the findings because doctor and the build/dev preflight answer the same
 * question, and a reader who gets two answers needs to see which tree each one looked at. They now
 * scan identically (one shared seam, one workspace resolution), so the line is corroboration rather
 * than an excuse - and it is the only way a TRUNCATED scan can be told apart from a clean one.
 */
export async function collectAllDuplicateInstalls(
  cwd: string,
  rootPackage: Record<string, unknown>,
): Promise<{
  readonly duplicates: DuplicateInstallFinding[]
  readonly deduplicated: DuplicateInstallFinding[]
  readonly basis: string
  readonly truncated: boolean
}> {
  const result = await collectIdentityParity(cwd, rootPackage)
  return {
    duplicates: result.findings.map(asDuplicateInstall),
    deduplicated: result.deduplicated.map(asDuplicateInstall),
    basis: identityParityBasis(result),
    truncated: result.truncated,
  }
}

/** A workspace-linked dependency whose build artifact is older than its source. */
export interface StaleDistFinding {
  readonly package: string
  /** Where the linked package actually lives, relative to the doctor root when possible. A workspace
   * link routinely points into a SIBLING repo, so "rebuild it" is not actionable without the path -
   * this is the directory the rebuild runs in. */
  readonly packageDir: string
  /** The package's own build script name (`scripts.build` etc.), or `undefined` when it declares none -
   * then the rebuild cannot be automated and the report says so instead of suggesting a command that
   * would fail. */
  readonly buildScript: string | undefined
  /** The `default`-condition artifact (what Vite's SSR runner, vitest, and node consumers load),
   * relative to the doctor root when possible. `missing: true` means it was never built at all. */
  readonly distFile: string
  readonly missing: boolean
  /** The newest source file under the package's `bun`-condition tree - the proof of staleness. */
  readonly sourceFile: string
  /** How far the artifact lags the newest source, in whole seconds (0 when `missing`). */
  readonly behindSeconds: number
}

/**
 * Resolve one condition through an export-map entry: a string is terminal; an object takes the first
 * key that is the wanted condition or `default` (insertion order, like the runtime), skipping `types`.
 */
function exportTarget(entry: unknown, condition: "bun" | "default"): string | undefined {
  if (typeof entry === "string") return entry
  if (!isRecord(entry)) return undefined
  for (const [key, value] of Object.entries(entry)) {
    if (key === "types") continue
    if (key === condition || key === "default") return exportTarget(value, condition)
  }
  return undefined
}

// Bounded recursive walk for the newest file under a package's source tree. The cap is a runaway
// guard, not a tuning knob - a real `src/` is a few hundred files.
const MAX_SOURCE_FILES = 4_096
async function newestFileUnder(
  dir: string,
): Promise<{ readonly file: string; readonly mtimeMs: number } | undefined> {
  let newest: { file: string; mtimeMs: number } | undefined
  let seen = 0
  const walk = async (current: string): Promise<void> => {
    const entries: Dirent[] = await readdir(current, { withFileTypes: true }).catch(
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to Dirent[], per upstream guard/contract
      () => [] as Dirent[],
    )
    for (const entry of entries) {
      if (seen >= MAX_SOURCE_FILES) return
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
          continue
        await walk(path)
        continue
      }
      if (!entry.isFile()) continue
      seen++
      const s = await stat(path).catch(() => undefined)
      if (s !== undefined && (newest === undefined || s.mtimeMs > newest.mtimeMs))
        newest = { file: path, mtimeMs: s.mtimeMs }
    }
  }
  await walk(dir)
  return newest
}

/**
 * Find workspace-linked dependencies whose `default`-condition artifact (`dist/…`) has fallen behind
 * their `bun`-condition source (`src/…`).
 *
 * The split export map is what makes this a trap: Bun (the build, the tests, the prod binary) reads
 * live source, while Vite's SSR runner and any node consumer read a build artifact nothing in the dev
 * loop regenerates. `dist/` is gitignored, so the drift never shows in a diff - it surfaces as a 500
 * INSIDE framework/shared-package code and reads like an upstream regression. npm-installed copies are
 * immutable and skipped; only symlinked (workspace) installs can drift.
 */
export async function collectStaleWorkspaceDists(
  cwd: string,
  rootPackage: Record<string, unknown>,
): Promise<StaleDistFinding[]> {
  const findings: StaleDistFinding[] = []
  const seen = new Set<string>()
  for (const field of DEPENDENCY_FIELDS) {
    for (const name of depNames(rootPackage, field)) {
      if (seen.has(name)) continue
      seen.add(name)
      // Boundary "" - never matches a real dir, so the upward walk runs to the filesystem root and
      // finds a hoisted copy wherever the install put it.
      const copy = await resolvedInstalledCopy(cwd, "", name)
      // A real (tarball) install lives under node_modules and cannot drift; only a symlink out of the
      // tree - a workspace/link install whose realpath escapes node_modules - has a live `src`.
      if (copy === undefined || copy.path.includes(`${sep}node_modules${sep}`)) continue
      const meta = await readJson(join(copy.path, "package.json"))
      const exportsMap = meta?.exports
      if (!isRecord(exportsMap)) continue
      // Every subpath with a bun→src / default→dist split; the root "." alone would miss the common
      // "deep subpaths only" layout.
      const pairs: Array<{ readonly bun: string; readonly dist: string }> = []
      const entries = Object.keys(exportsMap).some((k) => k.startsWith("."))
        ? Object.entries(exportsMap)
        : // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to Array<[string, unknown]> per upstream guard/contract
          ([[".", exportsMap]] as Array<[string, unknown]>)
      for (const [, entry] of entries) {
        const bun = exportTarget(entry, "bun")
        const dist = exportTarget(entry, "default")
        if (bun !== undefined && dist !== undefined && bun !== dist) pairs.push({ bun, dist })
      }
      if (pairs.length === 0) continue
      // One newest-source probe per package: the bun targets share a source tree (its top directory).
      const sourceDirs = new Set(
        pairs
          .map((p) => p.bun.replace(/^\.\//, "").split("/")[0])
          .filter((d): d is string => d !== undefined && d.length > 0),
      )
      let newest: { file: string; mtimeMs: number } | undefined
      for (const dir of sourceDirs) {
        const candidate = await newestFileUnder(join(copy.path, dir))
        if (candidate !== undefined && (newest === undefined || candidate.mtimeMs > newest.mtimeMs))
          newest = candidate
      }
      if (newest === undefined) continue
      const packageDir = displayPath(cwd, copy.path)
      const buildScript = buildScriptName(meta)
      // Report the package once, anchored on its stalest (or missing) artifact.
      let worst: StaleDistFinding | undefined
      for (const pair of pairs) {
        const distPath = join(copy.path, pair.dist.replace(/^\.\//, ""))
        const distStat = await stat(distPath).catch(() => undefined)
        const finding: StaleDistFinding | undefined =
          distStat === undefined
            ? {
                package: name,
                packageDir,
                buildScript,
                distFile: displayPath(cwd, distPath),
                missing: true,
                sourceFile: displayPath(cwd, newest.file),
                behindSeconds: 0,
              }
            : distStat.mtimeMs < newest.mtimeMs
              ? {
                  package: name,
                  packageDir,
                  buildScript,
                  distFile: displayPath(cwd, distPath),
                  missing: false,
                  sourceFile: displayPath(cwd, newest.file),
                  behindSeconds: Math.round((newest.mtimeMs - distStat.mtimeMs) / 1000),
                }
              : undefined
        if (finding === undefined) continue
        if (
          worst === undefined ||
          (finding.missing && !worst.missing) ||
          finding.behindSeconds > worst.behindSeconds
        )
          worst = finding
      }
      if (worst !== undefined) findings.push(worst)
    }
  }
  return findings.sort((a, b) => codeUnitOrder(a.package, b.package))
}

interface ReadinessSource {
  readonly file: string
  readonly code: string
  readonly source: string
  /** The linked package the file belongs to, when it is not the app's own. */
  readonly via?: string
}

function sourceLineAt(source: string, index: number): number {
  let line = 1
  for (let i = 0; i < index && i < source.length; i++) if (source[i] === "\n") line++
  return line
}

function readinessEvidence(
  files: readonly ReadinessSource[],
  pattern: RegExp,
  source = "code",
): string | undefined {
  for (const file of files) {
    const content = source === "source" ? file.source : file.code
    const match = pattern.exec(content)
    if (match !== null)
      return `${file.file}:${sourceLineAt(content, match.index)}${file.via === undefined ? "" : ` via ${file.via}`}`
  }
  return undefined
}

function readinessSource(file: string, source: string, via?: string): ReadinessSource {
  const code = codePositionMask(source)
  return via === undefined ? { file, source, code } : { file, source, code, via }
}

/**
 * The source of every package the app imports from outside its own tree that is not a registry
 * install (a `file:` or `link:` dependency, a workspace sibling), and of those it imports in turn: a
 * server factory such a package builds is this app's server. nifra's own packages are skipped - they
 * define these settings, they do not apply them.
 */
async function linkedReadinessSources(
  cwd: string,
  files: readonly ReadinessSource[],
): Promise<ReadinessSource[]> {
  let root: string
  try {
    root = await realpath(cwd)
  } catch {
    root = resolve(cwd)
  }
  const visited = new Set<string>([root])
  const linked: ReadinessSource[] = []
  const follow = async (from: string, sources: readonly ReadinessSource[]): Promise<void> => {
    const imported = new Set(
      sources.flatMap((file) =>
        scanUndeclaredImports(file.file, file.source, new Set(), () => false).map(
          (finding) => finding.snippet,
        ),
      ),
    )
    for (const name of [...imported].sort(codeUnitOrder)) {
      if (isFixedGroup(name)) continue
      const path = resolvePackageFrom(from, name)
      if (path === undefined || visited.has(path) || path.split(sep).includes("node_modules"))
        continue
      if (path === root || path.startsWith(root + sep)) continue
      visited.add(path)
      const own: ReadinessSource[] = []
      await walkSource(path, (rel, source) => {
        own.push(readinessSource(displayPath(root, join(path, rel)), source, name))
      })
      linked.push(...own)
      await follow(path, own)
    }
  }
  await follow(root, files)
  return linked
}

/** Read only source shapes used to report production readiness. Values and secrets are never loaded. */
async function collectDoctorReadiness(
  cwd: string,
  opts: { readonly target?: string; readonly strict?: boolean },
  sources?: readonly { file: string; content: string }[],
): Promise<DoctorReadiness> {
  const resolved = await resolveTarget(cwd, opts.target)
  const own: ReadinessSource[] = []
  if (sources === undefined) {
    await walkSource(cwd, (file, source) => {
      own.push(readinessSource(file, source))
    })
  } else {
    for (const { file, content } of sources) {
      if (!IGNORED.test(file)) own.push(readinessSource(file, content))
    }
  }
  // The app's own files first, so a setting it makes itself is the evidence shown.
  const files = [...own, ...(await linkedReadinessSources(cwd, own))]
  const edgeTarget = /^(?:cloudflare|vercel|workers|edge|static)$/.test(resolved?.target ?? "")
  const configured = (
    id: DoctorReadinessItem["id"],
    label: string,
    pattern: RegExp,
    sourcePattern?: RegExp,
  ): DoctorReadinessItem => {
    const evidence = readinessEvidence(files, pattern)
    const routeEvidence =
      evidence === undefined && sourcePattern !== undefined
        ? readinessEvidence(files, sourcePattern, "source")
        : undefined
    const found = evidence ?? routeEvidence
    return found === undefined
      ? { id, label, status: "absent" }
      : { id, label, status: "configured", evidence: found }
  }

  const items: DoctorReadinessItem[] = [
    configured(
      "request-timeout",
      "request timeout or budget",
      /\b(?:requestTimeoutMs|createRequestBudget|admitDeadline)\s*[:(]/,
    ),
    // `admission: controller`, the shorthand `{ admission }` (trailing comma or closing brace), or
    // the documented constructor call - shorthand is the idiomatic form when the controller is an
    // import or module const.
    configured(
      "admission",
      "capacity admission",
      /\badmission\s*[:,}]|\bcreateAdmissionController\s*\(/,
    ),
    configured(
      "request-id-tracing",
      "request id or tracing middleware",
      /\b(?:requestId|tracing)\s*\(/,
    ),
    configured(
      "health-route",
      "health route",
      /\bhealthcheck\s*\(/,
      // Conventional health paths: /health, /healthz (the k8s form healthcheck() is most often
      // configured to serve), /health-check, and the underscore-prefixed variants, each also
      // matching as a prefix (`/health/live`). `/healthy` etc. stay non-matches: the path must end
      // (closing quote) or continue with a segment right after the recognized name.
      /\.(?:get|head)\s*\(\s*["']\/_?health(?:z|-check)?(?:["']|\/)/,
    ),
    // Asserts "a redacting logger is INSTALLED", so only the call forms count: the redacting
    // constructors, or @nifrajs/middleware's `logger()` structured request logger (which logs only
    // method/path/status/duration - nothing redactable). A bare `logger:` property proves nothing:
    // `logger: console` matches it and redacts nothing.
    configured("log-redaction", "log redaction", /\b(?:jsonLogger|redactLogFields|logger)\s*\(/),
    edgeTarget
      ? { id: "graceful-lifecycle", label: "graceful lifecycle", status: "not-applicable" }
      : configured(
          "graceful-lifecycle",
          "graceful lifecycle",
          /\bgracefulSignals\s*:\s*(?:true\b|\{)|\bonStop(?:ping)?\s*\(/,
        ),
  ]
  return {
    target: resolved?.target ?? "unknown",
    targetSource: resolved?.source ?? null,
    strict: opts.strict === true,
    ok: items.every((item) => item.status !== "absent"),
    items,
  }
}

function depRecord(
  pkg: Record<string, unknown>,
  field: string,
): Record<string, unknown> | undefined {
  const deps = pkg[field]
  return isRecord(deps) ? deps : undefined
}

function dependencySpec(pkg: Record<string, unknown>, name: string): string | undefined {
  for (const field of DEPENDENCY_FIELDS) {
    const spec = depRecord(pkg, field)?.[name]
    if (typeof spec === "string" && spec.length > 0) return spec
  }
  return undefined
}

async function ancestorDependencySpec(cwd: string, name: string): Promise<string | undefined> {
  for (let dir = dirname(cwd); ; dir = dirname(dir)) {
    const pkg = await readJson(join(dir, "package.json"))
    if (pkg !== undefined) {
      const spec = dependencySpec(pkg, name)
      if (spec !== undefined) return rebaseDependencySpec(spec, dir, cwd)
    }
    const parent = dirname(dir)
    if (parent === dir) return undefined
  }
}

/**
 * A path spec (`file:packages/x`, `link:../x`, `./vendor/x.tgz`) resolves against the package.json
 * that declares it, so a spec copied from an ancestor is re-pointed to the same target from `cwd`.
 */
function rebaseDependencySpec(spec: string, declaredIn: string, cwd: string): string {
  const protocol = /^(?:file|link|portal):/.exec(spec)?.[0] ?? ""
  const path = spec.slice(protocol.length)
  const relativePath =
    protocol === "" ? /^\.\.?(?:[\\/]|$)/.test(path) : !isAbsolute(path) && !path.startsWith("~")
  if (!relativePath) return spec
  const rebased = relative(cwd, resolve(declaredIn, path)).replaceAll("\\", "/")
  return protocol + (rebased === ".." || rebased.startsWith("../") ? rebased : `./${rebased}`)
}

async function installedPackageSpec(cwd: string, name: string): Promise<string | undefined> {
  if (!isNpmPackageName(name)) return undefined
  const parts = name.split("/")
  for (let dir = cwd; ; dir = dirname(dir)) {
    const meta = await readJson(join(dir, "node_modules", ...parts, "package.json"))
    if (typeof meta?.version === "string" && meta.version.length > 0) {
      return `^${meta.version}`
    }
    const parent = dirname(dir)
    if (parent === dir) return undefined
  }
}

async function inferDependencyFix(
  cwd: string,
  name: string,
): Promise<Omit<DoctorAppliedFix, "package" | "field"> | undefined> {
  const ancestorSpec = await ancestorDependencySpec(cwd, name)
  if (ancestorSpec !== undefined) {
    return { version: ancestorSpec, source: "ancestor-package-json" }
  }
  const installedSpec = await installedPackageSpec(cwd, name)
  return installedSpec === undefined
    ? undefined
    : { version: installedSpec, source: "installed-package-json" }
}

/** Run doctor against the project at `cwd`: diff source imports vs declared deps. */
// Packages whose session cookies the identity epoch knows by their default names.
const KNOWN_AUTH_PACKAGES = [
  "@nifrajs/auth",
  "@nifrajs/authjs",
  "better-auth",
  "@auth/core",
  "next-auth",
]
const IDENTITY_SIGNAL = /\b(?:identityCookies\s*:|rotateIdentityEpoch\s*\(|identityChanged\s*\()/
// A session cookie renamed outright: Better Auth's `advanced.cookies.session_token.name`, Auth.js's
// `cookies.sessionToken.name`, `@nifrajs/auth`'s `cookieName`. A Better Auth `cookiePrefix` keeps the
// suffix the identity epoch matches, so it is not one, and neither is a type's `name: string`.
const RENAMED_SESSION =
  /\b(?:session_token|sessionToken)\s*:\s*\{[^}]*\bname\s*:\s*["'`]|\bcookieName\s*:\s*["'`]/

// Below the app itself, only what a package loads at runtime is followed.
const AUTH_RUNTIME_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"] as const
// Bounds the walk over a large install; a wrapper sits a step or two from the app.
const MAX_AUTH_WALK = 2000

/**
 * The known auth package nearest the app among the packages it depends on, followed through the
 * installed and linked graph (real paths, so a workspace package and its own install count once),
 * with the dependency chain that reaches it. The app's own dependencies are checked by the caller.
 * A package declared but not installed - an unmet peer or optional dependency - is not reached.
 * `renamedIn` is the first file of a source package on that chain outside the app's tree (a workspace
 * sibling, a `file:` or `link:` package) that renames the session cookie: the app's own scan never
 * reads it.
 */
async function reachableAuthPackage(
  cwd: string,
  pkg: Record<string, unknown>,
): Promise<
  | {
      readonly package: string
      readonly via: readonly string[]
      readonly renamedIn: string | undefined
    }
  | undefined
> {
  let root: string
  try {
    root = await realpath(cwd)
  } catch {
    root = resolve(cwd)
  }
  const visited = new Set<string>([root])
  const queue: {
    readonly dir: string
    readonly via: readonly string[]
    readonly dirs: readonly string[]
    readonly pkg: Record<string, unknown>
  }[] = [{ dir: root, via: [], dirs: [], pkg }]
  for (let next = 0; next < queue.length && visited.size < MAX_AUTH_WALK; next++) {
    const current = queue[next]
    if (current === undefined) break
    const names = new Set<string>()
    for (const field of next === 0 ? DEPENDENCY_FIELDS : AUTH_RUNTIME_FIELDS) {
      for (const name of Object.keys(depRecord(current.pkg, field) ?? {})) names.add(name)
    }
    for (const name of [...names].sort(codeUnitOrder)) {
      const path = resolvePackageFrom(current.dir, name)
      if (path === undefined) continue
      if (next > 0 && KNOWN_AUTH_PACKAGES.includes(name)) {
        const renamedIn = await renamedInSources(root, current.dirs)
        return { package: name, via: current.via, renamedIn }
      }
      if (visited.has(path)) continue
      visited.add(path)
      const meta = await readJson(join(path, "package.json"))
      if (meta !== undefined) {
        queue.push({
          dir: path,
          via: [...current.via, name],
          dirs: [...current.dirs, path],
          pkg: meta,
        })
      }
    }
  }
  return undefined
}

async function renamedInSources(
  root: string,
  dirs: readonly string[],
): Promise<string | undefined> {
  for (const resolved of dirs) {
    // root is a realpath; a resolved dir can still hold a Windows 8.3 name such as RUNNER~1.
    const dir = await realpath(resolved).catch(() => resolved)
    if (dir.startsWith(root + sep) || dir.split(sep).includes("node_modules")) continue
    let found: string | undefined
    await walkSource(
      dir,
      (rel, content) => {
        if (found === undefined && RENAMED_SESSION.test(content)) {
          found = displayPath(root, join(dir, rel))
        }
      },
      { scripts: true, library: true },
    )
    if (found !== undefined) return found
  }
  return undefined
}

function keepAliveRoutes(cwd: string): readonly string[] {
  const routesDir = join(cwd, "routes")
  if (!existsSync(routesDir)) return []
  try {
    return discoverRoutes(routesDir)
      .routes.filter((route) => route.keepAlive === true)
      .map((route) => `routes/${route.file}`)
  } catch {
    return []
  }
}

export async function collectDoctorResult(
  cwd: string,
  opts: { readonly target?: string; readonly strict?: boolean; readonly cliVersion?: string } = {},
  sources?: Promise<readonly { file: string; content: string }[]>,
): Promise<DoctorResult> {
  const pkg = await readJson(join(cwd, "package.json"))
  if (pkg === undefined)
    return { ok: true, ran: false, findings: [], duplicateInstalls: [], staleDists: [] }

  const scopes = await doctorPackageScopes(cwd, pkg)

  const findings: DoctorFinding[] = []
  const manifestLists: ManifestList[] = []
  let identitySignal = false
  let renamedIn: string | undefined
  // A standalone app owns its tests, so they remain in the declaration check. A workspace root owns
  // the published package source while its root devDependencies intentionally own shared tests,
  // benchmarks, and scaffold copy-surfaces. Keep that boundary explicit instead of reporting a
  // monorepo-wide false failure or silently dropping files from the result.
  const workspaceProduction = workspacePatterns(pkg).length > 0
  const scanScope: DoctorScanScope = Object.freeze({
    kind: workspaceProduction ? "workspace-production" : "standalone",
    includeTests: !workspaceProduction,
    excluded: workspaceProduction
      ? Object.freeze([
          "**/test/**",
          "**/test-node/**",
          "bench/**",
          "packages/create-nifra/template*/**",
        ])
      : Object.freeze([]),
  })
  const workspaceSurface = (rel: string): boolean =>
    workspaceProduction &&
    (/(^|\/)(?:test|test-node)\//.test(rel) ||
      rel === "bench" ||
      rel.startsWith("bench/") ||
      rel.startsWith("packages/create-nifra/template"))
  const visit = (rel: string, content: string): void => {
    const scope = scopeForFile(scopes, rel)
    for (const f of scanUndeclaredImports(rel, content, scope.declared, scope.isAlias)) {
      findings.push({ file: f.file, line: f.line, package: f.snippet })
    }
    manifestLists.push(...manifestListsIn(rel, content))
    if (!identitySignal && IDENTITY_SIGNAL.test(content)) identitySignal = true
    if (renamedIn === undefined && RENAMED_SESSION.test(content)) renamedIn = rel
  }
  const typedSources = (await sources)?.filter(({ file }) => /\.[cm]?tsx?$/.test(file))
  if (typedSources === undefined) {
    await walkSource(cwd, visit, { includeTests: scanScope.includeTests, ignore: workspaceSurface })
  } else {
    for (const { file, content } of typedSources) {
      if (!workspaceSurface(file) && (scanScope.includeTests || !IGNORED.test(file)))
        visit(file, content)
    }
  }
  findings.sort((a, b) => codeUnitOrder(a.file, b.file) || a.line - b.line)
  const identity = await collectAllDuplicateInstalls(cwd, pkg)
  const duplicateInstalls = identity.duplicates
  const staleDists = await collectStaleWorkspaceDists(cwd, pkg)
  const pipeline = await collectPipelineReport(cwd)
  const pipelineErrors = pipeline.findings.filter((f) => f.severity === "error")
  const readiness = await collectDoctorReadiness(cwd, opts, typedSources)
  // A stale binary answering about a project it does not match is an environment condition, so like
  // `staleDists` it is reported but never folded into `ok`. Skipped entirely when the caller did not
  // pass its own version (e.g. the MCP server, which already annotates every result with the drift).
  const toolingDrift =
    opts.cliVersion !== undefined ? await detectToolingDrift(cwd, opts.cliVersion) : undefined
  const staleMcpPins = await collectStaleMcpPins(cwd).catch(() => undefined)
  const versionDrift = collectVersionDrift(cwd, opts.cliVersion)
  const lockDir = bunLockDir(cwd)
  const linkLocks = lockDir === undefined ? [] : staleLinkLocks(lockDir)
  const handBuilt = handBuiltManifests(cwd, manifestLists)
  const directAuth = KNOWN_AUTH_PACKAGES.some((name) => dependencySpec(pkg, name) !== undefined)
  const keptRoutes =
    identitySignal || (directAuth && renamedIn === undefined) ? [] : keepAliveRoutes(cwd)
  // A wrapper package the app owns may be what brings the auth library in.
  const reachedAuth =
    keptRoutes.length === 0 || directAuth ? undefined : await reachableAuthPackage(cwd, pkg)
  renamedIn ??= reachedAuth?.renamedIn
  const knownAuth = directAuth || reachedAuth !== undefined
  const keepAliveIdentity =
    keptRoutes.length === 0 || (reachedAuth !== undefined && renamedIn === undefined)
      ? undefined
      : knownAuth && renamedIn !== undefined
        ? { routes: keptRoutes, renamedIn }
        : { routes: keptRoutes }
  const keepAliveIdentityCovered =
    reachedAuth !== undefined && renamedIn === undefined
      ? { routes: keptRoutes, package: reachedAuth.package, via: reachedAuth.via }
      : undefined
  // `staleDists`, `toolingDrift` and `staleMcpPins` are advisory (see DoctorResult): they never fail `ok`.
  const obj: {
    pipeline?: PipelineReport
    staleLinkLocks?: { lock: string; entries: StaleLinkLock[] }
    staleMcpPins?: { readonly target: string | null; readonly files: readonly StaleMcpPin[] }
    keepAliveIdentityCovered?: {
      routes: readonly string[]
      package: string
      via: readonly string[]
    }
    keepAliveIdentity?:
      | { routes: readonly string[]; renamedIn: string }
      | { routes: readonly string[]; renamedIn?: never }
    handBuiltManifests?: HandBuiltManifest[]
    versionDrift?: VersionDrift
    toolingDrift?: ToolingDrift
    staleDists: StaleDistFinding[]
    readiness: DoctorReadiness
    scanScope: DoctorScanScope
    identityScanTruncated?: true
    ok: boolean
    ran: true
    findings: DoctorFinding[]
    duplicateInstalls: DuplicateInstallFinding[]
    deduplicatedInstalls: DuplicateInstallFinding[]
    identityBasis: string
  } = {
    ok:
      findings.length === 0 &&
      duplicateInstalls.length === 0 &&
      pipelineErrors.length === 0 &&
      (opts.strict !== true || readiness.ok),
    ran: true,
    findings,
    duplicateInstalls,
    deduplicatedInstalls: identity.deduplicated,
    identityBasis: identity.basis,
    staleDists,
    readiness,
    scanScope,
  }
  if (identity.truncated) obj.identityScanTruncated = true
  if (toolingDrift !== undefined) obj.toolingDrift = toolingDrift
  if (versionDrift !== undefined) obj.versionDrift = versionDrift
  if (handBuilt.length > 0) obj.handBuiltManifests = handBuilt
  if (keepAliveIdentity !== undefined) obj.keepAliveIdentity = keepAliveIdentity
  if (keepAliveIdentityCovered !== undefined)
    obj.keepAliveIdentityCovered = keepAliveIdentityCovered
  if (staleMcpPins !== undefined && staleMcpPins.files.length > 0) obj.staleMcpPins = staleMcpPins
  if (lockDir !== undefined && linkLocks.length > 0)
    obj.staleLinkLocks = {
      lock: relative(cwd, join(lockDir, "bun.lock")).split(sep).join("/"),
      entries: linkLocks,
    }
  if (pipeline.ran) obj.pipeline = pipeline
  return obj
}

/** Safely add undeclared imports to package.json when the version can be inferred without network I/O. */
export async function applyDoctorAutoFix(
  cwd: string,
  opts: { readonly target?: string; readonly strict?: boolean; readonly cliVersion?: string } = {},
): Promise<DoctorResult> {
  const before = await collectDoctorResult(cwd, opts)
  if (!before.ran || before.findings.length === 0) return before

  const rootPackage = await readJson(join(cwd, "package.json"))
  if (rootPackage === undefined) return before
  const scopes = await doctorPackageScopes(cwd, rootPackage)
  const byRoot = new Map<string, Set<string>>()
  for (const finding of before.findings) {
    const root = scopeForFile(scopes, finding.file).root
    const names = byRoot.get(root) ?? new Set<string>()
    names.add(finding.package)
    byRoot.set(root, names)
  }

  const fixed: DoctorAppliedFix[] = []
  const skippedFixes: DoctorSkippedFix[] = []
  for (const [root, names] of [...byRoot.entries()].sort(([a], [b]) => codeUnitOrder(a, b))) {
    const pkgPath = join(root, "package.json")
    const pkg = await readJson(pkgPath)
    if (pkg === undefined) continue
    const dependencies = pkg.dependencies
    if (dependencies !== undefined && !isRecord(dependencies)) {
      for (const name of [...names].sort()) {
        skippedFixes.push({
          package: name,
          reason:
            "`dependencies` exists but is not an object; refusing to rewrite it automatically",
          command: ["bun", "add", name],
        })
      }
      continue
    }

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows validated object value to a string-keyed record for property inspection
    const deps = (dependencies ?? {}) as Record<string, unknown>
    if (dependencies === undefined) pkg.dependencies = deps
    let changed = false
    for (const name of [...names].sort()) {
      if (!isNpmPackageName(name)) {
        skippedFixes.push({
          package: name,
          reason: "package name did not match npm package-name syntax",
          command: ["bun", "add", name],
        })
        continue
      }
      const inferred = await inferDependencyFix(root, name)
      if (inferred === undefined) {
        skippedFixes.push({
          package: name,
          reason: "no declared ancestor version or installed package metadata was found locally",
          command: ["bun", "add", name],
        })
        continue
      }
      deps[name] = inferred.version
      changed = true
      fixed.push({ package: name, field: "dependencies", ...inferred })
    }
    if (changed) await Bun.write(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`)
  }

  const after = fixed.length > 0 ? await collectDoctorResult(cwd, opts) : before
  const obj: {
    skippedFixes?: readonly DoctorSkippedFix[]
    fixed?: readonly DoctorAppliedFix[]
    ok: boolean
    ran: boolean
    findings: readonly DoctorFinding[]
    duplicateInstalls: readonly DuplicateInstallFinding[]
    deduplicatedInstalls?: readonly DuplicateInstallFinding[]
    identityBasis?: string
    identityScanTruncated?: boolean
    staleDists: readonly StaleDistFinding[]
    toolingDrift?: ToolingDrift
    versionDrift?: VersionDrift
    handBuiltManifests?: readonly HandBuiltManifest[]
    staleMcpPins?: { readonly target: string | null; readonly files: readonly StaleMcpPin[] }
    staleLinkLocks?: { readonly lock: string; readonly entries: readonly StaleLinkLock[] }
    keepAliveIdentity?: { readonly routes: readonly string[]; readonly renamedIn?: string }
    keepAliveIdentityCovered?: {
      readonly routes: readonly string[]
      readonly package: string
      readonly via: readonly string[]
    }
    readiness?: DoctorReadiness
    scanScope?: DoctorScanScope
    pipeline?: PipelineReport
  } = {
    ...after,
  }
  if (fixed.length > 0) obj.fixed = fixed
  if (skippedFixes.length > 0) obj.skippedFixes = skippedFixes
  return obj
}

/** Run doctor; print a report (`--json` for machine output) and return whether it passed. */
export async function runDoctor(
  cwd: string,
  opts: {
    readonly json?: boolean
    readonly autoFix?: boolean
    readonly strict?: boolean
    readonly target?: string
    /** The running CLI's own version, so doctor can flag a binary that mismatches the project. */
    readonly cliVersion?: string
  } = {},
): Promise<boolean> {
  const result = opts.autoFix
    ? await applyDoctorAutoFix(cwd, opts)
    : await collectDoctorResult(cwd, opts)
  console.log(
    opts.json ? JSON.stringify(result, null, 2) : doctorReport(result, opts.cliVersion).join("\n"),
  )
  return result.ok
}

/** The human report of a doctor run, one printed line per entry. */
export function doctorReport(result: DoctorResult, cliVersion?: string): string[] {
  const lines: string[] = []
  lines.push("nifra doctor\n")
  if (!result.ran) {
    lines.push("• no package.json at this directory - nothing to check")
    return lines
  }
  if (result.fixed && result.fixed.length > 0) {
    lines.push("✓ updated package.json dependencies:")
    for (const f of result.fixed) {
      lines.push(`  ${f.package}@${f.version} (${f.source})`)
    }
    lines.push("")
  }
  if (result.skippedFixes && result.skippedFixes.length > 0) {
    lines.push("• not auto-fixed:")
    for (const f of result.skippedFixes) {
      lines.push(`  ${f.package} - ${f.reason}; run \`${f.command.join(" ")}\``)
    }
    lines.push("")
  }
  // Printed before the findings and regardless of ok: which bundler owns this app is the frame the
  // rest of the report is read in, not a footnote to it.
  if (result.pipeline !== undefined) {
    const p = result.pipeline
    lines.push(
      p.pipeline === "unknown"
        ? `• bundler: could not be read from ${p.configFile} - ${p.reason}\n`
        : `• bundler: ${p.pipeline} (${p.reason})\n`,
    )
    for (const f of p.findings) {
      lines.push(`${f.severity === "error" ? "✗" : "⚠"} ${f.file}:${f.line ?? 0}  ${f.message}`)
      lines.push(`      fix: ${f.fix}\n`)
    }
  }
  if (result.scanScope !== undefined) {
    lines.push(
      `• dependency scan scope: ${result.scanScope.kind} (${result.scanScope.includeTests ? "includes tests" : "production package source only"})`,
    )
    if (result.scanScope.excluded.length > 0)
      lines.push(`  excluded: ${result.scanScope.excluded.join(", ")}`)
    lines.push("")
  }
  // Advisory, printed regardless of ok: a stale linked dist doesn't fail doctor, but silently eating
  // it costs an hour of misdiagnosis when the dev server 500s inside the package.
  if (result.staleDists.length > 0) {
    lines.push(
      `⚠ ${result.staleDists.length} workspace-linked package(s) with a build artifact older than their source (Bun reads src, Vite SSR/node consumers read dist):\n`,
    )
    for (const f of result.staleDists) {
      lines.push(
        f.missing
          ? `  ${f.package} - ${f.distFile} was never built`
          : `  ${f.package} - ${f.distFile} is ${f.behindSeconds}s behind ${f.sourceFile}`,
      )
      lines.push(`      rebuild ${f.package}`)
    }
    lines.push("")
  }
  if (result.readiness !== undefined) {
    const readiness = result.readiness
    lines.push(
      `production readiness (${readiness.target}${readiness.targetSource === null ? "" : `, detected from ${readiness.targetSource}`}):\n`,
    )
    for (const item of readiness.items) {
      const marker =
        item.status === "configured" ? "✓" : item.status === "not-applicable" ? "-" : "✗"
      const evidence = item.evidence === undefined ? "" : ` (${item.evidence})`
      lines.push(`  ${marker} ${item.label}: ${item.status}${evidence}`)
    }
    if (readiness.strict && !readiness.ok) {
      lines.push("\n  --strict: every applicable readiness rule must be configured")
    }
    lines.push("")
  }
  // Advisory, printed regardless of ok: the binary answering is a different feature version than the
  // one the project builds with, so its types/checks/docs describe a surface the code does not have.
  if (result.toolingDrift !== undefined) {
    const drift = result.toolingDrift
    lines.push(
      `⚠ this CLI is nifra ${drift.cli}, but the project installs ${drift.package} ${drift.project} - ` +
        "its types, checks, and docs may describe a different version than your code builds with.",
    )
    lines.push(
      `      fix: \`${syncMcpCommand(drift.cli)}\` points the project's MCP launch at the nifra it installs; ` +
        "for the CLI itself, run the project's own (`bunx --bun nifra doctor` from the project directory, " +
        "or ./node_modules/.bin/nifra)\n",
    )
  }
  if (result.versionDrift !== undefined) {
    lines.push(`⚠ ${versionDriftMessage(result.versionDrift)}\n`)
  }
  if (result.staleLinkLocks !== undefined) {
    lines.push(`⚠ ${staleLinkLockMessage(result.staleLinkLocks)}\n`)
  }
  for (const finding of result.handBuiltManifests ?? []) {
    lines.push(`⚠ ${handBuiltManifestMessage(finding)}\n`)
  }
  if (result.keepAliveIdentity !== undefined) {
    const { routes, renamedIn } = result.keepAliveIdentity
    lines.push(
      renamedIn === undefined
        ? `⚠ ${routes.join(", ")} keep pages alive, and nothing names this app's sign-in cookie (no @nifrajs/auth, Better Auth or Auth.js, no identityCookies): a sign-out may leave the previous visitor's pages one back away`
        : `⚠ ${routes.join(", ")} keep pages alive, and ${renamedIn} renames the session cookie, which nifra knows only by its default name (no identityCookies): a sign-out may leave the previous visitor's pages one back away`,
      "      fix: name the session cookie in keepAlive.identityCookies - exported from backend/framework.ts, or passed to createWebApp in a server you write - or call identityChanged() from @nifrajs/web/client for token auth - /docs/keep-alive#sign-in\n",
    )
  }
  if (result.keepAliveIdentityCovered !== undefined) {
    const { routes, package: library, via } = result.keepAliveIdentityCovered
    lines.push(
      `ℹ ${routes.join(", ")} keep pages alive, and this app reaches ${library} through ${via.join(" > ")}: nifra knows its session cookie by the default name${library === "better-auth" ? " or the <prefix>.session_token suffix" : ""}, so a sign-out drops the kept pages unless that package renames the cookie outright (then name it in keepAlive.identityCookies)\n`,
    )
  }
  // Advisory: the agent's MCP server is launched from these pins, so a stale one answers for an old
  // release even when the CLI running doctor matches the project.
  if (result.staleMcpPins !== undefined) {
    const { target, files } = result.staleMcpPins
    lines.push(
      target === null
        ? "⚠ the MCP launch pins a nifra release while the project installs its own CLI - an agent's nifra server answers for the pinned release:"
        : `⚠ the MCP launch pins a nifra other than the project's ${target} - an agent's nifra server answers for that release:`,
    )
    for (const file of files) lines.push(`    ${file.path}: @nifrajs/cli@${file.pinned.join(", ")}`)
    const command =
      cliVersion !== undefined ? syncMcpCommand(cliVersion) : "nifra init-agents --sync-mcp"
    lines.push(
      target === null
        ? `      fix: \`${command}\` drops the pin so the launch runs the installed CLI from then on, then restart the agent\n`
        : `      fix: \`${command}\` rewrites only the pinned version, then restart the agent\n`,
    )
  }
  if (result.ok) {
    lines.push(
      "✓ every imported package is declared and identity-sensitive installs are deduplicated",
    )
    if (result.identityBasis !== undefined) lines.push(`  identity scan: ${result.identityBasis}`)
    // A partial scan that prints a bare ✓ is a lie by omission - the packages past the cap were never
    // looked at, and the reader has no way to know that from the tick alone.
    if (result.identityScanTruncated === true) {
      lines.push(
        "  ! the identity scan was truncated, so this is not a clean bill for the whole workspace",
      )
    }
    return lines
  }
  // Group by package so the fix ("add X to dependencies") is stated once with its import sites.
  const byPkg = new Map<string, DoctorFinding[]>()
  for (const f of result.findings) {
    const list = byPkg.get(f.package) ?? []
    list.push(f)
    byPkg.set(f.package, list)
  }
  if (byPkg.size > 0) {
    lines.push(`✗ ${byPkg.size} package(s) imported but not declared in package.json:\n`)
    for (const [pkg, sites] of [...byPkg.entries()].sort()) {
      lines.push(`  ${pkg} - add to dependencies (\`bun add ${pkg}\`)`)
      for (const s of sites) lines.push(`      ${s.file}:${s.line}`)
    }
  }
  if (result.duplicateInstalls.length > 0) {
    lines.push(
      `${byPkg.size > 0 ? "\n" : ""}✗ identity-sensitive packages resolve to multiple physical copies:\n`,
    )
    if (result.identityBasis !== undefined) lines.push(`  scan: ${result.identityBasis}\n`)
    for (const finding of result.duplicateInstalls) {
      lines.push(`  ${finding.package} [${finding.cause}]`)
      lines.push(`      versions: ${finding.versions.join(", ")}`)
      for (const copy of finding.copies) {
        lines.push(`      ${copy.version} at ${copy.path} ← ${copy.importers.join(", ")}`)
      }
      lines.push(`      ${finding.explanation}`)
      // A planted symlink is the cause no reinstall here can see, so it is named before the fix.
      if (finding.provenance !== undefined) lines.push(`      links: ${finding.provenance}`)
      // The shape of the split decides which fix can work, so it is printed above the fix itself.
      if (finding.topology !== undefined) lines.push(`      topology: ${finding.topology}`)
      // Why a copy this directory never imports still counts. Without it, a workspace-wide answer
      // read from inside one app looks like the tool checking the wrong project.
      if (finding.scope !== undefined) lines.push(`      scope: ${finding.scope}`)
      lines.push(`      fix: ${finding.remediation}`)
    }
  }
  // Not a failure and not silence: the copies are real, and whoever reads this report needs to know
  // the graph is held together by a declaration rather than by the install.
  if (result.deduplicatedInstalls !== undefined && result.deduplicatedInstalls.length > 0) {
    lines.push("\n• identity-sensitive packages deduplicated by declaration:\n")
    for (const finding of result.deduplicatedInstalls) {
      lines.push(`  ${finding.package} @ ${finding.versions.join(", ")}`)
      for (const copy of finding.copies) {
        lines.push(`      ${copy.path} ← ${copy.importers.join(", ")}`)
      }
      lines.push(`      ${finding.remediation}`)
    }
  }
  if (result.readiness?.strict === true && result.readiness.ok === false) {
    lines.push("\n✗ production readiness is incomplete under --strict")
  }
  if (byPkg.size > 0)
    lines.push(
      "\nThese resolve at Bun runtime via hoisting/workspace but break `tsc` and a standalone install.",
    )
  return lines
}
