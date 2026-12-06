/**
 * One physical copy of an identity-sensitive package, enforced at LOAD time.
 *
 * ## The gap this closes
 *
 * `@nifrajs/web`'s build already pins react/preact/svelte to the app's copy through `onResolve`
 * (`reactDedupePlugin` and friends), and that covers every bundled phase. It cannot cover an
 * UNBUNDLED one: Bun's runtime plugin API delivers only the entry point and RELATIVE specifiers to
 * `onResolve`, so a bare `import "react"` inside a linked package never reaches a resolver hook. The
 * surfaces that run app sources unbundled - `bun test`, a preloaded script, a route imported natively
 * - therefore keep loading a second copy no matter what the build does. `onLoad` DOES fire on the
 * resolved file, which is the one hook that can still intervene, and it is what this module uses.
 *
 * It also covers a package class the build plugins never did: `@nifrajs/*` itself. Two copies of
 * `@nifrajs/core` are two `Server` classes, and `Server` carries private members, so `.merge()` stops
 * accepting the other's app with a type error that names neither copy.
 *
 * ## Why a topology needs it at all
 *
 * A package consumed with `link:` (or `file:`, or an `npm link`) resolves ITS OWN imports from where
 * it physically lives. A shared component library in a sibling repository therefore loads that
 * repository's react, while the app loads its own - same version, two paths, two module registries.
 * React reads hooks off a dispatcher the other copy never set, and SSR dies with `Invalid hook call
 * … resolveDispatcher() is null`, naming neither react nor the package that shadowed it.
 *
 * The conventional fixes both cost something real: a cross-repo `workspaces` entry makes the
 * consumer's install the owner of the other repository's tree and writes into it, and vendoring or
 * packing copies files that exist precisely so they are not copied. This module is the third option -
 * leave the topology alone and make the resolution answer correctly - and it is not a workaround:
 * these packages declare react as a `peerDependency`, which means "the consumer supplies the copy".
 * That sentence has simply never been enforceable at runtime. Now it is.
 *
 * ## What it will not do
 *
 * Redirect across a VERSION difference. Two versions is a different defect (someone's range is wrong)
 * and silently serving 19.2.8 to a package that asked for 19.2.7 turns a loud install problem into a
 * quiet behavioural one. A version skew is left untouched, so `nifra check` still fails it, and the
 * preloaded registrar prints one warning per package naming both copies - or, in strict mode, refuses
 * to start.
 *
 * @example Declare it in package.json, then preload the registrar in bunfig.toml.
 * ```json
 * { "nifra": { "singleCopy": ["react", "react-dom", "@nifrajs/*"] } }
 * ```
 * The object form adds strict mode: a copy that cannot be collapsed fails the preload instead of
 * warning.
 * ```json
 * { "nifra": { "singleCopy": { "packages": ["react", "@nifrajs/*"], "strict": true } } }
 * ```
 * ```toml
 * preload = ["@nifrajs/core/single-copy/register"]
 * [test]
 * preload = ["@nifrajs/core/single-copy/register"]
 * ```
 */

import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from "node:path"
import type { BunPlugin } from "bun"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { isRecord } from "./internal/record.ts"

/**
 * Packages whose duplication is a defect rather than a waste. Each keeps module-scoped state that
 * every importer must share - a hook dispatcher, a renderer's options global, a class identity - so a
 * second physical copy breaks behaviour instead of merely costing bytes. Anything scoped `@nifrajs/`
 * qualifies for the same reason and is matched by pattern.
 */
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
const REDIRECTABLE = /\.(?:m|c)?[jt]sx?$/

/** Appended to a linked file the load hook hands back to Bun untouched; see the hook. */
const OWN_FILE_QUERY = "?nifra-single-copy"

/** Runaway guards. A real `node_modules` top level is hundreds of entries, a repo walk is a few. */
const MAX_SCANNED_ENTRIES = 4_096
const MAX_ANCESTOR_DIRS = 16
const MAX_REPO_DEPTH = 8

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

