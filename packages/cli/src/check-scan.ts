/**
 * Pure source scanners for the nifra verification pipeline.
 *
 * This module deliberately has no CLI, policy, or diagnostic-view dependencies. Its interface is
 * source text plus injected module/type resolvers, which keeps the scanner seam independently testable.
 */

import { join, posix, sep } from "node:path"
import { isServerPackageSpecifier } from "@nifrajs/web/zones"
import { Glob } from "bun"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { gitIgnored } from "./internal/git-ignored.ts"
import { lineAt } from "./internal/line-at.ts"
import { toPosix } from "./internal/posix-path.ts"
import type { SourceFacts } from "./internal/source-facts.ts"
import { commentBlockExpectation } from "./rules/comment-markers.ts"

export interface SourceFinding {
  readonly file: string
  readonly line: number
  readonly snippet: string
}
/** An interpolated-SQL site, with the reason a `nifra-expect NF-C006: <reason>` comment gives for it. */
export interface SqlFinding extends SourceFinding {
  readonly expected?: string
}
/** A server-only-import finding, carrying the offending module specifier on top of the base location so
 * the diagnostic can show the import chain `routeFile → specifier` (the direct edge the regex scan sees). */
export interface ServerImportFinding extends SourceFinding {
  /** The server-only module specifier the route top-level-imports (e.g. `pg`, `node:fs`, `../db`). */
  readonly specifier: string
}
/** A hand-rolled call to the app's own API, with the `// nifra-expect NF-C002` comment covering it. */
export interface TypedClientFinding extends SourceFinding {
  /** Present when such a comment covers the call. `reason` is `undefined` when it gives none after
   * its colon, and then it silences nothing. */
  readonly expected?: { readonly reason: string | undefined }
}

/** What marks a hand-rolled own-API call as intended: a streamed POST, a foreign handler's endpoint,
 * a static file. Only the code form; a reason after the colon is required. */
const TYPED_CLIENT_EXPECTATION = ["NF-C002"]

function typedClientFinding(
  file: string,
  lines: readonly string[],
  line: number,
): TypedClientFinding {
  const finding = { file, line, snippet: (lines[line - 1] ?? "").trim() }
  const expected = commentBlockExpectation(lines, line, TYPED_CLIENT_EXPECTATION)
  return expected === undefined ? finding : { ...finding, expected }
}

// `fetch( <ws> ('|"|`) / (not /)` - a string/template arg starting with a single `/` is a relative URL,
// i.e. same-origin = this app's own API. `(?<![.\w])` skips `.fetch(` (a method) and `prefetch(`; the
// `(?!\/)` skips protocol-relative `//host` (an external origin). A variable arg (`fetch(url)`) is left
// alone on purpose - undecidable from source, and flagging it would punish legitimate external calls.
const GLOBAL_FETCH_CALL = /(?<![.\w])fetch\s*\(/g
const FETCH_CALL = /(?<![.\w])fetch\s*\(/g
const HTTP_VERBS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])
const SOCKET_VERB: ReadonlySet<string> = new Set(["WS"])
export const SIMPLE_REWRITE_METHODS = new Set(["GET", "DELETE", "HEAD", "OPTIONS"])

// Don't scan deps, build output, or generated client entries. `dist(-<runtime>)?` also covers
// per-runtime output dirs (dist-bun/dist-node/dist-deno/dist-vercel). Never source, for any scan.
export const IGNORED_DIR =
  /(^|\/)(node_modules|dist(-[a-z0-9]+)?|build|\.nifra|\.git|\.wrangler|coverage)\//
// A test/spec module. Excluded from `nifra check`'s scans, which are about what SHIPS - a test
// legitimately drives `fetch`, hand-rolls a client, and calls a route directly. It is NOT excluded from
// `nifra doctor`: tsc typechecks tests, so an import a test declares nowhere is a real broken build.
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/
export const IGNORED = new RegExp(`${IGNORED_DIR.source}|${TEST_FILE.source}`)

/** Paths crossing the scanner boundary are project-relative identifiers, not filesystem paths. Keep
 * them stable across runtimes so rules, diagnostics, ignore globs, and import chains have one shape. */
const normalizeProjectPath = toPosix

// Browser code by path, mirroring `@nifrajs/web/zones`: a suffix decides first, then the folder. A
// route's backend half (`x.backend.ts`), `backend/` and `*.fn.ts` run on the server only.
const BACKEND_SUFFIX = /\.backend\.[cm]?[jt]sx?$/
const BROWSER_SUFFIX = /\.(?:frontend|shared)\.[^/]+$/
const BROWSER_FOLDER = /(^|\/)(?:routes|frontend|shared)\//
const BACKEND_FOLDER = /(^|\/)backend\//
const SERVER_FN_FILE = /\.fn\.[cm]?[jt]sx?$/

/** Whether a project file is browser code: a route's frontend half, `frontend/` or `shared/`. Pure. */
export function isBrowserSource(file: string): boolean {
  const path = normalizeProjectPath(file)
  if (BACKEND_SUFFIX.test(path) || SERVER_FN_FILE.test(path)) return false
  if (BROWSER_SUFFIX.test(path)) return true
  return BROWSER_FOLDER.test(path) && !BACKEND_FOLDER.test(path)
}

/** Whether a resolved module is backend code a browser import may not reach (a `*.fn.ts` module ships
 * as its generated stub, so it is not). A legacy `*.server` module counts: the build refuses it. */
function isBackendModule(file: string): boolean {
  const path = normalizeProjectPath(file)
  if (SERVER_FN_FILE.test(path)) return false
  return (
    BACKEND_SUFFIX.test(path) ||
    LEGACY_SERVER_FILE.test(path) ||
    (BACKEND_FOLDER.test(path) && !BROWSER_SUFFIX.test(path))
  )
}

// Node builtins that have no browser counterpart, imported bare. Bare `events`, `buffer`, `path`, `util`
// and the like stay out: each also names an npm polyfill a browser bundle may legitimately carry.
const SERVER_BUILTINS: ReadonlySet<string> = new Set([
  "async_hooks",
  "child_process",
  "cluster",
  "crypto",
  "dgram",
  "diagnostics_channel",
  "dns",
  "dns/promises",
  "fs",
  "fs/promises",
  "http",
  "http2",
  "https",
  "inspector",
  "module",
  "net",
  "os",
  "perf_hooks",
  "readline",
  "readline/promises",
  "repl",
  "tls",
  "trace_events",
  "tty",
  "v8",
  "vm",
  "wasi",
  "worker_threads",
])
// The conventional `./db` module the scaffold generates.
const DB_MODULE = /^(?:\.\.?\/)+db(?:\.[cm]?[jt]sx?)?$/

/**
 * Whether a specifier names server-only code by name, so the chain ends there: a `node:`/`bun:`
 * module, a bare builtin with no browser counterpart, or a package the browser build refuses
 * (`SERVER_PACKAGES` and the driver entries of `@nifrajs/web/zones`).
 */
export function isServerOnlySink(specifier: string): boolean {
  return (
    /^(?:node:|bun:)/.test(specifier) ||
    SERVER_BUILTINS.has(specifier) ||
    isServerPackageSpecifier(specifier)
  )
}

/** A specifier no route module may value-import: a {@link isServerOnlySink} name, or the `./db` module. */
const isServerOnly = (specifier: string): boolean =>
  isServerOnlySink(specifier) || DB_MODULE.test(specifier)

