/**
 * Phase 1: Directive-free project module & function discovery for zero-code L5 verification.
 *
 * Scans project TypeScript modules without requiring `"use nifra-verified"`, classifies which
 * files satisfy the pure verifiable subset, extracts external I/O imports as inferred boundary
 * axioms, and catalogs exported pure functions, state-machine transitions, and capabilities.
 */

import { existsSync } from "node:fs"
import { lstat, open, readdir, realpath } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import { type BoundaryAxiom, type DomainType, defineBoundaryAxiom, v } from "@nifrajs/verify-core"
import ts from "typescript"
import { checkVerifiedSubset } from "../index.ts"

const SKIPPED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  ".nifra",
  ".next",
  ".turbo",
])

/** Skip oversized generated files to keep discovery fast and bounded. */
const MAX_FILE_BYTES = 512 * 1024

const SOURCE_FILE_RE = /\.(?:ts|tsx)$/
const TEST_FILE_RE = /\.(?:test|spec)\.(?:ts|tsx)$/
const FRONTEND_PATH_RE = /(^|\/)(?:frontend|routes|client)\//

function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

export interface DiscoveredFunction {
  readonly name: string
  readonly params: readonly {
    readonly name: string
    readonly typeText?: string
  }[]
  readonly returnTypeText?: string
  readonly isAsync: boolean
}

export interface DiscoveredTypeAlias {
  readonly name: string
  readonly stringLiterals?: readonly string[]
}

export interface DiscoveredInterface {
  readonly name: string
  readonly fields: Readonly<Record<string, string>>
}

export interface DiscoveredModule {
  readonly absPath: string
  readonly relPath: string
  readonly target: "backend" | "frontend"
  readonly content: string
  readonly hasDirective: boolean
  readonly subsetOk: boolean
  readonly exportedFunctions: readonly DiscoveredFunction[]
  readonly exportedCapabilities: readonly string[]
  readonly typeAliases: Readonly<Record<string, DiscoveredTypeAlias>>
  readonly interfaces: Readonly<Record<string, DiscoveredInterface>>
  readonly externalImports: readonly string[]
}

/** `relPath` as an id segment: `a/b.ts`, `a.b.ts` and `a/b.tsx` stay apart. */
export function moduleSlug(relPath: string): string {
  return relPath
    .replace(/\.ts$/, "")
    .replaceAll("%", "%25")
    .replaceAll(".", "%2E")
    .replaceAll("/", ".")
}

export interface DiscoveredProject {
  readonly cwd: string
  readonly modules: readonly DiscoveredModule[]
  readonly pureModules: readonly DiscoveredModule[]
  readonly inferredBoundaries: readonly BoundaryAxiom[]
}

export interface DiscoverProjectOptions {
  /** Optional relative subdirectories or files to scan. Defaults to the project root. */
  readonly roots?: readonly string[]
  /** Skip files matching these relative paths (e.g. `nifra.assurance.ts`). */
  readonly exclude?: ReadonlySet<string>
}

async function collectTsFiles(
  dir: string,
  root: string,
  rootReal: string,
  out: string[],
): Promise<void> {
  if (!existsSync(dir)) return
  let entries: import("node:fs").Dirent[]
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    // Reject symlinks to prevent directory traversal or escaping the project root
    if (entry.isSymbolicLink()) continue
    const abs = join(dir, entry.name)
    if (!isInsideRoot(root, abs)) continue
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name) || entry.name.startsWith(".")) continue
      try {
        if (!isInsideRoot(rootReal, await realpath(abs))) continue
      } catch {
        continue
      }
      await collectTsFiles(abs, root, rootReal, out)
    } else if (entry.isFile()) {
      if (!SOURCE_FILE_RE.test(entry.name) || TEST_FILE_RE.test(entry.name)) continue
      if (entry.name.endsWith(".d.ts")) continue
      const rel = relative(root, abs).replaceAll("\\", "/")
      if (rel === "nifra.assurance.ts" || rel.endsWith("/nifra.assurance.ts")) continue
      out.push(abs)
    }
  }
}

function isExported(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  const modifiers = ts.getModifiers(node)
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
}

function hasAsyncModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false
  const modifiers = ts.getModifiers(node)
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true
}

