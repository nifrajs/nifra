/**
 * `nifra migrate layout` - move an app onto the frontend/backend split.
 *
 * What it does, in order:
 *   1. splits every route file: the exports only the server reads (`loader`, `action`, ...) and the code
 *      only they use move to the route's `x.backend.ts`; the frontend file keeps the rest, plus an
 *      `import type` for any moved name it still mentions in a type;
 *   2. folds each `_middleware.ts` into its directory's `_layout.backend.ts` as `middleware`;
 *   3. moves `backend.ts` to `backend/app.ts` and `framework.ts` to `backend/framework.ts`;
 *   4. moves each `x.server.ts` under `backend/` without the retired suffix, and zones every other module
 *      by who imports it at runtime: only route frontends and the `clientModule` -> `frontend/`, only
 *      the server side -> `backend/`, both -> `shared/`. Imports through tsconfig `paths`/`baseUrl` and
 *      package.json `imports` count as the bundler reads them;
 *   5. rewrites every import in the app to the new locations (test-runner mocks included), an alias
 *      through the same alias when one of its targets covers the new place and as a relative path
 *      otherwise, each checked to resolve to its target after the moves; the config's `clientModule`
 *      and `componentPipeline.entries` paths; `@nifrajs/web/server-only` to
 *      `@nifrajs/web/backend-only`; and `ServerOnly` to `BackendOnly`;
 *   6. adds the zone folders moved TypeScript lands in to tsconfig `include`, and `.nifra/` to
 *      `.gitignore`.
 *
 * Data files (JSON, YAML, CSV, ...) and folders the app zones in package.json stay where they are.
 *
 * It is a dry run unless `write` is set, and it reports what it could not decide (a frontend that uses
 * a moved name at runtime, a helper both halves need, a loader with no output schema, an import no
 * specifier reaches after the moves, a specifier that names nothing) instead of guessing.
 */
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { builtinModules } from "node:module"
import { dirname, extname, isAbsolute, join, posix, relative, resolve } from "node:path"
import type * as TS from "typescript"
import { BACKEND_APP_FILE, CONFIG_FILE, FRAMEWORK_FILE, retiredRootFiles } from "./app-files.ts"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { configPathReader, type StaticConfigPath } from "./internal/config-paths.ts"
import { escapeRegExp } from "./internal/escape-regexp.ts"
import { createKindProbe, hasWebConfig } from "./internal/nifra-project.ts"
import { toPosix } from "./internal/posix-path.ts"
import { createSpecifierResolver, isFile } from "./internal/project-specifiers.ts"
import { realpathOrSelf } from "./internal/realpath-or-self.ts"
import { importTypeScript } from "./internal/typescript-import.ts"
import { type OutputSchemaEntry, planOutputSchemas } from "./output-schemas.ts"
import { missingOutputSchemas } from "./rules/data-guard.ts"
import { apiPrefixFix } from "./rules/pages.ts"

const ROUTE_FILE = /\.(?:tsx|jsx|svelte|vue|mdx)$/
export const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|svelte|vue|mdx)$/
const RESOLVE_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".mts",
  ".svelte",
  ".vue",
  ".mdx",
  ".css",
  ".json",
]
const LEGACY_SERVER = /\.server(\.(?:[cm]?[jt]sx?|svelte|vue|mdx))$/
const RETIRED_SPECIFIERS: Readonly<Record<string, string>> = {
  "@nifrajs/web/server-only": "@nifrajs/web/backend-only",
}
/** Scripts and config that name app files by path: scanned for paths that moved. Only the app's own
 * package.json is rewritten, in the fields `rewritePackagePaths` reads. */
const TOOLING_FILE =
  /(?:\.(?:json|jsonc|ya?ml|toml|sh|bash|zsh|ps1)|(?:^|\/)(?:Dockerfile|Makefile|Procfile))$/
const SELF_LOCATION = /\bimport\.meta\.(?:dirname|dir|filename|url)\b|\b__(?:dirname|filename)\b/
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", ".git", ".vite", "public"])
export const ZONE_DIRS = new Set(["frontend", "backend", "shared", "routes", "public"])
type FolderSide = "frontend" | "backend" | "shared"
const FOLDER_SIDES: readonly FolderSide[] = ["frontend", "backend", "shared"]
/** Data other tools may read by path too; reported, never moved. Images and fonts still move. */
const DATA_FILE = /\.(?:json|jsonc|json5|ndjson|ya?ml|toml|csv|tsv|txt|xml|sql)$/
/** Test-runner calls that name a module by path, as an import does. */
const MOCK_CALLS: ReadonlySet<string> = new Set([
  "mock.module",
  "vi.mock",
  "vi.doMock",
  "vi.importActual",
  "vi.importMock",
  "jest.mock",
  "jest.doMock",
  "jest.requireActual",
  "jest.requireMock",
  "jest.unstable_mockModule",
])
const TAILWIND_CONFIG = /^tailwind\.config\.[cm]?[jt]s$/
/** What a `x.test.ts` beside `x.<ext>` tests. */
const SUBJECT_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".svelte",
  ".vue",
]

export interface LayoutMigrationIssue {
  readonly file: string
  readonly reason: string
}

/** A step left for after the migration that a command takes: it needs no decision, so `ok` ignores it. */
export interface LayoutMigrationFollowUp {
  readonly file: string
  readonly reason: string
  /** The command that settles it; absent when the step is an edit, such as a comment to update. */
  readonly command?: string
}

export interface LayoutMigrationResult {
  /** No issue needs a decision; follow-ups may remain. */
  readonly ok: boolean
  readonly write: boolean
  /** `"api"` for an app that serves no pages: only its backend entry moves, nothing is split or zoned. */
  readonly mode: "web" | "api"
  /** Route files whose backend exports moved, and where they went. */
  readonly splits: ReadonlyArray<{
    readonly file: string
    readonly backend: string
    readonly moved: readonly string[]
    /** The module beside the route both halves import constant data from, when the split made one. */
    readonly shared?: string
  }>
  /** Files that moved, app-relative. */
  readonly moves: ReadonlyArray<{ readonly from: string; readonly to: string }>
  /** Files whose imports were rewritten (and were not otherwise created). */
  readonly rewritten: readonly string[]
  /** Tooling config the migration updated so it still covers what moved. */
  readonly tooling: ReadonlyArray<{ readonly file: string; readonly change: string }>
  /**
   * Output schemas drafted for the backend halves the split wrote, from their return types:
   * `missing` in a dry run, `generated` once written. Each is a draft the author reviews.
   */
  readonly schemas: readonly OutputSchemaEntry[]
  readonly issues: readonly LayoutMigrationIssue[]
  /** Commands to run after the migration, each with what it settles. */
  readonly followUps: readonly LayoutMigrationFollowUp[]
}

export interface LayoutMigrationOptions {
  readonly write?: boolean
  /**
   * Leave the modules the layout would move into `frontend/`, `backend/` or `shared/` where they are,
   * and list them in the app's `"nifra": { "zones": ... }` instead: the widest folder whose files all
   * belong to one side, else the file itself. Route splits and the root entry moves still happen.
   */
  readonly zones?: boolean
  /** Inject the TypeScript compiler (tests); defaults to the CLI's own. */
  readonly typescript?: typeof TS
}

type LayoutMigrationReport = Omit<LayoutMigrationResult, "write">

/**
 * The complete set of changes discovered by the layout migration. Planning keeps reading the
 * project directly for now; applying the plan is the only mutating step in the migration command.
 */
interface LayoutMigrationPlan {
  readonly root: string
  readonly original: ReadonlyMap<string, string>
  readonly final: ReadonlyMap<string, string>
  readonly toolingWrites: ReadonlyMap<string, string>
  readonly scriptWrites: ReadonlyMap<string, string>
  readonly moves: readonly { readonly from: string; readonly to: string }[]
  readonly report: LayoutMigrationReport
}

/** A file's text, as the migration sees it before writing. */
type Files = Map<string, string>

/** A specifier without its `?query` or `#hash`; a leading `#` names a package.json import. Cut by
 * index, since `/[?#].*$/` retries from every `#` and is quadratic on a long run of them. */
const withoutQuery = (specifier: string): string => {
  const query = specifier.indexOf("?", 1)
  const hash = specifier.indexOf("#", 1)
  const cut = query === -1 ? hash : hash === -1 ? query : Math.min(query, hash)
  return cut === -1 ? specifier : specifier.slice(0, cut)
}

/** Every first-party file under `root`, app-relative and posix. */
function listFiles(root: string): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (entry.isFile()) out.push(toPosix(relative(root, full)))
    }
  }
  walk(root)
  return out.sort()
}

export {
  applyEdits,
  mergeModules,
  middlewareSource,
  type SplitOptions,
  type SplitResult,
  scriptBlocks,
  splitRouteSource,
  type TextEdit,
} from "./migrate-layout-split.ts"

import {
  appZones,
  declareApiKind,
  declareZones,
  followTsconfigs,
  ignoreNifraState,
  pruneVacatedDirs,
  rewritePackagePaths,
  staleContentGlobs,
  zoneDeclarations,
} from "./migrate-layout-config.ts"
import {
  applyEdits,
  hasModifier,
  mergeModules,
  middlewareSource,
  type SplitOptions,
  type SplitResult,
  scriptBlocks,
  splitRouteSource,
  type TextEdit,
  terminatorOf,
} from "./migrate-layout-split.ts"

// ---------------------------------------------------------------------------------------------------
// Import graph + zoning
// ---------------------------------------------------------------------------------------------------

interface ImportRef {
  readonly specifier: string
  /** Erased at build time: `import type`, a type-only specifier list, `typeof import()`. */
  readonly typeOnly: boolean
}

/** The path argument of `mock.module("./x", ...)` or a vitest/jest twin, when it is a literal. */
function mockedSpecifier(ts: typeof TS, node: TS.CallExpression): TS.StringLiteralLike | undefined {
  const callee = node.expression
  if (!ts.isPropertyAccessExpression(callee) || !ts.isIdentifier(callee.expression))
    return undefined
  if (!MOCK_CALLS.has(`${callee.expression.text}.${callee.name.text}`)) return undefined
  const arg = node.arguments[0]
  return arg !== undefined && ts.isStringLiteralLike(arg) ? arg : undefined
}

function importsOf(ts: typeof TS, file: string, text: string): ImportRef[] {
  if (/\.(?:svelte|vue)$/.test(file)) {
    return scriptBlocks(text).flatMap((block) =>
      importsOf(ts, "block.ts", text.slice(block.start, block.end)),
    )
  }
  if (file.endsWith(".css")) {
    return [...text.matchAll(/@import\s+(?:url\()?["']([^"']+)["']/g)].map((m) => ({
      specifier: m[1] ?? "",
      typeOnly: false,
    }))
  }
  if (!/\.(?:[cm]?[jt]sx?|mdx)$/.test(file)) return []
  const code = file.endsWith(".mdx")
    ? text
        .split("\n")
        .filter((line) => /^(?:import|export)\s/.test(line))
        .join("\n")
    : text
  const sf = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const refs: ImportRef[] = []
  const visit = (node: TS.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause
      const named = clause?.namedBindings
      const typeOnly =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            named !== undefined &&
            ts.isNamedImports(named) &&
            named.elements.length > 0 &&
            named.elements.every((el) => el.isTypeOnly)))
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly })
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly })
    } else if (ts.isImportTypeNode(node)) {
      const arg = node.argument
      if (ts.isLiteralTypeNode(arg) && ts.isStringLiteral(arg.literal))
        refs.push({ specifier: arg.literal.text, typeOnly: true })
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const arg = node.arguments[0]
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require"
      if ((isImport || isRequire) && arg !== undefined && ts.isStringLiteralLike(arg))
        refs.push({ specifier: arg.text, typeOnly: false })
      // A test's mock names the module without loading it into the app: no runtime edge.
      const mocked = mockedSpecifier(ts, node)
      if (mocked !== undefined) refs.push({ specifier: mocked.text, typeOnly: true })
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const expr = node.moduleReference.expression
      if (ts.isStringLiteral(expr)) refs.push({ specifier: expr.text, typeOnly: node.isTypeOnly })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return refs
}