/**
 * A foreign copy left alone, and why - never silently dropped.
 *
 * `version-skew`: the two copies advertise different versions, so no redirect is planned.
 * `no-counterpart`: a redirect was planned, but a file the foreign copy loads has no file at the same
 * relative path in the app's copy (the layouts differ), so that file loads from the foreign copy.
 */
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

export interface SingleCopyPlan {
  /** The app root whose installed copy wins. */
  readonly root: string
  /** Declared package names and patterns, as written. */
  readonly declared: readonly string[]
  readonly redirects: readonly SingleCopyRedirect[]
  readonly skipped: readonly SingleCopySkip[]
}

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

const readJsonSync = (path: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(readFileSync(path, "utf8"))
    return isRecord(value) ? value : undefined
  } catch {
    return undefined
  }
}

const realpathOrSelf = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

const inside = (root: string, path: string): boolean =>
  path === root || path.startsWith(root.endsWith(sep) ? root : `${root}${sep}`)

/** The raw `nifra.singleCopy` value from `package.json`, if any. */
const singleCopyField = (cwd: string): unknown => {
  const pkg = readJsonSync(join(resolve(cwd), "package.json"))
  const nifra = pkg?.nifra
  return isRecord(nifra) ? nifra.singleCopy : undefined
}

/** Find the declaring app when a Bun workspace script runs from a package directory. */
const singleCopyProjectRoot = (cwd: string): string => {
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

/**
 * The declaration, read from `package.json` - deliberately NOT from `nifra.config.ts`.
 *
 * `nifra check` holds a pre-load invariant: it never imports the app's config, because importing is
 * executing. A dedupe claim has to be verifiable by a checker that refuses to run the app, so it lives
 * in the one file every tool already parses. `true` means the built-in identity-sensitive set. The
 * object form `{ "packages": [...] | true, "strict": true }` declares the same list plus strict mode.
 */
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

/**
 * Match a package name against a declaration entry: an exact name, or a `@scope/*` prefix.
 *
 * Exported because the enforcement and the CHECK must agree on it exactly. If `nifra check` decided
 * coverage by its own rule, a package could be reported as deduplicated while the plugin walked past
 * it - which is worse than no check at all, because it is a green light for a broken graph.
 */
export const matchesSingleCopyDeclaration = (declared: readonly string[], name: string): boolean =>
  declared.some((entry) =>
    entry.endsWith("/*") ? name.startsWith(entry.slice(0, -1)) : entry === name,
  )

/** The public specifier a `bunfig.toml` preload must name to arm the runtime. */
export const SINGLE_COPY_REGISTER_SPECIFIER = "@nifrajs/core/single-copy/register"

/** Which unbundled phases have the resolver preloaded. Bundled phases never need it - nifra's build
 * injects the plugin itself. */
export interface SingleCopyRegistration {
  /** `preload` at the top level: covers `bun run` and anything that loads app sources directly. */
  readonly run: boolean
  /** `[test] preload`: covers `bun test`, the surface that runs app sources unbundled. */
  readonly test: boolean
  /**
   * Tables whose `preload` names the registrar although Bun reads it from neither place: below
   * `[install]` the line is `install.preload`, so `bun run` loads every copy while the file looks armed.
   */
  readonly ignored?: readonly string[]
  /** The `bunfig.toml` that was read, if one exists. */
  readonly config?: string
}

/** Every `preload = [...]` assignment, tagged with the section it appears under. */
const PRELOAD_ASSIGNMENT =
  /^\s*(?:\[(?<section>[^\]]+)\]|preload\s*=\s*(?<value>\[[^\]]*\]|.+))\s*$/

