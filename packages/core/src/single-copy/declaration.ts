import { readFileSync, realpathSync } from "node:fs"
import { dirname, join, resolve, sep } from "node:path"
import { isRecord } from "../internal/record.ts"

/** Packages whose duplication is a defect rather than a waste. */
export const IDENTITY_SENSITIVE_PACKAGES: readonly string[] = [
  "@nifrajs/*",
  "react",
  "react-dom",
  "preact",
  "solid-js",
  "svelte",
  "vue",
]

/** Files a redirect may rewrite. Everything else in a package (json, css, wasm) loads unchanged. */
export const REDIRECTABLE = /\.(?:m|c)?[jt]sx?$/

/** Appended to a linked file the load hook hands back to Bun untouched; see the hook. */
export const OWN_FILE_QUERY = "?nifra-single-copy"

/** Runaway guards. A real `node_modules` top level is hundreds of entries, a repo walk is a few. */
export const MAX_SCANNED_ENTRIES = 4_096

/** Bound the search for a declaring workspace above the caller. */
export const MAX_ANCESTOR_DIRS = 16

/** Limit traversal of linked repositories. */
export const MAX_REPO_DEPTH = 8

/** Explain why an installed package cannot be redirected. */
export type SingleCopySkipReason = "version-skew" | "no-counterpart"

/** One foreign copy that will be redirected into the app's copy. */
export interface SingleCopyRedirect {
  readonly package: string
  /** Absolute realpath of the copy that loses - the one a linked package would otherwise load. */
  readonly from: string
  /** Absolute realpath of the copy that wins - the one resolvable from the app root. */
  readonly to: string
  readonly version: string
}

/** A foreign copy left alone, and why - never silently dropped. */
export interface SingleCopySkip {
  readonly package: string
  /** Absolute realpath of the foreign copy (or, for `no-counterpart`, the foreign file). */
  readonly from: string
  /** Absolute realpath of the app's copy, when one is installed. */
  readonly to?: string
  /** Version the foreign copy advertises. */
  readonly fromVersion?: string
  /** Version the app's copy advertises. */
  readonly toVersion?: string
  readonly reason: SingleCopySkipReason
  readonly detail: string
}

/** Redirections and unresolved copies for one application. */
export interface SingleCopyPlan {
  /** The app root whose installed copy wins. */
  readonly root: string
  /** Declared package names and patterns, as written. */
  readonly declared: readonly string[]
  readonly redirects: readonly SingleCopyRedirect[]
  readonly skipped: readonly SingleCopySkip[]
}

/** Configure the application root and package selection. */
export interface SingleCopyOptions {
  /** The app root whose copy wins. Defaults to its nearest declaration, or `process.cwd()` if none. */
  readonly cwd?: string
  /** Package names or `@scope/*` patterns. Defaults to the `nifra.singleCopy` declaration. */
  readonly packages?: readonly string[]
  /**
   * Throw instead of warning when a declared package keeps a second copy (a version skew, or a file
   * with no counterpart in the app's copy). Read by {@link registerSingleCopy}; defaults to the
   * declaration's `strict` flag, or {@link SINGLE_COPY_STRICT_ENV} set to `1`/`true`.
   */
  readonly strict?: boolean
  /**
   * Called for every skip: by {@link registerSingleCopy} for each planned `version-skew`, and by the
   * plugin for each `no-counterpart` file it lets through at load time. Unset, the plugin stays silent
   * (a bundle's duplicates are the identity preflight's to report); the registrar always warns, or
   * throws in strict mode, and calls this as well.
   */
  readonly onSkip?: (skip: SingleCopySkip) => void
}

/** Environment switch for strict mode when the declaration does not set it: `1` or `true`. */
export const SINGLE_COPY_STRICT_ENV = "NIFRA_SINGLE_COPY_STRICT"

/** Read a manifest as an object when available. */
export const readJsonSync = (path: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Resolve symlinks while retaining paths that cannot be resolved. */
export const realpathOrSelf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** Check whether a path belongs to the given directory tree. */
export const inside = (root: string, path: string): boolean =>
  path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)

/** The raw `nifra.singleCopy` value from `package.json`, if any. */
const singleCopyField = (cwd: string): unknown => {
  const pkg = readJsonSync(join(resolve(cwd), "package.json"))
  const nifra = pkg?.nifra
  return isRecord(nifra) ? nifra.singleCopy : undefined
}

/** Find the declaring app when a Bun workspace script runs from a package directory. */
export const singleCopyProjectRoot = (cwd: string): string => {
  const start = resolve(cwd)
  let current = start
  for (let depth = 0; depth < MAX_ANCESTOR_DIRS; depth++) {
    const pkg = readJsonSync(join(current, "package.json"))
    const nifra = pkg?.nifra
    if (isRecord(nifra) && Object.hasOwn(nifra, "singleCopy")) return realpathOrSelf(current)
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return realpathOrSelf(start)
}

/** The declaration, read from `package.json` - deliberately NOT from `nifra.config.ts`. */
export function readSingleCopyDeclaration(cwd: string): readonly string[] | undefined {
  const field = singleCopyField(cwd)
  const declared = isRecord(field) ? field.packages : field
  if (declared === true) return IDENTITY_SENSITIVE_PACKAGES
  if (declared === false || declared === undefined) return undefined
  if (!Array.isArray(declared)) return undefined
  const names = declared.filter(
    (name): name is string => typeof name === "string" && name.length > 0,
  )
  return names.length > 0 ? names : undefined
}

/** Whether the declaration's object form asks for strict mode (`"strict": true`). */
export function readSingleCopyStrict(cwd: string): boolean {
  const field = singleCopyField(cwd)
  return isRecord(field) && field.strict === true
}

/** Match a package name against a declaration entry: an exact name, or a `@scope/*` prefix. */
export const matchesSingleCopyDeclaration = (declared: readonly string[], name: string): boolean =>
  declared.some((entry) =>
    entry.endsWith("/*") ? name.startsWith(entry.slice(0, -1)) : entry === name,
  )