/** One `import.meta.glob(...)` call and the spans of its pattern literals, quotes excluded. */
interface GlobCall {
  readonly patterns: ReadonlyArray<{
    readonly text: string
    readonly start: number
    readonly end: number
  }>
  /** `false` when a pattern is computed, so what the call loads cannot be read. */
  readonly literal: boolean
  readonly line: number
}

/** The `import.meta.glob` calls of a JS/TS module. */
function globCalls(ts: typeof TS, file: string, text: string): GlobCall[] {
  if (!/\.[cm]?[jt]sx?$/.test(file) || !text.includes("import.meta.glob")) return []
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const calls: GlobCall[] = []
  const visit = (node: TS.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === "glob" &&
      ts.isMetaProperty(node.expression.expression) &&
      // nifra-expect NF-S002: keywordToken is a TypeScript SyntaxKind enum identifying import.meta, never a credential or request value.
      node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword
    ) {
      const arg = node.arguments[0]
      const elements =
        arg === undefined ? [] : ts.isArrayLiteralExpression(arg) ? [...arg.elements] : [arg]
      const literals = elements.filter(ts.isStringLiteralLike)
      const literal = literals.length > 0 && literals.length === elements.length
      calls.push({
        patterns: literal
          ? literals.map((element) => ({
              text: element.text,
              start: element.getStart(sf) + 1,
              end: element.getEnd() - 1,
            }))
          : [],
        literal,
        line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return calls
}

/** A glob pattern written in `file` as an app-relative glob, by Vite's rules: `./` and `../` from the
 * file's folder, `/` from the app root. `undefined` for any other shape, such as an alias. */
function appGlob(file: string, pattern: string): string | undefined {
  if (pattern.startsWith("/")) return pattern.slice(1)
  if (!pattern.startsWith("./") && !pattern.startsWith("../")) return undefined
  const at = posix.normalize(posix.join(posix.dirname(file), pattern))
  return at.startsWith("../") ? undefined : at
}

/** The files among `files` a glob call in `file` loads, a `!` pattern excluding; `undefined` when a
 * pattern cannot be read from the app. */
function globTargets(
  file: string,
  patterns: readonly string[],
  files: Iterable<string>,
): string[] | undefined {
  const include: Bun.Glob[] = []
  const exclude: Bun.Glob[] = []
  for (const raw of patterns) {
    const at = appGlob(file, raw.startsWith("!") ? raw.slice(1) : raw)
    if (at === undefined) return undefined
    ;(raw.startsWith("!") ? exclude : include).push(new Bun.Glob(at))
  }
  return [...files].filter(
    (candidate) =>
      candidate !== file &&
      include.some((glob) => glob.match(candidate)) &&
      !exclude.some((glob) => glob.match(candidate)),
  )
}

/**
 * `pattern`, written in `from` (now `to`), re-pointed at the folder its matches `before` moved to: the
 * part before the first wildcard is the folder, and every match must keep its path below it.
 * `undefined` when the matches did not move as one folder.
 */
function repointGlob(
  from: string,
  to: string,
  pattern: string,
  before: readonly string[],
  newPath: (file: string) => string,
): string | undefined {
  const negated = pattern.startsWith("!")
  const written = negated ? pattern.slice(1) : pattern
  const at = appGlob(from, written)
  if (at === undefined) return undefined
  const segments = at.split("/")
  const wild = segments.findIndex((segment) => /[*?[\]{}]/.test(segment))
  const base = (wild === -1 ? segments.slice(0, -1) : segments.slice(0, wild)).join("/")
  const rest = segments.slice(base === "" ? 0 : base.split("/").length).join("/")
  let moved: string | undefined
  for (const file of before) {
    if (base !== "" && !file.startsWith(`${base}/`)) continue
    const tail = base === "" ? file : file.slice(base.length + 1)
    const now = newPath(file)
    if (!now.endsWith(`/${tail}`) && now !== tail) return undefined
    const folder = now === tail ? "" : now.slice(0, now.length - tail.length - 1)
    if (moved !== undefined && folder !== moved) return undefined
    moved = folder
  }
  if (moved === undefined) return pattern
  const folder = posix.relative(posix.dirname(to), moved)
  const next = written.startsWith("/")
    ? `/${moved === "" ? "" : `${moved}/`}${rest}`
    : `${folder === "" ? "." : folder.startsWith("..") ? folder : `./${folder}`}/${rest}`
  return negated ? `!${next}` : next
}

/** Resolve a relative specifier against the file map, the way a bundler would. */
function resolveIn(
  files: ReadonlySet<string>,
  from: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith(".")) return undefined
  const clean = withoutQuery(specifier)
  const base = posix.normalize(posix.join(posix.dirname(from), clean))
  const candidates = [
    base,
    ...RESOLVE_EXTENSIONS.map((ext) => base + ext),
    ...RESOLVE_EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ]
  // `./x.js` written for a `./x.ts` source.
  const js = /\.(?:[cm]?js|jsx)$/.exec(base)
  if (js !== null) {
    const stem = base.slice(0, -js[0].length)
    candidates.push(`${stem}.ts`, `${stem}.tsx`, `${stem}.mts`)
  }
  return candidates.find((candidate) => files.has(candidate))
}

/** Where `text` spells, inside quotes, an import specifier that resolves among `files`: [start, end). */
function liveSpecifierSpans(
  ts: typeof TS,
  file: string,
  text: string,
  files: ReadonlySet<string>,
): Array<readonly [number, number]> {
  const spans: Array<readonly [number, number]> = []
  for (const { specifier } of importsOf(ts, file, text)) {
    if (resolveIn(files, file, specifier) === undefined) continue
    for (const quote of ['"', "'", "`"]) {
      const quoted = `${quote}${specifier}${quote}`
      for (let at = text.indexOf(quoted); at !== -1; at = text.indexOf(quoted, at + 1))
        spans.push([at + 1, at + 1 + specifier.length])
    }
  }
  return spans
}

/**
 * The comment spans of a JS/TS module: the leading and trailing trivia of each token. Empty when the
 * compiler cannot walk the tokens, so every mention in the file stays an issue.
 */
function triviaCommentRanges(
  ts: typeof TS,
  file: string,
  text: string,
): Array<readonly [number, number]> {
  const spans = new Map<number, number>()
  const add = (ranges: readonly TS.CommentRange[] | undefined): void => {
    for (const range of ranges ?? []) spans.set(range.pos, range.end)
  }
  try {
    const kind = /x$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind)
    const visit = (node: TS.Node): void => {
      // A JSDoc block is itself one of the comments its token's trivia holds; JSX text is not trivia.
      if (node.kind >= ts.SyntaxKind.FirstJSDocNode && node.kind <= ts.SyntaxKind.LastJSDocNode)
        return
      if (ts.isJsxText(node)) return
      const children = node.getChildren(source)
      if (children.length > 0) {
        for (const child of children) visit(child)
        return
      }
      add(ts.getLeadingCommentRanges(text, node.pos))
      add(ts.getTrailingCommentRanges(text, node.end))
    }
    visit(source)
  } catch {
    return []
  }
  return [...spans]
}

const OWN_DIR = new Set(["import.meta.dir", "import.meta.dirname", "__dirname"])

/**
 * The path `relative` names from the folder of `from`, named from the folder of `to`; `undefined` when
 * neither the file nor the target moved, so a file that stays keeps its spelling.
 */
function rebaseRelative(
  from: string,
  to: string,
  relative: string,
  locate: (target: string) => string,
): string | undefined {
  const before = posix.normalize(posix.join(posix.dirname(from), relative))
  const target = locate(before)
  if (from === to && target === before) return undefined
  const next = posix.relative(posix.dirname(to), target) || "."
  return relative.endsWith("/") && next !== "." ? `${next}/` : next
}

/** A shell script's own folder: `$(dirname "$0")`, `$(dirname "${BASH_SOURCE[0]}")`, `${0%/*}`. */
const SHELL_OWN_DIR =
  /\$\(\s*dirname\s+("?)\$(?:0|\{BASH_SOURCE(?:\[0\])?\}|BASH_SOURCE)\1\s*\)|`dirname\s+("?)\$0\2`|\$\{(?:0|BASH_SOURCE(?:\[0\])?)%\/\*\}/g
const SHELL_FILE = /\.(?:sh|bash|zsh)$/

/**
 * Re-point the paths a shell script moving from `from` to `to` builds from its own folder
 * (`cd "$(dirname "$0")/.."`), as `rebaseOwnPaths` does for a module. Returns the new text and the
 * first use of the script's folder with no literal path after it, which the migration cannot follow.
 */
function rebaseShellPaths(
  from: string,
  to: string,
  text: string,
  locate: (target: string) => string,
): { readonly text: string; readonly unfollowed: string | undefined } {
  let unfollowed: string | undefined
  const edits: TextEdit[] = []
  for (const match of text.matchAll(SHELL_OWN_DIR)) {
    const start = match.index + match[0].length
    const trailing = /^\/([\w.@-]+(?:\/[\w.@-]+)*\/?)/.exec(text.slice(start))?.[1]
    if (trailing === undefined) {
      unfollowed ??= match[0]
      continue
    }
    const rebased = rebaseRelative(from, to, trailing, locate)
    if (rebased !== undefined)
      edits.push({ start, end: start + 1 + trailing.length, text: `/${rebased}` })
  }
  let next = text
  for (const edit of edits.reverse())
    next = next.slice(0, edit.start) + edit.text + next.slice(edit.end)
  return { text: next, unfollowed }
}

interface OwnDirAlias {
  readonly name: TS.Identifier
  readonly initializer: TS.Expression
}

/**
 * Top-level `const dir = import.meta.dir` (or `.dirname`, `__dirname`) bindings, by name. A name the
 * file declares anywhere else (a parameter, an inner `let`) is left out: a use could be that binding.
 */
function ownDirAliases(ts: typeof TS, sf: TS.SourceFile): Map<string, OwnDirAlias> {
  const aliases = new Map<string, OwnDirAlias>()
  for (const statement of sf.statements) {
    if (!ts.isVariableStatement(statement)) continue
    if ((statement.declarationList.flags & ts.NodeFlags.Const) === 0) continue
    for (const declaration of statement.declarationList.declarations) {
      const { name, initializer } = declaration
      if (
        ts.isIdentifier(name) &&
        initializer !== undefined &&
        OWN_DIR.has(initializer.getText(sf))
      )
        aliases.set(name.text, { name, initializer })
    }
  }
  if (aliases.size === 0) return aliases
  const declared = new Map<string, number>()
  const count = (node: TS.Node): void => {
    const name =
      ts.isVariableDeclaration(node) ||
      ts.isParameter(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isClassDeclaration(node) ||
      ts.isBindingElement(node)
        ? node.name
        : undefined
    if (name !== undefined && ts.isIdentifier(name))
      declared.set(name.text, (declared.get(name.text) ?? 0) + 1)
    ts.forEachChild(node, count)
  }
  count(sf)
  for (const name of [...aliases.keys()]) if (declared.get(name) !== 1) aliases.delete(name)
  return aliases
}

/**
 * Re-point the paths a module moving from `from` to `to` builds from its own location, so each still
 * reaches what it did: `join(import.meta.dir, "..", "x")` (or `resolve`), `import.meta.dir + "/../x"`,
 * `` `${__dirname}/../x` `` and `new URL("../x", import.meta.url)`, each with literal segments. `locate`
 * maps an app-relative target to where it ends up. Returns the new text and the first use of the
 * module's location it could not follow.
 */
function rebaseOwnPaths(
  ts: typeof TS,
  from: string,
  to: string,
  text: string,
  locate: (target: string) => string,
): { readonly text: string; readonly unfollowed: string | undefined } {
  const sf = ts.createSourceFile(
    to,
    text,
    ts.ScriptTarget.Latest,
    true,
    to.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const edits: TextEdit[] = []
  const followed: Array<readonly [number, number]> = []
  const aliases = ownDirAliases(ts, sf)
  const isOwnDir = (node: TS.Node | undefined): node is TS.Expression =>
    node !== undefined &&
    (OWN_DIR.has(node.getText(sf)) || (ts.isIdentifier(node) && aliases.has(node.text)))
  const isLiteral = (
    node: TS.Node | undefined,
  ): node is TS.StringLiteral | TS.NoSubstitutionTemplateLiteral =>
    node !== undefined && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
  const quoted = (node: TS.Node, value: string): string => {
    const quote = node.getText(sf)[0] ?? '"'
    return `${quote}${value}${quote}`
  }
  const rebased = (relative: string): string | undefined =>
    rebaseRelative(from, to, relative, locate)
  const follow = (
    anchor: TS.Node,
    start: number,
    end: number,
    replacement: string | undefined,
  ): void => {
    followed.push([anchor.getStart(sf), anchor.getEnd()])
    if (replacement !== undefined && text.slice(start, end) !== replacement)
      edits.push({ start, end, text: replacement })
  }

  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node)) {
      const [dir, ...parts] = node.arguments
      const callee = node.expression.getText(sf)
      const first = parts[0]
      const last = parts[parts.length - 1]
      if (
        isOwnDir(dir) &&
        /(?:^|\.)(?:join|resolve)$/.test(callee) &&
        first !== undefined &&
        last !== undefined &&
        parts.every(isLiteral) &&
        !(callee.endsWith("resolve") && parts.some((part) => part.text.startsWith("/")))
      ) {
        const next = rebased(posix.join(...parts.map((part) => part.text)))
        const replacement =
          next === undefined
            ? undefined
            : (parts.length === 1 ? [next] : next.split("/").filter((s) => s !== ""))
                .map((segment) => quoted(first, segment))
                .join(", ")
        follow(dir, first.getStart(sf), last.getEnd(), replacement)
        return
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken &&
      isOwnDir(node.left) &&
      isLiteral(node.right) &&
      node.right.text.startsWith("/")
    ) {
      const next = rebased(node.right.text.slice(1) || ".")
      follow(
        node.left,
        node.right.getStart(sf),
        node.right.getEnd(),
        next === undefined ? undefined : quoted(node.right, `/${next}`),
      )
      return
    }
    if (ts.isTemplateExpression(node) && node.head.text === "" && node.templateSpans.length === 1) {
      const span = node.templateSpans[0]
      if (span !== undefined && isOwnDir(span.expression) && span.literal.text.startsWith("/")) {
        const next = rebased(span.literal.text.slice(1) || ".")
        const replacement =
          next === undefined ? undefined : `\`\${${span.expression.getText(sf)}}/${next}\``
        follow(span.expression, node.getStart(sf), node.getEnd(), replacement)
        return
      }
    }
    if (
      ts.isNewExpression(node) &&
      node.expression.getText(sf) === "URL" &&
      node.arguments?.length === 2 &&
      node.arguments[1]?.getText(sf) === "import.meta.url"
    ) {
      const path = node.arguments[0]
      if (isLiteral(path) && !/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path.text)) {
        const next = rebased(path.text)
        const replacement =
          next === undefined ? undefined : quoted(path, next.startsWith("..") ? next : `./${next}`)
        follow(node.arguments[1], path.getStart(sf), path.getEnd(), replacement)
        return
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  // An alias whose every use was re-pointed is followed too; one left in a call the migration cannot
  // read keeps its `import.meta.dir` unfollowed.
  for (const [name, declaration] of aliases) {
    const isFollowed = (node: TS.Node): boolean =>
      followed.some(([start, end]) => start <= node.getStart(sf) && node.getEnd() <= end)
    const uses: TS.Identifier[] = []
    const collect = (node: TS.Node): void => {
      if (ts.isIdentifier(node) && node.text === name && node !== declaration.name) uses.push(node)
      ts.forEachChild(node, collect)
    }
    collect(sf)
    if (uses.every(isFollowed))
      followed.push([declaration.initializer.getStart(sf), declaration.initializer.getEnd()])
  }

  const unfollowed = [...text.matchAll(new RegExp(SELF_LOCATION.source, "g"))].find(
    (match) => !followed.some(([start, end]) => start <= match.index && match.index < end),
  )?.[0]
  return { text: applyEdits(text, edits), unfollowed }
}

