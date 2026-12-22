/**
 * Authoring DSL and Z3 verification runners for `@nifrajs/verify` (Phase 1: Backend Proofs).
 */

import { createHash } from "node:crypto"
import {
  formatCounterexampleEvidence,
  type VerifyDiagnostic,
  verifyDiagnostic,
} from "./diagnostics.ts"
import {
  compileFunctionToSmt,
  type DomainType,
  flattenDomain,
  type SmtValue,
} from "./smt/compiler.ts"
import { runZ3, type SmtRunOptions } from "./smt/z3.ts"

export type ObligationKind =
  | "smt-authz"
  | "smt-contract"
  | "saga-interleaving"
  | "state-machine-safety"
  | "state-machine-liveness"
  | "predictive-ui"
  | "tla-model"
  | "smt-equivalence"
  | "sql-tenant-scope"

export interface DischargedObligation {
  readonly id: string
  readonly kind: ObligationKind
  readonly module: string
  readonly specHash: string
  readonly status: "proved" | "refuted" | "unknown" | "error"
  readonly solverMs: number
  readonly exploredStates?: number
  readonly counterexample?: Readonly<Record<string, string | number | boolean>>
  readonly error?: string
}

export interface ProofRunReport {
  readonly ok: boolean
  readonly obligations: readonly DischargedObligation[]
  readonly diagnostics: readonly VerifyDiagnostic[]
  readonly solverVersion?: string
}

/** Explicit audited boundary for external I/O inside a verified module. */
export interface BoundaryAxiom<TInput = unknown, TOutput = unknown> {
  readonly kind: "boundary-axiom"
  readonly id: string
  readonly module?: string
  readonly assumptions: readonly string[]
  readonly validateOutput?: (value: unknown) => TOutput
  readonly execute?: (input: TInput) => Promise<TOutput> | TOutput
}

export function defineBoundaryAxiom<TInput = unknown, TOutput = unknown>(
  spec: Omit<BoundaryAxiom<TInput, TOutput>, "kind">,
): BoundaryAxiom<TInput, TOutput> {
  if (spec.id.trim() === "") throw new Error("defineBoundaryAxiom: id must be non-empty")
  return Object.freeze({
    kind: "boundary-axiom",
    ...spec,
    assumptions: Object.freeze([...spec.assumptions]),
  })
}

/** Symbolic monotonicity rule: if `lowRole` is allowed, `highRole` must also be allowed. */
export interface PolicyMonotonicityRule {
  readonly param: string
  readonly field: string
  /** Ordered from lowest privilege to highest privilege (at least 2 values). */
  readonly order: readonly string[]
}

export interface PolicyProofDefinition {
  readonly kind: "policy-proof"
  readonly id: string
  readonly module?: string
  readonly route?: { readonly method: string; readonly path: string }
  readonly domain: Readonly<Record<string, DomainType>>
  /** Pure boolean guard taking `(domain)` or positional args matching `Object.keys(domain)`. */
  readonly guard: (...args: never[]) => boolean
  /** Named invariants taking `(domain, allowed)` (or `(...domainArgs, allowed)`). */
  readonly invariants: Readonly<Record<string, (...args: never[]) => boolean>>
  /** Optional role/privilege monotonicity rules verified symbolically via Z3. */
  readonly monotonicity?: readonly PolicyMonotonicityRule[]
}

export function definePolicyProof(
  spec: Omit<PolicyProofDefinition, "kind">,
): PolicyProofDefinition {
  if (spec.id.trim() === "") throw new Error("definePolicyProof: id must be non-empty")
  if (Object.keys(spec.invariants).length === 0) {
    throw new Error(`definePolicyProof(${spec.id}): at least one invariant is required`)
  }
  return Object.freeze({
    kind: "policy-proof",
    ...spec,
    domain: Object.freeze({ ...spec.domain }),
    invariants: Object.freeze({ ...spec.invariants }),
  })
}

