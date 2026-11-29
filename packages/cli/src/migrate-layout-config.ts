/**
 * Tsconfig, package.json, zone declarations, and filesystem cleanup helpers for `nifra migrate layout`.
 */
import { existsSync, readdirSync, readFileSync, rmdirSync } from "node:fs"
import { dirname, join, posix, sep } from "node:path"
import { parseZoneConfig, type ZoneConfig } from "@nifrajs/web/zones"
import type * as TS from "typescript"
import { codeUnitOrder } from "./internal/code-unit-order.ts"
import { escapeRegExp } from "./internal/escape-regexp.ts"
import { isFile } from "./internal/project-specifiers.ts"
import { isTestFile, type LayoutMigrationIssue, SOURCE_FILE, ZONE_DIRS } from "./migrate-layout.ts"
import { applyEdits, type TextEdit } from "./migrate-layout-split.ts"

export type FolderSide = "frontend" | "backend" | "shared"
export const FOLDER_SIDES: readonly FolderSide[] = ["frontend", "backend", "shared"]

/** The app's `"nifra": { "zones": ... }`, so folders it already zones are left where they are. */
export function appZones(root: string): ZoneConfig {
  const manifest = join(root, "package.json")
  if (!existsSync(manifest)) return {}
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(manifest, "utf8"))
  } catch {
    return {}
  }
  const nifra =
    typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "nifra") : undefined
  const zones =
    typeof nifra === "object" && nifra !== null ? Reflect.get(nifra, "zones") : undefined
  return zones === undefined ? {} : parseZoneConfig(zones, manifest)
}

const matchers = new Map<string, (file: string) => boolean>()

