/**
 * The structured diagnostic that every nifra failure resolves to - the single source both the human
 * dev overlay ([dev-error.ts]) and the agent-facing surfaces (`/__nifra/last-error`, `nifra_explain`)
 * render from. A stack trace is a wall of text; a `Diagnostic` is queryable: a stable `code`, the top
 * USER frame (file/line/column), a source codeframe around it, and - when the failure is one nifra
 * recognises - a plain-language `cause` + `fix` + docs anchor.
 *
 * This is the "AI-native" half of error reporting: the same object a person reads in the overlay is the
 * JSON an agent reads to apply the fix, so neither has to scrape the other's format.
 *
 * Pure + DOM-free by construction (it only parses strings and reads source text through an injected
 * reader), so it lives in the root typecheck program and is unit-testable without a dev server or disk.
 */
import { readFileSync, realpathSync } from "node:fs"
import { isAbsolute, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { classify, type FixOption } from "./diagnostic-catalog.ts"

export {
  classify,
  DIAGNOSTIC_CATALOG,
  type FixOption,
  isConsoleDiagnostic,
  isHydrationMismatch,
  SOLID_ERROR_CODES,
} from "./diagnostic-catalog.ts"
export {
  buildFixPrompt,
  type FixPrompt,
  type FixPromptContext,
  type FixPromptSurface,
  fixPrompts,
  promptPath,
} from "./diagnostic-prompt.ts"

/** Shared endpoint name used by both dev pipelines and the agent-facing MCP tools. */
export const LAST_ERROR_PATH = "/__nifra/last-error"

/** `file` relative to `root` when it sits inside it (the bundler reports real paths, so a symlinked
 * root is compared by its real path too), else `file` as given. */
function pathUnder(root: string, file: string): string {
  const inside = (base: string): string | undefined => {
    const rel = relative(base, file).replaceAll("\\", "/")
    return rel === ".." || rel.startsWith("../") || isAbsolute(rel) ? undefined : rel
  }
  let real: string | undefined
  try {
    real = realpathSync(root)
  } catch {
    real = undefined
  }
  return inside(root) ?? (real === undefined ? undefined : inside(real)) ?? file
}

/**
 * One bundler log as `file:line:column: message`, the source line it points at underneath. Bun's
 * `BuildMessage`/`ResolveMessage` carry the place in `position`, which their `String()` drops: a
 * failed build said "Could not resolve: ./db" without naming the module that imported it.
 */
export function formatBuildLog(log: unknown, root: string = process.cwd()): string {
  const message =
    typeof log === "object" && log !== null && "message" in log && typeof log.message === "string"
      ? log.message
      : String(log)
  const position =
    typeof log === "object" && log !== null && "position" in log ? log.position : undefined
  if (typeof position !== "object" || position === null || !("file" in position)) return message
  const file = typeof position.file === "string" ? position.file : ""
  if (file === "") return message
  const where = [
    pathUnder(root, file),
    "line" in position && typeof position.line === "number" ? position.line : undefined,
    "column" in position && typeof position.column === "number" ? position.column : undefined,
  ]
    .filter((part) => part !== undefined)
    .join(":")
  const text =
    "lineText" in position && typeof position.lineText === "string" ? position.lineText.trim() : ""
  return text === "" ? `${where}: ${message}` : `${where}: ${message}\n    ${text}`
}

/** One parsed stack frame. `file`/`line`/`column` are present only when the frame could be located. */
export interface DiagnosticFrame {
  readonly raw: string
  readonly file?: string
  readonly line?: number
  readonly column?: number
}

/** A source window around the offending line. `caret` marks the exact line the top frame points at. */
export interface Codeframe {
  readonly file: string
  readonly line: number
  readonly column?: number | undefined
  readonly lines: ReadonlyArray<{
    readonly number: number
    readonly text: string
    readonly caret: boolean
  }>
}

/** The structured failure. Serialisable as-is to JSON for the agent surfaces. */
export interface Diagnostic {
  /** Stable, greppable identifier, e.g. `NIFRA_BACKEND_IN_CLIENT`. `NIFRA_UNHANDLED` when unrecognised. */
  readonly code: string
  readonly name: string
  readonly message: string
  readonly request?: { readonly method: string; readonly url: string } | undefined
  readonly frames: readonly DiagnosticFrame[]
  readonly codeframe?: Codeframe | undefined
  /** Plain-language "why this happened", when the failure is recognised. */
  readonly cause?: string | undefined
  /** Plain-language "do this", when the failure is recognised. */
  readonly fix?: string | undefined
  /** Docs section anchor for the code, e.g. `errors#backend-in-client`. */
  readonly docsAnchor?: string | undefined
  /** The distinct ways to fix it, when more than one is right; `fix` covers them all in one line. */
  readonly fixOptions?: readonly FixOption[] | undefined
  /** Present as "warning" for a framework development warning; absent means an error. */
  readonly severity?: "warning" | undefined
}

/** Reads a source file's text, or returns undefined if it cannot (missing, binary, permission). */
export type SourceReader = (file: string) => string | undefined

const defaultReader: SourceReader = (file) => {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return undefined
  }
}