function extractStringUnion(typeNode: ts.TypeNode): readonly string[] | undefined {
  if (ts.isLiteralTypeNode(typeNode) && ts.isStringLiteral(typeNode.literal)) {
    return [typeNode.literal.text]
  }
  if (ts.isUnionTypeNode(typeNode)) {
    const literals: string[] = []
    for (const member of typeNode.types) {
      if (ts.isLiteralTypeNode(member) && ts.isStringLiteral(member.literal)) {
        literals.push(member.literal.text)
      } else {
        return undefined
      }
    }
    return literals.length > 0 ? literals : undefined
  }
  return undefined
}

/** The decoded values of an inline string-literal union, as written in a type position. */
export function stringLiteralsOf(typeText: string): readonly string[] | undefined {
  const source = ts.createSourceFile(
    "union.ts",
    `type T = ${typeText}`,
    ts.ScriptTarget.Latest,
    true,
  )
  const [alias] = source.statements
  return alias !== undefined && ts.isTypeAliasDeclaration(alias)
    ? extractStringUnion(alias.type)
    : undefined
}

/**
 * The domain of a type that needs no structural walk. A TypeScript `number` may be fractional and a
 * `string` may be empty, so neither is narrowed.
 */
export function scalarDomain(typeText: string, mod: DiscoveredModule): DomainType | undefined {
  if (typeText === "boolean") return v.bool()
  if (typeText === "number") return v.real()
  if (typeText === "string") return v.string()
  const [first, ...rest] =
    stringLiteralsOf(typeText) ?? mod.typeAliases[typeText]?.stringLiterals ?? []
  return first === undefined ? undefined : v.enum(first, ...rest)
}

function inspectModuleAst(absPath: string, relPath: string, content: string): DiscoveredModule {
  const target: "backend" | "frontend" = FRONTEND_PATH_RE.test(relPath) ? "frontend" : "backend"
  const subset = checkVerifiedSubset(relPath, content, {
    requireDirective: false,
    target,
  })

  const exportedFunctions: DiscoveredFunction[] = []
  const exportedCapabilities: string[] = []
  const typeAliases: Record<string, DiscoveredTypeAlias> = {}
  const interfaces: Record<string, DiscoveredInterface> = {}
  const externalImports: string[] = []

  const finish = (): DiscoveredModule =>
    Object.freeze({
      absPath,
      relPath,
      target,
      content,
      hasDirective: subset.hasDirective,
      subsetOk: subset.ok,
      exportedFunctions: Object.freeze(exportedFunctions),
      exportedCapabilities: Object.freeze(exportedCapabilities),
      typeAliases: Object.freeze(typeAliases),
      interfaces: Object.freeze(interfaces),
      externalImports: Object.freeze(externalImports),
    })

  // Fast path: skip a second TypeScript AST parse when the file has neither exports nor imports
  if (!content.includes("export") && !content.includes("import")) {
    return finish()
  }

  const scriptKind = relPath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, scriptKind)

  for (const stmt of sf.statements) {
    if (ts.isImportDeclaration(stmt) && ts.isStringLiteral(stmt.moduleSpecifier)) {
      const spec = stmt.moduleSpecifier.text
      if (!spec.startsWith(".") && !spec.startsWith("@nifrajs/")) {
        externalImports.push(spec)
      }
      continue
    }

    if (ts.isTypeAliasDeclaration(stmt)) {
      const literals = extractStringUnion(stmt.type)
      typeAliases[stmt.name.text] = Object.freeze({
        name: stmt.name.text,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(literals === undefined ? {} : { stringLiterals: Object.freeze(literals) }),
      })
      continue
    }

    if (ts.isInterfaceDeclaration(stmt)) {
      const fields: Record<string, string> = {}
      for (const member of stmt.members) {
        if (
          ts.isPropertySignature(member) &&
          (ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)) &&
          member.type !== undefined
        ) {
          const declared = member.type.getText(sf).trim()
          // An optional member also holds `undefined`, which no symbolic domain models.
          fields[member.name.text] =
            member.questionToken === undefined ? declared : `${declared} | undefined`
        }
      }
      interfaces[stmt.name.text] = Object.freeze({
        name: stmt.name.text,
        fields: Object.freeze(fields),
      })
      continue
    }

    const recordFunction = (name: string, fn: ts.FunctionLikeDeclarationBase) => {
      const params = fn.parameters.map((p) => {
        const paramName = ts.isIdentifier(p.name) ? p.name.text : p.name.getText(sf)
        const declared = p.type?.getText(sf).trim()
        const optional = p.questionToken !== undefined || p.initializer !== undefined
        const typeText = declared === undefined || !optional ? declared : `${declared} | undefined`
        return typeText === undefined
          ? Object.freeze({ name: paramName })
          : Object.freeze({ name: paramName, typeText })
      })
      const returnTypeText = fn.type?.getText(sf).trim()
      const base: {
        name: string
        params: readonly { readonly name: string; readonly typeText?: string }[]
        returnTypeText?: string
        isAsync: boolean
      } = {
        name,
        params: Object.freeze(params),
        isAsync: hasAsyncModifier(fn),
      }
      if (returnTypeText !== undefined) base.returnTypeText = returnTypeText
      exportedFunctions.push(Object.freeze(base))
    }

    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined && isExported(stmt)) {
      recordFunction(stmt.name.text, stmt)
      continue
    }

    if (ts.isVariableStatement(stmt) && isExported(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.initializer === undefined) continue
        if (
          ts.isCallExpression(decl.initializer) &&
          ts.isIdentifier(decl.initializer.expression) &&
          decl.initializer.expression.text === "defineAgentCapability"
        ) {
          exportedCapabilities.push(decl.name.text)
        } else if (
          ts.isArrowFunction(decl.initializer) ||
          ts.isFunctionExpression(decl.initializer)
        ) {
          recordFunction(decl.name.text, decl.initializer)
        }
      }
    }
  }

  return finish()
}