/** Whether a tsconfig `include` or `exclude` entry takes in `file` (app-relative), the way tsc reads it. */
function matches(pattern: string, file: string): boolean {
  let match = matchers.get(pattern)
  if (match === undefined) {
    let spec = pattern
      .replaceAll("\\", "/")
      .replace(/^\.\//, "")
      .replace(/(?<!\/)\/+$/, "")
    if (spec === "" || spec === ".") match = () => true
    else if (!/[*?]/.test(spec)) {
      const folder = `${spec}/`
      match = (path) => path === spec || path.startsWith(folder)
    } else {
      if (spec.endsWith("**")) spec = `${spec}/*`
      else if (!/[*?.][^/]*$/.test(spec.slice(spec.lastIndexOf("/") + 1))) spec = `${spec}/**/*`
      const glob = new Bun.Glob(spec)
      match = (path) => glob.match(path)
    }
    matchers.set(pattern, match)
  }
  return match(file)
}

const TSCONFIG = /^tsconfig(?:\.[\w-]+)?\.json$/
const TS_FILE = /\.(?:[cm]?ts|tsx)$/

interface ProgramLists {
  readonly include: readonly string[]
  readonly exclude: readonly string[]
  readonly files: readonly string[]
}

const inProgram = (lists: ProgramLists, file: string): boolean =>
  lists.files.includes(file) ||
  (lists.include.some((pattern) => matches(pattern, file)) &&
    !lists.exclude.some((pattern) => matches(pattern, file)))

/** `pattern` under the zone folder `to` landed in, when that reaches `to`; else `to` itself. */
function twinEntry(pattern: string | undefined, to: string): string {
  const slash = to.indexOf("/")
  if (pattern === undefined || slash === -1) return to
  const bare = pattern.replace(/^\.\//, "")
  const twin = `${to.slice(0, slash)}/${bare}`
  if (!matches(twin, to)) return to
  return bare === pattern ? twin : `./${twin}`
}

/**
 * Keep every TypeScript file in, or out of, each app-root `tsconfig*.json` program as it was. An entry
 * naming a moved file follows it; a folder or glob that took a moved file in gains its twin under the
 * zone folder (`src` -> `frontend/src`), and one that kept a file out does the same in `exclude`. So a
 * test run under its own config's types, or a folder left out on purpose, stays out after the move,
 * and code the config checked stays checked. An `include` or `exclude` a config inherits is not edited.
 */
export function followTsconfigs(
  ts: typeof TS,
  root: string,
  moves: ReadonlyMap<string, string>,
  layout: ReadonlyArray<{ readonly from: string; readonly to: string }>,
): {
  readonly files: Map<string, { readonly text: string; readonly changes: readonly string[] }>
  readonly issues: LayoutMigrationIssue[]
} {
  const files = new Map<string, { readonly text: string; readonly changes: readonly string[] }>()
  const issues: LayoutMigrationIssue[] = []
  const typescript = layout.filter(({ to }) => TS_FILE.test(to))
  const names = readdirSync(root)
    .filter((name) => TSCONFIG.test(name) && isFile(join(root, name)))
    .sort(codeUnitOrder)
  // Each config's lists before and after the move, for the configs that extend it.
  const settled = new Map<string, { readonly before: ProgramLists; readonly after: ProgramLists }>()
  const pending = [...names]
  for (let progress = true; progress && pending.length > 0; ) {
    progress = false
    for (const name of [...pending]) {
      const text = readFileSync(join(root, name), "utf8")
      const source = ts.parseJsonText(name, text)
      const top = source.statements[0]?.expression
      if (top === undefined || !ts.isObjectLiteralExpression(top)) {
        pending.splice(pending.indexOf(name), 1)
        progress = true
        if (moves.size > 0)
          issues.push({
            file: name,
            reason: "is not a JSON object; keep the moved files in its include and exclude by hand",
          })
        continue
      }
      const base = jsonProperty(ts, top, "extends")?.initializer
      let parent: string | undefined
      if (base !== undefined && ts.isStringLiteral(base) && base.text.startsWith(".")) {
        const path = posix.normalize(base.text)
        const file = path.endsWith(".json") ? path : `${path}.json`
        if (names.includes(file) && file !== name) parent = file
      }
      if (parent !== undefined && pending.includes(parent)) continue
      pending.splice(pending.indexOf(name), 1)
      progress = true
      const inherited = parent === undefined ? undefined : settled.get(parent)
      const extendsOther = base !== undefined && inherited === undefined

      const edits: TextEdit[] = []
      const own = new Map<string, { before: string[]; after: string[] }>()
      let malformed: string | undefined
      for (const key of ["include", "exclude", "files"]) {
        const array = jsonProperty(ts, top, key)?.initializer
        if (array === undefined) continue
        if (!ts.isArrayLiteralExpression(array)) {
          malformed = key
          continue
        }
        const lists: { before: string[]; after: string[] } = { before: [], after: [] }
        for (const element of array.elements) {
          if (!ts.isStringLiteral(element)) continue
          const to = moves.get(posix.normalize(element.text))
          lists.before.push(element.text)
          if (to === undefined) {
            lists.after.push(element.text)
            continue
          }
          const spelled = element.text.startsWith("./") ? `./${to}` : to
          lists.after.push(spelled)
          edits.push({
            start: element.getStart(source) + 1,
            end: element.getEnd() - 1,
            text: spelled,
          })
        }
        own.set(key, lists)
      }
      let updated = applyEdits(text, edits)
      const changes: string[] = []
      if (edits.length > 0) changes.push(`${edits.length} file path(s) follow their moved files`)

      const list = (key: "include" | "exclude", when: "before" | "after"): string[] | undefined => {
        const mine = own.get(key)
        if (mine !== undefined) return mine[when]
        if (inherited !== undefined) return [...inherited[when][key]]
        if (extendsOther) return undefined
        // tsc's default: everything below the config, unless `files` lists the program.
        return key === "exclude" ? [] : own.has("files") ? [] : ["**/*"]
      }
      const filesOf = (when: "before" | "after"): string[] =>
        (own.get("files")?.[when] ?? []).map((entry) => posix.normalize(entry))
      const beforeInclude = list("include", "before")
      const beforeExclude = list("exclude", "before")
      const afterInclude = list("include", "after")
      const afterExclude = list("exclude", "after")
      if (
        malformed !== undefined ||
        beforeInclude === undefined ||
        beforeExclude === undefined ||
        afterInclude === undefined ||
        afterExclude === undefined
      ) {
        if (malformed !== undefined && moves.size > 0)
          issues.push({
            file: name,
            reason: `"${malformed}" is not an array; keep the moved files in its program by hand`,
          })
        if (edits.length > 0) files.set(name, { text: updated, changes })
        continue
      }
      const before: ProgramLists = {
        include: beforeInclude,
        exclude: beforeExclude,
        files: filesOf("before"),
      }
      const after = { include: afterInclude, exclude: afterExclude, files: filesOf("after") }
      const added: { include: string[]; exclude: string[] } = { include: [], exclude: [] }
      let stranded: { readonly from: string; readonly to: string; readonly key: string } | undefined
      let strandedCount = 0
      const quiet = new Map<string, boolean>()
      // The whole zone folder is the entry that keeps covering code added there later, but only when
      // it takes in no file the config left out.
      const takesInOnlyChecked = (folder: string): boolean => {
        let safe = quiet.get(folder)
        if (safe === undefined) {
          const wider = { ...after, include: [...after.include, folder] }
          safe = typescript.every(
            (file) =>
              !matches(folder, file.to) ||
              inProgram(before, file.from) ||
              !inProgram(wider, file.to),
          )
          quiet.set(folder, safe)
        }
        return safe
      }
      for (const { from, to } of typescript) {
        if (!inProgram(before, from) || inProgram(after, to)) continue
        if (after.include.some((pattern) => matches(pattern, to))) {
          // Its new place sits under an `exclude` that did not hold the old one.
          stranded ??= { from, to, key: "exclude" }
          strandedCount++
          continue
        }
        const zone = to.includes("/") ? to.slice(0, to.indexOf("/")) : undefined
        const entry =
          zone !== undefined && takesInOnlyChecked(zone)
            ? zone
            : twinEntry(
                before.include.find((pattern) => matches(pattern, from)),
                to,
              )
        added.include.push(entry)
        after.include.push(entry)
      }
      for (const { from, to } of typescript) {
        if (inProgram(before, from) || !inProgram(after, to)) continue
        let entry = twinEntry(
          before.exclude.find((pattern) => matches(pattern, from)),
          to,
        )
        // A twin that would also drop a file the config checked is too wide: name the file.
        if (
          entry !== to &&
          typescript.some((other) => matches(entry, other.to) && inProgram(before, other.from))
        )
          entry = to
        added.exclude.push(entry)
        after.exclude.push(entry)
      }
      for (const key of ["include", "exclude"] as const) {
        const entries = [...new Set(added[key])].sort(codeUnitOrder)
        if (entries.length === 0) continue
        const reparsed = ts.parseJsonText(name, updated)
        const object = reparsed.statements[0]?.expression
        const array =
          object !== undefined && ts.isObjectLiteralExpression(object)
            ? jsonProperty(ts, object, key)?.initializer
            : undefined
        if (array === undefined || !ts.isArrayLiteralExpression(array)) {
          stranded ??= { from: "", to: entries[0] ?? "", key }
          strandedCount += entries.length
          continue
        }
        updated = appendToArray(reparsed, updated, array, entries)
        changes.push(`${key} += ${entries.join(", ")}`)
      }
      if (stranded !== undefined)
        issues.push({
          file: name,
          reason: `cannot keep ${strandedCount} moved file(s) in or out of its program as before (first: "${stranded.to}"); its "${stranded.key}" is inherited or would hide them, so set it by hand`,
        })
      settled.set(name, { before, after })
      if (changes.length > 0) files.set(name, { text: updated, changes })
    }
  }
  return { files, issues }
}

/** `text` with `entries` appended to `array`: one per line in a multi-line array, else inline. */
function appendToArray(
  source: TS.JsonSourceFile,
  text: string,
  array: TS.ArrayLiteralExpression,
  entries: readonly string[],
): string {
  const quoted = entries.map((entry) => JSON.stringify(entry))
  const last = array.elements[array.elements.length - 1]
  if (last === undefined) {
    const at = array.getStart(source) + 1
    return `${text.slice(0, at)}${quoted.join(", ")}${text.slice(at)}`
  }
  let at = last.end
  const trailing = /^\s*,/.exec(text.slice(at))
  if (trailing !== null) at += trailing[0].length
  // A multi-line array gets one entry per line at the last element's indent, below any comment that
  // closes the last element's line; anything else gets them inline.
  if (text.slice(array.getStart(source), last.getStart(source)).includes("\n")) {
    const lineStart = text.lastIndexOf("\n", last.getStart(source)) + 1
    const indent = text.slice(lineStart, last.getStart(source)).match(/^\s*/)?.[0] ?? ""
    const newline = text.indexOf("\n", at)
    const eol = newline === -1 ? text.length : newline
    if (/^\s*(?:\/\/.*|\/\*.*\*\/\s*)?$/.test(text.slice(at, eol))) {
      const head =
        trailing !== null
          ? text.slice(0, eol)
          : `${text.slice(0, last.end)},${text.slice(last.end, eol)}`
      const lines = quoted.join(`,\n${indent}`)
      return `${head}\n${indent}${lines}${trailing !== null ? "," : ""}${text.slice(eol)}`
    }
  }
  const insert = trailing !== null ? ` ${quoted.join(", ")},` : `, ${quoted.join(", ")}`
  return `${text.slice(0, at)}${insert}${text.slice(at)}`
}

const jsonProperty = (
  ts: typeof TS,
  object: TS.ObjectLiteralExpression,
  key: string,
): TS.PropertyAssignment | undefined =>
  object.properties.find(
    (property): property is TS.PropertyAssignment =>
      ts.isPropertyAssignment(property) &&
      ts.isStringLiteral(property.name) &&
      property.name.text === key,
  )

/** `text` with `entry` as the last property of `object`, on its own line when the object spans lines. */
function insertProperty(
  source: TS.JsonSourceFile,
  text: string,
  object: TS.ObjectLiteralExpression,
  entry: string,
): string {
  const open = object.getStart(source)
  const last = object.properties[object.properties.length - 1]
  if (last === undefined) return `${text.slice(0, open)}{ ${entry} }${text.slice(object.end)}`
  const start = last.getStart(source)
  if (!text.slice(open, start).includes("\n")) {
    return `${text.slice(0, last.end)}, ${entry}${text.slice(last.end)}`
  }
  const indent = /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", start) + 1, start))?.[0] ?? ""
  return `${text.slice(0, last.end)},\n${indent}${entry}${text.slice(last.end)}`
}

/**
 * The `nifra.zones` entries that keep `inPlace` files where they are: for each, the widest folder
 * above it whose zoned files all take its side (a nested package stops the climb), else the file
 * itself. A file another side's suffix or a server built-in claims counts against a folder.
 */
export function zoneDeclarations(
  inPlace: ReadonlyMap<string, FolderSide>,
  files: readonly string[],
  text: (file: string) => string | undefined,
  configured: (file: string) => boolean,
): Map<string, FolderSide> {
  const sides = new Map<string, Set<string>>()
  const packages = new Set<string>()
  for (const file of files) {
    const top = file.split("/")[0] ?? ""
    if (!file.includes("/") || ZONE_DIRS.has(top)) continue
    if (posix.basename(file) === "package.json") {
      for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) packages.add(dir)
      continue
    }
    // A configured path is more specific than any folder above it, so it never counts against one.
    if (isTestFile(file) || file.endsWith(".d.ts") || configured(file)) continue
    const suffix = /\.(frontend|backend|shared|fn)\.[cm]?[jt]sx?$/.exec(file)?.[1]
    const side =
      inPlace.get(file) ??
      (suffix === "fn" ? "backend" : suffix) ??
      (SOURCE_FILE.test(file) && /from\s+["'](?:node:|bun:)/.test(text(file) ?? "")
        ? "backend"
        : undefined)
    if (side === undefined) continue
    for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir))
      sides.set(dir, (sides.get(dir) ?? new Set<string>()).add(side))
  }
  const declared = new Map<string, FolderSide>()
  for (const [file, side] of [...inPlace].sort(([a], [b]) => codeUnitOrder(a, b))) {
    const parts = file.split("/")
    let path = file
    for (let depth = 1; depth < parts.length; depth++) {
      const dir = parts.slice(0, depth).join("/")
      const found = sides.get(dir)
      if (!packages.has(dir) && found?.size === 1 && found.has(side)) {
        path = dir
        break
      }
    }
    declared.set(path, side)
  }
  return declared
}

