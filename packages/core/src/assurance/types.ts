import type { AssuranceEvidence } from "@nifrajs/kit/assurance"
import type { CapabilityAssuranceReport, CapabilityPolicy } from "../capabilities.ts"
import type { SealedEffectLedger } from "../ledger.ts"
import type { NifraManifestSigner } from "../manifest/signer.ts"
import type { InvariantsConfig } from "./contracts.ts"
import type { AssuranceRouteSelector } from "./route-selector.ts"

/** Bind an assurance selector to required evidence. */
export interface AssuranceRule {
  /** Stable human-readable classification included in diagnostics. */
  readonly name: string
  readonly match: AssuranceRouteSelector
  /** Evidence ids the route must carry. */
  readonly require?: readonly string[]
  /** Evidence ids the route must not carry (useful for public webhooks and health routes). */
  readonly forbid?: readonly string[]
  /**
   * Provenance required for every id in require. any (default) preserves compatibility with
   * existing policies; runtime rejects schema.assurance author assertions and accepts only
   * evidence installed by middleware/plugins or framework runtime policy. declared is useful for
   * explicitly reviewing in-handler assertions and should not be used as an enforcement gate.
   */
  readonly requireProvenance?: "any" | "runtime" | "declared"
  /**
   * When true, an authenticated route selected by this rule must also carry runtime CSRF evidence.
   * Enable this on rules covering cookie/session-authenticated browser routes; bearer-only APIs
   * should use a separate rule because they do not have browser ambient-authority exposure.
   */
  readonly requireCsrfWithAuthenticated?: boolean
}

/** Group assurance rules and defaults for an application. */
export interface AssurancePolicy {
  /** First matching rule owns a route. Put exceptions before broad defaults. */
  readonly rules: readonly AssuranceRule[]
  /**
   * Rules checked on EVERY route they match, in addition to the first-match rule that owns it - for a
   * requirement that holds across classes ("every route declaring a response enforces it"), which
   * first-match-wins would otherwise make you repeat in each rule. A baseline rule does not classify a
   * route: one no `rules` entry matches is still unclassified. Names share one namespace with `rules`.
   */
  readonly baseline?: readonly AssuranceRule[]
  /** Default `error`: an unclassified route fails closed. */
  readonly unmatched?: "error" | "ignore"
  /** Default false: reject an empty reflected source so a wrong import cannot pass CI silently. */
  readonly allowEmpty?: boolean
  /**
   * Default false. When true, a route matched by a **pure-classification** rule (no `require`, no `forbid`)
   * that carries NO enforcement evidence is reported (`classified-no-evidence`). This surfaces the gap the
   * feedback flagged: a classification-only policy silently degrades "proof" to a "label". Opt-in, because
   * a genuinely public route legitimately carries no evidence; enable it once your guards emit evidence
   * (inline `schema.assurance` or a `withRouteAssurance` middleware) to keep classification honest.
   */
  readonly flagClassifiedWithoutEvidence?: boolean
}

/** Identify the class of an assurance finding. */
export type AssuranceFindingCode =
  | "no-routes"
  | "unclassified-route"
  | "missing-evidence"
  | "forbidden-evidence"
  | "classified-no-evidence"

/** Explain an unmet assurance requirement. */
export interface AssuranceFinding {
  readonly code: AssuranceFindingCode
  readonly method: string
  readonly path: string
  readonly rule?: string
  readonly evidence?: string
  readonly message: string
}

/** Pair a route with its matching rule and evidence. */
export interface AssuredRoute {
  readonly method: string
  readonly path: string
  readonly rule?: string
  readonly evidence: readonly AssuranceEvidence[]
  readonly missing: readonly string[]
  readonly forbidden: readonly string[]
  /** Whether a declared response/error schema is enforced at runtime for this route. */
  readonly responseContract?: "enforce" | "warn" | "unchecked"
}

/** Summarize route coverage and assurance findings. */
export interface AssuranceReport {
  readonly ok: boolean
  readonly routes: readonly AssuredRoute[]
  readonly findings: readonly AssuranceFinding[]
  /** Present when the config enables capability/effect assurance. */
  readonly capabilities?: CapabilityAssuranceReport
}