export interface ContractProofDefinition {
  readonly kind: "contract-proof"
  readonly id: string
  readonly module?: string
  readonly route?: { readonly method: string; readonly path: string }
  readonly input: Readonly<Record<string, DomainType>>
  /** Optional precondition over input fields. */
  readonly requires?: (...args: never[]) => boolean
  /** Pure handler function computing a scalar or record output from input. */
  readonly handler: (...args: never[]) => unknown
  /** Named postconditions taking `(input, result)` (or `(...inputArgs, result)`). */
  readonly ensures: Readonly<Record<string, (...args: never[]) => boolean>>
}

export interface ContractProofInput extends Omit<ContractProofDefinition, "kind" | "ensures"> {
  readonly ensures:
    | ((...args: never[]) => boolean)
    | Readonly<Record<string, (...args: never[]) => boolean>>
}

export function defineContractProof(spec: ContractProofInput): ContractProofDefinition {
  if (spec.id.trim() === "") throw new Error("defineContractProof: id must be non-empty")
  const ensures =
    typeof spec.ensures === "function"
      ? Object.freeze({ postcondition: spec.ensures })
      : Object.freeze({ ...spec.ensures })
  if (Object.keys(ensures).length === 0) {
    throw new Error(
      `defineContractProof(${spec.id}): at least one postcondition in ensures is required`,
    )
  }
  return Object.freeze({
    kind: "contract-proof",
    ...spec,
    input: Object.freeze({ ...spec.input }),
    ensures,
  })
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex")
}

function domainArgsFor(
  fn: Function,
  domainKeys: readonly string[],
  env: ReadonlyMap<string, SmtValue>,
  extra?: SmtValue,
): readonly SmtValue[] {
  // Support both `(actor, resource)` positional style and `({ actor, resource })` single-object style.
  const positionalCount = extra === undefined ? domainKeys.length : domainKeys.length + 1
  if (fn.length === positionalCount) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const args = domainKeys.map((key) => env.get(key) as SmtValue)
    return extra === undefined ? args : [...args, extra]
  }
  const combined: Record<string, SmtValue> = {}
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  for (const key of domainKeys) combined[key] = env.get(key) as SmtValue
  const record: SmtValue = { kind: "record", fields: combined }
  return extra === undefined ? [record] : [record, extra]
}