/**
 * The exact entries of a `preload` assignment: a single-line array, or one quoted string.
 *
 * A substring test on the raw assignment is not proof. `preload =
 * ["@nifrajs/core/single-copy/register-extra"]` contains the specifier and satisfies an
 * `includes()`, while Bun loads that other module and the registrar never runs - the check then
 * reports single-copy enforcement as armed on a process that still loads both copies. An entry only
 * counts when it IS the specifier. Anything this cannot read as a quoted entry (a multi-line array,
 * an interpolated value) yields nothing, so the caller reports "not registered" rather than proof.
 */
function preloadEntries(value: string): readonly string[] {
  const closing = value.lastIndexOf("]")
  const inner = value.startsWith("[") && closing !== -1 ? value.slice(1, closing) : value
  const entries: string[] = []
  for (const raw of inner.split(",")) {
    const entry = raw.trim()
    // A TOML string is quoted at both ends with the same quote; two characters is the shortest one.
    if (entry.length < 2) continue
    const quote = entry.charCodeAt(0)
    if (quote !== 34 && quote !== 39) continue
    if (entry.charCodeAt(entry.length - 1) !== quote) continue
    entries.push(entry.slice(1, -1))
  }
  return entries
}

/** Accept the public entry, or a relative source preload that is itself the registrar. */
function isSingleCopyRegistrar(entry: string, cwd: string): boolean {
  if (entry === SINGLE_COPY_REGISTER_SPECIFIER) return true
  if (!entry.startsWith(".")) return false
  let source: string
  try {
    source = readFileSync(resolve(cwd, entry), "utf8")
  } catch {
    return false
  }
  const lines = source
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
  const importsRegistrar = lines.some((line) => {
    const statement = line.endsWith(";") ? line.slice(0, -1) : line
    return (
      statement === 'import { registerSingleCopy } from "./single-copy"' ||
      statement === "import { registerSingleCopy } from './single-copy'"
    )
  })
  const callsRegistrar = lines.some((line) => {
    const statement = line.endsWith(";") ? line.slice(0, -1) : line
    return statement === "registerSingleCopy()"
  })
  return importsRegistrar && callsRegistrar
}

/**
 * Read the runtime proof out of `bunfig.toml`.
 *
 * Line-oriented on purpose: this runs inside `nifra check`, which must not execute or import anything
 * from the project, and the shape being read is a literal array of strings under a known key. A full
 * TOML parse would buy nothing here and would turn an unrelated syntax error elsewhere in the file
 * into a failure to answer this question.
 */
export function readSingleCopyRegistration(cwd: string): SingleCopyRegistration {
  const config = join(resolve(cwd), "bunfig.toml")
  let text: string
  try {
    text = readFileSync(config, "utf8")
  } catch {
    return { run: false, test: false }
  }
  let section = ""
  let run = false
  let test = false
  const ignored: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = PRELOAD_ASSIGNMENT.exec(line)
    if (match?.groups === undefined) continue
    const { section: heading, value } = match.groups
    if (heading !== undefined) {
      section = heading.trim()
      continue
    }
    if (
      value === undefined ||
      !preloadEntries(value).some((entry) => isSingleCopyRegistrar(entry, cwd))
    )
      continue
    if (section === "test") test = true
    else if (section === "") run = true
    else if (!ignored.includes(section)) ignored.push(section)
  }
  return ignored.length === 0 ? { run, test, config } : { run, test, ignored, config }
}

/** The repository a linked checkout resolves its own dependencies from: its nearest `.git` ancestor.
 * A path that lands inside a `node_modules` is a package-manager store copy rather than a checkout,
 * and everything above it belongs to whoever owns that store - clamp to the copy itself. */