/** The app's package.json with `paths` added to `"nifra": { "zones": ... }`, editing only where they go. */
export function declareZones(
  ts: typeof TS,
  root: string,
  paths: ReadonlyMap<string, FolderSide>,
): { text?: string; issue?: string } {
  const listed = (side: FolderSide): string[] =>
    [...paths].flatMap(([path, of]) => (of === side ? [path] : []))
  const setting = `{ ${FOLDER_SIDES.filter((side) => listed(side).length > 0)
    .map((side) => `"${side}": ${JSON.stringify(listed(side))}`)
    .join(", ")} }`
  const path = join(root, "package.json")
  if (!existsSync(path))
    return { issue: `there is none in the app; declare "nifra": { "zones": ${setting} } in it` }
  let text = readFileSync(path, "utf8")
  // Parsed again for each edit: an edit moves every offset after it.
  const find = (keys: readonly string[]) => {
    const source = ts.parseJsonText(path, text)
    let node: TS.Expression | undefined = source.statements[0]?.expression
    for (const key of keys)
      node =
        node !== undefined && ts.isObjectLiteralExpression(node)
          ? jsonProperty(ts, node, key)?.initializer
          : undefined
    return { source, node }
  }
  const top = find([])
  if (top.node === undefined || !ts.isObjectLiteralExpression(top.node))
    return { issue: `is not a JSON object; add "nifra": { "zones": ${setting} } to it by hand` }
  const nifra = find(["nifra"])
  if (nifra.node === undefined)
    return { text: insertProperty(top.source, text, top.node, `"nifra": { "zones": ${setting} }`) }
  if (!ts.isObjectLiteralExpression(nifra.node))
    return { issue: `"nifra" is not an object; add "zones": ${setting} to it by hand` }
  const zones = find(["nifra", "zones"])
  if (zones.node === undefined)
    return { text: insertProperty(nifra.source, text, nifra.node, `"zones": ${setting}`) }
  for (const side of FOLDER_SIDES) {
    const add = listed(side)
    if (add.length === 0) continue
    const { source, node } = find(["nifra", "zones"])
    if (node === undefined || !ts.isObjectLiteralExpression(node))
      return { issue: `"nifra.zones" is not an object; add ${setting} to it by hand` }
    const array = jsonProperty(ts, node, side)?.initializer
    if (array === undefined)
      text = insertProperty(source, text, node, `"${side}": ${JSON.stringify(add)}`)
    else if (ts.isArrayLiteralExpression(array)) text = appendToArray(source, text, array, add)
    else
      return {
        issue: `"nifra.zones.${side}" is not an array; add ${JSON.stringify(add)} to it by hand`,
      }
  }
  return { text }
}