/** Rewrite one relative specifier from `from`'s new location to `target`'s new location, keeping the
 * author's style: extension kept when written, dropped when not, `/index` collapsed when it was. */
function respecify(
  original: string,
  oldTarget: string,
  newFrom: string,
  newTarget: string,
): string {
  const query = original.slice(withoutQuery(original).length)
  const clean = original.slice(0, original.length - query.length)
  let target = newTarget
  const writtenExt = extname(clean)
  const targetExt = extname(oldTarget)
  if (writtenExt === "" || (writtenExt !== targetExt && !RESOLVE_EXTENSIONS.includes(writtenExt))) {
    target = target.slice(0, target.length - extname(target).length)
    if (
      posix.basename(oldTarget).startsWith("index.") &&
      !posix.basename(clean).startsWith("index")
    ) {
      target = posix.dirname(target)
    }
  } else if (writtenExt !== targetExt) {
    target = target.slice(0, target.length - targetExt.length) + writtenExt
  }
  let rel = posix.relative(posix.dirname(newFrom), target)
  if (!rel.startsWith(".")) rel = `./${rel}`
  return rel + query
}

/** A relative specifier whose target does not move, rewritten for an importer that does. */
function rebase(specifier: string, from: string, newFrom: string): string | undefined {
  if (!specifier.startsWith(".") || from === newFrom) return undefined
  const target = posix.join(posix.dirname(from), specifier)
  const rel = posix.relative(posix.dirname(newFrom), target)
  return rel.startsWith(".") ? rel : `./${rel}`
}

/** A split route as an importer sees it: the names that left it, and how this importer spells the
 * backend half they went to. */
interface SplitTarget {
  readonly backend: string
  readonly moved: ReadonlySet<string>
  readonly specifier: string
}

/** `specifier` re-pointed from a split route to its backend half, in the author's extension style. */
function backendSpecifier(specifier: string, route: string, backend: string, from: string): string {
  const query = specifier.slice(withoutQuery(specifier).length)
  const written = extname(specifier.slice(0, specifier.length - query.length))
  const stem = backend.slice(0, -extname(backend).length)
  const target =
    written === ""
      ? stem
      : written === extname(route)
        ? backend
        : `${stem}${written === ".jsx" ? ".js" : written}`
  const rel = posix.relative(posix.dirname(from), target)
  return (rel.startsWith(".") ? rel : `./${rel}`) + query
}

/**
 * Point an importer's named imports of a split route's moved exports (`loader`, `action`, ...) at the
 * backend half, splitting a statement that also names what stayed. What cannot be rewritten (a
 * namespace or dynamic import that reads a moved name, `export *`) is returned as an issue.
 */
function redirectMovedImports(
  ts: typeof TS,
  file: string,
  text: string,
  splitOf: (specifier: string) => SplitTarget | undefined,
): {
  readonly text: string
  readonly issues: readonly string[]
  readonly redirects: ReadonlyArray<{ names: string[]; from: string; to: string }>
} {
  const redirects: Array<{ names: string[]; from: string; to: string }> = []
  const sf = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const edits: TextEdit[] = []
  const issues: string[] = []
  const mentioned = (split: SplitTarget, pattern: (name: string) => RegExp): string[] =>
    [...split.moved].filter((name) => pattern(escapeRegExp(name)).test(text)).sort()
  const quoted = (names: readonly string[]): string => names.map((name) => `"${name}"`).join(", ")
  const visit = (node: TS.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const from = node.moduleSpecifier.text
      const split = splitOf(from)
      if (split === undefined) return
      const clause = ts.isImportDeclaration(node) ? node.importClause : undefined
      const named = ts.isImportDeclaration(node) ? clause?.namedBindings : node.exportClause
      if (named !== undefined && (ts.isNamespaceImport(named) || ts.isNamespaceExport(named))) {
        const reads = mentioned(split, (name) => new RegExp(`\\b${named.name.text}\\.${name}\\b`))
        if (reads.length > 0)
          issues.push(
            `reads ${quoted(reads)} through a namespace import of "${from}", but they moved to "${split.backend}"; import them from there by hand`,
          )
        return
      }
      if (named === undefined) {
        if (ts.isExportDeclaration(node))
          issues.push(
            `re-exports everything from "${from}", but ${quoted([...split.moved].sort())} moved to "${split.backend}"; re-export them from there by hand`,
          )
        return
      }
      const elements: readonly (TS.ImportSpecifier | TS.ExportSpecifier)[] = named.elements
      const isMoved = (el: TS.ImportSpecifier | TS.ExportSpecifier): boolean =>
        split.moved.has((el.propertyName ?? el.name).text)
      const moved = elements.filter(isMoved)
      if (moved.length === 0) return
      redirects.push({
        names: moved.map((el) => (el.propertyName ?? el.name).text),
        from,
        to: split.specifier,
      })
      const kept = elements.filter((el) => !isMoved(el)).map((el) => el.getText(sf))
      const quote = node.moduleSpecifier.getText(sf)[0] ?? '"'
      const attributes = node.attributes ? ` ${node.attributes.getText(sf)}` : ""
      const tail = (specifier: string): string =>
        ` from ${quote}${specifier}${quote}${attributes}${terminatorOf(sf, node)}`
      const keyword = ts.isImportDeclaration(node)
        ? `import ${clause?.isTypeOnly ? "type " : ""}`
        : `export ${node.isTypeOnly ? "type " : ""}`
      const list = (names: readonly string[]): string => `{ ${names.join(", ")} }`
      const backend = `${keyword}${list(moved.map((el) => el.getText(sf)))}${tail(split.specifier)}`
      const stays = [
        ...(clause?.name === undefined ? [] : [clause.name.text]),
        ...(kept.length === 0 ? [] : [list(kept)]),
      ]
      edits.push({
        start: node.getStart(sf),
        end: node.getEnd(),
        text:
          stays.length === 0 ? backend : `${keyword}${stays.join(", ")}${tail(from)}\n${backend}`,
      })
      return
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] !== undefined &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      const literal = node.arguments[0]
      const from = literal.text
      const split = splitOf(from)
      const reads =
        split === undefined ? [] : mentioned(split, (name) => new RegExp(`\\b${name}\\b`))
      if (split !== undefined && reads.length > 0) {
        const names = dynamicReads(ts, sf, node)
        if (
          names !== undefined &&
          names.length > 0 &&
          names.every((name) => split.moved.has(name))
        ) {
          edits.push({
            start: literal.getStart(sf) + 1,
            end: literal.getEnd() - 1,
            text: split.specifier,
          })
          redirects.push({ names, from, to: split.specifier })
        } else
          issues.push(
            `loads "${from}" with import() and mentions ${quoted(reads)}, which moved to "${split.backend}"; load the backend half for them by hand`,
          )
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return { text: applyEdits(text, edits), issues, redirects }
}

/**
 * The exports code reads from what `import()` loads: off the awaited module (`(await import(x)).a`),
 * through a destructuring, or through a variable used only as `mod.a`. `undefined` when the module
 * goes anywhere else, so its reads cannot be listed.
 */
function dynamicReads(
  ts: typeof TS,
  sf: TS.SourceFile,
  call: TS.CallExpression,
): string[] | undefined {
  let node: TS.Node = call
  if (!ts.isAwaitExpression(node.parent)) return undefined
  node = node.parent
  while (ts.isParenthesizedExpression(node.parent)) node = node.parent
  const parent = node.parent
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return [parent.name.text]
  if (!ts.isVariableDeclaration(parent) || parent.initializer !== node) return undefined
  const binding = parent.name
  if (ts.isObjectBindingPattern(binding)) {
    const names: string[] = []
    for (const element of binding.elements) {
      const key = element.propertyName ?? element.name
      if (
        element.dotDotDotToken !== undefined ||
        !(ts.isIdentifier(key) || ts.isStringLiteral(key))
      )
        return undefined
      names.push(key.text)
    }
    return names
  }
  if (!ts.isIdentifier(binding)) return undefined
  const names = new Set<string>()
  let escapes = false
  const visit = (current: TS.Node): void => {
    if (ts.isIdentifier(current) && current.text === binding.text && current !== binding) {
      const owner = current.parent
      if (ts.isPropertyAccessExpression(owner) && owner.expression === current)
        names.add(owner.name.text)
      else if (
        !(
          (ts.isPropertyAccessExpression(owner) ||
            ts.isPropertyAssignment(owner) ||
            ts.isPropertyDeclaration(owner) ||
            ts.isMethodDeclaration(owner)) &&
          owner.name === current
        )
      )
        escapes = true
    }
    ts.forEachChild(current, visit)
  }
  visit(sf)
  return escapes ? undefined : [...names].sort(codeUnitOrder)
}

/** A `workspaces` glob as a matcher over package-relative folder paths. */
function workspacePattern(glob: string): RegExp {
  const source = glob
    .replace(/^\.\//, "")
    .replace(/(?<!\/)\/+$/, "")
    .split("/")
    .map((segment) =>
      segment === "**"
        ? "(?:[^/]+/)*?[^/]*"
        : segment.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replaceAll("*", "[^/]*"),
    )
    .join("/")
  return new RegExp(`^${source}$`)
}

/**
 * The workspace an app belongs to: the nearest folder above it whose package.json declares
 * `workspaces` that include the app, and the package folders those globs (less any `!` exclusion)
 * name, other than the app and any folder that holds it. `undefined` outside one.
 */
function workspaceSiblings(root: string): readonly string[] | undefined {
  for (let dir = dirname(root), depth = 0; depth < 8; dir = dirname(dir), depth += 1) {
    let declared: unknown
    try {
      declared = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")).workspaces
    } catch {
      declared = undefined
    }
    const listed = Array.isArray(declared)
      ? declared
      : typeof declared === "object" && declared !== null
        ? Reflect.get(declared, "packages")
        : undefined
    if (Array.isArray(listed)) {
      const globs = listed.filter((glob): glob is string => typeof glob === "string")
      const include = globs.filter((glob) => !glob.startsWith("!")).map(workspacePattern)
      const exclude = globs
        .filter((glob) => glob.startsWith("!"))
        .map((glob) => workspacePattern(glob.slice(1)))
      const member = (rel: string): boolean =>
        include.some((pattern) => pattern.test(rel)) &&
        !exclude.some((pattern) => pattern.test(rel))
      // The nearest declaration decides, as package managers read it.
      if (!member(toPosix(relative(dir, root)))) return undefined
      const packages: string[] = []
      const walk = (folder: string, depth: number): void => {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith(".") || SKIP_DIRS.has(entry.name))
            continue
          const full = join(folder, entry.name)
          const rel = toPosix(relative(dir, full))
          if (exclude.some((pattern) => pattern.test(rel))) continue
          if (member(rel) && existsSync(join(full, "package.json"))) {
            const inside = toPosix(relative(full, root))
            if (inside.startsWith("../") || isAbsolute(inside)) packages.push(full)
            continue
          }
          if (depth < 4) walk(full, depth + 1)
        }
      }
      walk(dir, 0)
      return packages.sort()
    }
    if (dirname(dir) === dir) return undefined
  }
  return undefined
}