/** Verify all invariants of a `PolicyProofDefinition` using Z3. */
export async function verifyPolicyProof(
  proof: PolicyProofDefinition,
  options: SmtRunOptions = {},
): Promise<ProofRunReport> {
  const flat = flattenDomain(proof.domain)
  const keys = Object.keys(proof.domain)
  const modulePath = proof.module ?? "<inline>"
  const obligations: DischargedObligation[] = []
  const diagnostics: VerifyDiagnostic[] = []
  let solverVersion: string | undefined

  const guardArgs = domainArgsFor(proof.guard, keys, flat.env)
  const guardVal = compileFunctionToSmt(proof.guard, guardArgs)
  if (guardVal.kind !== "expr") {
    throw new Error(`verifyPolicyProof(${proof.id}): guard must return a boolean`)
  }

  const invariantTasks = Object.entries(proof.invariants).map(async ([invName, invFn]) => {
    const obligationId = `${proof.id}#${invName}`
    const invArgs = domainArgsFor(invFn, keys, flat.env, { kind: "expr", smt: "__allowed" })
    const invVal = compileFunctionToSmt(invFn, invArgs)
    if (invVal.kind !== "expr") {
      throw new Error(`verifyPolicyProof(${obligationId}): invariant must return a boolean`)
    }

    const smtBody = [
      ...flat.declarations,
      `(declare-const __allowed Bool)`,
      ...flat.constraints,
      `(assert (= __allowed ${guardVal.smt}))`,
      `(assert (not ${invVal.smt}))`,
    ].join("\n")

    const specHash = sha256(smtBody)
    const run = await runZ3(smtBody, options, flat.symbolToPath)
    return { invName, obligationId, specHash, run }
  })

  const monotonicityTasks: Array<
    Promise<{
      readonly invName: string
      readonly obligationId: string
      readonly specHash: string
      readonly run: Awaited<ReturnType<typeof runZ3>>
    }>
  > = []

  for (const rule of proof.monotonicity ?? []) {
    const baseParamVal = flat.env.get(rule.param)
    if (baseParamVal?.kind !== "record" || baseParamVal.fields[rule.field] === undefined) continue
    for (let i = 0; i + 1 < rule.order.length; i++) {
      const lowRole = rule.order[i]!
      const highRole = rule.order[i + 1]!
      const invName = `roleMonotonicity_${lowRole}_to_${highRole}`
      const obligationId = `${proof.id}#${invName}`
      const lowEnv = new Map(flat.env)
      lowEnv.set(rule.param, {
        kind: "record",
        fields: { ...baseParamVal.fields, [rule.field]: { kind: "expr", smt: JSON.stringify(lowRole) } },
      })
      const highEnv = new Map(flat.env)
      highEnv.set(rule.param, {
        kind: "record",
        fields: { ...baseParamVal.fields, [rule.field]: { kind: "expr", smt: JSON.stringify(highRole) } },
      })
      const lowGuard = compileFunctionToSmt(proof.guard, domainArgsFor(proof.guard, keys, lowEnv))
      const highGuard = compileFunctionToSmt(proof.guard, domainArgsFor(proof.guard, keys, highEnv))
      if (lowGuard.kind !== "expr" || highGuard.kind !== "expr") continue

      const smtBody = [
        ...flat.declarations,
        ...flat.constraints,
        `(assert (and ${lowGuard.smt} (not ${highGuard.smt})))`,
      ].join("\n")
      const specHash = sha256(smtBody)
      monotonicityTasks.push(
        runZ3(smtBody, options, flat.symbolToPath).then((run) => ({
          invName,
          obligationId,
          specHash,
          run,
        })),
      )
    }
  }

  const results = await Promise.all([...invariantTasks, ...monotonicityTasks])

  for (const { invName, obligationId, specHash, run } of results) {
    if (run.solverVersion !== undefined) solverVersion = run.solverVersion

    if (run.status === "unsat") {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "smt-authz",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs: run.solverMs,
        }),
      )
    } else if (run.status === "sat") {
      const model = run.model ?? {}
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "smt-authz",
          module: modulePath,
          specHash,
          status: "refuted",
          solverMs: run.solverMs,
          counterexample: model,
        }),
      )
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V101",
          severity: "error",
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(proof.module === undefined ? {} : { file: proof.module }),
          message: `Authorization proof "${obligationId}" refuted by Z3 counterexample.`,
          evidence: [`invariant:${invName}`, formatCounterexampleEvidence(model)],
          fix: {
            recipe: `Tighten the guard in ${proof.id} so the counterexample cannot satisfy it.`,
          },
        }),
      )
    } else {
      recordUndecidedZ3(
        obligations,
        diagnostics,
        "smt-authz",
        obligationId,
        modulePath,
        proof.module,
        specHash,
        run,
        "predicate",
      )
    }
  }

  return buildSmtRunReport(obligations, diagnostics, solverVersion)
}