/** The app's package.json with `"nifra": { "kind": "api" }` added, editing only where it goes. */
export function declareApiKind(ts: typeof TS, root: string): { text?: string; issue?: string } {
  const path = join(root, "package.json")
  if (!existsSync(path)) {
    return {
      issue:
        'there is none in the app; declare "nifra": { "kind": "api" } in the package.json that governs it',
    }
  }
  const text = readFileSync(path, "utf8")
  const source = ts.parseJsonText(path, text)
  const top = source.statements[0]?.expression
  if (top === undefined || !ts.isObjectLiteralExpression(top))
    return { issue: 'is not a JSON object; add "nifra": { "kind": "api" } to it by hand' }
  const nifra = jsonProperty(ts, top, "nifra")
  if (nifra === undefined) {
    return { text: insertProperty(source, text, top, '"nifra": { "kind": "api" }') }
  }
  if (!ts.isObjectLiteralExpression(nifra.initializer))
    return { issue: '"nifra" is not an object; add "kind": "api" to it by hand' }
  return { text: insertProperty(source, text, nifra.initializer, '"kind": "api"') }
}

/** package.json fields whose string values name files from the package folder. */
const PACKAGE_PATH_FIELDS = new Set([
  "main",
  "module",
  "types",
  "typings",
  "browser",
  "source",
  "bin",
  "exports",
  "imports",
  "files",
  "scripts",
])

