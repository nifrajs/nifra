/**
 * Track 1A: Git-diff differential equivalence proof extractor (`extractDiffEquivalenceProofs`).
 *
 * Compares modified pure backend functions against a base git ref (`git show <ref>:<path>`)
 * purely via TypeScript AST extraction (never `eval`s or `import`s old git blobs), synthesizing
 * `EquivalenceProofDefinition`s to prove refactors preserve behavior across all symbolic inputs.
 */

import { execFileSync } from "node:child_process"
import {
  type DomainType,
  defineEquivalenceProof,
  type EquivalenceProofDefinition,
  v,
} from "@nifrajs/verify-core"
import ts from "typescript"
import type { DiscoveredModule, DiscoveredProject } from "./discover.ts"
import { moduleSlug } from "./discover.ts"

const SAFE_GIT_REF_RE = /^[A-Za-z0-9._/~^-]+$/

function readGitFileAtRef(cwd: string, baseRef: string, relPath: string): string | undefined {
  if (!SAFE_GIT_REF_RE.test(baseRef)) return undefined
  try {
    const cleanRel = relPath.replace(/^\.\//, "")
    return execFileSync("git", ["show", `${baseRef}:./${cleanRel}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
  } catch {
    return undefined
  }
}

/** A baseline that cannot be read would leave every file looking new, and prove nothing. */
function assertBaseline(cwd: string, baseRef: string): void {
  if (SAFE_GIT_REF_RE.test(baseRef) && !baseRef.startsWith("-")) {
    try {
      execFileSync("git", ["rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`], {
        cwd,
        stdio: "ignore",
      })
      return
    } catch {
      // Reported below.
    }
  }
  throw new Error(
    `nifra verify: git baseline "${baseRef}" is not available - fetch it (a shallow checkout lacks history) or fix the name`,
  )
}

function extractExportedFunctionSources(
  relPath: string,
  content: string,
): ReadonlyMap<string, { readonly source: string; readonly paramCount: number }> {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out = new Map<string, { readonly source: string; readonly paramCount: number }>()

  for (const stmt of sf.statements) {
    const isExp =
      ts.canHaveModifiers(stmt) &&
      ts.getModifiers(stmt)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) === true
    if (!isExp) continue

    if (ts.isFunctionDeclaration(stmt) && stmt.name !== undefined && stmt.body !== undefined) {
      const params = stmt.parameters.map((p) => p.name.getText(sf)).join(", ")
      out.set(stmt.name.text, {
        source: `(${params}) => ${stmt.body.getText(sf)}`,
        paramCount: stmt.parameters.length,
      })
    } else if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (
          ts.isIdentifier(decl.name) &&
          decl.initializer !== undefined &&
          (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))
        ) {
          out.set(decl.name.text, {
            source: decl.initializer.getText(sf),
            paramCount: decl.initializer.parameters.length,
          })
        }
      }
    }
  }
  return out
}

function inferSimpleDomain(
  typeText: string | undefined,
  mod: DiscoveredModule,
  seen: ReadonlySet<string> = new Set(),
): DomainType | undefined {
  if (typeText === undefined) return undefined
  const cleaned = typeText.replace(/^readonly\s+/, "").trim()
  if (cleaned === "boolean") return v.bool()
  if (cleaned === "number") return v.real()
  if (cleaned === "string") return v.string()
  if (cleaned.includes("|")) {
    const parts = cleaned.split("|").map((p) => p.trim())
    const literals: string[] = []
    for (const part of parts) {
      const m = /^["']([^"']+)["']$/.exec(part)
      if (m?.[1] === undefined) {
        literals.length = 0
        break
      }
      literals.push(m[1])
    }
    if (literals.length > 0) {
      const [first, ...rest] = literals
      if (first !== undefined) return v.enum(first, ...rest)
    }
  }
  const alias = mod.typeAliases[cleaned]
  if (alias?.stringLiterals !== undefined && alias.stringLiterals.length > 0) {
    const [first, ...rest] = alias.stringLiterals
    if (first !== undefined) return v.enum(first, ...rest)
  }
  const iface = mod.interfaces[cleaned]
  // A type that reaches itself has no finite domain.
  if (iface !== undefined && !seen.has(cleaned)) {
    const fields: Record<string, DomainType> = {}
    for (const [k, t] of Object.entries(iface.fields)) {
      const lowered = inferSimpleDomain(t, mod, new Set([...seen, cleaned]))
      if (lowered === undefined) return undefined
      fields[k] = lowered
    }
    return Object.keys(fields).length > 0 ? v.object(fields) : undefined
  }
  return undefined
}

/**
 * Extract Z3 differential equivalence proofs for all pure functions modified relative to `baseRef`.
 */
export function extractDiffEquivalenceProofs(
  project: DiscoveredProject,
  baseRef: string,
): { readonly proofs: readonly EquivalenceProofDefinition[]; readonly skipped: readonly string[] } {
  const proofs: EquivalenceProofDefinition[] = []
  const skipped: string[] = []
  assertBaseline(project.cwd, baseRef)

  for (const mod of project.pureModules) {
    const baseContent = readGitFileAtRef(project.cwd, baseRef, mod.relPath)
    if (baseContent === undefined || baseContent === mod.content) continue

    const baseFns = extractExportedFunctionSources(mod.relPath, baseContent)
    const headFns = extractExportedFunctionSources(mod.relPath, mod.content)

    for (const fnMeta of mod.exportedFunctions) {
      if (fnMeta.isAsync) continue
      const before = baseFns.get(fnMeta.name)
      const after = headFns.get(fnMeta.name)
      if (before === undefined || after === undefined || before.source === after.source) continue
      if (before.paramCount !== after.paramCount) {
        skipped.push(
          `${mod.relPath}#${fnMeta.name}: signature arity changed (${before.paramCount} -> ${after.paramCount})`,
        )
        continue
      }

      const domain: Record<string, DomainType> = {}
      let allLowered = true
      for (const param of fnMeta.params) {
        const dom = inferSimpleDomain(param.typeText, mod)
        if (dom === undefined) {
          allLowered = false
          break
        }
        domain[param.name] = dom
      }
      if (!allLowered || Object.keys(domain).length === 0) {
        skipped.push(`${mod.relPath}#${fnMeta.name}: parameter domain outside SMT subset`)
        continue
      }

      proofs.push(
        defineEquivalenceProof({
          id: `auto.diff.equivalence.${moduleSlug(mod.relPath)}.${fnMeta.name}`,
          module: mod.relPath,
          domain,
          before: before.source,
          after: after.source,
        }),
      )
    }
  }

  return Object.freeze({
    proofs: Object.freeze(proofs),
    skipped: Object.freeze(skipped),
  })
}