/** Verify all postconditions of a `ContractProofDefinition` using Z3. */
export async function verifyContractProof(
  proof: ContractProofDefinition,
  options: SmtRunOptions = {},
): Promise<ProofRunReport> {
  const flat = flattenDomain(proof.input)
  const keys = Object.keys(proof.input)
  const modulePath = proof.module ?? "<inline>"
  const obligations: DischargedObligation[] = []
  const diagnostics: VerifyDiagnostic[] = []
  let solverVersion: string | undefined

  let precondSmt: string | undefined
  if (proof.requires !== undefined) {
    const preVal = compileFunctionToSmt(
      proof.requires,
      domainArgsFor(proof.requires, keys, flat.env),
    )
    if (preVal.kind !== "expr") {
      throw new Error(`verifyContractProof(${proof.id}): requires must return a boolean`)
    }
    precondSmt = preVal.smt
  }

  const resultVal = compileFunctionToSmt(
    proof.handler,
    domainArgsFor(proof.handler, keys, flat.env),
  )

  const results = await Promise.all(
    Object.entries(proof.ensures).map(async ([ensuresName, ensuresFn]) => {
      const obligationId = `${proof.id}#${ensuresName}`
      const ensuresVal = compileFunctionToSmt(
        ensuresFn,
        domainArgsFor(ensuresFn, keys, flat.env, resultVal),
      )
      if (ensuresVal.kind !== "expr") {
        throw new Error(`verifyContractProof(${obligationId}): postcondition must return a boolean`)
      }

      const smtBody = [
        ...flat.declarations,
        ...flat.constraints,
        ...(precondSmt === undefined ? [] : [`(assert ${precondSmt})`]),
        `(assert (not ${ensuresVal.smt}))`,
      ].join("\n")

      const specHash = sha256(smtBody)
      const run = await runZ3(smtBody, options, flat.symbolToPath)
      return { ensuresName, obligationId, specHash, run }
    }),
  )

  for (const { ensuresName, obligationId, specHash, run } of results) {
    if (run.solverVersion !== undefined) solverVersion = run.solverVersion

    if (run.status === "unsat") {
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "smt-contract",
          module: modulePath,
          specHash,
          status: "proved",
          solverMs: run.solverMs,
        }),
      )
    } else if (run.status === "sat") {
      const model = run.model ?? {}
      obligations.push(
        Object.freeze({
          id: obligationId,
          kind: "smt-contract",
          module: modulePath,
          specHash,
          status: "refuted",
          solverMs: run.solverMs,
          counterexample: model,
        }),
      )
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V102",
          severity: "error",
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(proof.module === undefined ? {} : { file: proof.module }),
          message: `Contract postcondition "${obligationId}" refuted by Z3 counterexample.`,
          evidence: [`contract:${proof.id}`, formatCounterexampleEvidence(model)],
          fix: {
            recipe: `Fix handler logic or precondition in ${proof.id} so "${ensuresName}" holds for all inputs.`,
          },
        }),
      )
    } else {
      recordUndecidedZ3(
        obligations,
        diagnostics,
        "smt-contract",
        obligationId,
        modulePath,
        proof.module,
        specHash,
        run,
        "handler",
      )
    }
  }

  return buildSmtRunReport(obligations, diagnostics, solverVersion)
}

function recordUndecidedZ3(
  obligations: DischargedObligation[],
  diagnostics: VerifyDiagnostic[],
  kind: "smt-authz" | "smt-contract",
  obligationId: string,
  modulePath: string,
  file: string | undefined,
  specHash: string,
  run: { readonly status: "unsat" | "sat" | "unknown" | "error"; readonly solverMs: number; readonly error?: string | undefined },
  targetWord: "predicate" | "handler",
): void {
  const status: "unknown" | "error" = run.status === "error" ? "error" : "unknown"
  const ob: {
    id: string
    kind: "smt-authz" | "smt-contract"
    module: string
    specHash: string
    status: "unknown" | "error"
    solverMs: number
    error?: string
  } = {
    id: obligationId,
    kind,
    module: modulePath,
    specHash,
    status,
    solverMs: run.solverMs,
  }
  if (run.error !== undefined) ob.error = run.error
  obligations.push(Object.freeze(ob))
  const baseDiag = {
    code: "NF-V103" as const,
    severity: "error" as const,
    message: `Z3 could not decide "${obligationId}": ${run.error ?? run.status}`,
    evidence: [`obligation:${obligationId}`, `reason:${run.status}`],
    fix: { recipe: `Simplify the ${targetWord} or increase \`verification.z3Rlimit\`.` },
  }
  diagnostics.push(verifyDiagnostic(file === undefined ? baseDiag : { ...baseDiag, file }))
}

function buildSmtRunReport(
  obligations: readonly DischargedObligation[],
  diagnostics: readonly VerifyDiagnostic[],
  solverVersion: string | undefined,
): ProofRunReport {
  const report: {
    ok: boolean
    obligations: readonly DischargedObligation[]
    diagnostics: readonly VerifyDiagnostic[]
    solverVersion?: string
  } = {
    ok: diagnostics.length === 0 && obligations.every((o) => o.status === "proved"),
    obligations: Object.freeze(obligations),
    diagnostics: Object.freeze(diagnostics),
  }
  if (solverVersion !== undefined) report.solverVersion = solverVersion
  return Object.freeze(report)
}