/**
 * Where code in a workspace sibling names an app file that moves: a relative import into the app, or
 * the file's path in a string or command (`bun -e 'import("./src/x.ts")'` with the app as its working
 * directory). Only files that mention the app's folder or package name are read further, and a path
 * the sibling's own package holds is its own file. Every line that names a path is listed, each marked
 * when it lies only in a comment. Report-only: the migration never edits a sibling.
 */
function siblingReferences(
  ts: typeof TS,
  root: string,
  pkg: string,
  file: string,
  text: string,
  moves: ReadonlyMap<string, string>,
  known: ReadonlySet<string>,
  ownName: string | undefined,
): Array<{
  readonly from: string
  readonly to: string
  readonly lines: readonly number[]
  readonly commentLines: readonly number[]
}> {
  const abs = join(pkg, file)
  // A process started in the app (`cwd: \`${repo}apps/web\``) reads its paths from the app root.
  const runsInApp = new RegExp(
    `\\bcwd\\s*:[^,\\n]*\\b${escapeRegExp(posix.basename(toPosix(root)))}\\b`,
  ).test(text)
  const comments = /\.[cm]?[jt]sx?$/.test(file) ? triviaCommentRanges(ts, file, text) : []
  const found = new Map<string, { to: string; lines: Set<number>; commentLines: Set<number> }>()
  const report = (from: string, index: number, length: number): void => {
    const to = moves.get(from)
    if (to === undefined) return
    const entry = found.get(from) ?? { to, lines: new Set(), commentLines: new Set() }
    found.set(from, entry)
    const line = text.slice(0, index).split("\n").length
    const inComment = comments.some(([start, end]) => start <= index && index + length <= end)
    ;(inComment ? entry.commentLines : entry.lines).add(line)
  }
  if (/\.(?:[cm]?[jt]sx?)$/.test(file)) {
    for (const { specifier } of importsOf(ts, file, text)) {
      const clean = withoutQuery(specifier)
      const inApp = clean.startsWith(".")
        ? toPosix(relative(root, resolve(dirname(abs), clean)))
        : ownName !== undefined && clean.startsWith(`${ownName}/`)
          ? clean.slice(ownName.length + 1)
          : undefined
      if (inApp === undefined || inApp.startsWith("../") || isAbsolute(inApp)) continue
      const target = resolveIn(known, "index.ts", `./${inApp}`)
      if (target !== undefined) report(target, text.indexOf(specifier), specifier.length)
    }
  }
  for (const from of moves.keys()) {
    const stem = SOURCE_FILE.test(from)
      ? from.slice(0, from.length - extname(from).length)
      : undefined
    const pattern = new RegExp(
      `(?<![\\w.-])(?:\\./)?(?:${escapeRegExp(from)}(?![\\w])${stem === undefined ? "" : `|${escapeRegExp(stem)}(?=["'\`])`})`,
      "g",
    )
    for (const match of text.matchAll(pattern)) {
      // `packages/x/src/a.ts` names another package's `src/a.ts`; only a prefix that reaches the
      // app counts, and a path the sibling holds itself is its own.
      const prefix = /(?:[\w.@-]+\/)+$/.exec(text.slice(0, match.index))?.[0] ?? ""
      const bases = prefix === "" ? [] : [dirname(abs), pkg, dirname(pkg), dirname(dirname(pkg))]
      if (prefix !== "" && !bases.some((base) => resolve(base, prefix) === root)) continue
      const own = existsSync(join(pkg, from)) || existsSync(join(dirname(abs), from))
      if (prefix === "" && own && !runsInApp) continue
      report(from, match.index, match[0].length)
    }
  }
  const byNumber = (a: number, b: number): number => a - b
  return [...found].map(([from, { to, lines, commentLines }]) => ({
    from,
    to,
    lines: [...lines].sort(byNumber),
    commentLines: [...commentLines].filter((line) => !lines.has(line)).sort(byNumber),
  }))
}

/** The package folder an app without its own package.json sits in (`--dir src`), at most two levels
 * up and never a workspace root, so the scan beside it stays inside one package. */
function enclosingPackage(root: string): string | undefined {
  if (existsSync(join(root, "package.json"))) return undefined
  for (const dir of [dirname(root), dirname(dirname(root))]) {
    const manifest = join(dir, "package.json")
    if (dir === root || !existsSync(manifest)) continue
    try {
      const parsed: unknown = JSON.parse(readFileSync(manifest, "utf8"))
      const workspace = typeof parsed === "object" && parsed !== null && "workspaces" in parsed
      return workspace ? undefined : dir
    } catch {
      return undefined
    }
  }
  return undefined
}

function rewriteImports(
  ts: typeof TS,
  file: string,
  text: string,
  rewrite: (specifier: string) => string | undefined,
): string {
  const replace = (code: string, offset: number, out: TextEdit[], kind: TS.ScriptKind): void => {
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
    const visit = (node: TS.Node): void => {
      let literal: TS.StringLiteralLike | undefined
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      )
        literal = node.moduleSpecifier
      else if (
        ts.isImportTypeNode(node) &&
        ts.isLiteralTypeNode(node.argument) &&
        ts.isStringLiteral(node.argument.literal)
      )
        literal = node.argument.literal
      else if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) && node.expression.text === "require"))
      ) {
        const arg = node.arguments[0]
        if (arg !== undefined && ts.isStringLiteralLike(arg)) literal = arg
      } else if (ts.isCallExpression(node)) literal = mockedSpecifier(ts, node)
      if (literal !== undefined) {
        const next = rewrite(literal.text)
        if (next !== undefined && next !== literal.text) {
          out.push({
            start: offset + literal.getStart(sf) + 1,
            end: offset + literal.getEnd() - 1,
            text: next,
          })
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  const edits: TextEdit[] = []
  // A match's group 2 is the specifier; group 1 is everything before it.
  const rewriteMatches = (pattern: RegExp): void => {
    for (const match of text.matchAll(pattern)) {
      const next = rewrite(match[2] ?? "")
      if (next !== undefined) {
        const start = (match.index ?? 0) + (match[1] ?? "").length
        edits.push({ start, end: start + (match[2] ?? "").length, text: next })
      }
    }
  }
  if (/\.(?:svelte|vue)$/.test(file)) {
    for (const block of scriptBlocks(text))
      replace(text.slice(block.start, block.end), block.start, edits, ts.ScriptKind.TS)
  } else if (file.endsWith(".css")) {
    rewriteMatches(/(@import\s+(?:url\()?["'])([^"']+)["']/g)
  } else if (file.endsWith(".mdx")) {
    rewriteMatches(/^((?:import|export)\s[^\n]*?from\s+["'])([^"']+)["']/gm)
  } else if (/\.[cm]?[jt]sx?$/.test(file)) {
    replace(text, 0, edits, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  }
  return applyEdits(text, edits)
}

/** `ServerOnly` imported from `@nifrajs/web` becomes `BackendOnly`, along with every use of it. */
function renameRetiredTypes(ts: typeof TS, file: string, text: string): string {
  if (!text.includes("ServerOnly")) return text
  const edits: TextEdit[] = []
  const scan = (code: string, offset: number, kind: TS.ScriptKind): void => {
    const sf = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, kind)
    const rename = (node: TS.Node): void => {
      edits.push({
        start: offset + node.getStart(sf),
        end: offset + node.getEnd(),
        text: "BackendOnly",
      })
    }
    let unaliased = false
    for (const statement of sf.statements) {
      if (
        !ts.isImportDeclaration(statement) ||
        !ts.isStringLiteral(statement.moduleSpecifier) ||
        statement.moduleSpecifier.text !== "@nifrajs/web"
      )
        continue
      const bindings = statement.importClause?.namedBindings
      if (bindings === undefined || !ts.isNamedImports(bindings)) continue
      for (const element of bindings.elements) {
        if (element.propertyName?.text === "ServerOnly") rename(element.propertyName)
        else if (element.propertyName === undefined && element.name.text === "ServerOnly")
          unaliased = true
      }
    }
    if (!unaliased) return
    const visit = (node: TS.Node): void => {
      if (ts.isIdentifier(node) && node.text === "ServerOnly") rename(node)
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
  if (/\.(?:svelte|vue)$/.test(file)) {
    for (const block of scriptBlocks(text))
      scan(text.slice(block.start, block.end), block.start, ts.ScriptKind.TS)
  } else if (/\.[cm]?[jt]sx?$/.test(file)) {
    scan(text, 0, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  }
  return applyEdits(text, edits)
}

// ---------------------------------------------------------------------------------------------------
// The migration
// ---------------------------------------------------------------------------------------------------

/** Root files that stay where they are: the CLI's config, and scripts no build loads. */
/** The config files the loader reads, old layout included; a path field may live in any of them. */
const CONFIG_FILES = ["nifra.config.ts", "framework.ts", "backend/framework.ts"]

interface ConfigEntry extends StaticConfigPath {
  /** `clientModule`, or `componentPipeline.entries.<name>`. */
  readonly field: string
  readonly role: "frontend" | "backend"
}

/**
 * The module paths a config exports, read statically: `clientModule` and the component pipeline's
 * `entries`. The browser loads `clientModule` and `entries.client`; `ssr` and `rsc` run on the server.
 */
function configEntries(ts: typeof TS, file: string, text: string): ConfigEntry[] {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const bare = (node: TS.Expression | undefined): TS.Expression | undefined => {
    let current = node
    while (
      current !== undefined &&
      (ts.isAsExpression(current) ||
        ts.isSatisfiesExpression(current) ||
        ts.isParenthesizedExpression(current))
    )
      current = current.expression
    return current
  }
  const read = configPathReader(ts, sf)
  const out: ConfigEntry[] = []
  const literal = (field: string, role: ConfigEntry["role"], node: TS.Expression | undefined) => {
    const path = read(node)
    if (path !== undefined) out.push({ ...path, field, role })
  }
  for (const statement of sf.statements) {
    if (
      !ts.isVariableStatement(statement) ||
      !hasModifier(ts, statement, ts.SyntaxKind.ExportKeyword)
    )
      continue
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue
      if (declaration.name.text === "clientModule")
        literal("clientModule", "frontend", declaration.initializer)
      if (declaration.name.text !== "componentPipeline") continue
      const pipeline = bare(declaration.initializer)
      if (pipeline === undefined || !ts.isObjectLiteralExpression(pipeline)) continue
      for (const property of pipeline.properties) {
        if (!ts.isPropertyAssignment(property) || property.name.getText(sf) !== "entries") continue
        const entries = bare(property.initializer)
        if (entries === undefined || !ts.isObjectLiteralExpression(entries)) continue
        for (const entry of entries.properties) {
          if (!ts.isPropertyAssignment(entry)) continue
          const name = entry.name.getText(sf).replace(/^["']|["']$/g, "")
          if (name === "client" || name === "ssr" || name === "rsc")
            literal(
              `componentPipeline.entries.${name}`,
              name === "client" ? "frontend" : "backend",
              entry.initializer,
            )
        }
      }
    }
  }
  return out
}

/** The package an import names: `@scope/pkg` or `pkg`, without a subpath. */
const packageName = (specifier: string): string => {
  const parts = specifier.split("/")
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "")
}

const isRootScript = (file: string, rootMoves: Readonly<Record<string, string>>): boolean =>
  !file.includes("/") && SOURCE_FILE.test(file) && rootMoves[file] === undefined
export const isTestFile = (file: string): boolean =>
  /(?:^|\/)(?:test|tests|__tests__)\//.test(file) || /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(file)

/** The web config an app has, old root `framework.ts` included, or `undefined`. */
const webConfigFile = (
  root: string,
  rootMoves: Readonly<Record<string, string>>,
): string | undefined =>
  rootMoves["framework.ts"] !== undefined
    ? "framework.ts"
    : existsSync(join(root, FRAMEWORK_FILE))
      ? FRAMEWORK_FILE
      : hasWebConfig(root, ".")
        ? CONFIG_FILE
        : undefined

/**
 * `"api"` when the app declares `"nifra": { "kind": "api" }`, or has no web config, no `routes/` and a
 * backend; `"web"` when it has `routes/`. Web config without `routes/` could be either, so it throws.
 */
function layoutMode(root: string, rootMoves: Readonly<Record<string, string>>): "web" | "api" {
  const declared = createKindProbe(root)(root)
  if (declared.invalid !== undefined) throw new Error(declared.invalid)
  const config = webConfigFile(root, rootMoves)
  if (declared.kind === "api") {
    if (config === undefined) return "api"
    throw new Error(
      `[nifra] ${declared.manifest} declares "nifra": { "kind": "api" }, but ${root} has web config (${config}); remove "kind" to migrate it as a web app, or remove the web config`,
    )
  }
  if (existsSync(join(root, "routes"))) return "web"
  const nested = nestedAppHint(root)
  if (config !== undefined) {
    throw new Error(
      `[nifra] no routes/ directory in ${root}, but it has web config (${config}). A web app is file-routed under routes/; if this one serves no pages, remove the web config and declare "nifra": { "kind": "api" } in package.json${nested}`,
    )
  }
  if (declared.kind === "web") throw new Error(`[nifra] no routes/ directory in ${root}${nested}`)
  if (rootMoves["backend.ts"] === undefined && !existsSync(join(root, BACKEND_APP_FILE))) {
    throw new Error(
      `[nifra] ${root} has no routes/, no web config and no backend (a backend.ts that exports \`backend\`, or ${BACKEND_APP_FILE}); there is nothing to migrate${nested}`,
    )
  }
  return "api"
}

/** An app one folder down (`src/routes/`): the `--dir` that migrates it, as a sentence to append. */
function nestedAppHint(root: string): string {
  const found = readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        !SKIP_DIRS.has(entry.name) &&
        existsSync(join(root, entry.name, "routes")),
    )
    .map((entry) => entry.name)
    .sort(codeUnitOrder)
  const first = found[0]
  if (first === undefined) return ""
  return `. ${found.map((name) => `${name}/routes/`).join(", ")} exists: run \`nifra migrate layout --dir ${first}\` to migrate the app there`
}

async function planLayoutMigration(
  appRoot: string,
  options: LayoutMigrationOptions = {},
): Promise<LayoutMigrationPlan> {
  const ts = options.typescript ?? (await importTypeScript())
  if (ts === undefined)
    throw new Error("[nifra] `nifra migrate layout` needs TypeScript: bun add -d typescript")
  const root = resolve(appRoot)
  // Only a root file that exports what the old layout read moves; any other backend.ts is a module.
  const rootMoves: Readonly<Record<string, string>> = Object.fromEntries(retiredRootFiles(root))
  const mode = layoutMode(root, rootMoves)
  // An API-only app has no browser: nothing to split, and every file is server code where it is.
  const api = mode === "api"
  const zones = appZones(root)
  const configured = [...(zones.backend ?? []), ...(zones.frontend ?? []), ...(zones.shared ?? [])]
  const inConfiguredFolder = (file: string): boolean =>
    configured.some((folder) => file === folder || file.startsWith(`${folder}/`))
  const original: Files = new Map()
  const everyFile = listFiles(root)
  for (const file of everyFile) {
    if (SOURCE_FILE.test(file) || file.endsWith(".css"))
      original.set(file, readFileSync(join(root, file), "utf8"))
  }
  const issues: LayoutMigrationIssue[] = []
  const splits: Array<{ file: string; backend: string; moved: string[]; shared?: string }> = []
  /** The app after the migration: new path -> text. */
  const next: Files = new Map(original)
  /** Old path -> new path, for every file that moves. */
  const moveMap = new Map<string, string>()

  // 1-2. Route halves and middleware.
  const backendHalves = new Map<string, string>()
  for (const [file, text] of original) {
    if (api || !file.startsWith("routes/") || file.includes(".backend.")) continue
    if (/(?:^|\/)_middleware\.[cm]?[jt]sx?$/.test(file)) {
      const target = posix.join(posix.dirname(file), "_layout.backend.ts")
      backendHalves.set(
        target,
        mergeModules(ts, backendHalves.get(target) ?? "", middlewareSource(ts, text, file)),
      )
      next.delete(file)
      splits.push({ file, backend: target, moved: ["middleware"] })
      continue
    }
    if (!ROUTE_FILE.test(file)) continue
    const backendFile = file.replace(ROUTE_FILE, ".backend.ts")
    const specifier = `./${posix.basename(backendFile)}`
    const sharedFile = file.replace(ROUTE_FILE, ".shared.ts")
    // A taken name leaves data both halves read copied into each, as reported.
    const splitOptions: SplitOptions =
      next.has(sharedFile) || existsSync(join(root, sharedFile))
        ? {}
        : { sharedFile: posix.basename(sharedFile) }
    let result: SplitResult
    if (/\.(?:svelte|vue)$/.test(file)) {
      const blocks = scriptBlocks(text)
      const block =
        blocks.find((b) => b.module) ?? blocks.find((b) => !b.setup && file.endsWith(".vue"))
      if (block === undefined) continue
      const inner = splitRouteSource(
        ts,
        text.slice(block.start, block.end),
        "block.ts",
        specifier,
        splitOptions,
      )
      result = {
        ...inner,
        frontend: `${text.slice(0, block.start)}\n${inner.frontend}${text.slice(block.end)}`,
      }
    } else if (file.endsWith(".mdx")) {
      if (
        /^export\s+(?:async\s+)?(?:const|function|let)\s+(?:loader|action|getStaticPaths|prerender|revalidate)\b/m.test(
          text,
        )
      ) {
        issues.push({
          file,
          reason: "an MDX route exports server code; move it to the route's .backend.ts by hand",
        })
      }
      continue
    } else {
      result = splitRouteSource(ts, text, file, specifier, splitOptions)
    }
    if (result.backend === undefined) continue
    next.set(file, result.frontend)
    backendHalves.set(
      backendFile,
      mergeModules(ts, backendHalves.get(backendFile) ?? "", result.backend),
    )
    if (result.shared === undefined)
      splits.push({ file, backend: backendFile, moved: [...result.moved] })
    else {
      next.set(sharedFile, result.shared)
      splits.push({ file, backend: backendFile, moved: [...result.moved], shared: sharedFile })
    }
    for (const reason of result.issues) issues.push({ file, reason })
  }
  for (const [file, text] of backendHalves) {
    const existing = next.get(file)
    next.set(file, existing === undefined ? text : mergeModules(ts, existing, text))
  }

  // 3-4. Zoning by runtime reachability, on the post-split graph.
  for (const [from, to] of Object.entries(rootMoves)) if (next.has(from)) moveMap.set(from, to)
  // Assets (images, fonts) resolve too, so they move with the modules that import them.
  const known = new Set([...next.keys(), ...everyFile])
  const knownPaths = new Set([...known].map((file) => join(root, file)))
  // Route halves the split creates resolve before they are written.
  const resolver = createSpecifierResolver({
    moduleExists: (path) => knownPaths.has(path) || isFile(path),
  })
  const realRoot = realpathOrSelf(root)
  /** An app file as the migration names it, from a path the resolver found (real, or as planned). */
  const appFile = (path: string | undefined): string | undefined => {
    if (path === undefined) return undefined
    for (const base of [realRoot, root]) {
      const rel = toPosix(relative(base, path))
      if (!rel.startsWith("../") && !isAbsolute(rel)) return rel
    }
    return undefined
  }
  /** A non-relative specifier the app's tsconfig `paths`/`baseUrl` or package.json `imports` maps to
   * one of its files, as the bundler reads it. */
  const viaAlias = (file: string, specifier: string): string | undefined => {
    if (specifier.startsWith(".") || isAbsolute(specifier)) return undefined
    const rel = appFile(resolver(join(root, file), withoutQuery(specifier)))
    return rel === undefined || !known.has(rel) ? undefined : rel
  }
  const resolveAny = (file: string, specifier: string): string | undefined =>
    resolveIn(known, file, specifier) ?? viaAlias(file, specifier)
  const ownName = (() => {
    try {
      const name: unknown = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).name
      return typeof name === "string" ? name : undefined
    } catch {
      return undefined
    }
  })()
  const installed = new Map<string, boolean>()
  /** Whether a bare specifier names something outside the app that exists: a built-in, a URL or a
   * scheme the bundler owns, the app's own package name, or a package installed at or above it. */
  const external = (specifier: string): boolean => {
    if (/^[a-z][a-z\d+.-]*:/i.test(specifier) || specifier === "bun") return true
    const name = packageName(withoutQuery(specifier))
    if (builtinModules.includes(name) || name === ownName) return true
    let found = installed.get(name)
    if (found === undefined) {
      const types = `@types/${name.startsWith("@") ? name.slice(1).replace("/", "__") : name}`
      found = false
      for (let dir = root; ; dir = dirname(dir)) {
        if (
          existsSync(join(dir, "node_modules", name)) ||
          existsSync(join(dir, "node_modules", types))
        ) {
          found = true
          break
        }
        if (dirname(dir) === dir) break
      }
      installed.set(name, found)
    }
    return found
  }
  // A test (or any module) that imports `loader` from a page would import a name the page no longer
  // exports: it reads it from the backend half instead.
  const splitRoutes = new Map<string, { backend: string; moved: ReadonlySet<string> }>()
  for (const split of splits)
    if (next.has(split.file)) splitRoutes.set(split.file, { ...split, moved: new Set(split.moved) })
  /** `base` is where `file` is relative to: the app root, or the package folder around it. */
  const splitTarget =
    (base: string, file: string, resolve: (specifier: string) => string | undefined) =>
    (specifier: string): SplitTarget | undefined => {
      const route = resolve(specifier)
      const split = route === undefined ? undefined : splitRoutes.get(route)
      if (route === undefined || split === undefined) return undefined
      const inBase = (path: string): string => toPosix(relative(base, join(root, path)))
      const relativePath = backendSpecifier(specifier, inBase(route), inBase(split.backend), file)
      const respelled = specifier.startsWith(".")
        ? relativePath
        : (resolver.respell(join(base, file), specifier, join(root, split.backend)) ?? relativePath)
      return { backend: split.backend, moved: split.moved, specifier: respelled }
    }
  const redirectedFiles = new Set<string>()
  for (const [file, text] of splitRoutes.size === 0 ? [] : next) {
    if (splitRoutes.has(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue
    const redirected = redirectMovedImports(
      ts,
      file,
      text,
      splitTarget(root, file, (specifier) => resolveAny(file, specifier)),
    )
    if (redirected.text !== text) {
      next.set(file, redirected.text)
      redirectedFiles.add(file)
    }
    for (const reason of redirected.issues) issues.push({ file, reason })
  }
  const edges = new Map<string, Array<{ target: string; typeOnly: boolean }>>()
  for (const [file, text] of api ? [] : next) {
    const refs: Array<{ target: string; typeOnly: boolean }> = []
    const reported = new Set<string>()
    for (const ref of importsOf(ts, file, text)) {
      if (ref.specifier === "@nifrajs/web/plugins/vite-server-only") {
        issues.push({
          file,
          reason:
            "imports the retired @nifrajs/web/plugins/vite-server-only; remove it: nifra's Vite builds and dev server enforce the zones themselves (a hand-built Vite config uses viteLeakGuard from @nifrajs/web/plugins/vite-leak-guard)",
        })
      }
      const target = resolveAny(file, ref.specifier)
      if (target !== undefined) refs.push({ target, typeOnly: ref.typeOnly })
      else if (
        !ref.specifier.startsWith(".") &&
        !isAbsolute(ref.specifier) &&
        RETIRED_SPECIFIERS[ref.specifier] === undefined &&
        resolver(join(root, file), ref.specifier) === undefined &&
        !external(ref.specifier) &&
        !reported.has(ref.specifier)
      ) {
        reported.add(ref.specifier)
        issues.push({
          file,
          reason: `"${ref.specifier}" names no installed package and no file through the app's tsconfig paths or package.json imports, so the migration cannot tell where it belongs; check it by hand`,
        })
      }
    }
    // What a glob loads is imported too: the files it matches go where the module that loads them goes.
    for (const call of globCalls(ts, file, text)) {
      const targets = call.literal
        ? globTargets(
            file,
            call.patterns.map((pattern) => pattern.text),
            known,
          )
        : undefined
      if (targets === undefined) {
        issues.push({
          file,
          reason: `the import.meta.glob on line ${call.line} takes a pattern the migration cannot read (computed, or not starting with ./, ../ or /), so the files it loads stay where they are; check it by hand`,
        })
        continue
      }
      for (const target of targets) refs.push({ target, typeOnly: false })
    }
    edges.set(file, refs)
  }
  // The config's module paths are entries too: the browser loads `clientModule`.
  const entries = CONFIG_FILES.filter((file) => next.has(file)).flatMap((file) =>
    configEntries(ts, file, next.get(file) ?? "").map((entry) => ({
      ...entry,
      file,
      // A string is read from the app root, whichever config file holds it; a joined path from the
      // config's own folder.
      target:
        entry.base === "app"
          ? resolveAny("nifra.config.ts", entry.path)
          : resolveIn(known, file, entry.path.startsWith("../") ? entry.path : `./${entry.path}`),
    })),
  )
  const entryTargets = (role: ConfigEntry["role"]): Set<string> =>
    new Set(
      entries.flatMap((entry) =>
        entry.role === role && entry.target !== undefined ? [entry.target] : [],
      ),
    )
  const browserEntries = entryTargets("frontend")
  const serverEntries = entryTargets("backend")
  const files = [...new Set([...next.keys(), ...everyFile.filter((f) => !original.has(f))])]
  const frontendRoots = [
    ...files.filter(
      (f) =>
        f.startsWith("routes/") && ROUTE_FILE.test(f) && !f.includes(".backend.") && !isTestFile(f),
    ),
    ...browserEntries,
  ]
  // A route page the server imports - a generated `server-manifest.ts` imports them all - is rendered
  // there, not run as server code, so the server's walk stops at it: what only pages use stays frontend.
  const pages = new Set(frontendRoots.filter((f) => !browserEntries.has(f)))
  const reach = (roots: readonly string[], stopAt?: ReadonlySet<string>): Set<string> => {
    const seen = new Set<string>()
    const queue = [...roots]
    while (queue.length > 0) {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
      const file = queue.pop() as string
      if (seen.has(file)) continue
      seen.add(file)
      if (stopAt?.has(file)) continue
      for (const edge of edges.get(file) ?? []) if (!edge.typeOnly) queue.push(edge.target)
    }
    return seen
  }
  const backendRoots = [
    ...files.filter(
      (f) =>
        (f.startsWith("routes/") && f.includes(".backend.")) ||
        f.startsWith("backend/") ||
        rootMoves[f] !== undefined ||
        (isRootScript(f, rootMoves) &&
          f !== "nifra.config.ts" &&
          !isTestFile(f) &&
          !browserEntries.has(f)),
    ),
    ...serverEntries,
  ]
  const browser = reach(frontendRoots)
  const server = reach(backendRoots, pages)
  // What the app's own server modules reach, without the root scripts: a root file in here is a module
  // the app imports, not an entry, so it moves into a zone.
  const appServer = reach(
    backendRoots.filter(
      (f) => f.includes("/") || rootMoves[f] !== undefined || serverEntries.has(f),
    ),
    pages,
  )
  // A `.server` module ran empty in the browser, so only server code used it: it moves under backend/.
  for (const file of api ? [] : files) {
    if (!LEGACY_SERVER.test(file) || isTestFile(file)) continue
    const parts = file.replace(LEGACY_SERVER, "$1").split("/")
    if (parts.length > 1 && ZONE_DIRS.has(parts[0] ?? "")) parts.shift()
    const to = `backend/${parts.join("/")}`
    moveMap.set(file, to)
    if (browser.has(file)) {
      issues.push({
        file,
        reason: `a route frontend still imports it at runtime, where it ran empty as a ".server" module; move that use into the route's backend half before it moves to ${to}`,
      })
    }
  }
  /** With `zones`, the files that stay where they are and the side package.json gives them. */
  const inPlace = new Map<string, FolderSide>()
  const zoneOf = (file: string): FolderSide =>
    browser.has(file) && server.has(file) ? "shared" : browser.has(file) ? "frontend" : "backend"
  for (const file of api ? [] : files) {
    if (
      moveMap.has(file) ||
      isTestFile(file) ||
      file.endsWith(".d.ts") ||
      file === "nifra.config.ts" ||
      inConfiguredFolder(file)
    )
      continue
    if (/\.(?:frontend|backend|shared|fn)\.[cm]?[jt]sx?$/.test(file)) continue
    const top = file.split("/")[0] ?? ""
    if (file.includes("/")) {
      if (ZONE_DIRS.has(top) || (!browser.has(file) && !server.has(file))) continue
    } else if (!browser.has(file) && !appServer.has(file)) continue
    const zone = zoneOf(file)
    if (DATA_FILE.test(file) && options.zones === true) {
      inPlace.set(file, zone)
      continue
    }
    if (DATA_FILE.test(file)) {
      const folder = file.includes("/") ? posix.dirname(file) : undefined
      issues.push({
        file,
        reason: `is data ${zone === "shared" ? "both sides import" : `${zone} code imports`}, and a build only loads files in a zone; it stays here because other tools may read it by path. Move it to "${zone}/${file}" by hand, or ${folder === undefined ? "into a folder listed" : `list "${folder}"`} under "nifra": { "zones": { "${zone}": [...] } } in package.json`,
      })
      continue
    }
    moveMap.set(file, `${zone}/${file}`)
  }
  // A folder whose reached files all move into one zone takes its other files along: a file nothing
  // imports at runtime (a component not used yet, an asset) has no zone of its own, and leaving it
  // behind splits the folder for every tool that lists it. Server built-ins never go to the browser.
  const zonesUnder = new Map<string, Set<string>>()
  for (const [from, to] of moveMap) {
    if (isTestFile(from)) continue
    for (let dir = posix.dirname(from); dir !== "."; dir = posix.dirname(dir)) {
      zonesUnder.set(dir, (zonesUnder.get(dir) ?? new Set<string>()).add(to.split("/")[0] ?? ""))
    }
  }
  for (const file of api ? [] : files) {
    if (moveMap.has(file) || browser.has(file) || server.has(file)) continue
    if (ZONE_DIRS.has(file.split("/")[0] ?? "") || inConfiguredFolder(file)) continue
    // A test and its snapshot follow their subject below.
    if (
      isTestFile(file) ||
      file.endsWith(".snap") ||
      file.endsWith(".d.ts") ||
      DATA_FILE.test(file)
    )
      continue
    let zones: ReadonlySet<string> | undefined
    for (
      let dir = posix.dirname(file);
      dir !== "." && zones === undefined;
      dir = posix.dirname(dir)
    ) {
      // A nested package is its own install, never part of the app's folder.
      if (existsSync(join(root, dir, "package.json"))) break
      zones = zonesUnder.get(dir)
    }
    const [zone] = zones?.size === 1 ? zones : []
    if (zone === undefined) continue
    if (zone !== "backend" && /from\s+["'](?:node:|bun:)/.test(next.get(file) ?? "")) continue
    moveMap.set(file, `${zone}/${file}`)
  }
  if (options.zones === true) {
    for (const [from, to] of moveMap) {
      const side = FOLDER_SIDES.find((side) => to === `${side}/${from}`)
      if (side === undefined) continue
      inPlace.set(from, side)
      moveMap.delete(from)
    }
  }
  const declared = zoneDeclarations(inPlace, files, (file) => next.get(file), inConfiguredFolder)
  const claimed = new Map<string, string>()
  for (const [from, to] of moveMap) {
    const holder = claimed.get(to) ?? (known.has(to) && !moveMap.has(to) ? to : undefined)
    if (holder === undefined) {
      claimed.set(to, from)
      continue
    }
    issues.push({
      file: from,
      reason: `would move to "${to}", which ${holder === to ? "already exists" : `"${holder}" moves to as well`}; move it by hand`,
    })
    moveMap.delete(from)
  }
  const newPath = (file: string): string => moveMap.get(file) ?? file
  // A test beside its subject (`x.test.ts` by `x.ts`, or in a `__tests__/` under its folder) moves
  // with it, snapshots included, once the subject's place is settled; a test never decides a zone.
  const present = new Set(files)
  for (const test of files) {
    const stem = /^(.+?)\.(?:test|spec)\.[cm]?[jt]sx?$/.exec(posix.basename(test))?.[1]
    if (stem === undefined || moveMap.has(test) || !next.has(test)) continue
    const dir = posix.dirname(test)
    const nested = posix.basename(dir) === "__tests__"
    const home = nested ? posix.dirname(dir) : dir
    const subjects = SUBJECT_EXTENSIONS.map((ext) => posix.join(home, `${stem}${ext}`)).filter(
      (file) => present.has(file) && !isTestFile(file),
    )
    const subject = subjects.find((file) => moveMap.has(file))
    if (subject === undefined) continue
    if (new Set(subjects.map((file) => posix.dirname(newPath(file)))).size > 1) {
      issues.push({
        file: test,
        reason: `tests ${subjects.map((file) => `"${file}"`).join(" and ")}, which end up in different folders, so it stays here; move it by hand`,
      })
      continue
    }
    const to = posix.join(
      posix.dirname(newPath(subject)),
      nested ? "__tests__" : "",
      posix.basename(test),
    )
    const pairs: Array<readonly [string, string]> = [[test, to]]
    const snapshot = posix.join(dir, "__snapshots__", `${posix.basename(test)}.snap`)
    if (present.has(snapshot))
      pairs.push([
        snapshot,
        posix.join(posix.dirname(to), "__snapshots__", posix.basename(snapshot)),
      ])
    const taken = pairs.find(([, to]) => claimed.has(to) || (known.has(to) && !moveMap.has(to)))
    if (taken !== undefined) {
      issues.push({
        file: test,
        reason: `would follow "${subject}" to "${taken[1]}", which already exists or another file moves to; move it by hand`,
      })
      continue
    }
    for (const [from, to] of pairs) {
      moveMap.set(from, to)
      claimed.set(to, from)
    }
  }
  for (const [from, to] of [
    ...moveMap,
    ...[...inPlace].map(([file, side]) => [file, side] as const),
  ]) {
    // A test is never bundled, so its own server imports decide nothing.
    if (isTestFile(from)) continue
    if (
      (to === "shared" || to.startsWith("shared/")) &&
      /from\s+["'](?:node:|bun:)/.test(next.get(from) ?? "")
    ) {
      issues.push({
        file: from,
        reason: `both halves import it at runtime, but it uses a server built-in; split it before ${to === "shared" ? "zoning it shared" : `moving to ${to}`}`,
      })
    }
  }

  // 5. Rewrite imports to the new locations.
  const final: Files = new Map()
  const rewritten: string[] = []
  // The app as the migration leaves it, where every rewritten specifier must reach its target.
  const planned = new Set(
    [...known].filter((file) => next.has(file) || !original.has(file)).map(newPath),
  )
  const plannedResolver = createSpecifierResolver({
    moduleExists: (path) => {
      const file = appFile(path)
      if (file !== undefined && (planned.has(file) || known.has(file))) return planned.has(file)
      return isFile(path)
    },
  })
  /** Whether `specifier`, written in `from` after the moves, loads `target` there. */
  const reaches = (from: string, specifier: string, target: string): boolean =>
    specifier.startsWith(".")
      ? resolveIn(planned, from, specifier) === target
      : appFile(plannedResolver(join(root, from), withoutQuery(specifier))) === target
  const unreached = new Set<string>()
  const unreachable = (file: string, specifier: string, target: string, from: string): void => {
    if (unreached.has(`${file}\0${specifier}`)) return
    unreached.add(`${file}\0${specifier}`)
    issues.push({
      file,
      reason: `"${specifier}" names "${target}", which moves to "${newPath(target)}", and no specifier the migration can write from "${from}" reaches it there; point it there by hand`,
    })
  }
  /**
   * How `from` names `target` after the moves, for the alias `specifier` that `file` writes: as written
   * while it still reaches it, through the same alias when one of its targets covers the new place,
   * else as a relative path. `undefined` leaves it as written.
   */
  const aliasTo = (
    file: string,
    specifier: string,
    target: string,
    from = newPath(file),
  ): string | undefined => {
    const to = newPath(target)
    if (to === target && from === file) return undefined
    const written = withoutQuery(specifier)
    if (reaches(from, written, to)) return undefined
    const respelled = resolver.respell(join(root, file), written, join(root, to))
    if (respelled !== undefined && reaches(from, respelled, to))
      return `${respelled}${specifier.slice(written.length)}`
    const relativePath = respecify(specifier, target, from, to)
    if (reaches(from, relativePath, to)) return relativePath
    unreachable(file, specifier, target, from)
    return undefined
  }
  for (const [file, text] of next) {
    const imports = rewriteImports(ts, file, text, (specifier) => {
      const retired = RETIRED_SPECIFIERS[specifier]
      if (retired !== undefined) return retired
      const target = resolveAny(file, specifier)
      // Outside the app (or a skipped dir): the target stays put, so only a moved importer re-bases it.
      if (target === undefined) return rebase(specifier, file, newPath(file))
      if (!specifier.startsWith(".")) return aliasTo(file, specifier, target)
      if (newPath(target) === target && newPath(file) === file) return undefined
      const relativePath = respecify(specifier, target, newPath(file), newPath(target))
      if (!reaches(newPath(file), relativePath, newPath(target)))
        unreachable(file, specifier, target, newPath(file))
      return relativePath
    })
    const updated = renameRetiredTypes(ts, file, imports)
    final.set(newPath(file), updated)
    if (
      !moveMap.has(file) &&
      (redirectedFiles.has(file) || (updated !== text && original.get(file) === text))
    )
      rewritten.push(file)
  }

  // A glob names its files by pattern, which no import rewrite reads: each one must still load, from
  // the module's new folder, the files it loaded before. A pattern whose matches moved together
  // into one folder is re-pointed at it; any other change is reported.
  for (const file of next.keys()) {
    const at = newPath(file)
    const text = final.get(at)
    if (text === undefined) continue
    const edits: TextEdit[] = []
    for (const call of globCalls(ts, at, text)) {
      if (!call.literal) continue
      const written = call.patterns.map((pattern) => pattern.text)
      const before = globTargets(file, written, known)
      if (before === undefined || before.length === 0) continue
      const expected = before.map(newPath).sort(codeUnitOrder)
      const same = (patterns: readonly string[]): boolean => {
        const after = globTargets(at, patterns, planned)?.sort(codeUnitOrder)
        return after !== undefined && after.join("\n") === expected.join("\n")
      }
      if (same(written)) continue
      const repointed = written.map((pattern) => repointGlob(file, at, pattern, before, newPath))
      if (repointed.every((pattern) => pattern !== undefined) && same(repointed)) {
        call.patterns.forEach((pattern, index) => {
          const value = repointed[index]
          if (value !== undefined && value !== pattern.text)
            edits.push({ start: pattern.start, end: pattern.end, text: value })
        })
        continue
      }
      issues.push({
        file: at,
        reason: `the import.meta.glob on line ${call.line} loaded ${before.length} file(s) such as "${before[0]}", which do not stay together under one folder after the moves, so its pattern cannot follow them; move them together or point the pattern at them by hand`,
      })
    }
    if (edits.length === 0) continue
    final.set(at, applyEdits(text, edits))
    if (!moveMap.has(file) && !rewritten.includes(file)) rewritten.push(file)
  }

  // A config string names its module from the app root, so it follows the module, never the config
  // file; a path joined onto the config's folder is re-pointed with the module's own paths below.
  for (const configFile of CONFIG_FILES) {
    const at = newPath(configFile)
    const text = final.get(at)
    if (text === undefined || !next.has(configFile)) continue
    const edits: TextEdit[] = []
    for (const entry of configEntries(ts, at, text)) {
      if (entry.span === undefined) continue
      const target = resolveAny("nifra.config.ts", entry.path)
      if (target === undefined || newPath(target) === target) continue
      const value = entry.path.startsWith(".")
        ? respecify(entry.path, target, "nifra.config.ts", newPath(target))
        : aliasTo(configFile, entry.path, target, "nifra.config.ts")
      if (value !== undefined) edits.push({ start: entry.span[0], end: entry.span[1], text: value })
    }
    if (edits.length === 0) continue
    final.set(at, applyEdits(text, edits))
    if (!moveMap.has(configFile) && !rewritten.includes(configFile)) rewritten.push(configFile)
  }

  const moves = [...moveMap]
    .map(([from, to]) => ({ from, to }))
    .sort((a, b) => codeUnitOrder(a.from, b.from))

  // A moved module's paths from its own location now start from its new folder: re-point the ones it
  // spells out, and report the first one it cannot follow.
  const unfollowed = new Map<string, string>()
  /** Moved shell scripts whose own-folder paths were re-pointed: new path -> text. */
  const scriptWrites = new Map<string, string>()
  for (const { from, to } of moves) {
    if (SHELL_FILE.test(to) && !original.has(from)) {
      const script = readFileSync(join(root, from), "utf8")
      const result = rebaseShellPaths(from, to, script, (target) =>
        known.has(target) ? newPath(target) : target,
      )
      if (result.text !== script) scriptWrites.set(to, result.text)
      if (result.unfollowed !== undefined) unfollowed.set(to, result.unfollowed)
      continue
    }
    const text = final.get(to)
    if (text === undefined || !SELF_LOCATION.test(text)) continue
    if (!/\.[cm]?[jt]sx?$/.test(to)) {
      unfollowed.set(to, SELF_LOCATION.exec(text)?.[0] ?? "")
      continue
    }
    const result = rebaseOwnPaths(ts, from, to, text, (target) =>
      known.has(target) ? newPath(target) : target,
    )
    final.set(to, result.text)
    if (result.unfollowed !== undefined) unfollowed.set(to, result.unfollowed)
  }
  // A module that stays still names files from its own folder (a config's `clientModule` joined onto
  // `import.meta.dir`): each that moved is re-pointed.
  const landed = new Set(moveMap.values())
  for (const [file, text] of final) {
    if (landed.has(file) || !/\.[cm]?[jt]sx?$/.test(file) || !SELF_LOCATION.test(text)) continue
    const result = rebaseOwnPaths(ts, file, file, text, (target) =>
      known.has(target) ? newPath(target) : target,
    )
    if (result.text === text) continue
    final.set(file, result.text)
    if (original.has(file) && !rewritten.includes(file)) rewritten.push(file)
  }

  // A path in a string or comment is not an import, so nothing above rewrote it: a build script that
  // writes `data/x.json` would keep writing to the old place, and so would a deploy script or
  // `package.json` beside the code.
  const settled = new Set([...known].map(newPath))
  // A new backend half starts where its route was, so it keeps that route's place in each program.
  const splitFrom = new Map(
    splits
      .filter((split) => !original.has(split.backend))
      .map((split) => [split.backend, split.file]),
  )
  const layout = [...known]
    .filter((file) => next.has(file) || !original.has(file))
    .map((file) => ({ from: splitFrom.get(file) ?? file, to: newPath(file) }))
  const tsconfigs = followTsconfigs(ts, root, moveMap, layout)
  // The app's own package.json names files from the app root: its scripts and entry fields follow.
  const manifestPath = join(root, "package.json")
  const manifest = existsSync(manifestPath)
    ? rewritePackagePaths(ts, readFileSync(manifestPath, "utf8"), moveMap)
    : undefined
  const scanned: Array<readonly [string, string]> = [...final]
  for (const file of everyFile) {
    if (
      !original.has(file) &&
      TOOLING_FILE.test(file) &&
      statSync(join(root, file)).size <= 256_000
    )
      scanned.push([
        newPath(file),
        (file === "package.json" ? manifest?.text : undefined) ??
          tsconfigs.files.get(file)?.text ??
          readFileSync(join(root, file), "utf8"),
      ])
  }
  // A mention only in comments is worth updating, not a decision: it never changes what runs.
  const commentFollowUps: LayoutMigrationFollowUp[] = []
  for (const [file, text] of scanned) {
    let live: ReadonlyArray<readonly [number, number]> | undefined
    let comments: ReadonlyArray<readonly [number, number]> | undefined
    for (const [from, to] of moveMap) {
      // `shared/lib/x.ts` contains `lib/x.ts`; that is the new path, not a stale one.
      const newPrefix = to.endsWith(from) ? to.slice(0, to.length - from.length) : undefined
      const stale = [
        ...text.matchAll(new RegExp(`(?<![\\w.-])${escapeRegExp(from)}(?![\\w])`, "g")),
      ].filter((match) => {
        if (newPrefix !== undefined && text.slice(0, match.index).endsWith(newPrefix)) return false
        // An import that resolves after the moves is current, even when it still reads like the old
        // path: `./x.json` from a module that moved together with `x.json`.
        live ??= liveSpecifierSpans(ts, file, text, settled)
        const end = match.index + from.length
        return !live.some(([start, stop]) => start <= match.index && end <= stop)
      })
      if (stale.length === 0) continue
      comments ??= /\.[cm]?[jt]sx?$/.test(file) ? triviaCommentRanges(ts, file, text) : []
      const inComments = stale.every((match) =>
        comments?.some(
          ([start, stop]) => start <= match.index && match.index + from.length <= stop,
        ),
      )
      if (inComments)
        commentFollowUps.push({ file, reason: `a comment names "${from}", which moved to "${to}"` })
      else issues.push({ file, reason: `mentions "${from}" by path; it moved to "${to}"` })
    }
  }

  // Code beside an app one folder down (a package's test/ when the app is its src/) is not the
  // migration's to edit, so each import there that stops resolving to what it named is reported.
  const pkg = enclosingPackage(root)
  if (pkg !== undefined) {
    const prefix = toPosix(relative(pkg, root))
    const inApp = new Set([...known].map((file) => `${prefix}/${file}`))
    const appPath = (file: string, specifier: string): string | undefined =>
      resolveIn(inApp, file, specifier)?.slice(prefix.length + 1)
    const outside = ` - it is outside ${prefix}/, so the migration does not rewrite it`
    for (const file of listFiles(pkg)) {
      if (file.startsWith(`${prefix}/`) || !/\.[cm]?[jt]sx?$/.test(file)) continue
      const text = readFileSync(join(pkg, file), "utf8")
      const at = toPosix(relative(root, join(pkg, file)))
      for (const { specifier } of importsOf(ts, file, text)) {
        const target = appPath(file, specifier)
        const to = target === undefined ? undefined : moveMap.get(target)
        if (to !== undefined)
          issues.push({
            file: at,
            reason: `imports "${specifier}", which moves to "${to}"${outside}`,
          })
      }
      const redirected = redirectMovedImports(
        ts,
        file,
        text,
        splitTarget(pkg, file, (specifier) => appPath(file, specifier)),
      )
      for (const { names, from, to } of redirected.redirects) {
        issues.push({
          file: at,
          reason: `imports ${names.map((name) => `"${name}"`).join(", ")} from "${from}"; import it from "${to}"${outside}`,
        })
      }
      for (const reason of redirected.issues) issues.push({ file: at, reason })
    }
  }

  // A workspace sibling is not the migration's to edit either: each file that names a moved app file,
  // by import or by path, is reported with the line and both paths.
  const appName = posix.basename(toPosix(root))
  const mentionsApp = new RegExp(`(?:^|[/'"\`])${escapeRegExp(appName)}(?:[/'"\`]|$)`, "m")
  for (const sibling of moveMap.size === 0 ? [] : (workspaceSiblings(root) ?? [])) {
    for (const file of listFiles(sibling)) {
      if (!/\.[cm]?[jt]sx?$/.test(file) && !TOOLING_FILE.test(file)) continue
      if (statSync(join(sibling, file)).size > 256_000) continue
      const text = readFileSync(join(sibling, file), "utf8")
      if (!mentionsApp.test(text) && (ownName === undefined || !text.includes(`${ownName}/`)))
        continue
      const at = toPosix(relative(root, join(sibling, file)))
      const onLines = (lines: readonly number[]): string =>
        `on line${lines.length === 1 ? "" : "s"} ${lines.join(", ")}`
      for (const { from, to, lines, commentLines } of siblingReferences(
        ts,
        root,
        sibling,
        file,
        text,
        moveMap,
        known,
        ownName,
      )) {
        const comments =
          commentLines.length === 0 ? "" : ` (and in a comment ${onLines(commentLines)})`
        if (lines.length > 0)
          issues.push({
            file: at,
            reason: `names "${from}" ${onLines(lines)}${comments}, and it moves to "${to}" - it is outside the app, so the migration does not rewrite it`,
          })
        else
          commentFollowUps.push({
            file: at,
            reason: `a comment ${onLines(commentLines)} names "${from}", which moved to "${to}"`,
          })
      }
    }
  }

  // Paths a module finds at run time are not imports either: one built from the module's own location
  // now starts from its new folder, and a folder listed at run time loses whatever moved out of it.
  const leaving = new Map<string, Array<{ from: string; to: string }>>()
  for (const move of moves) {
    const own = unfollowed.get(move.to)
    if (own !== undefined) {
      issues.push({
        file: move.to,
        reason: `builds a path from its own location (${own}) that the migration could not re-point, and it moved from "${move.from}"; check that path by hand`,
      })
    }
    const dir = posix.dirname(move.from)
    if (dir === "." || ZONE_DIRS.has(dir.split("/")[0] ?? "") || inConfiguredFolder(move.from))
      continue
    leaving.set(dir, [...(leaving.get(dir) ?? []), move])
  }
  for (const [dir, group] of leaving) {
    const staying = files.filter(
      (f) => posix.dirname(f) === dir && !moveMap.has(f) && !isTestFile(f) && !f.endsWith(".d.ts"),
    )
    const first = group[0]
    if (staying.length === 0 || first === undefined) continue
    const others = group.length === 1 ? "" : ` with ${group.length - 1} other file(s)`
    const left =
      staying.length === 1
        ? `"${staying[0]}" stays`
        : `${staying.length} files such as "${staying[0]}" stay`
    issues.push({
      file: first.from,
      reason: `moves to "${first.to}"${others} but ${left} in ${dir}/; code or tooling that lists ${dir}/ no longer finds what moved - move the folder together by hand`,
    })
  }

  // The server refuses data a loader or action returns without an output schema. Each half the split
  // wrote gets a draft from its return type, read from the layout as planned so the dry run shows
  // what --write adds; only the author knows which fields the browser may see, so it is a draft.
  const halves = [...new Set(splits.map((split) => split.backend))].filter((file) =>
    final.has(file),
  )
  const unwritten = new Map<string, string>()
  for (const [file, text] of final) if (original.get(file) !== text) unwritten.set(file, text)
  const schemaPlan =
    halves.length === 0
      ? undefined
      : await planOutputSchemas(root, halves, (file) => final.get(file), {
          overlay: unwritten,
          // What NF-C030 would flag: a schema for data the function returns, not for `return null`.
          draft: (file, schema) =>
            missingOutputSchemas(final.get(file) ?? "").some((found) => found.schema === schema),
        })
  for (const [file, text] of schemaPlan?.edits ?? []) final.set(file, text)
  const schemas = (schemaPlan?.entries ?? []).filter((entry) => entry.status === "missing")
  const followUps: LayoutMigrationFollowUp[] = [...commentFollowUps]
  for (const [file, text] of final) {
    if (!file.startsWith("routes/") || !/\.backend\.[cm]?[jt]s$/.test(file)) continue
    for (const { name, schema } of missingOutputSchemas(text)) {
      const why = schemaPlan?.entries.find(
        (entry) => entry.file === file && entry.schema === schema && entry.reason !== undefined,
      )?.reason
      const missing = `exports ${name === "action" ? "an" : "a"} ${name} but no ${schema}, so data it returns fails the request`
      // A half this run did not write keeps the schema it had: drafting one is the next command, not a
      // decision the migration left open.
      if (why === undefined && (schemaPlan === undefined || schemaPlan.warnings.length === 0)) {
        followUps.push({
          file,
          reason: `${missing}; draft it from the ${name}'s return type`,
          command: "nifra schemas --write",
        })
        continue
      }
      issues.push({
        file,
        reason: `${missing}. Declare what the browser may see: export const ${schema} = t.object({ ... }); no draft was written: ${why ?? schemaPlan?.warnings.join("; ")}`,
      })
    }
  }

  // Tooling that lists folders or globs, not files: the import rewrite above never sees it.
  const tooling: Array<{ file: string; change: string }> = []
  const toolingWrites = new Map<string, string>()
  for (const [file, { text, changes }] of tsconfigs.files) {
    toolingWrites.set(file, text)
    for (const change of changes) tooling.push({ file, change })
  }
  issues.push(...tsconfigs.issues)
  for (const file of everyFile) {
    if (!TAILWIND_CONFIG.test(file)) continue
    const reason = staleContentGlobs(ts, readFileSync(join(root, file), "utf8"), moves)
    if (reason !== undefined) issues.push({ file, reason })
  }
  const gitignore = ignoreNifraState(root)
  if (gitignore !== undefined) {
    toolingWrites.set(".gitignore", gitignore)
    tooling.push({ file: ".gitignore", change: "ignore .nifra/ (dev and build state)" })
  }
  // A root backend.ts was served at /api by default until 5.0, which mounts it only where apiPrefix says.
  if (!api && rootMoves["backend.ts"] !== undefined) {
    const mount = apiPrefixFix({
      framework: final.get(FRAMEWORK_FILE),
      config: final.get(CONFIG_FILE),
    })
    for (const [file, text] of [
      [FRAMEWORK_FILE, mount.framework],
      [CONFIG_FILE, mount.config],
    ] as const) {
      if (text === undefined) continue
      final.set(file, text)
      tooling.push({
        file,
        change: 'export const apiPrefix = "/api", the mount 4.x made by default',
      })
    }
  }
  if (declared.size > 0) {
    const zoned = declareZones(ts, root, declared)
    if (zoned.issue !== undefined) issues.push({ file: "package.json", reason: zoned.issue })
    if (zoned.text !== undefined) {
      toolingWrites.set("package.json", zoned.text)
      for (const [path, side] of declared)
        tooling.push({ file: "package.json", change: `"nifra.zones" lists "${path}" as ${side}` })
    }
  }
  // `nifra check` reads the declaration statically; without it, a later routes/ or config would zone the app.
  const kind = api && createKindProbe(root)(root).kind === undefined ? declareApiKind(ts, root) : {}
  if (kind.issue !== undefined) issues.push({ file: "package.json", reason: kind.issue })
  if (kind.text !== undefined) {
    toolingWrites.set("package.json", kind.text)
    tooling.push({ file: "package.json", change: '"nifra": { "kind": "api" }' })
  }
  if (manifest !== undefined && manifest.count > 0) {
    const current = toolingWrites.get("package.json") ?? readFileSync(manifestPath, "utf8")
    toolingWrites.set("package.json", rewritePackagePaths(ts, current, moveMap).text)
    tooling.push({
      file: "package.json",
      change: `${manifest.count} file path(s) in scripts and entry fields follow their moved files`,
    })
  }

  const report: LayoutMigrationReport = {
    ok: issues.length === 0,
    mode,
    followUps,
    splits: splits.sort((a, b) => codeUnitOrder(a.file, b.file)),
    moves,
    rewritten: rewritten.sort(),
    tooling,
    schemas,
    issues,
  }
  return { root, original, final, toolingWrites, scriptWrites, moves, report }
}

/** Apply a planned migration in the same order the command historically used. */
function applyLayoutMigration(plan: LayoutMigrationPlan): void {
  const { root, original, final, toolingWrites, scriptWrites, moves } = plan
  for (const [file, text] of toolingWrites) writeFileSync(join(root, file), text)
  for (const [file, text] of final) {
    if (original.get(file) === text) continue
    const path = join(root, file)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, text)
  }
  const vacated: string[] = []
  for (const file of original.keys()) {
    if (final.has(file)) continue
    rmSync(join(root, file), { force: true })
    vacated.push(file)
  }
  for (const { from, to } of moves) {
    if (original.has(from) || !existsSync(join(root, from))) continue
    mkdirSync(dirname(join(root, to)), { recursive: true })
    renameSync(join(root, from), join(root, to))
    vacated.push(from)
  }
  for (const [file, text] of scriptWrites) writeFileSync(join(root, file), text)
  pruneVacatedDirs(root, vacated)
}

export async function migrateLayout(
  appRoot: string,
  options: LayoutMigrationOptions = {},
): Promise<LayoutMigrationResult> {
  const plan = await planLayoutMigration(appRoot, options)
  if (options.write === true) applyLayoutMigration(plan)
  return {
    ...plan.report,
    write: options.write === true,
    schemas: plan.report.schemas.map((entry) =>
      options.write === true && entry.reason === undefined
        ? { ...entry, status: "generated" }
        : entry,
    ),
  }
}

/**
 * Split one route file in place: its server-only exports, and the code only they use, move into its
 * `x.backend.ts`, created or merged into. Returns the files written, app-relative; nothing for a file
 * that exports nothing for the server. Refuses, naming why, a split that would need a decision.
 */
export async function splitRouteFile(
  appRoot: string,
  file: string,
  options: Pick<LayoutMigrationOptions, "typescript"> = {},
): Promise<readonly string[]> {
  if (!/\.[jt]sx$/.test(file)) return []
  const ts = options.typescript ?? (await importTypeScript())
  if (ts === undefined)
    throw new Error("[nifra] splitting a route needs TypeScript: bun add -d typescript")
  const root = resolve(appRoot)
  const backendFile = file.replace(ROUTE_FILE, ".backend.ts")
  const sharedFile = file.replace(ROUTE_FILE, ".shared.ts")
  const result = splitRouteSource(
    ts,
    readFileSync(join(root, file), "utf8"),
    file,
    `./${posix.basename(backendFile)}`,
    existsSync(join(root, sharedFile)) ? {} : { sharedFile: posix.basename(sharedFile) },
  )
  if (result.backend === undefined) return []
  if (result.issues.length > 0) {
    throw new Error(`[nifra] ${file} was not split: ${result.issues.join("; ")}`)
  }
  const backendPath = join(root, backendFile)
  const existing = existsSync(backendPath) ? readFileSync(backendPath, "utf8") : ""
  writeFileSync(join(root, file), result.frontend)
  writeFileSync(backendPath, mergeModules(ts, existing, result.backend))
  if (result.shared === undefined) return [file, backendFile]
  writeFileSync(join(root, sharedFile), result.shared)
  return [file, backendFile, sharedFile]
}