const repoBoundary = (packageRoot: string): string => {
  if (packageRoot.split(sep).includes("node_modules")) return packageRoot
  let dir = packageRoot
  for (let depth = 0; depth < MAX_REPO_DEPTH; depth++) {
    if (existsSync(join(dir, ".git"))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return packageRoot
}

/** Walk up from `start` for `node_modules/<name>/package.json`, stopping after `boundary`. */
const installedCopy = (
  start: string,
  name: string,
  boundary: string,
): { readonly root: string; readonly version: string } | undefined => {
  const parts = name.split("/")
  for (let dir = start; ; dir = dirname(dir)) {
    const packageRoot = join(dir, "node_modules", ...parts)
    const meta = readJsonSync(join(packageRoot, "package.json"))
    if (meta !== undefined) {
      return {
        root: realpathOrSelf(packageRoot),
        version: typeof meta.version === "string" ? meta.version : "unknown",
      }
    }
    if (dir === boundary) return undefined
    const parent = dirname(dir)
    if (parent === dir) return undefined
  }
}

/** The package a bare specifier names, without its subpath: `@scope/name` or `name`. */
const packageNameOf = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/")

/**
 * Whether Bun's own node_modules walk from `importer` already reaches the app's copy. Bun then keeps
 * the package's `sideEffects: false` pruning; a path handed back from `onResolve` loses it, so the
 * bundle reads every module the entry re-exports, `node:` imports included.
 */
const reachesAppCopy = (specifier: string, importer: string, root: string): boolean => {
  if (!isAbsolute(importer)) return false
  const name = packageNameOf(specifier)
  const ours = installedCopy(root, name, parse(root).root)
  if (ours === undefined) return false
  return installedCopy(dirname(importer), name, parse(importer).root)?.root === ours.root
}

/** Every `node_modules` from the app root up to (and including) its repository root. */
const nodeModulesDirs = (root: string): readonly string[] => {
  const boundary = repoBoundary(root)
  const dirs: string[] = []
  let dir = root
  for (let depth = 0; depth < MAX_ANCESTOR_DIRS; depth++) {
    const candidate = join(dir, "node_modules")
    if (existsSync(candidate)) dirs.push(candidate)
    if (dir === boundary) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return dirs
}

/** Where a real package folder lives when only its files are links: Bun installs a `file:` folder
 * dependency as a directory of per-file symlinks, so its imports resolve beside the linked files. */
const fileLinkedDir = (dir: string): string | undefined => {
  const manifest = join(dir, "package.json")
  try {
    return lstatSync(manifest).isSymbolicLink() ? dirname(realpathOrSelf(manifest)) : undefined
  } catch {
    return undefined
  }
}

/**
 * Package directories that are symlinked OUT of this repository - the `link:` / `file:` / `npm link`
 * consumers whose own imports resolve somewhere this install does not own. Those are the only
 * importers that can introduce a second copy; a normally-installed dependency resolves inside the
 * tree that just installed it.
 */
const linkedPackageDirs = (root: string): readonly string[] => {
  const repo = realpathOrSelf(repoBoundary(root))
  const found = new Set<string>()
  let scanned = 0
  for (const nodeModules of nodeModulesDirs(root)) {
    let entries: readonly string[]
    try {
      entries = readdirSync(nodeModules)
    } catch {
      continue
    }
    for (const entry of entries) {
      if (scanned++ >= MAX_SCANNED_ENTRIES) return [...found]
      if (entry === ".bin" || entry === ".cache") continue
      const path = join(nodeModules, entry)
      // A scope directory is not a package; its children are.
      const children = entry.startsWith("@")
        ? readdirSync(path, { withFileTypes: true }).map((child) => join(path, child.name))
        : [path]
      for (const candidate of children) {
        if (scanned++ >= MAX_SCANNED_ENTRIES) return [...found]
        let link: ReturnType<typeof lstatSync>
        try {
          link = lstatSync(candidate)
        } catch {
          continue
        }
        const target = link.isSymbolicLink() ? realpathOrSelf(candidate) : fileLinkedDir(candidate)
        if (target === undefined || inside(repo, target)) continue
        found.add(target)
      }
    }
  }
  return [...found]
}

/** Concrete package names a declaration covers, taken from what is actually installed for the app. */
const declaredNames = (root: string, declared: readonly string[]): readonly string[] => {
  const names = new Set<string>()
  for (const entry of declared) {
    if (!entry.endsWith("/*")) {
      names.add(entry)
      continue
    }
    const scope = entry.slice(0, -2)
    for (const nodeModules of nodeModulesDirs(root)) {
      const scopeDir = join(nodeModules, ...scope.split("/"))
      try {
        for (const child of readdirSync(scopeDir)) names.add(`${scope}/${child}`)
      } catch {
        // No such scope installed here - the pattern simply matches nothing in this tree.
      }
    }
  }
  return [...names].sort()
}

/**
 * The installed package names the app's declaration covers: each exact name, and each package
 * installed under a declared `@scope/*`. Empty without a declaration. A bundler that pins packages by
 * name, such as Vite's `resolve.dedupe`, takes this list.
 */
export function singleCopyPackageNames(cwd: string): readonly string[] {
  const root = realpathOrSelf(resolve(cwd))
  const declared = readSingleCopyDeclaration(root)
  return declared === undefined ? [] : declaredNames(root, declared)
}

/**
 * Work out which foreign copies exist and which of them may be redirected.
 *
 * Pure discovery: it reads `package.json` files and symlink targets, never application source, and
 * never mutates anything. Both the plugin and `nifra check`'s verification are built on it, so the
 * enforcement and the report cannot drift apart.
 */
export function planSingleCopy(options: SingleCopyOptions = {}): SingleCopyPlan {
  const root = realpathOrSelf(resolve(options.cwd ?? process.cwd()))
  const declared = options.packages ?? readSingleCopyDeclaration(root) ?? []
  if (declared.length === 0) return { root, declared, redirects: [], skipped: [] }

  const names = declaredNames(root, declared)
  const redirects: SingleCopyRedirect[] = []
  const skipped: SingleCopySkip[] = []
  const rootBoundary = repoBoundary(root)

  for (const linked of linkedPackageDirs(root)) {
    const boundary = repoBoundary(linked)
    for (const name of names) {
      if (!matchesSingleCopyDeclaration(declared, name)) continue
      const theirs = installedCopy(linked, name, boundary)
      if (theirs === undefined) continue
      const ours = installedCopy(root, name, rootBoundary)
      if (ours === undefined || ours.root === theirs.root) continue
      if (ours.version !== theirs.version) {
        if (skipped.some((skip) => skip.from === theirs.root)) continue
        skipped.push({
          package: name,
          from: theirs.root,
          to: ours.root,
          fromVersion: theirs.version,
          toVersion: ours.version,
          reason: "version-skew",
          detail: `${theirs.version} there, ${ours.version} here - redirecting would serve a version that copy did not ask for`,
        })
        continue
      }
      if (redirects.some((redirect) => redirect.from === theirs.root)) continue
      redirects.push({ package: name, from: theirs.root, to: ours.root, version: ours.version })
    }
  }
  redirects.sort((a, b) => codeUnitOrder(a.from, b.from))
  skipped.sort((a, b) => codeUnitOrder(a.from, b.from))
  return { root, declared, redirects, skipped }
}

const escapeRegexLiteral = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * The module a foreign file should become: the same relative file inside the winning copy.
 *
 * Mapping FILE to FILE rather than file to export subpath is what makes this safe on a package with a
 * rich exports map. Guessing that `dist/server.js` is the `./server` subpath is guesswork that fails
 * on the first package whose map is not one-to-one; the counterpart path is a fact, and the two trees
 * hold the same version, so the layout matches by construction. When it does not, the file loads
 * untouched and is reported as a `no-counterpart` skip.
 */
const counterpart = (redirect: SingleCopyRedirect, path: string): string | undefined => {
  const rel = relative(redirect.from, path)
  if (rel === "" || rel.startsWith(`..${sep}`)) return undefined
  const target = join(redirect.to, rel)
  try {
    return statSync(target).isFile() ? target : undefined
  } catch {
    return undefined
  }
}

/**
 * A re-export of the winning file, written so both module systems keep working.
 *
 * `export *` forwards the named bindings, including the ones Bun synthesizes for a CommonJS target,
 * and the explicit default covers `module.exports` (react is CommonJS, and its consumers `require` it
 * as often as they import it). Static imports keep the module SYNCHRONOUS, which matters more than it
 * looks: an `await import()` here would make the module async, and a CommonJS `require` of an async
 * module fails outright with `require() async module … is unsupported`.
 */
const reexport = (target: string): string => {
  const from = JSON.stringify(target)
  return (
    `export * from ${from};\n` +
    `import * as __singleCopy from ${from};\n` +
    `export default __singleCopy.default ?? __singleCopy;\n`
  )
}

/** A Bun plugin - `Bun.plugin(...)` for the runtime, or a `plugins:` entry for `Bun.build`. */
export interface SingleCopyPlugin extends BunPlugin {
  /** What it will do, computed once at construction. Exposed so a caller can report it. */
  readonly plan: SingleCopyPlan
}

/**
 * Pin every declared package to the app's copy.
 *
 * Two hooks, because the two phases resolve differently. `onResolve` is the direct statement of the
 * rule and it is what a BUNDLER honours - it sees every bare specifier. The runtime does not deliver
 * bare specifiers to it at all, so the `onLoad` arm intercepts the foreign file itself and hands back
 * a re-export of the counterpart in the winning copy. The importer gets the same function objects and
 * therefore the same module state, which is the entire requirement.
 */
export function singleCopyPlugin(options: SingleCopyOptions = {}): SingleCopyPlugin {
  const plan = planSingleCopy(options)
  const declared = plan.declared
  return {
    name: "nifra-single-copy",
    plan,
    setup(build) {
      if (declared.length > 0) {
        const exact = declared.filter((entry) => !entry.endsWith("/*")).map(escapeRegexLiteral)
        const scopes = declared
          .filter((entry) => entry.endsWith("/*"))
          .map((entry) => `${escapeRegexLiteral(entry.slice(0, -1))}[^/]+`)
        // Subpaths pin too, for exact names and scope patterns alike: `@nifrajs/core/server` must
        // resolve to the same copy as `@nifrajs/core`, or a deep import quietly splits the package.
        const alternatives = [...exact, ...scopes].map((name) => `${name}(?:/.*)?`)
        if (alternatives.length > 0) {
          const filter = new RegExp(`^(?:${alternatives.join("|")})$`)
          build.onResolve({ filter }, (args) => {
            if (reachesAppCopy(args.path, args.importer, plan.root)) return undefined
            try {
              return { path: Bun.resolveSync(args.path, plan.root) }
            } catch {
              // Not installed for the app, so there is nothing to dedupe TO. Forcing a resolution here
              // would turn a working import into a build failure.
              return undefined
            }
          })
        }
      }
      if (plan.redirects.length === 0) return

      const roots = plan.redirects.map((redirect) => escapeRegexLiteral(redirect.from)).join("|")
      // Anchored at the foreign roots so the winning copy can never match itself. It must not: this
      // hook has to return contents for everything it matches, and re-emitting a CommonJS entry as an
      // ES module is how `Export named 'useEffect' not found` happens.
      const filter = new RegExp(`^(?:${roots})[/\\\\].*${REDIRECTABLE.source}`)
      // `Bun.plugin` leaves `config` unset although the type says otherwise; only `Bun.build` sets it.
      const bundling = build.config !== undefined
      build.onLoad({ filter }, (args) => {
        for (const redirect of plan.redirects) {
          const target = counterpart(redirect, args.path)
          if (target === undefined) continue
          return { contents: reexport(target), loader: "js" }
        }
        const owner = plan.redirects.find((redirect) => inside(redirect.from, args.path))
        if (owner !== undefined && options.onSkip !== undefined) {
          options.onSkip({
            package: owner.package,
            from: args.path,
            to: owner.to,
            fromVersion: owner.version,
            toVersion: owner.version,
            reason: "no-counterpart",
            detail: `${relative(owner.from, args.path)} has no file at the same path in the app's copy, so it loads from the linked copy and its module state is not shared`,
          })
        }
        // The file loads as it is, in its own module format. A bundler takes `undefined` for that. A
        // runtime `onLoad` must return an object, and source returned from here loads as an ES module,
        // which empties a CommonJS file's exports - so the runtime gets a re-export of the file under a
        // query the filter's `$` cannot match, which Bun then loads natively from its own directory.
        // There its `__filename` and `import.meta.url` carry the query; the bundler cannot resolve it.
        if (bundling) return undefined
        return { contents: reexport(`${args.path}${OWN_FILE_QUERY}`), loader: "js" }
      })
    },
  }
}

/** Set once the runtime plugin is installed, so a checker can tell "one copy" from "deduplicated". */
export const SINGLE_COPY_ACTIVE = Symbol.for("nifra.single-copy.active")

/** Packages already warned about in this process, so a second registrar (or file) stays quiet. */
const WARNED = Symbol.for("nifra.single-copy.warned")
/** Plans already installed in this process. A second identical plugin only adds a competing hook. */
const INSTALLED = Symbol.for("nifra.single-copy.installed")

const processSet = (key: symbol): Set<string> => {
  const holder = globalThis as Record<symbol, Set<string> | undefined>
  let set = holder[key]
  if (set === undefined) {
    set = new Set()
    holder[key] = set
  }
  return set
}

const copyLine = (label: string, path: string | undefined, version: string | undefined): string =>
  `  ${label}: ${path ?? "(not installed for the app)"}${version === undefined ? "" : ` (${version})`}`

/**
 * One report per package: both copies, both versions, the reason, and the fix. A version skew comes
 * from the plan, which reads installs, so it says installed: nothing may ever load that copy, and a
 * runtime `onLoad` cannot watch for it without re-emitting CommonJS files as ES modules.
 */
const describeSkips = (name: string, skips: readonly SingleCopySkip[]): string => {
  const first = skips[0]
  const reason = first?.reason ?? "version-skew"
  const effect =
    reason === "version-skew"
      ? "a second copy is installed at another version, and whatever loads it does not share this copy's module state."
      : "a second copy loads, so its module state is not shared."
  const lines = [
    `[nifra] single-copy: ${name} is NOT deduplicated (${reason}) - ${effect}`,
    copyLine("app copy", first?.to, first?.toVersion),
  ]
  for (const skip of skips) {
    lines.push(copyLine("linked copy", skip.from, skip.fromVersion))
    lines.push(`  ${skip.detail}`)
  }
  lines.push(
    reason === "version-skew"
      ? "  Fix: align the dependency ranges so both trees install one version, then reinstall. nifra never redirects across versions."
      : "  Fix: install the same build of the package in both trees (the file layouts differ), then reinstall.",
  )
  return lines.join("\n")
}

/** The `node_modules` folder a copy was installed into: `/kit/node_modules/@scope/pkg` -> `/kit/node_modules`. */
const modulesDirOf = (copy: string): string => {
  const marker = `${sep}node_modules${sep}`
  const at = copy.lastIndexOf(marker)
  return at === -1 ? dirname(copy) : copy.slice(0, at + marker.length - 1)
}

/**
 * Version skews that share both trees and both versions, as one report: a linked repository on
 * another release skews every declared package at once, and a block per package said the same thing
 * eighteen times. One package keeps the per-package report.
 */
const describeSkewGroup = (skips: readonly SingleCopySkip[]): string => {
  const [first] = skips
  if (first === undefined || skips.length === 1) return describeSkips(first?.package ?? "", skips)
  const names = skips.map((skip) => skip.package).sort(codeUnitOrder)
  return [
    `[nifra] single-copy: ${names.length} packages are NOT deduplicated (version-skew) - a second copy of each is installed at another version, and whatever loads one does not share the app copy's module state.`,
    copyLine(
      "app copies",
      first.to === undefined ? undefined : modulesDirOf(first.to),
      first.toVersion,
    ),
    copyLine("linked copies", modulesDirOf(first.from), first.fromVersion),
    `  packages: ${names.join(", ")}`,
    `  ${first.fromVersion ?? "another version"} there, ${first.toVersion ?? "another version"} here - redirecting would serve a version those copies did not ask for`,
    "  Fix: align the dependency ranges so both trees install one version, then reinstall. nifra never redirects across versions.",
  ].join("\n")
}

const strictFromEnv = (): boolean => {
  const value = typeof process === "undefined" ? undefined : process.env[SINGLE_COPY_STRICT_ENV]
  return value === "1" || value === "true"
}

/**
 * Install the plugin into the Bun RUNTIME. Import `@nifrajs/core/single-copy/register` from a
 * `bunfig.toml` preload rather than calling this from application code: a resolver installed from
 * inside a module cannot affect the imports that module already resolved.
 *
 * A declared package that keeps a second copy is never silent: each one gets a single warning per
 * process naming both copies, both versions and the reason. In strict mode (`"strict": true` in the
 * declaration, {@link SINGLE_COPY_STRICT_ENV}, or `options.strict`) a version skew throws here, before
 * anything loads, and a `no-counterpart` file fails its own import.
 */
export function registerSingleCopy(options: SingleCopyOptions = {}): SingleCopyPlan {
  // Bun runs `--filter` scripts from the workspace package directory. Resolve the declaration root
  // first so the preload still pins packages against the application tree that owns bunfig.toml.
  const root = realpathOrSelf(resolve(options.cwd ?? singleCopyProjectRoot(process.cwd())))
  const strict = options.strict ?? (readSingleCopyStrict(root) || strictFromEnv())
  const warned = processSet(WARNED)
  const emit = (key: string, message: string): void => {
    if (strict)
      throw new Error(`${message}\n  Strict mode is on, so this process refuses to start.`)
    if (warned.has(key)) return
    warned.add(key)
    console.warn(message)
  }
  const report = (name: string, skips: readonly SingleCopySkip[]): void =>
    emit(`${skips[0]?.reason ?? ""}\0${name}`, describeSkips(name, skips))
  const plugin = singleCopyPlugin({
    ...options,
    cwd: root,
    onSkip: (skip) => {
      options.onSkip?.(skip)
      report(skip.package, [skip])
    },
  })
  const byPackage = new Map<string, SingleCopySkip[]>()
  const bySkew = new Map<string, SingleCopySkip[]>()
  for (const skip of plugin.plan.skipped) {
    options.onSkip?.(skip)
    const skew =
      skip.reason === "version-skew"
        ? [
            modulesDirOf(skip.from),
            skip.to === undefined ? "" : modulesDirOf(skip.to),
            skip.fromVersion ?? "",
            skip.toVersion ?? "",
          ].join("\0")
        : undefined
    const groups = skew === undefined ? byPackage : bySkew
    const key = skew ?? skip.package
    const group = groups.get(key) ?? []
    group.push(skip)
    groups.set(key, group)
  }
  for (const [name, skips] of byPackage) report(name, skips)
  for (const skips of bySkew.values()) {
    if (skips.length === 1) report(skips[0]?.package ?? "", skips)
    else
      emit(
        `version-skew\0${skips.map((skip) => skip.package).join("\0")}`,
        describeSkewGroup(skips),
      )
  }
  // Installing twice (a preload listed twice, or an explicit call on top of the preload) would register
  // two `onLoad` hooks for the same foreign files, and two hooks both answering one file stall the
  // runtime loader. One install per root and declaration is the whole effect anyway.
  const installed = processSet(INSTALLED)
  const key = `${plugin.plan.root}\0${plugin.plan.declared.join("\0")}`
  if (plugin.plan.declared.length > 0 && !installed.has(key)) {
    installed.add(key)
    Bun.plugin(plugin)
  }
  ;(globalThis as Record<symbol, unknown>)[SINGLE_COPY_ACTIVE] = plugin.plan
  return plugin.plan
}
