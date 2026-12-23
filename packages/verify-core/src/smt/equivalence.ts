import { canonicalJson, sha256Hex } from "../canonical-json.ts"
import { errorText, uncheckable } from "../uncheckable.ts"
/**
 * Track 1A: Differential equivalence proofs (`defineEquivalenceProof` / `verifyEquivalenceProof`).
 *
 * Proves mathematically via Z3 SMT that two pure function implementations (`before` and `after`)
 * produce identical outputs across ALL symbolic inputs in `domain`—with zero user-written invariants.
 * Both functions are compiled statically from AST/source text; old git revisions are never `eval`ed.
 */

import {
  formatCounterexampleEvidence,
  type VerifyDiagnostic,
  verifyDiagnostic,
} from "../diagnostics.ts"
import type { DischargedObligation, ProofRunReport } from "../dsl.ts"
import {
  compileFunctionToSmt,
  type DomainType,
  flattenDomain,
  type SmtValue,
  strictEquals,
} from "./compiler.ts"
import { runZ3, type SmtRunOptions } from "./z3.ts"

export interface EquivalenceProofDefinition {
  readonly kind: "equivalence-proof"
  readonly id: string
  readonly module: string
  readonly domain: Readonly<Record<string, DomainType>>
  /** Previous implementation (function value or static source string from base git revision). */
  readonly before: Function | string
  /** Updated implementation (function value or static source string). */
  readonly after: Function | string
}

export function defineEquivalenceProof(
  spec: Omit<EquivalenceProofDefinition, "kind">,
): EquivalenceProofDefinition {
  return Object.freeze({
    kind: "equivalence-proof",
    ...spec,
  })
}

function smtValuesEqual(left: SmtValue, right: SmtValue): string | undefined {
  if (left.kind !== right.kind) return undefined
  if (left.kind === "record" && right.kind === "record") {
    const leftKeys = Object.keys(left.fields).sort()
    const rightKeys = Object.keys(right.fields).sort()
    if (leftKeys.length !== rightKeys.length) return undefined
    const parts: string[] = []
    for (let i = 0; i < leftKeys.length; i++) {
      const k = leftKeys[i]!
      if (k !== rightKeys[i]) return undefined
      const eq = smtValuesEqual(left.fields[k]!, right.fields[k]!)
      if (eq === undefined) return undefined
      parts.push(eq)
    }
    return parts.length === 0 ? "true" : parts.length === 1 ? parts[0]! : `(and ${parts.join(" ")})`
  }
  if (left.kind === "expr" && right.kind === "expr") {
    return strictEquals(left, right)
  }
  return undefined
}

/**
 * Discharge a differential equivalence proof via Z3 SMT:
 * asserts `(not (= before(args) after(args)))`; `unsat` proves equivalence for every input inside the declared domain, and says nothing outside it.
 */