/** Application-supplied verification rules. The CLI validates the executable rule shape at runtime. */
export interface AssuranceRulePack {
  readonly name: string
  readonly rules: readonly unknown[]
}

/** Describe the expected load on the idempotency store. */
export interface IdempotencyWorkload {
  readonly name: string
  readonly run: () => Promise<SealedEffectLedger> | SealedEffectLedger
}

/** Bound the size of assurance inputs. */
export interface AssuranceSizeBudget {
  readonly outDir?: string
  readonly maxBytes?: number
  readonly maxGzipBytes?: number
}

/** Configure L5 formal verification for `@nifrajs/verify` and `nifra verify`. */
export interface FormalVerificationConfig {
  /** Automatically extract backend & UI proof obligations with zero extra proof code. Default: `true`. */
  readonly auto?: boolean
  /** Model-checker backend for UI/stateful proofs (`"auto"` uses `tla-ts` when installed, falling back to `"nifra-bmc"`). */
  readonly modelChecker?: "auto" | "nifra-bmc" | "tla-ts"
  /** Optional invariant names to skip during zero-code auto-extraction (e.g., `["roleMonotonicity"]`). */
  readonly excludeInvariants?: readonly string[]
  /** Explicit table/file exemptions for static SQL tenant-scope checking (Track 2B). */
  readonly allowCrossTenantQueries?: readonly string[]
  /** Relative file paths of `"use nifra-verified"` modules to check against the AST subset gate. */
  readonly include?: readonly string[]
  /** Policy and contract proof definitions exported by the app. */
  readonly proofs?: readonly unknown[]
  /** Explicit external I/O boundary axioms declared by verified modules. */
  readonly boundaries?: readonly unknown[]
  /** Proof Certificate output path. Default `nifra.proof.json`. */
  readonly certificatePath?: string
  /** Resolve an operator key reference to an Ed25519 signer (falls back to `manifest.signer`). */
  readonly signer?: (keyRef: string) => NifraManifestSigner | Promise<NifraManifestSigner>
  /** Resolve a `keyId` to its Ed25519 public key when verifying `nifra.proof.json.sig`. */
  readonly publicKey?: (keyId: string) => CryptoKey | Promise<CryptoKey>
  /** When true, `--verify-cert` and L5 fail closed unless a valid Ed25519 `.sig` sidecar exists. */
  readonly requireSignature?: boolean
  /** Deterministic Z3 resource limit per obligation. Default 500_000. */
  readonly z3Rlimit?: number
  /** Per-obligation wall-clock timeout in milliseconds. Default 5_000. */
  readonly timeoutMs?: number
  /** Maximum distinct states explored per frontend model check. Default 50_000. */
  readonly maxStates?: number
  /** Require every route matching any of these selectors to carry a discharged authz/contract proof. */
  readonly requireRouteProofs?: readonly AssuranceRouteSelector[]
}

/** Select the policies and evidence used by the assurance checks. */
export interface AssuranceConfig {
  readonly source: unknown
  readonly policy: AssurancePolicy
  readonly capabilities?: CapabilityPolicy
  /** Off-request-path manifest artifact/signing integration. Private keys remain behind `signer`. */
  readonly manifest?: {
    /** Default `nifra.manifest.json`. */
    readonly path?: string
    /** Resolve an operator key reference to a signer (KMS/HSM/local WebCrypto). */
    readonly signer?: (keyRef: string) => NifraManifestSigner | Promise<NifraManifestSigner>
  }
  /** Dynamic invariant execution is opt-in and must use a disposable/sandboxed target. */
  readonly invariants?: InvariantsConfig
  /** Formal verification (L5) configuration for `@nifrajs/verify` and `nifra verify`. */
  readonly verification?: FormalVerificationConfig
  /** Optional application-supplied rule packs appended after built-in verification rules. */
  readonly rulePacks?: readonly AssuranceRulePack[]
  /** Optional sink for an assurance bundle. The CLI validates the callable shape at runtime. */
  readonly assureSink?: unknown
  /** Optional deterministic effect workloads for the tests gate. */
  readonly idempotency?: readonly IdempotencyWorkload[]
  /** Optional output-size budget for the assurance bundle's size gate. */
  readonly size?: AssuranceSizeBudget
}