// A static, non-type import with a string specifier, or a re-export (`export … from "x"`), which
// pulls its module into the bundle the same way. `import type …` and `export type …` are erased at
// build, so they're safe and skipped. Dynamic `import(…)` has `(` right after `import`, so `import\s+`
// never matches it; it is read by DYNAMIC_IMPORT below.
// The clause between the keyword and `from` is spelled out (a default binding, then `* as ns` or a
// `{ … }` list) rather than scanned lazily: a lazy scan restarts at every `export const` line and is
// quadratic on a long semicolon-free module.
const STATIC_IMPORT =
  /\b(?:import\s*(?!type\b)(?:(?:[\w$]+\s*,?\s*)?(?:\*\s*(?:as\b\s*[\w$]+\s*)?|\{[^{}'"]*\}\s*)?from\s*)?|export\s*(?!type\b)(?:\*\s*(?:as\b\s*[\w$]+\s*)?|\{[^{}'"]*\}\s*)from\s*)['"]([^'"]+)['"]/g
// A dynamic `import("x")` whose specifier is one string literal. The client build bundles its target
// as a lazy chunk, so it reaches the browser bundle like a static import does - also from inside a
// loader, which ships with the route module. A computed specifier cannot be followed and is skipped.
const DYNAMIC_IMPORT = /(?<![\w$.])import\s*\(\s*(["'`])([^"'`$\\\r\n]+)\1\s*[,)]/g
// Without a parser: `typeof import("x")` and `import("x").Name` are type positions, erased at build.
// A runtime `import("x")` is a promise, so the only members read straight off it are its methods.
const TYPE_QUERY_BEFORE = /\btypeof\s*$/
// `require("x")` and `import x = require("x")` pull a module into a bundle as `import` does; the
// `import type x = require("x")` form is erased.
const REQUIRE_CALL = /(?<![\w$.])require\s*\(\s*(["'])([^"'\\\r\n]+)\1\s*\)/g
const TYPE_ALIAS_BEFORE = /\bimport\s+type\s+[\w$]+\s*=\s*$/
const TYPE_QUALIFIER_AFTER = /^\s*\.\s*(?!(?:then|catch|finally)\b)[A-Za-z_$]/

const ROUTE_REGISTRATION_DQ = /\.([A-Za-z]+)\s*\(\s*"((?:\\.|[^"\\])*)"/g
const ROUTE_REGISTRATION_SQ = /\.([A-Za-z]+)\s*\(\s*'((?:\\.|[^'\\])*)'/g
// `all("/path", ...)` and `method("PURGE", "/path", ...)` / `method(["GET", "PURGE"], "/path", ...)`
// from `@nifrajs/core/methods`. They are free function calls, so the member-call patterns above do
// not see them.
const METHODS_SUBPATH = "@nifrajs/core/methods"
const ALL_ROUTES = /(?<![\w$.])all\s*\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g
const METHOD_ROUTES =
  /(?<![\w$.])method\s*\(\s*(\[[^\]]*\]|"[^"\\]*"|'[^'\\]*')\s*,\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')/g
const METHOD_NAME_LITERAL = /(["'])([A-Za-z][A-Za-z0-9-]{0,31})\1/g
export const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/

export interface StaticRouteFinding extends SourceFinding {
  readonly method: string
  readonly path: string
}

/** A route registration whose path argument the static scan cannot read, with that argument's text. */
export interface UnresolvedRoutePathFinding extends SourceFinding {
  readonly method: string
  readonly expression: string
}

// `.get(NAME, …)` or `` .get(`…`, …) ``: a path that is not a quoted literal. The comma is required:
// a registration always has a handler after its path, while `map.get(key)` has nothing.
const ROUTE_ARGUMENT = /\.([A-Za-z]+)\s*\(\s*([A-Za-z_$][\w$]*|`(?:\\.|[^`\\])*`)\s*,/g
const NAMED_IMPORTS = /(?<![\w$.])import\s*\{([^}]*)\}\s*from\s*(["'])([^"'\r\n]+)\2/g

interface SimpleFetchCall {
  readonly path: string
  readonly method: string
  readonly start: number
  readonly end: number
}

function parseQuotedLiteral(raw: string): string | undefined {
  try {
    const value: unknown = JSON.parse(raw)
    return typeof value === "string" ? value : undefined
  } catch {
    if (!raw.startsWith("'") || !raw.endsWith("'")) return undefined
    try {
      // Convert the single-quoted body to a JSON string body by scan, handling backslash pairs
      // atomically: `\'` becomes `'`, other escapes pass through untouched, and a bare `"` is
      // escaped. A quote-only `replace` mis-handles content with backslashes (double-escaping
      // an already-escaped quote, or letting a trailing backslash swallow the added escape).
      const inner = raw.slice(1, -1)
      let body = ""
      for (let i = 0; i < inner.length; i++) {
        const ch = inner.charAt(i)
        if (ch === "\\" && i + 1 < inner.length) {
          const next = inner.charAt(i + 1)
          body += next === "'" ? "'" : ch + next
          i++
        } else if (ch === '"') {
          body += '\\"'
        } else {
          body += ch
        }
      }
      const value: unknown = JSON.parse(`"${body}"`)
      return typeof value === "string" ? value : undefined
    } catch {
      return undefined
    }
  }
}

/**
 * Calls `visit` with each index from `from` whose character sits outside a string literal, until it
 * returns true. Returns that index, `src.length` when the scan ran out, or -1 when it ran out inside a
 * literal left open.
 */
function scanOutsideStrings(src: string, from: number, visit: (index: number) => boolean): number {
  let quote: '"' | "'" | "`" | undefined
  for (let i = from; i < src.length; i++) {
    const c = src[i]
    if (quote !== undefined) {
      if (c === "\\") i++
      else if (c === quote) quote = undefined
      continue
    }
    if (c === '"' || c === "'" || c === "`") quote = c
    else if (visit(i)) return i
  }
  return quote === undefined ? src.length : -1
}

function findMatchingParen(src: string, openIndex: number): number | undefined {
  let depth = 0
  const end = scanOutsideStrings(src, openIndex, (i) => {
    if (src[i] === "(") depth++
    else if (src[i] === ")") return --depth === 0
    return false
  })
  return end >= 0 && end < src.length ? end : undefined
}

function splitTopLevelArgs(src: string): string[] | undefined {
  const args: string[] = []
  let start = 0
  let depth = 0
  const end = scanOutsideStrings(src, 0, (i) => {
    const c = src[i]
    if (c === "(" || c === "{" || c === "[") depth++
    else if (c === ")" || c === "}" || c === "]") depth--
    else if (c === "," && depth === 0) {
      args.push(src.slice(start, i).trim())
      start = i + 1
    }
    return false
  })
  if (end < 0 || depth !== 0) return undefined
  const tail = src.slice(start).trim()
  if (tail !== "") args.push(tail)
  return args
}

function parseMethodOnlyInit(raw: string | undefined): string | undefined {
  if (raw === undefined) return "GET"
  const init = raw.trim()
  if (!/^\{[\s\S]*\}$/.test(init)) return undefined
  const body = init.slice(1, -1).trim()
  if (body === "") return "GET"
  const m = /^(?:"method"|'method'|method)\s*:\s*(["'])([A-Za-z]+)\1\s*,?$/.exec(body)
  if (!m) return undefined
  const method = (m[2] ?? "").toUpperCase()
  return HTTP_VERBS.has(method) ? method : undefined
}

export function parseSimpleFetchCall(snippet: string): SimpleFetchCall | undefined {
  FETCH_CALL.lastIndex = 0
  const matches = [...snippet.matchAll(FETCH_CALL)]
  if (matches.length !== 1) return undefined
  const match = matches[0]
  if (match === undefined || match.index === undefined) return undefined
  const open = match.index + match[0].lastIndexOf("(")
  const close = findMatchingParen(snippet, open)
  if (close === undefined) return undefined

  const args = splitTopLevelArgs(snippet.slice(open + 1, close))
  if (args === undefined || args.length === 0 || args.length > 2) return undefined
  const first = args[0] ?? ""
  const quote = first[0]
  if ((quote !== '"' && quote !== "'") || first[first.length - 1] !== quote) return undefined
  const path = parseQuotedLiteral(first)
  if (
    path === undefined ||
    !path.startsWith("/") ||
    path.startsWith("//") ||
    path.includes("?") ||
    path.includes("#")
  ) {
    return undefined
  }
  const method = parseMethodOnlyInit(args[1])
  if (method === undefined) return undefined
  return { path, method, start: match.index, end: close + 1 }
}

// `createWebApp(...)` returns the same `Server`, so a route chained onto it is a backend route.
const NIFRA_SERVER_CONSTRUCTION = /(?<![.\w])(?:server|createWebApp)\s*\(/
const SERVER_CONSTRUCTION = /(?<![.\w])(?:server|createWebApp)\s*\(|new\s+Hono(?:<[^>]+>)?\s*\(/

function isPotentialBackendSource(
  code: string,
  file?: string,
  project?: ReadonlyMap<string, string>,
): boolean {
  return (
    code.includes("@nifrajs/core") ||
    SERVER_CONSTRUCTION.test(code) ||
    /(?:from\s*|import\s*)["']hono["']/.test(code) ||
    (file !== undefined && project !== undefined && callsLocalServerFactory(code, file, project))
  )
}

/**
 * A module that builds its server through a local helper - `newServer().get(...)` with `newServer`
 * imported from a project file that calls `server()` - names neither `@nifrajs/core` nor `server(`
 * itself. One import hop is followed: the imported module must construct a server, so a helper module
 * that merely mentions `@nifrajs/core` (a schema re-export) does not turn every importer into a
 * backend and its `client.get("/x")` calls into routes.
 */
function callsLocalServerFactory(
  code: string,
  file: string,
  project: ReadonlyMap<string, string>,
): boolean {
  for (const [local, binding] of namedImports(code)) {
    if (!new RegExp(`(?<![.\\w$])${local.replaceAll("$", "\\$")}\\s*\\(`).test(code)) continue
    const target = projectModule(project, file, binding.specifier)
    if (target !== undefined && SERVER_CONSTRUCTION.test(stripComments(project.get(target) ?? "")))
      return true
  }
  return false
}

/**
 * Literal route registrations in a file the backend-source gate turned away, so a route the scan
 * could not cover can say where it probably lives. Nothing here is treated as a route.
 */
export function scanSkippedRouteText(
  file: string,
  content: string,
  project?: ReadonlyMap<string, string>,
): StaticRouteFinding[] {
  const code = stripComments(content)
  if (isPotentialBackendSource(code, file, project)) return []
  return [
    ...scanRoutePattern(file, content, code, ROUTE_REGISTRATION_DQ),
    ...scanRoutePattern(file, content, code, ROUTE_REGISTRATION_SQ),
  ]
}

function scanRoutePattern(
  file: string,
  content: string,
  code: string,
  pattern: RegExp,
  facts?: SourceFacts,
  verbs: ReadonlySet<string> = HTTP_VERBS,
): StaticRouteFinding[] {
  const out: StaticRouteFinding[] = []
  const lines = content.split("\n")
  pattern.lastIndex = 0
  for (let m = pattern.exec(code); m !== null; m = pattern.exec(code)) {
    const method = (m[1] ?? "").toUpperCase()
    if (!verbs.has(method)) continue
    const path = parseQuotedLiteral(
      `${pattern === ROUTE_REGISTRATION_DQ ? '"' : "'"}${m[2] ?? ""}${pattern === ROUTE_REGISTRATION_DQ ? '"' : "'"}`,
    )
    if (path === undefined || !path.startsWith("/") || path.startsWith("//")) continue
    if (facts !== undefined) {
      const source = facts.parse(file, content)
      // A parseable source model is authoritative for candidate locations. If parsing is unavailable
      // or the source is malformed, retain the lexical finding and fail closed.
      if (
        source !== undefined &&
        facts.isRouteRegistrationAt(source, m.index, method, path) !== true
      )
        continue
    }
    const line = lineAt(content, m.index)
    out.push({ file, line, snippet: (lines[line - 1] ?? "").trim(), method, path })
  }
  return out
}

// Punctuators after which a `/` opens a regex literal rather than dividing. A `)` `]` or `}` is read
// as the end of an operand, so `/` after it divides - the rare statement-leading regex after a block
// is the cost of not tracking parser context.
const REGEX_AFTER = new Set([
  "(",
  ",",
  "=",
  ":",
  "[",
  "!",
  "&",
  "|",
  "?",
  "{",
  ";",
  "+",
  "-",
  "*",
  "%",
  "<",
  ">",
  "~",
  "^",
])
const REGEX_AFTER_WORD = new Set([
  "return",
  "typeof",
  "case",
  "do",
  "else",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "yield",
  "await",
  "instanceof",
])
const isWordChar = (c: string | undefined): boolean => c !== undefined && /[\w$]/.test(c)

/** Where a regex literal opened by the `/` at `i` ends (after its flags), or `undefined` when the
 * literal does not close on its line - then the slash was division after all. */
function regexLiteralEnd(src: string, i: number): number | undefined {
  const n = src.length
  let j = i + 1
  let inClass = false
  while (j < n) {
    const c = src[j]
    if (c === "\n" || c === "\r") return undefined
    if (c === "\\") {
      j += 2
      continue
    }
    if (inClass) {
      if (c === "]") inClass = false
    } else if (c === "[") {
      inClass = true
    } else if (c === "/") {
      break
    }
    j++
  }
  if (j >= n) return undefined
  j++
  while (j < n && isWordChar(src[j])) j++
  return j
}

/**
 * Blank comments, template-literal contents and regex-literal contents (and, with `quoted: "blank"`,
 * single/double-quoted strings and every delimiter) while preserving every offset and newline.
 * A small lexer, not a parser: a `/` opens a regex where an operand may start - after a punctuator,
 * an operator keyword, or at the start of the file - so a quote inside a regex no longer derails
 * the string state that follows.
 */
function maskSource(src: string, quoted: "keep" | "blank"): string {
  const out = src.split("")
  const n = src.length
  const blank = (a: number, b: number): void => {
    for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = " "
  }
  // The last significant code token: a punctuator character, or a whole identifier/keyword.
  let previous = ""
  let i = 0
  while (i < n) {
    const c = src.charAt(i)
    const d = src[i + 1]
    if (c === "/" && d === "/") {
      let j = i + 2
      while (j < n && src[j] !== "\n") j++
      blank(i, j)
      i = j
    } else if (c === "/" && d === "*") {
      let j = i + 2
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) j++
      j = Math.min(j + 2, n)
      blank(i, j)
      i = j
    } else if (c === "`") {
      let j = i + 1
      while (j < n && src[j] !== "`") {
        if (src[j] === "\\") j++
        j++
      }
      if (quoted === "keep")
        blank(i + 1, j) // keep the backticks, blank the code-as-text inside
      else blank(i, Math.min(j + 1, n))
      i = j + 1
      previous = "`"
    } else if (c === "'" || c === '"') {
      let j = i + 1
      while (j < n && src[j] !== c) {
        if (src[j] === "\\") j++ // skip the escaped char
        j++
      }
      if (quoted === "blank") blank(i, Math.min(j + 1, n))
      i = j + 1
      previous = c
    } else if (
      c === "/" &&
      (previous === "" || REGEX_AFTER.has(previous) || REGEX_AFTER_WORD.has(previous))
    ) {
      const end = regexLiteralEnd(src, i)
      if (end === undefined) {
        previous = c
        i++
      } else {
        if (quoted === "keep") blank(i + 1, end)
        else blank(i, end)
        previous = "/regex"
        i = end
      }
    } else if (isWordChar(c)) {
      let j = i + 1
      while (j < n && isWordChar(src[j])) j++
      previous = src.slice(i, j)
      i = j
    } else {
      if (!/\s/.test(c)) previous = c
      i++
    }
  }
  return out.join("")
}

/**
 * Blank, with spaces (newlines preserved, so every byte offset - and line number - is unchanged):
 *   - `//` line comments and block comments;
 *   - the CONTENTS of backtick template literals - code-as-text (doc `CodeBlock` examples, code
 *     generators), never a real statement to lint.
 * Single/double-quoted strings are KEPT (a real import/Response specifier lives in one); a regex
 * literal keeps its slashes and loses its contents, so a quote inside one cannot open a string.
 * Shared by the source scanners here and by `nifra doctor` ({@link ./doctor.ts}).
 */
export function stripComments(src: string): string {
  return maskSource(src, "keep")
}

/** Blank comments and every quoted/template/regex literal while preserving offsets. Unlike
 * {@link stripComments}, this is a code-position mask: scanners use it to find a call expression in
 * executable code, then inspect the original source for the call's literal argument. That prevents
 * documentation strings such as `const example = 'client("/")'` from becoming diagnostics. */
export function codePositionMask(src: string): string {
  return maskSource(src, "blank")
}

const firstArgumentIndex = (content: string, callEnd: number): number => {
  let index = callEnd
  while (/\s/.test(content[index] ?? "")) index++
  return index
}

// Read the literal URL path of a `fetch("/…")` call starting at `start` (the index of the leading `/`),
// stopping at the first quote / query / hash / template-expression boundary, and test it against the
// allowlist. A template like `/auth/${id}` matches on its literal head (`/auth`), so a dynamic sign-in URL
// is covered too. Match is segment-anchored - `/auth` blesses `/auth` and `/auth/**`, never `/authors`.
function matchesExternalMount(content: string, start: number, mounts: readonly string[]): boolean {
  let end = start
  while (end < content.length) {
    const ch = content[end]
    if (ch === "'" || ch === '"' || ch === "`" || ch === "?" || ch === "#") break
    if (ch === "$" && content[end + 1] === "{") break
    end++
  }
  const path = content.slice(start, end)
  // A `..` segment means the runtime path escapes the literal prefix (`/auth/../api/admin` resolves to
  // `/api/admin`), so it must NOT be blessed by an `/auth` mount - never let traversal hide a real own-API
  // fetch. Match is otherwise segment-anchored (`/auth` blesses `/auth` and `/auth/**`, never `/authors`).
  try {
    if (path.split("/").some((segment) => decodeURIComponent(segment) === "..")) return false
  } catch {
    // A malformed escape is not a prefix we can prove stays inside the external mount.
    return false
  }
  return mounts.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))
}

function findTopLevelPropertyColon(src: string): number | undefined {
  let depth = 0
  const end = scanOutsideStrings(src, 0, (i) => {
    const c = src[i]
    if (c === "(" || c === "{" || c === "[") depth++
    else if (c === ")" || c === "}" || c === "]") depth--
    else return c === ":" && depth === 0
    return false
  })
  return end >= 0 && end < src.length ? end : undefined
}

function parseStaticPropertyName(raw: string): string | undefined {
  const name = raw.trim()
  if (IDENT.test(name)) return name
  const quoted = parseQuotedLiteral(name)
  if (quoted !== undefined) return quoted
  if (name.startsWith("[") && name.endsWith("]")) {
    return parseQuotedLiteral(name.slice(1, -1).trim())
  }
  return undefined
}

/** Return a statically named property from a plain object literal. Deliberately does not follow
 * spreads, identifiers, or helper calls: only an inline literal proves this fetch is Nifra's page-data
 * transport rather than an arbitrary same-origin API request. */
function staticObjectProperty(raw: string | undefined, name: string): string | undefined {
  if (raw === undefined) return undefined
  const object = raw.trim()
  if (!object.startsWith("{") || !object.endsWith("}")) return undefined
  const properties = splitTopLevelArgs(object.slice(1, -1))
  if (properties === undefined) return undefined
  for (const property of properties) {
    const colon = findTopLevelPropertyColon(property)
    if (colon === undefined || parseStaticPropertyName(property.slice(0, colon)) !== name) continue
    return property.slice(colon + 1).trim()
  }
  return undefined
}

function hasLiteralNifraDataHeader(content: string, openParen: number): boolean {
  const closeParen = findMatchingParen(content, openParen)
  if (closeParen === undefined) return false
  const args = splitTopLevelArgs(content.slice(openParen + 1, closeParen))
  if (args === undefined || args.length !== 2) return false
  const headers = staticObjectProperty(args[1], "headers")
  return staticObjectProperty(headers, "x-nifra-data") !== undefined
}

/** Scan one file's text for hand-rolled own-API `fetch()` calls. Pure + line-accurate. `externalMounts`
 * are intentional non-typed mount prefixes (from `nifra.check.json`, e.g. a mounted better-auth owning
 * `/auth/**`) - a relative fetch into one is deliberate, not drift, so it's skipped. A fetch with an
 * inline literal `x-nifra-data` header is Nifra's page-loader transport, not a backend API call, and is
 * skipped too. */
export function scanFetchText(
  file: string,
  content: string,
  externalMounts: readonly string[] = [],
): TypedClientFinding[] {
  return ownPathCalls(file, content, GLOBAL_FETCH_CALL, externalMounts, (m) =>
    hasLiteralNifraDataHeader(content, m.index + m[0].lastIndexOf("(")),
  )
}

/**
 * A finding for each `pattern` match in code whose first argument is a literal own-API path (`"/…"`,
 * not `"//…"`), unless it falls under one of `externalMounts` or `skip` passes it.
 */
function ownPathCalls(
  file: string,
  content: string,
  pattern: RegExp,
  externalMounts: readonly string[],
  skip?: (match: RegExpExecArray) => boolean,
): TypedClientFinding[] {
  const out: TypedClientFinding[] = []
  const lines = content.split("\n")
  const code = codePositionMask(content)
  pattern.lastIndex = 0
  for (let m = pattern.exec(code); m !== null; m = pattern.exec(code)) {
    const argument = firstArgumentIndex(content, m.index + m[0].length)
    const quote = content[argument]
    if (quote !== "'" && quote !== '"' && quote !== "`") continue
    if (content[argument + 1] !== "/" || content[argument + 2] === "/") continue
    if (skip?.(m) === true) continue
    if (externalMounts.length > 0 && matchesExternalMount(content, argument + 1, externalMounts))
      continue
    out.push(typedClientFinding(file, lines, lineAt(content, m.index)))
  }
  return out
}

// `new EventSource(` / `new WebSocket(` - a hand-rolled subscription to this app's own streaming
// surface. `new` is required so a local binding named `WebSocket` (a wrapper, a mock) stays quiet;
// The word boundary excludes member calls and identifiers such as `renew WebSocket(`; `new` keeps
// local wrapper bindings quiet while still matching the platform constructors.
const STREAM_CONSTRUCT = /(?<![\w$])new\s+(?:EventSource|WebSocket)\s*\(/g

/** Scan one file's text for hand-rolled own-API `EventSource`/`WebSocket` constructions. Pure +
 * line-accurate. Same contract as {@link scanFetchText}: only a relative-path first argument
 * (`"/…"` not `"//…"`, no scheme) is this app's API, so absolute `ws(s)://` / `http(s)://` URLs
 * stay quiet exactly like absolute fetch URLs do. `externalMounts` and the relative-URL rule behave
 * identically. A relative `new WebSocket("/…")` throws in browsers (the WS constructor needs an
 * absolute URL), so a hit is either broken or bypassing `api.*.ws()` - either way the typed call
 * (`api.*.subscribe()` for `app.sse()` routes, `api.*.ws()` for `app.ws()` routes) is the fix, and
 * it keeps the compiler catching drift. */
export function scanStreamText(
  file: string,
  content: string,
  externalMounts: readonly string[] = [],
): TypedClientFinding[] {
  return ownPathCalls(file, content, STREAM_CONSTRUCT, externalMounts)
}

/** Statically collect simple Nifra route registrations from source, without importing app code. */
export function scanStaticRouteText(
  file: string,
  content: string,
  facts?: SourceFacts,
  /** Project files by forward-slash relative path, to resolve a path constant imported from one. */
  project?: ReadonlyMap<string, string>,
): StaticRouteFinding[] {
  return scanStaticRegistrations(file, content, facts, project)
}

function scanStaticRegistrations(
  file: string,
  content: string,
  facts: SourceFacts | undefined,
  project: ReadonlyMap<string, string> | undefined,
  verbs?: ReadonlySet<string>,
): StaticRouteFinding[] {
  const code = stripComments(content)
  if (!isPotentialBackendSource(code, file, project)) return []
  const methods = verbs === undefined && code.includes(METHODS_SUBPATH)
  return [
    ...scanRoutePattern(file, content, code, ROUTE_REGISTRATION_DQ, facts, verbs),
    ...scanRoutePattern(file, content, code, ROUTE_REGISTRATION_SQ, facts, verbs),
    ...(methods ? scanMethodRoutes(file, content, code, facts) : []),
    ...scanRouteArguments(file, content, facts, project, verbs).routes,
  ].sort(bySite)
}

/** A module-level `const`: its value when the initializer is one string literal, else `undefined`. */
interface ModuleConstant {
  readonly exported: boolean
  readonly value: string | undefined
}

/** The end of the quoted literal opening `text`, or -1 when it does not close on this line. */
function literalEnd(text: string): number {
  const quote = text[0]
  for (let i = 1; i < text.length; i++) {
    if (text[i] === "\\") i++
    else if (text[i] === quote) return i + 1
  }
  return -1
}

/** The index after the whitespace run at `from`. */
function skipSpace(text: string, from: number): number {
  let i = from
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++
  return i
}

/**
 * Read `[export ]const NAME[: T] = <init>` written at column 0, so a function-local `const`, which is
 * indented, never stands in for a module-level one. The shape is read from the comment-stripped
 * line; the literal itself from the source line, since stripping blanks template contents.
 */
function moduleConstantOn(code: string, source: string): [string, ModuleConstant] | undefined {
  const exported = code.startsWith("export ")
  let i = exported ? skipSpace(code, 7) : 0
  if (!code.startsWith("const ", i)) return undefined
  i = skipSpace(code, i + 6)
  const name = /^[A-Za-z_$][\w$]*/.exec(code.slice(i))?.[0]
  if (name === undefined) return undefined
  i = skipSpace(code, i + name.length)
  if (code[i] === ":") i = code.indexOf("=", i)
  if (i === -1 || code[i] !== "=" || code[i + 1] === "=") return undefined
  i = skipSpace(code, i + 1)
  const opener = code[i]
  const end = opener === '"' || opener === "'" || opener === "`" ? literalEnd(source.slice(i)) : -1
  const tail = end === -1 ? undefined : code.slice(i + end).trim()
  const literal = source.slice(i, i + end)
  const value =
    tail === undefined || !["", ";", "as const", "as const;"].includes(tail)
      ? undefined
      : opener === "`"
        ? /[$\\]/.test(literal)
          ? undefined
          : literal.slice(1, -1)
        : parseQuotedLiteral(literal)
  return [name, { exported, value }]
}

function moduleConstants(code: string, source: string): ReadonlyMap<string, ModuleConstant> {
  const constants = new Map<string, ModuleConstant>()
  const sourceLines = source.split("\n")
  code.split("\n").forEach((line, index) => {
    const constant = moduleConstantOn(line, sourceLines[index] ?? "")
    if (constant !== undefined) constants.set(constant[0], constant[1])
  })
  return constants
}

/** Local name → the export it imports and from where, for value imports only. */
function namedImports(
  code: string,
): ReadonlyMap<string, { readonly specifier: string; readonly name: string }> {
  const imports = new Map<string, { readonly specifier: string; readonly name: string }>()
  NAMED_IMPORTS.lastIndex = 0
  for (let m = NAMED_IMPORTS.exec(code); m !== null; m = NAMED_IMPORTS.exec(code)) {
    if (/\btype\s*$/.test(code.slice(Math.max(0, m.index - 12), m.index + 6))) continue
    for (const element of (m[1] ?? "").split(",")) {
      const parts = element.trim().split(/\s+/)
      if (parts[0] === "type" || parts[0] === undefined || parts[0] === "") continue
      const local = parts[1] === "as" ? parts[2] : parts[0]
      if (local !== undefined) imports.set(local, { specifier: m[3] ?? "", name: parts[0] })
    }
  }
  return imports
}

/** The project file a relative import names, tried the way a TypeScript-aware bundler resolves it. */
function projectModule(
  project: ReadonlyMap<string, string>,
  fromFile: string,
  specifier: string,
): string | undefined {
  if (!specifier.startsWith("./") && !specifier.startsWith("../")) return undefined
  const base = posix.normalize(posix.join(posix.dirname(fromFile.replaceAll("\\", "/")), specifier))
  const stem = base.replace(/\.(?:m?js|jsx)$/, "")
  return [base, `${stem}.ts`, `${stem}.tsx`, `${stem}.mts`, `${base}/index.ts`].find((candidate) =>
    project.has(candidate),
  )
}

/**
 * Route registrations whose path is a name or a template rather than a quoted literal. A name bound
 * to a module-level string `const`, here or imported from a project file, and a template with no
 * substitution resolve to routes; any other template, and a module-level or imported name nifra
 * cannot read, is unresolved. A name bound anywhere else (a parameter, a local) is not reported:
 * nothing marks such a call as a route rather than a `map.get(key, fallback)`.
 */
function scanRouteArguments(
  file: string,
  content: string,
  facts: SourceFacts | undefined,
  project: ReadonlyMap<string, string> | undefined,
  verbs: ReadonlySet<string> = HTTP_VERBS,
): { routes: StaticRouteFinding[]; unresolved: UnresolvedRoutePathFinding[] } {
  const routes: StaticRouteFinding[] = []
  const unresolved: UnresolvedRoutePathFinding[] = []
  const code = stripComments(content)
  ROUTE_ARGUMENT.lastIndex = 0
  const first = ROUTE_ARGUMENT.exec(code)
  if (first === null || !isPotentialBackendSource(code, file, project))
    return { routes, unresolved }
  const lines = content.split("\n")
  const constants = moduleConstants(code, content)
  const imports = namedImports(code)
  const importedFiles = new Map<string, ReadonlyMap<string, ModuleConstant>>()
  const imported = (specifier: string, name: string): ModuleConstant | undefined => {
    const target = project === undefined ? undefined : projectModule(project, file, specifier)
    if (target === undefined) return undefined
    let found = importedFiles.get(target)
    if (found === undefined) {
      const text = project?.get(target) ?? ""
      found = moduleConstants(stripComments(text), text)
      importedFiles.set(target, found)
    }
    const constant = found.get(name)
    return constant?.exported === true ? constant : undefined
  }
  for (let m: RegExpExecArray | null = first; m !== null; m = ROUTE_ARGUMENT.exec(code)) {
    const method = (m[1] ?? "").toUpperCase()
    if (!verbs.has(method)) continue
    const at = m.index + m[0].lastIndexOf(m[2] ?? "")
    const argument = content.slice(at, at + (m[2] ?? "").length)
    let path: string | undefined
    if (argument.startsWith("`")) {
      path = /[$\\]/.test(argument) ? undefined : argument.slice(1, -1)
    } else {
      const binding = imports.get(argument)
      const constant =
        binding === undefined ? constants.get(argument) : imported(binding.specifier, binding.name)
      if (binding === undefined && constant === undefined) continue
      path = constant?.value
    }
    // A name that reads as something other than a path (`settings.get(KEY, fallback)`) is no route.
    if (path !== undefined && (!path.startsWith("/") || path.startsWith("//"))) continue
    if (facts !== undefined) {
      const source = facts.parse(file, content)
      if (
        source !== undefined &&
        facts.isRouteArgumentAt(source, m.index, method, argument) !== true
      )
        continue
    }
    const line = lineAt(content, m.index)
    const snippet = (lines[line - 1] ?? "").trim()
    if (path !== undefined) routes.push({ file, line, snippet, method, path })
    else unresolved.push({ file, line, snippet, method, expression: argument.slice(0, 120) })
  }
  return { routes, unresolved }
}

/** Route registrations whose path the static scan cannot resolve - see {@link scanRouteArguments}. */
export function scanUnresolvedRoutePaths(
  file: string,
  content: string,
  project?: ReadonlyMap<string, string>,
  facts?: SourceFacts,
): UnresolvedRoutePathFinding[] {
  return [
    ...scanRouteArguments(file, content, facts, project).unresolved,
    ...scanRouteArguments(file, content, facts, project, SOCKET_VERB).unresolved,
  ].sort(bySite)
}

/** `app.ws("/path", ...)` registrations, as routes under the pseudo-method `"WS"` reflection uses. */
export function scanStaticSocketText(
  file: string,
  content: string,
  facts?: SourceFacts,
  /** Project files by forward-slash relative path, to resolve a path constant imported from one. */
  project?: ReadonlyMap<string, string>,
): StaticRouteFinding[] {
  return scanStaticRegistrations(file, content, facts, project, SOCKET_VERB)
}

/** Routes from `all()` and `method()`, one per literal method name; a computed name is not guessed. */
function scanMethodRoutes(
  file: string,
  content: string,
  code: string,
  facts?: SourceFacts,
): StaticRouteFinding[] {
  const out: StaticRouteFinding[] = []
  const lines = content.split("\n")
  const collect = (
    index: number,
    callee: string,
    pathIndex: number,
    rawPath: string | undefined,
    quote: string,
    methods: readonly string[],
  ): void => {
    const path = parseQuotedLiteral(`${quote}${rawPath ?? ""}${quote}`)
    if (path === undefined || !path.startsWith("/") || path.startsWith("//")) return
    if (facts !== undefined) {
      const source = facts.parse(file, content)
      // Same contract as a member-call registration: a parsed source is authoritative, an
      // unparseable one keeps the lexical finding.
      if (
        source !== undefined &&
        facts.isFunctionRouteCallAt(source, index, callee, pathIndex, path) !== true
      )
        return
    }
    const line = lineAt(content, index)
    const snippet = (lines[line - 1] ?? "").trim()
    for (const method of methods) out.push({ file, line, snippet, method, path })
  }

  ALL_ROUTES.lastIndex = 0
  for (let m = ALL_ROUTES.exec(code); m !== null; m = ALL_ROUTES.exec(code)) {
    const double = m[1] !== undefined
    // all() also registers QUERY, which has no builder of its own and so is not in HTTP_VERBS.
    collect(m.index, "all", 0, double ? m[1] : m[2], double ? '"' : "'", [...HTTP_VERBS, "QUERY"])
  }
  METHOD_ROUTES.lastIndex = 0
  for (let m = METHOD_ROUTES.exec(code); m !== null; m = METHOD_ROUTES.exec(code)) {
    const names = new Set<string>()
    METHOD_NAME_LITERAL.lastIndex = 0
    for (
      let name = METHOD_NAME_LITERAL.exec(m[1] ?? "");
      name !== null;
      name = METHOD_NAME_LITERAL.exec(m[1] ?? "")
    ) {
      names.add((name[2] ?? "").toUpperCase())
    }
    const double = m[2] !== undefined
    collect(m.index, "method", 1, double ? m[2] : m[3], double ? '"' : "'", [...names])
  }
  return out
}

export {
  createProjectSqlImports,
  createSqlImports,
  type SqlImports,
  scanInterpolatedSql,
  scanProjectSql,
  scanSqlSites,
} from "./check-scan-sql.ts"

// `client("` / `client('` / `client(\`` - a URL-first call WITHOUT the `<typeof app>` generic:
// the compiler has nothing to derive types from, so the anti-drift guarantee silently vanishes.
// `client<typeof app>("…")` has `<…>` between the name and `(` so it never matches; the published-
// contract form `client(contract, url)` starts with an identifier, not a quote - also unmatched.
const CLIENT_CALL = /(?<![.\w])client\s*\(/g

/** Scan one file's text for untyped `client("…")` calls. Pure + line-accurate. */
export function scanUntypedClient(file: string, content: string): SourceFinding[] {
  const out: SourceFinding[] = []
  const lines = content.split("\n")
  const code = codePositionMask(content)
  CLIENT_CALL.lastIndex = 0
  for (let m = CLIENT_CALL.exec(code); m !== null; m = CLIENT_CALL.exec(code)) {
    const argument = firstArgumentIndex(content, m.index + m[0].length)
    const quote = content[argument]
    if (quote !== "'" && quote !== '"' && quote !== "`") continue
    const line = lineAt(content, m.index)
    out.push({ file, line, snippet: (lines[line - 1] ?? "").trim() })
  }
  return out
}

/**
 * Specifiers that no longer exist, and what replaced them.
 *
 * These are the breaks a typecheck does not catch and a test suite does not either. `@nifrajs/core/ws`
 * was a side-effect import removed in 2.0 in favour of `.use(websocket())`; a consuming package kept
 * the import and a 533-test suite stayed green while the app could not boot. `@nifrajs/budget` folded
 * into core with no npm deprecation, so `bun install` fails workspace-wide with a resolution error
 * that names neither the cause nor the replacement.
 *
 * A lint is the right shape for this: it runs before boot, names the file and line, and states the
 * replacement - which is what neither the resolver error nor the runtime failure does.
 */
export const REMOVED_IMPORTS: ReadonlyArray<{
  readonly specifier: string
  readonly since: string
  readonly replacement: string
  /** Flag ONLY the bare side-effect form (`import "x"`). A module that still exports values is not
   * removed - only its install-by-import behaviour is - so flagging every import of it would be
   * wrong and would train people to ignore the rule. */
  readonly sideEffectOnly?: boolean
}> = [
  {
    specifier: "@nifrajs/budget",
    since: "2.0",
    replacement:
      'import from "@nifrajs/core/budget" - the package folded into core and npm `latest` is still 1.13.0, so a `^2` range resolves to nothing',
  },
  {
    specifier: "@nifrajs/web/server-only",
    since: "4.0",
    replacement:
      'import "@nifrajs/web/backend-only" - and keep backend code under backend/ or in a route\'s x.backend.ts, where no browser build reaches it',
  },
  {
    specifier: "@nifrajs/web/plugins/vite-server-only",
    since: "4.0",
    replacement:
      "nothing - buildClientVite and the Vite dev server enforce the frontend/backend zones themselves; for a hand-built Vite config use viteLeakGuard from @nifrajs/web/plugins/vite-leak-guard",
  },
  {
    specifier: "@nifrajs/core/ws",
    since: "2.0",
    sideEffectOnly: true,
    replacement:
      'a bare `import "@nifrajs/core/ws"` no longer installs the runtime - register it explicitly with `.use(websocket())`, importing `websocket` from the same module',
  },
]

/** Whether the import statement at `index` is the bare side-effect form (`import "x"`), rather than
 * one with bindings (`import { y } from "x"`). */
function isSideEffectImport(content: string, index: number): boolean {
  // `staticImportEdges` reports the index of the STATEMENT, not of the specifier, so read forward:
  // a side-effect import is `import` followed directly by the quoted specifier, with no bindings and
  // no `from` in between.
  return /^import\s*["'`]/.test(content.slice(index, index + 32))
}

/** Flag an import of a specifier that no longer exists, or of a name that moved to a subpath
 * ({@link MOVED_EXPORTS}). Pure; matches the exact specifier or a subpath of it, so `@nifrajs/budget/x`
 * is caught alongside `@nifrajs/budget`. */
export function scanRemovedImports(file: string, content: string): SourceFinding[] {
  const out: SourceFinding[] = []
  const lines = content.split("\n")
  for (const edge of importEdges(content)) {
    const removed = REMOVED_IMPORTS.find(
      (entry) =>
        edge.specifier === entry.specifier || edge.specifier.startsWith(`${entry.specifier}/`),
    )
    if (removed === undefined) continue
    if (removed.sideEffectOnly === true && !isSideEffectImport(content, edge.index)) continue
    const line = lineAt(content, edge.index)
    out.push({ file, line, snippet: (lines[line - 1] ?? "").trim() })
  }
  // A moved name's snippet is the whole statement on one line: the rule re-reads the site from it.
  for (const site of movedExportSites(content)) {
    const snippet = content.slice(site.index, site.end).replace(/\s+/g, " ")
    out.push({ file, line: lineAt(content, site.index), snippet })
  }
  return out
}

/**
 * Named exports that left a module for one of its subpaths, and where they went.
 *
 * Unlike a removed specifier, a moved name does fail the typecheck - but that error names neither the
 * new home nor a fix. Listing it here gives the diagnostic both, and `nifra fix --code NF-C005`
 * rewrites the import ({@link rewriteMovedExports}).
 */
export const MOVED_EXPORTS: ReadonlyArray<{
  readonly from: string
  readonly names: readonly string[]
  readonly to: string
}> = [
  // Compiler plugins sit on their own subpath so the adapter root, which every server and edge bundle
  // links, never pulls in build-time code.
  { from: "@nifrajs/web-solid", names: ["solidBunPlugin"], to: "@nifrajs/web-solid/plugin" },
  { from: "@nifrajs/web-svelte", names: ["svelteBunPlugin"], to: "@nifrajs/web-svelte/plugin" },
]

/** `import { a, b as c } from "x"` and `export { a } from "x"` - the forms a moved name is reached by.
 * `import type` / `export type` never match, so a type-only import is left to tsc as elsewhere here. */
const NAMED_FROM = /\b(import|export)\s*\{([^{}]*)\}\s*from\s*(["'])([^"'\n]+)\3;?/g

export interface MovedExportSite {
  /** Statement span in the scanned source, `end` exclusive (a trailing `;` included). */
  readonly index: number
  readonly end: number
  readonly keyword: string
  readonly quote: string
  readonly from: string
  readonly to: string
  /** Binding texts as written (`a`, `a as b`), split by whether they move. */
  readonly kept: readonly string[]
  readonly moved: readonly string[]
}

/** Every import/re-export statement naming a {@link MOVED_EXPORTS} binding, in source order. Pure. */
export function movedExportSites(content: string): MovedExportSite[] {
  const positions = codePositionMask(content)
  const sites: MovedExportSite[] = []
  const re = new RegExp(NAMED_FROM.source, NAMED_FROM.flags)
  for (let m = re.exec(content); m !== null; m = re.exec(content)) {
    if (positions[m.index] === " ") continue
    const entry = MOVED_EXPORTS.find((candidate) => candidate.from === m?.[4])
    if (entry === undefined) continue
    const bindings = (m[2] ?? "")
      .split(",")
      .map((binding) => binding.trim())
      .filter((binding) => binding !== "")
    const moves = (binding: string): boolean =>
      !binding.startsWith("type ") && entry.names.includes(binding.split(/\s+/)[0] ?? "")
    const moved = bindings.filter(moves)
    if (moved.length === 0) continue
    sites.push({
      index: m.index,
      end: m.index + m[0].length,
      keyword: m[1] ?? "import",
      quote: m[3] ?? '"',
      from: entry.from,
      to: entry.to,
      kept: bindings.filter((binding) => !moves(binding)),
      moved,
    })
  }
  return sites
}

/** Point every moved binding at the module it moved to, leaving the rest of its statement in place.
 * Returns `content` unchanged when nothing moved, so applying it twice is a no-op. Pure. */
export function rewriteMovedExports(content: string): string {
  let out = content
  for (const site of movedExportSites(content).reverse()) {
    const semicolon = content[site.end - 1] === ";" ? ";" : ""
    const statement = (bindings: readonly string[], from: string): string =>
      `${site.keyword} { ${bindings.join(", ")} } from ${site.quote}${from}${site.quote}${semicolon}`
    const replacement =
      site.kept.length === 0
        ? statement(site.moved, site.to)
        : `${statement(site.kept, site.from)}\n${statement(site.moved, site.to)}`
    out = out.slice(0, site.index) + replacement + out.slice(site.end)
  }
  return out
}

/** Scan a browser module for server-only imports, static or a literal dynamic `import()`. Returns `[]`
 * for server code ({@link isBrowserSource}), where a server-only import is fine. Each finding carries
 * the offending `specifier` so the diagnostic can render the `file → specifier` chain. Pure. */
export function scanServerOnlyImports(
  file: string,
  content: string,
  facts?: SourceFacts,
): ServerImportFinding[] {
  if (!isBrowserSource(file)) return []
  const out: ServerImportFinding[] = []
  const lines = content.split("\n")
  // Inline `import { type X } from "…"` is erased just like `import type` and is not an edge; a parse
  // failure keeps the lexical edge so the security rule fails closed.
  for (const { specifier, index } of importEdges(content, facts, file)) {
    if (!isServerOnly(specifier)) continue
    const line = lineAt(content, index)
    out.push({ file, line, snippet: (lines[line - 1] ?? "").trim(), specifier })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------
// #4.4 - TRANSITIVE import-chain resolution for `server-only-import`. `scanServerOnlyImports` above is a
// pure per-file regex scan: it sees only the route's DIRECT `import` line, so it reports the direct edge
// `routes/x → ../db`. The build leak-guard, which has the real module graph, reports the full transitive
// `route → ../data → ../db → pg`. These helpers give `nifra check` the same depth via a BOUNDED
// import-resolution walk: from a flagged route, resolve its local imports (`Bun.resolveSync`), BFS the
// local module graph, and build the shortest chain to a server-only SINK. It's best-effort: an import
// that can't be precisely resolved (a bare pkg, a tsconfig path alias) falls back to the direct edge.
// ---------------------------------------------------------------------------------------------------

// The retired `*.server` convention. Builds refuse such a module in browser code rather than empty it.
const LEGACY_SERVER_FILE = /\.server(\.[cm]?[jt]sx?)?$/
// The explicit poison-import marker (`@nifrajs/web/backend-only`, or its retired `server-only` name) - a
// module opting into the client-leak guard. A resolved file carrying this side-effect import is a sink.
const BACKEND_ONLY_MARKER_IMPORT = /import\s+["']@nifrajs\/web\/(?:backend|server)-only["']/g

/** Whether `content` imports the backend-only marker in code. A mention in a comment or a string,
 * such as a note on how to opt in, marks nothing. */
function hasBackendOnlyMarker(content: string): boolean {
  if (!content.includes("-only")) return false
  const positions = codePositionMask(content)
  for (const match of content.matchAll(BACKEND_ONLY_MARKER_IMPORT)) {
    if (positions[match.index] !== " ") return true
  }
  return false
}

/** A relative module specifier (`./x`, `../y`) - the only kind the SQL import lookup follows. */
export const isRelativeSpecifier = (spec: string): boolean =>
  spec.startsWith("./") || spec.startsWith("../")

// A FRESH copy of the static-import regex per scan. The transitive walk is REENTRANT - the outer
// per-route loop and the inner BFS both scan imports - and a single shared global-flag regex carries
// `lastIndex` state, so reusing the module-level `STATIC_IMPORT` across nested calls corrupts the outer
// loop's position (it restarts forever). A fresh instance per call keeps each scan's state private.
const staticImportRegex = (): RegExp => new RegExp(STATIC_IMPORT.source, STATIC_IMPORT.flags)

/** Extract the static, non-type import specifiers from a module's source (the edges to follow/inspect),
 * each with the match index (for line attribution). Mirrors {@link STATIC_IMPORT}, so `import type` +
 * dynamic `import()` are already excluded. Uses a fresh regex instance, so it's safe under the reentrant
 * transitive walk. Pure. */
function staticImportEdges(
  content: string,
  facts?: SourceFacts,
  file?: string,
  positions: string = codePositionMask(content),
): Array<{ specifier: string; index: number }> {
  const edges: Array<{ specifier: string; index: number }> = []
  const re = staticImportRegex()
  const code = stripComments(content)
  for (let m = re.exec(code); m !== null; m = re.exec(code)) {
    if (positions[m.index] === " ") continue
    if (m[1] === undefined) continue
    // Only a `type` modifier can erase a clause the pattern matched, so other clauses skip the parse.
    if (facts !== undefined && file !== undefined && /\btype\b/.test(m[0])) {
      const source = facts.parse(file, content)
      if (source !== undefined && facts.isValueImportAt(source, m.index, m[1]) === false) continue
    }
    edges.push({ specifier: m[1], index: m.index })
  }
  return edges
}

/** Extract the static, non-type import specifiers from a module's source (the edges to follow/inspect).
 * Mirrors {@link STATIC_IMPORT}, so `import type` + dynamic `import()` are already excluded. Pure. */
export function parseStaticImports(content: string, facts?: SourceFacts, file?: string): string[] {
  return staticImportEdges(content, facts, file).map((e) => e.specifier)
}

/** The literal dynamic `import("x")` calls in executable code, skipping type positions. With `facts`
 * the parser decides; without it (or when it cannot tell) the lexical rule does. Pure. */
function dynamicImportEdges(
  content: string,
  facts?: SourceFacts,
  file?: string,
  positions: string = codePositionMask(content),
): Array<{ specifier: string; index: number }> {
  const edges: Array<{ specifier: string; index: number }> = []
  const re = new RegExp(DYNAMIC_IMPORT.source, DYNAMIC_IMPORT.flags)
  for (let m = re.exec(content); m !== null; m = re.exec(content)) {
    if (positions[m.index] === " ") continue // inside a comment or a string
    const specifier = m[2]
    if (specifier === undefined) continue
    const source =
      facts !== undefined && file !== undefined ? facts.parse(file, content) : undefined
    const verdict =
      source === undefined || facts === undefined
        ? undefined
        : facts.isDynamicImportAt(source, m.index, specifier)
    if (verdict === false) continue
    if (verdict === undefined) {
      if (TYPE_QUERY_BEFORE.test(content.slice(Math.max(0, m.index - 16), m.index))) continue
      const end = m.index + m[0].length
      if (m[0].endsWith(")") && TYPE_QUALIFIER_AFTER.test(content.slice(end, end + 64))) continue
    }
    edges.push({ specifier, index: m.index })
  }
  return edges
}

/** The literal `require("x")` calls in executable code. Pure. */
function requireEdges(
  content: string,
  positions: string,
): Array<{ specifier: string; index: number }> {
  const edges: Array<{ specifier: string; index: number }> = []
  const re = new RegExp(REQUIRE_CALL.source, REQUIRE_CALL.flags)
  for (let m = re.exec(content); m !== null; m = re.exec(content)) {
    if (positions[m.index] === " ") continue // inside a comment or a string
    const specifier = m[2]
    if (specifier === undefined) continue
    if (TYPE_ALIAS_BEFORE.test(content.slice(Math.max(0, m.index - 80), m.index))) continue
    edges.push({ specifier, index: m.index })
  }
  return edges
}

/** Every import a module's runtime code makes - static, literal dynamic and `require` - in source
 * order. Pure. */
function importEdges(
  content: string,
  facts?: SourceFacts,
  file?: string,
): Array<{ specifier: string; index: number }> {
  const positions = codePositionMask(content)
  const edges = staticImportEdges(content, facts, file, positions)
  // Without an `import(` or a `require` there is nothing for the other passes to find; skip them.
  const dynamic = content.includes("import(") || /import\s+\(/.test(content)
  const required = content.includes("require")
  if (!dynamic && !required) return edges
  if (dynamic) edges.push(...dynamicImportEdges(content, facts, file, positions))
  if (required) edges.push(...requireEdges(content, positions))
  return edges.sort((a, b) => a.index - b.index)
}

/** The runtime imports of a module with the line each sits on, in source order. With `facts`, an
 * import the compiler erases (`import { type X }`) is none. Pure. */
export function importSites(
  content: string,
  file?: string,
  facts?: SourceFacts,
): Array<{ readonly specifier: string; readonly line: number }> {
  return importEdges(content, facts, file).map(({ specifier, index }) => ({
    specifier,
    line: lineAt(content, index),
  }))
}

/** The specifiers {@link importEdges} finds, static and literal dynamic, in source order. Pure. */
export function parseImports(content: string, facts?: SourceFacts, file?: string): string[] {
  return importEdges(content, facts, file).map((e) => e.specifier)
}

/** The server-only SINK an import specifier names directly (a `node:`/`bun:` builtin or a known
 * server-only package), or `undefined` if it isn't a by-name sink. Pure - the label is the specifier
 * itself (it's already the actionable name). */
export function directSinkSpecifier(spec: string): string | undefined {
  return isServerOnlySink(spec) ? spec : undefined
}

/** One transitive server-only finding: the route module, the route's offending top-level import (the
 * first hop / `specifier`), the line + snippet of that import, and the FULL chain to the sink. */
export interface TransitiveServerImportFinding extends ServerImportFinding {
  /** `[routeFile, ...as-written specifiers…, sink]` - the shortest path the walk found. Length 2 means
   * the route imports the sink directly (same as the regex scan's direct edge). */
  readonly chain: readonly string[]
  /** The project files the chain runs through, as `resolve` named them: the route, each module the
   * walk entered, and the sink when it is a project file. A change to any of them can make the chain. */
  readonly modules: readonly string[]
  /** True when a precise transitive resolve wasn't possible for the first hop (a bare pkg / path alias),
   * so the chain is the honest direct edge rather than a fabricated deeper path. */
  readonly fallback: boolean
}

/** A resolver from `(fromFile, specifier)` to a project module path, or `undefined` when it names no
 * project file (a package, a missing file). Abstracted so the BFS is unit-testable with a fake graph (no
 * real fs). The production resolver follows relative paths, tsconfig `paths` and package.json `imports`. */
export type ModuleResolver = (fromFile: string, specifier: string) => string | undefined
/** Reads a resolved module's source, or `undefined` if unreadable. Abstracted for the same reason. */
export type ModuleReader = (absPath: string) => string | undefined

/** What a server-only chain search reads the project through. */
export interface ServerOnlyChainSource {
  readonly resolve: ModuleResolver
  readonly read: ModuleReader
  readonly facts?: SourceFacts | undefined
  readonly componentReceipts?: ReadonlySet<string>
  /** Whether a bare specifier `resolve` leaves unanswered names an installed package that declares
   * `"nifra": { "environment": "backend" }`, which the browser build refuses. */
  readonly backendPackage?: (fromFile: string, specifier: string) => boolean
}

/** A chain from a module to a sink: `[start, ...as-written specifiers, sink]`, and the project files
 * it runs through (see {@link TransitiveServerImportFinding.modules}). */
interface ChainWalk {
  readonly chain: readonly string[]
  readonly modules: readonly string[]
}

/** The chain searches of one check, sharing what they learn about each module. */
interface ChainGraph {
  /** The shortest chain from `start` to a sink. */
  walk(start: string, content: string): ChainWalk | undefined
  read(abs: string): string | undefined
  resolve(from: string, specifier: string): string | undefined
  backendPackage(from: string, specifier: string): boolean
  readonly componentReceipts: ReadonlySet<string>
  readonly facts: SourceFacts | undefined
}

/**
 * Every module is read, parsed and resolved at most once, and the chain from a module is searched at
 * most once, however many routes reach it: per-route searches repeated all of that for every route
 * that shared a module, which made a check quadratic in the size of a shared graph.
 */
function chainGraph(source: ServerOnlyChainSource): ChainGraph {
  const { facts } = source
  const componentReceipts = source.componentReceipts ?? new Set<string>()
  const contents = new Map<string, string | undefined>()
  const imports = new Map<string, readonly string[]>()
  const resolutions = new Map<string, string | undefined>()
  const walks = new Map<string, ChainWalk | undefined>()
  const packages = new Map<string, boolean>()
  const read = (abs: string): string | undefined => {
    if (!contents.has(abs)) contents.set(abs, source.read(abs))
    return contents.get(abs)
  }
  const resolve = (from: string, specifier: string): string | undefined => {
    const key = `${from}\0${specifier}`
    if (!resolutions.has(key)) resolutions.set(key, source.resolve(from, specifier))
    return resolutions.get(key)
  }
  const backendPackage = (from: string, specifier: string): boolean => {
    if (source.backendPackage === undefined || /^[./#]/.test(specifier)) return false
    const key = `${from}\0${specifier}`
    let found = packages.get(key)
    if (found === undefined) {
      found = source.backendPackage(from, specifier)
      packages.set(key, found)
    }
    return found
  }
  const importsOf = (abs: string, content: string): readonly string[] => {
    let found = imports.get(abs)
    if (found === undefined) {
      found = parseImports(content, facts, abs)
      imports.set(abs, found)
    }
    return found
  }
  /**
   * Breadth-first, so the first sink found is the nearest. A node's edges are its static and literal
   * dynamic imports; an edge is followed only into a project file `resolve` names, an alias included,
   * never into node_modules. A by-name sink import (`node:fs`, `postgres`), backend code, or a module
   * importing the `backend-only` marker ends the chain; a `*.fn.ts` module ships as its stub and is not
   * entered. The visited set keeps it cycle-free; there is no depth or size cap to cut a chain short.
   */
  const search = (start: string, startContent: string): ChainWalk | undefined => {
    interface Node extends ChainWalk {
      readonly abs: string
      readonly content: string
    }
    const seen = new Set<string>([start])
    let frontier: Node[] = [{ abs: start, content: startContent, chain: [start], modules: [start] }]
    while (frontier.length > 0) {
      const next: Node[] = []
      for (const node of frontier) {
        const { chain, modules } = node
        for (const spec of importsOf(node.abs, node.content)) {
          const sink = directSinkSpecifier(spec)
          if (sink !== undefined) return { chain: [...chain, sink], modules }
          const abs = resolve(node.abs, spec)
          if (abs === undefined) {
            if (backendPackage(node.abs, spec)) return { chain: [...chain, spec], modules }
            continue
          }
          if (seen.has(abs)) continue
          if (componentReceipts.has(abs)) continue
          if (isBackendModule(abs)) return { chain: [...chain, spec], modules: [...modules, abs] }
          if (SERVER_FN_FILE.test(abs)) continue
          const content = read(abs)
          if (content === undefined) continue
          if (hasBackendOnlyMarker(content)) {
            return { chain: [...chain, spec], modules: [...modules, abs] }
          }
          seen.add(abs)
          next.push({ abs, content, chain: [...chain, spec], modules: [...modules, abs] })
        }
      }
      frontier = next
    }
    return undefined
  }
  return {
    walk(start, content) {
      if (!walks.has(start)) walks.set(start, search(start, content))
      return walks.get(start)
    },
    read,
    resolve,
    backendPackage,
    componentReceipts,
    facts,
  }
}

/**
 * The shortest import chain from `routeFile` to a server-only sink, `[routeFile, ...as-written
 * specifiers, sink]`, or `undefined` when none is reachable. Pure given `resolve`/`read`, so a fake
 * graph tests it.
 */
export function walkServerOnlyChain(
  routeFile: string,
  routeContent: string,
  resolve: ModuleResolver,
  read: ModuleReader,
  facts?: SourceFacts,
  componentReceipts: ReadonlySet<string> = new Set(),
): readonly string[] | undefined {
  return chainGraph({
    resolve,
    read,
    facts,
    componentReceipts,
  }).walk(routeFile, routeContent)?.chain
}

/**
 * The server-only chain finder for one check: called per browser module, it returns that module's
 * findings, reusing every module and chain an earlier call already searched.
 */
export function createServerOnlyChains(
  source: ServerOnlyChainSource,
): (file: string, content: string, browserRoot?: boolean) => TransitiveServerImportFinding[] {
  const graph = chainGraph(source)
  return (file, content, browserRoot = false) => serverOnlyChains(graph, file, content, browserRoot)
}

/**
 * Resolve the FULL transitive server-only chain(s) for a route module, given a real fs-backed resolver +
 * reader. For each of the route's top-level imports, if a precise transitive walk finds a sink, the
 * finding carries the full chain; otherwise - when the first hop is itself a direct by-name sink the
 * regex scan already flags, or when a relative import can't be resolved - it falls back to the DIRECT
 * edge (`fallback: true`), never a fabricated chain. Returns one finding per offending top-level import,
 * de-duplicated to the shortest chain per first-hop specifier. A file that is not browser source
 * yields `[]`, unless `browserRoot` says the browser bundle loads it anyway (an app's `clientModule`).
 * One check should use {@link createServerOnlyChains}, which shares the work across modules.
 */
export function resolveServerOnlyChains(
  file: string,
  content: string,
  resolve: ModuleResolver,
  read: ModuleReader,
  facts?: SourceFacts,
  componentReceipts: ReadonlySet<string> = new Set(),
  browserRoot = false,
): TransitiveServerImportFinding[] {
  return createServerOnlyChains({
    resolve,
    read,
    facts,
    componentReceipts,
  })(file, content, browserRoot)
}

function serverOnlyChains(
  graph: ChainGraph,
  file: string,
  content: string,
  browserRoot: boolean,
): TransitiveServerImportFinding[] {
  if (!browserRoot && !isBrowserSource(file)) return []
  const lines = content.split("\n")
  const out: TransitiveServerImportFinding[] = []
  const flaggedSpecifiers = new Set<string>()
  for (const { specifier, index } of importEdges(content, graph.facts, file)) {
    if (flaggedSpecifiers.has(specifier)) continue
    const line = lineAt(content, index)
    const snippet = (lines[line - 1] ?? "").trim()
    const flag = (
      chain: readonly string[],
      fallback: boolean,
      modules: readonly string[] = [file],
    ): void => {
      flaggedSpecifiers.add(specifier)
      out.push({ file, line, snippet, specifier, chain, modules, fallback })
    }
    // (1) A direct by-name sink (`node:fs`, `postgres`): the route imports it itself.
    if (directSinkSpecifier(specifier) !== undefined) {
      flag([file, specifier], false)
      continue
    }
    // (2) A project import, relative or through an alias: walk from the resolved dependency and, if
    // it reaches a sink, report the full chain rooted at THIS route's import line.
    const abs = graph.resolve(file, specifier)
    if (abs === undefined) {
      // An installed package that declares itself backend is a sink. Any other name no project file
      // answers to can't be called server-only, except the `../db` convention, reported as the direct
      // edge with `fallback` saying the resolve was impossible.
      if (graph.backendPackage(file, specifier)) flag([file, specifier], false)
      else if (isServerOnly(specifier)) flag([file, specifier], true)
      continue
    }
    if (graph.componentReceipts.has(abs)) continue
    // A backend first hop and a marked module are sinks; a `*.fn.ts` hop ships as its stub.
    if (isBackendModule(abs)) {
      flag([file, specifier], false, [file, abs])
      continue
    }
    if (SERVER_FN_FILE.test(abs)) continue
    const depContent = graph.read(abs)
    if (depContent === undefined) continue
    if (hasBackendOnlyMarker(depContent)) {
      flag([file, specifier], false, [file, abs])
      continue
    }
    const sub = graph.walk(abs, depContent)
    if (sub !== undefined) {
      // `sub` starts at the resolved dependency; the route names it by its as-written specifier.
      flag([file, specifier, ...sub.chain.slice(1)], false, [file, ...sub.modules])
      continue
    }
    // (3) The `../db` convention with no deeper sink found: still surface the direct edge.
    if (isServerOnly(specifier)) flag([file, specifier], true)
  }
  return out
}

// A route handler returning a raw `Response` (`=> new Response(`, `return Response.json(`, …) makes the
// typed client infer `data: never` (`Jsonify<Response>` is `never`) - so frontend/backend drift detection
// silently vanishes for that route. Advisory, not a failure: a raw Response is sometimes intended
// (redirects, files, streams). Fix is to return a plain object, or declare `{ response: t.… }` to type it.
const RESPONSE_RETURN = /(?:=>\s*|return\s+)(?:new\s+Response|Response\s*\.\s*json)\s*\(/g

/**
 * Scan a backend module (one that calls `server(` or `createWebApp(`) for handlers returning a raw
 * `Response`, which collapses the typed client's `data` to `never`. Pure + line-accurate; returns `[]`
 * for any other file. With an AST it also follows what the lexical pattern cannot see: a local holding
 * the Response, the context's `json()`/`text()`, and - given `project` - a helper imported from a
 * relative module whose export returns one, reported at each route's return. It skips a handler the
 * client still types: one that also returns a plain value, or whose route declares `response`.
 */
export function scanResponseRoutes(
  file: string,
  content: string,
  facts?: SourceFacts,
  project?: ReadonlyMap<string, string>,
): SourceFinding[] {
  // Strip comments + template literals first: a commented-out or doc-example `return new Response(`
  // must not raise a spurious advisory. Lengths are preserved, so lineAt + the raw-line snippet align.
  const code = stripComments(content)
  if (!NIFRA_SERVER_CONSTRUCTION.test(code)) return []
  const out: SourceFinding[] = []
  const lines = content.split("\n")
  // A `// nifra-expect NF-C007` comment (or the `raw-response` slug) marks an intentional raw Response
  // (a file/redirect that can't be a typed route), silencing this advisory with or without a reason.
  // It counts on the return line or in the comment block directly above, so a TRAILING comment on one
  // route's return line can't leak down onto the next route. `stripComments` blanks it in `code` (so it
  // never affects the match); the raw `lines` still carry it.
  const report = (line: number): void => {
    if (commentBlockExpectation(lines, line, RAW_RESPONSE_EXPECTATION) !== undefined) return
    out.push({ file, line, snippet: (lines[line - 1] ?? "").trim() })
  }
  const source = facts?.parse(file, content)
  const exportsByImport = new Map<string, boolean>()
  const importReturnsResponse =
    facts === undefined || project === undefined
      ? undefined
      : (specifier: string, name: string): boolean => {
          const key = `${specifier}\0${name}`
          let answer = exportsByImport.get(key)
          if (answer === undefined) {
            const target = projectModule(project, file, specifier)
            const text = target === undefined ? undefined : project.get(target)
            const module =
              target === undefined || text === undefined ? undefined : facts.parse(target, text)
            answer = module !== undefined && facts.exportReturnsResponse(module, name)
            exportsByImport.set(key, answer)
          }
          return answer
        }
  const routes =
    facts === undefined || source === undefined
      ? undefined
      : facts.untypedResponseRoutes(source, importReturnsResponse)
  RESPONSE_RETURN.lastIndex = 0
  for (let m = RESPONSE_RETURN.exec(code); m !== null; m = RESPONSE_RETURN.exec(code)) {
    // A parseable AST rejects `return new Response(` text that only lives in a normal string, one
    // outside a route handler (an auth stage's `rejected` helper, say), and one in a handler the client
    // still types: it returns a plain value too, or its route declares `response`. On malformed
    // source we keep the lexical candidate; the typecheck gate will report the syntax error.
    if (
      facts !== undefined &&
      source !== undefined &&
      (facts.isResponseSyntaxAt(source, m.index) !== true || routes?.isUntypedAt(m.index) !== true)
    )
      continue
    report(lineAt(content, m.index))
  }
  if (routes === undefined) return out
  const reported = new Set(out.map((finding) => finding.line))
  for (const position of routes.indirectReturns) {
    const line = lineAt(content, position)
    if (reported.has(line)) continue
    reported.add(line)
    report(line)
  }
  return out.sort((a, b) => a.line - b.line)
}

/** What suppresses the {@link scanResponseRoutes} advisory for an intentional raw Response. */
const RAW_RESPONSE_EXPECTATION = ["NF-C007", "raw-response"]

/** Walk the project's `.ts`/`.tsx` source (skipping deps and build output), calling `visit` per file.
 * Exported so `nifra doctor` ({@link ./doctor.ts}) scans the same source surface as `nifra check`.
 *
 * `includeTests` widens the surface to `*.test.ts`/`*.spec.ts`, which the default excludes. It exists
 * for `nifra doctor`: `tsc` compiles tests, so a test importing a package no manifest declares is a
 * build that a clean install cannot produce - the exact false confidence doctor is for. */
export async function walkSource(
  cwd: string,
  visit: (rel: string, content: string) => void,
  opts: {
    readonly includeTests?: boolean
    /** Additional project-relative paths to exclude from this scan. */
    readonly ignore?: (relativePath: string) => boolean
    /**
     * Also visit the other files a build loads: every `.jsx`, `.svelte` and `.vue` file, and `.js`
     * files in a zone. A `.svelte`/`.vue` file is visited as {@link componentScripts}.
     */
    readonly scripts?: boolean
    /** With `scripts`, every `.js` file too: in a library package, plain `.js` is its code, not tooling. */
    readonly library?: boolean
  } = {},
): Promise<void> {
  const skip = opts.includeTests === true ? IGNORED_DIR : IGNORED
  const pattern =
    opts.scripts === true
      ? "**/*.{ts,tsx,mts,cts,jsx,js,mjs,cjs,svelte,vue}"
      : "**/*.{ts,tsx,mts,cts}"
  // List candidates first (cheap - no reads), drop the built-in ignores, then exclude gitignored paths in
  // one batch before the (expensive) reads. So a gitignored generated/build tree is never read or scanned.
  const rels: string[] = []
  for await (const rawRel of new Glob(pattern).scan({ cwd, dot: false })) {
    // A backslash is a filename character on POSIX; only Windows separators need normalizing.
    const rel = sep === "\\" ? normalizeProjectPath(rawRel) : rawRel
    // A `.js` file outside a zone is tooling (a bundler config, a script, a vendored asset), not app code.
    if (
      opts.library !== true &&
      PLAIN_SCRIPT_FILE.test(rel) &&
      !ZONE_DIRECTORY.test(rel) &&
      !ZONE_SUFFIX.test(rel)
    )
      continue
    if (!skip.test(rel) && (opts.ignore === undefined || !opts.ignore(rel))) rels.push(rel)
  }
  const ignored = await gitIgnored(cwd, rels)
  // Glob order is the filesystem's, so findings would come out in a different order on each platform.
  for (const rel of rels.sort(codeUnitOrder)) {
    if (ignored.has(rel)) continue
    const text = await Bun.file(join(cwd, rel)).text()
    visit(rel, COMPONENT_FILE.test(rel) ? componentScripts(text) : text)
  }
}

const PLAIN_SCRIPT_FILE = /\.[cm]?js$/
const ZONE_DIRECTORY = /(?:^|\/)(?:routes|frontend|shared|backend)\//
const ZONE_SUFFIX = /\.(?:frontend|shared|backend|fn)\.[^/]+$/
/** A single-file component: its `<script>` blocks are the code a build compiles. */
export const COMPONENT_FILE = /\.(?:svelte|vue)$/

/**
 * A `.svelte` or `.vue` file as the source scanners read it: the text of its `<script>` blocks where
 * they stand, and every other character blanked to a space with line breaks kept, so a finding's line
 * and column are the file's own. An unclosed `<script>` runs to the end of the file. Pure.
 */
export function componentScripts(text: string): string {
  const blank = (part: string): string => part.replace(/[^\n]/g, " ")
  let out = ""
  let at = 0
  for (;;) {
    const open = text.indexOf("<script", at)
    if (open === -1) break
    const close = text.indexOf(">", open)
    if (close === -1) break
    // `<scripts>` or `<script-x>` is another element.
    if (!/[\s>]/.test(text[open + 7] ?? "")) {
      out += blank(text.slice(at, close + 1))
      at = close + 1
      continue
    }
    const end = text.indexOf("</script", close + 1)
    const stop = end === -1 ? text.length : end
    out += blank(text.slice(at, close + 1)) + text.slice(close + 1, stop)
    at = stop
    if (end === -1) break
  }
  return out + blank(text.slice(at))
}

export const bySite = (a: SourceFinding, b: SourceFinding): number =>
  codeUnitOrder(a.file, b.file) || a.line - b.line

/** Collect own-API `fetch()` findings across the project. */
export async function scanProject(cwd: string): Promise<SourceFinding[]> {
  const out: SourceFinding[] = []
  await walkSource(cwd, (rel, content) => out.push(...scanFetchText(rel, content)))
  return out.sort(bySite)
}

// #7 - server-manifest drift. `server-manifest.ts` is a COMMITTED generated file (it bakes the route
// list + client-entry hash for a disk-less worker). If `routes/` changes but the manifest isn't
// regenerated, the worker serves a stale route table - a silent edge break that no other check catches.
// We diff each committed manifest's imported route files against the live `routes/` tree.

// The marker comment `generateServerManifest` emits at the top of the file - identifies a generated
// manifest unambiguously (so a user file merely named `server-manifest.ts` isn't mistaken for one).
const GENERATED_MARKER = "GENERATED by @nifrajs/web generateServerManifest"
// The first route-import specifier's prefix up to `routes/` (e.g. `./`, `../`, `./src/`) - used to
// locate the routes dir relative to the manifest, and to strip to route-relative keys.
const ROUTES_PREFIX = /["'](\.{1,2}(?:\/[^"'/]+)*?\/routes\/)[^"']+["']/
// The files route discovery collects (mirrors `@nifrajs/web/fs`'s filter): route files by extension,
// each route's backend half, and `_middleware` modules.
const ROUTE_FILE_EXT = /\.(tsx|jsx|svelte|vue|mdx)$/
const ROUTE_BACKEND_HALF = /\.backend\.(?:[cm]?[jt]s)$/
const MIDDLEWARE_FILE = /(?:^|\/)_middleware\.(?:ts|js)$/

export interface ManifestDriftFinding {
  /** The committed server-manifest file (relative to cwd). */
  readonly file: string
  /** Route files in `routes/` missing from the manifest (stale manifest - these routes won't serve). */
  readonly missing: readonly string[]
  /** Route files the manifest imports that no longer exist in `routes/` (a dangling import). */
  readonly extra: readonly string[]
}

/**
 * Scan the project for committed, generated `server-manifest.ts` files and report any that have drifted
 * from the live `routes/` tree. For each, the routes dir is derived from the manifest's own import
 * prefix (so a manifest that imports `../routes/x` is checked against the sibling `routes/`), its route
 * imports are parsed (`parseManifestRouteFiles`), and the set is diffed against the actual route files
 * on disk. A clean manifest yields no finding. Returns one finding per drifted manifest. Never throws on
 * a per-manifest miss (an unreadable routes dir is simply skipped).
 */
export async function scanServerManifestDrift(cwd: string): Promise<ManifestDriftFinding[]> {
  const { parseManifestRouteFiles, diffManifestRoutes, isManifestInSync } = await import(
    "@nifrajs/web/build"
  )
  const findings: ManifestDriftFinding[] = []
  const manifests: string[] = []
  for await (const rawRel of new Glob("**/server-manifest.ts").scan({ cwd, dot: false })) {
    const rel = normalizeProjectPath(rawRel)
    if (!IGNORED.test(rel)) manifests.push(rel)
  }
  // A gitignored manifest is a disposable build output the build regenerates (the ISR template), so
  // it cannot be stale in any way that matters - and flagging it would block the build that fixes it.
  const ignored = await gitIgnored(cwd, manifests)
  for (const rel of manifests) {
    if (ignored.has(rel)) continue
    const source = await Bun.file(join(cwd, rel)).text()
    if (!source.includes(GENERATED_MARKER)) continue // not a generated manifest - skip
    const prefixMatch = ROUTES_PREFIX.exec(source)
    if (prefixMatch?.[1] === undefined) continue // no `routes/` imports → nothing to diff (empty app)
    const routesPrefix = prefixMatch[1]
    const manifestFiles = parseManifestRouteFiles(source, routesPrefix)
    // The routes dir sits at `<manifest dir>/<prefix>` - resolve it relative to the manifest file.
    const manifestDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : ""
    const routesDir = join(cwd, manifestDir, routesPrefix)
    let discovered: string[]
    try {
      discovered = (
        await Array.fromAsync(
          new Glob("**/*.{tsx,jsx,svelte,vue,mdx,ts,js}").scan({ cwd: routesDir }),
        )
      )
        .map((f) => f.replaceAll("\\", "/"))
        .filter(
          (f) => ROUTE_FILE_EXT.test(f) || ROUTE_BACKEND_HALF.test(f) || MIDDLEWARE_FILE.test(f),
        )
    } catch {
      continue // routes dir gone/unreadable - not a drift we can assess
    }
    const drift = diffManifestRoutes(manifestFiles, discovered)
    if (!isManifestInSync(drift)) {
      findings.push({ file: rel, missing: drift.missing, extra: drift.extra })
    }
  }
  return findings.sort((a, b) => codeUnitOrder(a.file, b.file))
}