// Turns a raw frame path into an absolute filesystem path, or undefined if it isn't one. Handles the
// `file://` URL form Vite/Node emit and strips the `?v=hash` / `#` suffixes a bundler appends.
function cleanFramePath(path: string): string | undefined {
  let p = path.trim()
  if (p.startsWith("file://")) {
    try {
      const url = new URL(p)
      const pathname = decodeURIComponent(url.pathname)
      // Keep synthetic POSIX paths such as file:///app/... stable for injected readers and unit
      // fixtures. A drive-qualified or UNC URL, however, needs Node's native conversion on Windows;
      // using URL.pathname there leaves the leading slash (`/C:/…`) and makes the filesystem look in
      // the wrong directory.
      p = url.hostname !== "" || /^\/[A-Za-z]:[\\/]/.test(pathname) ? fileURLToPath(url) : pathname
    } catch {
      return undefined
    }
  }
  // Strip the `?v=hash` / `#` suffix without a `.*` regex (ReDoS-safe): cut at the first `?` or `#`.
  const cut = p.search(/[?#]/)
  if (cut !== -1) p = p.slice(0, cut)
  const isAbsolute = p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p)
  return isAbsolute ? p : undefined
}

/**
 * Parse a V8/Node stack into structured frames. Handles the `at fn (path:line:col)`, bare
 * `at path:line:col`, and `at async fn (...)` shapes; a frame that doesn't match keeps its raw text
 * with no location (so nothing is silently dropped).
 */
export function parseFrames(stack: string): DiagnosticFrame[] {
  const frames: DiagnosticFrame[] = []
  for (const line of stack.split("\n")) {
    const raw = line.trim()
    if (!/^at\s/.test(raw)) continue
    // Prefer the parenthesised location; fall back to a trailing `path:line:col`.
    const paren = raw.match(/\(([^()]+):(\d+):(\d+)\)\s*$/)
    const bare = raw.match(/^at\s+(?:async\s+)?(\S.*):(\d+):(\d+)\s*$/)
    const m = paren ?? bare
    if (!m) {
      frames.push({ raw })
      continue
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: primitive type is established by prior guard/schema/API contract
    const file = cleanFramePath(m[1] as string)
    frames.push(
      file === undefined ? { raw } : { raw, file, line: Number(m[2]), column: Number(m[3]) },
    )
  }
  return frames
}

/** Frames inside dependencies or the runtime are noise for a first look; the user's own code is the signal. */
function isUserFrame(file: string, root: string | undefined): boolean {
  if (file.includes("/node_modules/") || file.includes("\\node_modules\\")) return false
  if (file.startsWith("node:")) return false
  if (root !== undefined) {
    // A string prefix is not a path boundary (`/app-evil` starts with `/app`) and leaves `..` and
    // symlink escapes unresolved. Resolve lexically first, then realpath existing paths so a codeframe
    // can never read a source file outside the project root merely because a stack frame was crafted.
    const rootPath = canonicalPath(root)
    const framePath = canonicalPath(file)
    const rel = relative(rootPath, framePath)
    if (rel === ".." || rel.startsWith(`..${sepForPath(rel)}`) || isAbsolute(rel)) return false
  }
  return true
}

function sepForPath(path: string): string {
  return path.includes("\\") ? "\\" : "/"
}

function canonicalPath(path: string): string {
  const lexical = resolve(path)
  try {
    return realpathSync.native(lexical)
  } catch {
    return lexical
  }
}

/**
 * True when the error was thrown from inside an installed nifra package (the innermost located frame
 * sits under `node_modules/@nifrajs/`), as opposed to app code that happens to word a message alike.
 */
export function thrownByNifra(frames: readonly DiagnosticFrame[]): boolean {
  const origin = frames.find((f) => f.file !== undefined)?.file
  return origin !== undefined && /[\\/]node_modules[\\/]@nifrajs[\\/]/.test(origin)
}

/** The first frame that points at the user's own source - what the codeframe should show. */
export function topUserFrame(
  frames: readonly DiagnosticFrame[],
  root: string | undefined,
): DiagnosticFrame | undefined {
  return frames.find((f) => f.file !== undefined && isUserFrame(f.file, root))
}

/**
 * Build a source codeframe: `radius` lines either side of `line`, each tagged with its 1-based number
 * and whether it is the offending line. Returns undefined if the source can't be read or the line is
 * out of range - a diagnostic without a codeframe is still useful, so this never throws.
 */
export function buildCodeframe(
  file: string,
  line: number,
  column: number | undefined,
  read: SourceReader = defaultReader,
  radius = 3,
): Codeframe | undefined {
  const source = read(file)
  if (source === undefined) return undefined
  const all = source.split("\n")
  if (line < 1 || line > all.length) return undefined
  const start = Math.max(1, line - radius)
  const end = Math.min(all.length, line + radius)
  const lines: Array<{ number: number; text: string; caret: boolean }> = []
  for (let n = start; n <= end; n++) {
    lines.push({ number: n, text: all[n - 1] ?? "", caret: n === line })
  }
  return { file, line, column, lines }
}

/** Split an Error's `stack` into its leading message block and its frame lines. */
function messageAndStack(err: Error): { message: string; stack: string } {
  const stack = err.stack ?? `${err.name}: ${err.message}`
  const lines = stack.split("\n")
  const firstFrame = lines.findIndex((l) => /^\s*at\s/.test(l))
  if (firstFrame === -1) return { message: err.message || stack.trim(), stack: "" }
  return {
    message: lines.slice(0, firstFrame).join("\n").trim(),
    stack: lines.slice(firstFrame).join("\n"),
  }
}

export interface BuildDiagnosticOptions {
  readonly request?: { readonly method: string; readonly url: string }
  /** Project root; frames outside it are treated as non-user. Defaults to `process.cwd()`. */
  readonly root?: string
  /** Injectable source reader (tests pass a fake; production reads the filesystem). */
  readonly read?: SourceReader
  /** Whether a file's source may appear in the codeframe, given the path the codeframe would read. The
   * overlay is served to a browser, so a dev server passes the zone check here and backend source never
   * renders in it. */
  readonly showSource?: (file: string) => boolean
  /** A frame's authored position when its file was compiled by a plugin whose map the runtime did not
   * apply (Bun ignores a plugin's inline map), so a compiled line never lands in the codeframe. */
  readonly remap?: (
    file: string,
    line: number,
    column: number,
  ) => { readonly line: number; readonly column: number } | undefined
}

function remapFrames(
  frames: DiagnosticFrame[],
  remap: BuildDiagnosticOptions["remap"],
): DiagnosticFrame[] {
  if (remap === undefined) return frames
  return frames.map((frame) => {
    if (frame.file === undefined || frame.line === undefined || frame.column === undefined) {
      return frame
    }
    const authored = remap(frame.file, frame.line, frame.column)
    if (authored === undefined) return frame
    const at = frame.raw.lastIndexOf(`:${frame.line}:${frame.column}`)
    const raw =
      at === -1
        ? frame.raw
        : `${frame.raw.slice(0, at)}:${authored.line}:${authored.column}${frame.raw.slice(at + `:${frame.line}:${frame.column}`.length)}`
    return { raw, file: frame.file, line: authored.line, column: authored.column }
  })
}

/**
 * Resolve any thrown value into a `Diagnostic`: parse the (already source-mapped) stack, locate the top
 * user frame, attach a codeframe, and classify the failure for a cause/fix. The caller is responsible
 * for running Vite's `ssrFixStacktrace` first so the frames point at real source.
 */
export function buildDiagnostic(err: unknown, options: BuildDiagnosticOptions = {}): Diagnostic {
  const error = err instanceof Error ? err : new Error(String(err))
  const root = options.root ?? safeCwd()
  const { message, stack } = messageAndStack(error)
  const frames = remapFrames(parseFrames(error.stack ?? ""), options.remap)
  const top = topUserFrame(frames, root)
  // The gate sees the path that will be read: a frame's text can come from a browser.
  const source =
    top?.file === undefined
      ? undefined
      : options.read === undefined
        ? canonicalPath(top.file)
        : top.file
  const codeframe =
    source !== undefined && top?.line !== undefined && (options.showSource?.(source) ?? true)
      ? buildCodeframe(source, top.line, top.column, options.read)
      : undefined
  // A framed stack's first line is "Name: message"; the catalog's anchored patterns match the bare
  // message. A stackless error (a console report) keeps its message as written, `Warning: ` included.
  const heading = `${error.name}: `
  const { code, cause, fix, docsAnchor, fixOptions, severity } = classify(
    error.name || "Error",
    stack !== "" && message.startsWith(heading) ? message.slice(heading.length) : message,
    thrownByNifra(frames),
  )
  return {
    code,
    name: error.name || "Error",
    message,
    request: options.request,
    frames,
    codeframe,
    cause,
    fix,
    docsAnchor,
    fixOptions,
    severity,
  }
}

function safeCwd(): string | undefined {
  try {
    return process.cwd()
  } catch {
    return undefined
  }
}
