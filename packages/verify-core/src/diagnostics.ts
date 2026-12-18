/** Stable NF-V### diagnostics emitted by @nifrajs/verify and `nifra verify`. */

export type VerifySeverity = "error" | "warn" | "info"

export type VerifyDiagnosticCode =
  | "NF-V001"
  | "NF-V002"
  | "NF-V003"
  | "NF-V101"
  | "NF-V102"
  | "NF-V103"
  | "NF-V104"
  | "NF-V105"
  | "NF-V106"
  | "NF-V201"
  | "NF-V202"
  | "NF-V203"
  | "NF-V301"
  | "NF-V302"

export interface VerifyDiagnosticFix {
  readonly recipe: string
  readonly command?: string
}

export interface VerifyDiagnostic {
  readonly code: VerifyDiagnosticCode
  readonly severity: VerifySeverity
  readonly message: string
  readonly file?: string
  readonly line?: number
  /** Token-only evidence (never raw secrets or user payloads). */
  readonly evidence?: readonly string[]
  readonly fix?: VerifyDiagnosticFix
  readonly verify?: string
}

export function verifyDiagnostic(input: VerifyDiagnostic): VerifyDiagnostic {
  return Object.freeze({
    ...input,
    ...(input.evidence === undefined ? {} : { evidence: Object.freeze([...input.evidence]) }),
    ...(input.fix === undefined ? {} : { fix: Object.freeze({ ...input.fix }) }),
    verify: input.verify ?? "bunx nifra verify --json",
  })
}

export function formatCounterexampleEvidence(
  model: Readonly<Record<string, string | number | boolean>>,
): string {
  const entries = Object.entries(model)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${String(value)}`)
  return `model:${entries.join(",")}`
}