export async function verifyEquivalenceProof(
  proof: EquivalenceProofDefinition,
  options: SmtRunOptions = {},
): Promise<ProofRunReport> {
  const started = Date.now()
  let beforeSrc: string
  let afterSrc: string
  let specHash: string
  try {
    beforeSrc = typeof proof.before === "string" ? proof.before : proof.before.toString()
    afterSrc = typeof proof.after === "string" ? proof.after : proof.after.toString()
    specHash = sha256Hex(
      `${proof.id}\n${proof.module}\n${canonicalJson(proof.domain)}\n${beforeSrc}\n---\n${afterSrc}`,
    )
  } catch (error) {
    return uncheckable("smt-equivalence", "NF-V103", proof, error)
  }

  try {
    const flat = flattenDomain(proof.domain)
    const argValues = Object.keys(proof.domain).map((k) => flat.env.get(k)!)
    const safety: string[] = []
    const beforeOut = compileFunctionToSmt(beforeSrc, argValues, safety)
    const afterOut = compileFunctionToSmt(afterSrc, argValues, safety)
    const eqExpr = smtValuesEqual(beforeOut, afterOut)

    if (eqExpr === undefined) {
      const diag = verifyDiagnostic({
        code: "NF-V105",
        severity: "error",
        file: proof.module,
        message: `Differential equivalence "${proof.id}" failed: return shapes differ between before and after.`,
        evidence: [`proof:${proof.id}`, "shape-mismatch"],
      })
      return Object.freeze({
        ok: false,
        obligations: Object.freeze([
          Object.freeze({
            id: proof.id,
            kind: "smt-equivalence" as const,
            module: proof.module,
            specHash,
            status: "refuted" as const,
            solverMs: Date.now() - started,
          }),
        ]),
        diagnostics: Object.freeze([diag]),
      })
    }

    const smtBody = [
      ...flat.declarations,
      ...flat.constraints,
      safety.length === 0
        ? `(assert (not ${eqExpr}))`
        : `(assert (not (and ${eqExpr} ${safety.join(" ")})))`,
    ].join("\n")

    const smt = await runZ3(smtBody, options, flat.symbolToPath)
    const solverMs = Date.now() - started

    if (smt.status === "unsat") {
      const obligation: DischargedObligation = Object.freeze({
        id: proof.id,
        kind: "smt-equivalence",
        module: proof.module,
        specHash,
        status: "proved",
        solverMs,
      })
      return Object.freeze({
        ok: true,
        obligations: Object.freeze([obligation]),
        diagnostics: Object.freeze([]),
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(smt.solverVersion === undefined ? {} : { solverVersion: smt.solverVersion }),
      })
    }

    if (smt.status === "sat") {
      const model = smt.model ?? {}
      const diag: VerifyDiagnostic = verifyDiagnostic({
        code: "NF-V105",
        severity: "error",
        file: proof.module,
        message: `Differential equivalence "${proof.id}" refuted: refactored function diverges from previous behavior on concrete input.`,
        evidence: [`proof:${proof.id}`, formatCounterexampleEvidence(model)],
        fix: {
          recipe: `Inspect the diverging input in ${proof.module} and restore behavioral equivalence (or update the proof if the behavior change is intentional).`,
        },
      })
      return Object.freeze({
        ok: false,
        obligations: Object.freeze([
          Object.freeze({
            id: proof.id,
            kind: "smt-equivalence" as const,
            module: proof.module,
            specHash,
            status: "refuted" as const,
            solverMs,
            counterexample: model,
          }),
        ]),
        diagnostics: Object.freeze([diag]),
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(smt.solverVersion === undefined ? {} : { solverVersion: smt.solverVersion }),
      })
    }

    const diag = verifyDiagnostic({
      code: "NF-V103",
      severity: "error",
      file: proof.module,
      message: `Z3 returned "${smt.status}" for differential equivalence "${proof.id}"${smt.error ? `: ${smt.error}` : ""}`,
      evidence: [`proof:${proof.id}`, `smt:${smt.status}`],
    })
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([
        Object.freeze({
          id: proof.id,
          kind: "smt-equivalence" as const,
          module: proof.module,
          specHash,
          status: smt.status === "unknown" ? ("unknown" as const) : ("error" as const),
          solverMs,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(smt.error === undefined ? {} : { error: smt.error }),
        }),
      ]),
      diagnostics: Object.freeze([diag]),
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(smt.solverVersion === undefined ? {} : { solverVersion: smt.solverVersion }),
    })
  } catch (err) {
    const message = errorText(err)
    const diag = verifyDiagnostic({
      code: "NF-V103",
      severity: "error",
      file: proof.module,
      message: `Differential equivalence "${proof.id}" compilation error: ${message}`,
      evidence: [`proof:${proof.id}`],
    })
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([
        Object.freeze({
          id: proof.id,
          kind: "smt-equivalence" as const,
          module: proof.module,
          specHash,
          status: "error" as const,
          solverMs: Date.now() - started,
          error: message,
        }),
      ]),
      diagnostics: Object.freeze([diag]),
    })
  }
}