/**
 * `text` (a package.json at the app root) with each moved file it names by its exact path, in the
 * fields above, named at its new path; `./` kept as written. A value with a `*` outside `scripts` is a
 * pattern over a folder, which no single move settles, so it stays and the path scan reports it.
 */
export function rewritePackagePaths(
  ts: typeof TS,
  text: string,
  moves: ReadonlyMap<string, string>,
): { readonly text: string; readonly count: number } {
  const source = ts.parseJsonText("package.json", text)
  const top = source.statements[0]?.expression
  if (top === undefined || !ts.isObjectLiteralExpression(top) || moves.size === 0)
    return { text, count: 0 }
  // Longest first, so `lib/a.test.ts` is not read as `lib/a.ts` with a tail.
  const ordered = [...moves].sort(([a], [b]) => b.length - a.length)
  const pattern = new RegExp(
    `(?<![\\w.@/-])(\\./)?(${ordered.map(([from]) => escapeRegExp(from)).join("|")})(?![\\w/-]|\\.\\w)`,
    "g",
  )
  const edits: TextEdit[] = []
  let count = 0
  const visit = (node: TS.Node, field: string): void => {
    if (ts.isStringLiteral(node)) {
      if (field !== "scripts" && node.text.includes("*")) return
      const value = node.text.replace(pattern, (_match, dot: string | undefined, from: string) => {
        count += 1
        return `${dot ?? ""}${moves.get(from) ?? from}`
      })
      if (value !== node.text)
        edits.push({
          start: node.getStart(source),
          end: node.getEnd(),
          text: JSON.stringify(value),
        })
      return
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const element of node.elements) visit(element, field)
      return
    }
    if (!ts.isObjectLiteralExpression(node)) return
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property)) continue
      // `"//x"` keys are comments by npm convention.
      if (ts.isStringLiteral(property.name) && property.name.text.startsWith("//")) continue
      visit(property.initializer, field)
    }
  }
  for (const property of top.properties) {
    if (!ts.isPropertyAssignment(property) || !ts.isStringLiteral(property.name)) continue
    if (PACKAGE_PATH_FIELDS.has(property.name.text)) visit(property.initializer, property.name.text)
  }
  return { text: applyEdits(text, edits), count }
}