/**
 * Discover TypeScript modules in a Nifra project without requiring `"use nifra-verified"`.
 */
export async function discoverVerifiableModules(
  cwd: string,
  options: DiscoverProjectOptions = {},
): Promise<DiscoveredProject> {
  const rootAbs = resolve(cwd)
  const rootReal = await realpath(rootAbs).catch(() => rootAbs)
  const filePaths: string[] = []
  const roots = options.roots ?? ["."]

  for (const sub of roots) {
    const abs = resolve(rootAbs, sub)
    if (!isInsideRoot(rootAbs, abs) || !existsSync(abs)) continue
    try {
      const lst = await lstat(abs)
      if (lst.isSymbolicLink()) continue
      if (!isInsideRoot(rootReal, await realpath(abs))) continue
    } catch {
      continue
    }
    if (SOURCE_FILE_RE.test(abs)) {
      filePaths.push(abs)
    } else {
      await collectTsFiles(abs, rootAbs, rootReal, filePaths)
    }
  }

  const uniquePaths = [...new Set(filePaths)].sort()
  const modules: DiscoveredModule[] = []
  const pureModules: DiscoveredModule[] = []
  const inferredBoundaries: BoundaryAxiom[] = []
  const seenBoundaryIds = new Set<string>()

  for (const absPath of uniquePaths) {
    const relPath = relative(rootAbs, absPath).replaceAll("\\", "/")
    if (options.exclude?.has(relPath)) continue
    // Sized and read through one handle, so the file checked is the file read.
    let content: string
    try {
      if (!isInsideRoot(rootReal, await realpath(absPath))) continue
      const handle = await open(absPath, "r")
      try {
        if ((await handle.stat()).size > MAX_FILE_BYTES) continue
        content = await handle.readFile("utf8")
      } finally {
        await handle.close()
      }
    } catch {
      continue
    }
    const mod = inspectModuleAst(absPath, relPath, content)
    modules.push(mod)
    if (mod.subsetOk) {
      pureModules.push(mod)
    }
    for (const specifier of mod.externalImports) {
      // `_` is escaped too, so `@a/b` and `_a_b` stay two boundaries.
      const id = `auto.boundary.${specifier.replace(/[^A-Za-z0-9.-]/g, (c) => `_${c.charCodeAt(0).toString(16)}_`)}`
      if (seenBoundaryIds.has(id)) continue
      seenBoundaryIds.add(id)
      inferredBoundaries.push(
        defineBoundaryAxiom({
          id,
          module: relPath,
          assumptions: [`External dependency "${specifier}" treated as an audited I/O boundary.`],
        }),
      )
    }
  }

  return Object.freeze({
    cwd: rootAbs,
    modules: Object.freeze(modules),
    pureModules: Object.freeze(pureModules),
    inferredBoundaries: Object.freeze(inferredBoundaries),
  })
}
