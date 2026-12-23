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
import { moduleSlug, scalarDomain } from "./discover.ts"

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

interface FunctionSource {
  readonly source: string
  readonly paramCount: number
  /** Async and generator functions answer with a wrapper the extracted arrow would not have. */
  readonly wrapped: boolean
}

function isWrapped(node: ts.FunctionLikeDeclaration): boolean {
  return (
    node.asteriskToken !== undefined ||
    ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword) === true
  )
}

function extractExportedFunctionSources(
  relPath: string,
  content: string,
): ReadonlyMap<string, FunctionSource> {
  const sf = ts.createSourceFile(relPath, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const out = new Map<string, FunctionSource>()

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
        wrapped: isWrapped(stmt),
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
            wrapped: isWrapped(decl.initializer),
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
  const scalar = scalarDomain(cleaned, mod)
  if (scalar !== undefined) return scalar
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
      if (before === undefined || after === undefined) continue
      // Checked before the sources are compared: dropping `async` leaves the text identical.
      if (before.wrapped || after.wrapped) {
        skipped.push(`${mod.relPath}#${fnMeta.name}: async or generator revision is not modelled`)
        continue
      }
      if (before.source === after.source) continue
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
