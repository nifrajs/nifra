import { existsSync, lstatSync, readdirSync } from "node:fs"
import { dirname, isAbsolute, join, parse, resolve, sep } from "node:path"
import { codeUnitOrder } from "../internal/code-unit-order.ts"
import { isRecord } from "../internal/record.ts"
import {
  inside,
  MAX_ANCESTOR_DIRS,
  MAX_REPO_DEPTH,
  MAX_SCANNED_ENTRIES,
  matchesSingleCopyDeclaration,
  readJsonSync,
  readSingleCopyDeclaration,
  realpathOrSelf,
  type SingleCopyOptions,
  type SingleCopyPlan,
  type SingleCopyRedirect,
  type SingleCopySkip,
} from "./declaration.ts"

/** Whether the manifest in `dir` declares workspaces, as a list or as `{ packages }`. */
const declaresWorkspaces = (dir: string): boolean => {
  const workspaces = readJsonSync(join(dir, "package.json"))?.workspaces
  return Array.isArray(isRecord(workspaces) ? workspaces.packages : workspaces)
}

/** The repository a linked checkout resolves its own dependencies from: its nearest `.git` ancestor,
 * else its nearest ancestor declaring workspaces (runtime images ship without Git metadata).
 * A path that lands inside a `node_modules` is a package-manager store copy rather than a checkout,
 * and everything above it belongs to whoever owns that store - clamp to the copy itself. */
const repoBoundary = (packageRoot: string): string => {
  if (packageRoot.split(sep).includes("node_modules")) return packageRoot
  let dir = packageRoot
  let workspaceRoot: string | undefined
  for (let depth = 0; depth < MAX_REPO_DEPTH; depth++) {
    if (existsSync(join(dir, ".git"))) return dir
    if (workspaceRoot === undefined && declaresWorkspaces(dir)) workspaceRoot = dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return workspaceRoot ?? packageRoot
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

/** Whether Bun's own node_modules walk from `importer` already reaches the app's copy. */
export const reachesAppCopy = (specifier: string, importer: string, root: string): boolean => {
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

/** Package directories that are symlinked OUT of this repository - the `link:` / `file:` / `npm link` consumers whose own imports resolve somewhere this install does not own. */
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

/** The installed package names the app's declaration covers: each exact name, and each package installed under a declared `@scope/*`. */
export function singleCopyPackageNames(cwd: string): readonly string[] {
  const root = realpathOrSelf(resolve(cwd))
  const declared = readSingleCopyDeclaration(root)
  return declared === undefined ? [] : declaredNames(root, declared)
}

/** Work out which foreign copies exist and which of them may be redirected. */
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