/** Tailwind `content` globs that matched a moved file at its old path and match nothing at its new one. */
export function staleContentGlobs(
  ts: typeof TS,
  text: string,
  moves: ReadonlyArray<{ readonly from: string; readonly to: string }>,
): string | undefined {
  const globs: string[] = []
  const source = ts.createSourceFile("tailwind.config.ts", text, ts.ScriptTarget.Latest, true)
  const visit = (node: TS.Node): void => {
    if (ts.isStringLiteralLike(node) && /[*/]/.test(node.text) && !node.text.startsWith("!"))
      globs.push(node.text.replace(/^\.\//, ""))
    ts.forEachChild(node, visit)
  }
  visit(source)
  const matchers = globs.map((glob) => ({ glob, matcher: new Bun.Glob(glob) }))
  const lost = moves.filter(
    ({ from, to }) =>
      matchers.some(({ matcher }) => matcher.match(from)) &&
      !matchers.some(({ matcher }) => matcher.match(to)),
  )
  const first = lost[0]
  if (first === undefined) return undefined
  const folders = [...new Set(lost.map(({ to }) => to.split("/")[0] ?? to))].sort(codeUnitOrder)
  return `its content globs matched ${lost.length} file(s) that move, but none of their new paths (such as "${first.from}" -> "${first.to}"), so Tailwind would stop seeing their classes. Add globs for ${folders.map((folder) => `"./${folder}/**/*"`).join(", ")} (with the extensions you use)`
}

/**
 * `.nifra/` holds generated types, dev state and the dev server's launch token; none of it belongs in
 * git. The new `.gitignore` text when it is not ignored yet, else `undefined`.
 */
export function ignoreNifraState(root: string): string | undefined {
  let exitCode: number | null = null
  try {
    exitCode = Bun.spawnSync(["git", "check-ignore", "-q", ".nifra/types"], {
      cwd: root,
      stdout: "ignore",
      stderr: "ignore",
    }).exitCode
  } catch {
    // No git installed: the same as no checkout.
  }
  if (exitCode === 0) return undefined
  const path = join(root, ".gitignore")
  const current = existsSync(path) ? readFileSync(path, "utf8") : ""
  // Outside a git checkout `check-ignore` cannot answer; the app's own file decides.
  if (exitCode !== 1 && /^\/?\.nifra(?:\/|\*|\/\*\*)?\s*$/m.test(current)) return undefined
  const separator = current === "" || current.endsWith("\n") ? "" : "\n"
  return `${current}${separator}.nifra/\n`
}

/** Remove each directory the run emptied, then each parent that leaves empty. A directory that was
 * empty before the run is the app's own, not the migration's to remove. */
export function pruneVacatedDirs(root: string, vacated: Iterable<string>): void {
  const dirs = new Set<string>()
  for (const file of vacated) dirs.add(dirname(join(root, file)))
  // Deepest first, so a parent is judged after its emptied children are gone.
  for (const start of [...dirs].sort((a, b) => b.length - a.length)) {
    for (let dir = start; dir !== root && dir.startsWith(`${root}${sep}`); dir = dirname(dir)) {
      if (!existsSync(dir) || readdirSync(dir).length > 0) break
      rmdirSync(dir)
    }
  }
}
