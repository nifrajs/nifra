import { createHash } from "node:crypto"
import { type VerifyDiagnostic, verifyDiagnostic } from "./diagnostics.ts"
import type { ObligationKind, ProofRunReport } from "./dsl.ts"

/** The report of a proof that could not be attempted: an error verdict that names it. */
export function uncheckable(
  kind: ObligationKind,
  code: VerifyDiagnostic["code"],
  proof: { readonly id: string; readonly module?: string },
  error: unknown,
): ProofRunReport {
  const cause = error instanceof Error ? error.message : String(error)
  const message = `Proof "${proof.id}" could not be checked: ${cause}`
  return Object.freeze({
    ok: false,
    obligations: Object.freeze([
      Object.freeze({
        id: proof.id,
        kind,
        module: proof.module ?? "<inline>",
        specHash: createHash("sha256").update(message).digest("hex"),
        status: "error" as const,
        solverMs: 0,
        error: message,
      }),
    ]),
    diagnostics: Object.freeze([
      verifyDiagnostic({
        code,
        severity: "error",
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(proof.module === undefined ? {} : { file: proof.module }),
        message,
        evidence: [`proof:${proof.id}`],
      }),
    ]),
  })
}
