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
  destructuredKeys,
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
  // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
  readonly guard: (...args: any[]) => boolean
  /** Named invariants taking `(domain, allowed)` (or `(...domainArgs, allowed)`). */
  // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
  readonly invariants: Readonly<Record<string, (...args: any[]) => boolean>>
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
  // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
  readonly requires?: (...args: any[]) => boolean
  /** Pure handler function computing a scalar or record output from input. */
  // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
  readonly handler: (...args: any[]) => unknown
  /** Named postconditions taking `(input, result)` (or `(...inputArgs, result)`). */
  // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
  readonly ensures: Readonly<Record<string, (...args: any[]) => boolean>>
}

export interface ContractProofInput extends Omit<ContractProofDefinition, "kind" | "ensures"> {
  readonly ensures: // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
    | ((...args: any[]) => boolean)
    // biome-ignore lint/suspicious/noExplicitAny: the parameters follow the domain's keys; `never` would type every inline callback's arguments as `never`.
    | Readonly<Record<string, (...args: any[]) => boolean>>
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
  // `({ count }) => …` has the arity of a positional one-key proof, but names keys of the domain.
  const named = fn.length === 1 ? destructuredKeys(fn) : undefined
  const takesRecord = named?.every((key) => domainKeys.includes(key)) === true
  if (fn.length === positionalCount && !takesRecord) {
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
  try {
    return await dischargePolicy(proof, options)
  } catch (error) {
    return uncompilable("smt-authz", proof, error)
  }
}

async function dischargePolicy(
  proof: PolicyProofDefinition,
  options: SmtRunOptions,
): Promise<ProofRunReport> {
  const flat = flattenDomain(proof.domain)
  const keys = Object.keys(proof.domain)
  const modulePath = proof.module ?? "<inline>"
  const obligations: DischargedObligation[] = []
  const diagnostics: VerifyDiagnostic[] = []
  let solverVersion: string | undefined

  const guardArgs = domainArgsFor(proof.guard, keys, flat.env)
  const guardSafety: string[] = []
  const guardVal = compileFunctionToSmt(proof.guard, guardArgs, guardSafety)
  if (guardVal.kind !== "expr") {
    throw new Error(`verifyPolicyProof(${proof.id}): guard must return a boolean`)
  }

  const invariantTasks = Object.entries(proof.invariants).map(async ([invName, invFn]) => {
    const obligationId = `${proof.id}#${invName}`
    const invArgs = domainArgsFor(invFn, keys, flat.env, { kind: "expr", smt: "__allowed" })
    const safety = [...guardSafety]
    const invVal = compileFunctionToSmt(invFn, invArgs, safety)
    if (invVal.kind !== "expr") {
      throw new Error(`verifyPolicyProof(${obligationId}): invariant must return a boolean`)
    }

    const smtBody = [
      ...flat.declarations,
      `(declare-const __allowed Bool)`,
      ...flat.constraints,
      `(assert (= __allowed ${guardVal.smt}))`,
      `(assert (not ${allOf([invVal.smt, ...safety])}))`,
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
    if (
      baseParamVal?.kind !== "record" ||
      baseParamVal.fields[rule.field] === undefined ||
      rule.order.length < 2
    ) {
      // A rule that checks nothing must not pass for one that was proved.
      recordUnusableRule(obligations, diagnostics, proof, rule, modulePath)
      continue
    }
    for (let i = 0; i + 1 < rule.order.length; i++) {
      const lowRole = rule.order[i]!
      const highRole = rule.order[i + 1]!
      const invName = `roleMonotonicity_${lowRole}_to_${highRole}`
      const obligationId = `${proof.id}#${invName}`
      const lowEnv = new Map(flat.env)
      lowEnv.set(rule.param, {
        kind: "record",
        fields: {
          ...baseParamVal.fields,
          [rule.field]: { kind: "expr", smt: JSON.stringify(lowRole) },
        },
      })
      const highEnv = new Map(flat.env)
      highEnv.set(rule.param, {
        kind: "record",
        fields: {
          ...baseParamVal.fields,
          [rule.field]: { kind: "expr", smt: JSON.stringify(highRole) },
        },
      })
      const safety: string[] = []
      const lowGuard = compileFunctionToSmt(
        proof.guard,
        domainArgsFor(proof.guard, keys, lowEnv),
        safety,
      )
      const highGuard = compileFunctionToSmt(
        proof.guard,
        domainArgsFor(proof.guard, keys, highEnv),
        safety,
      )
      if (lowGuard.kind !== "expr" || highGuard.kind !== "expr") continue

      const smtBody = [
        ...flat.declarations,
        ...flat.constraints,
        safety.length === 0
          ? `(assert (and ${lowGuard.smt} (not ${highGuard.smt})))`
          : `(assert (or (and ${lowGuard.smt} (not ${highGuard.smt})) (not ${allOf(safety)})))`,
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
  try {
    return await dischargeContract(proof, options)
  } catch (error) {
    return uncompilable("smt-contract", proof, error)
  }
}

async function dischargeContract(
  proof: ContractProofDefinition,
  options: SmtRunOptions,
): Promise<ProofRunReport> {
  const flat = flattenDomain(proof.input)
  const keys = Object.keys(proof.input)
  const modulePath = proof.module ?? "<inline>"
  const obligations: DischargedObligation[] = []
  const diagnostics: VerifyDiagnostic[] = []
  let solverVersion: string | undefined

  let precondSmt: string | undefined
  const inputSafety: string[] = []
  if (proof.requires !== undefined) {
    const preVal = compileFunctionToSmt(
      proof.requires,
      domainArgsFor(proof.requires, keys, flat.env),
      inputSafety,
    )
    if (preVal.kind !== "expr") {
      throw new Error(`verifyContractProof(${proof.id}): requires must return a boolean`)
    }
    precondSmt = preVal.smt
  }

  const resultVal = compileFunctionToSmt(
    proof.handler,
    domainArgsFor(proof.handler, keys, flat.env),
    inputSafety,
  )

  const results = await Promise.all(
    Object.entries(proof.ensures).map(async ([ensuresName, ensuresFn]) => {
      const obligationId = `${proof.id}#${ensuresName}`
      const safety = [...inputSafety]
      const ensuresVal = compileFunctionToSmt(
        ensuresFn,
        domainArgsFor(ensuresFn, keys, flat.env, resultVal),
        safety,
      )
      if (ensuresVal.kind !== "expr") {
        throw new Error(`verifyContractProof(${obligationId}): postcondition must return a boolean`)
      }

      const smtBody = [
        ...flat.declarations,
        ...flat.constraints,
        ...(precondSmt === undefined ? [] : [`(assert ${precondSmt})`]),
        `(assert (not ${allOf([ensuresVal.smt, ...safety])}))`,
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

/** A predicate outside the compiler's subset is that proof's error, not the end of the run. */
function uncompilable(
  kind: "smt-authz" | "smt-contract",
  proof: { readonly id: string; readonly module?: string },
  error: unknown,
): ProofRunReport {
  const cause = error instanceof Error ? error.message : String(error)
  const message = `Proof "${proof.id}" could not be compiled: ${cause}`
  return buildSmtRunReport(
    [
      Object.freeze({
        id: proof.id,
        kind,
        module: proof.module ?? "<inline>",
        specHash: sha256(message),
        status: "error",
        solverMs: 0,
        error: message,
      }),
    ],
    [
      verifyDiagnostic({
        code: "NF-V103",
        severity: "error",
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(proof.module === undefined ? {} : { file: proof.module }),
        message,
        evidence: [`proof:${proof.id}`],
      }),
    ],
    undefined,
  )
}

const allOf = (conditions: readonly string[]): string =>
  conditions.length === 1 ? conditions.join("") : `(and ${conditions.join(" ")})`

function recordUnusableRule(
  obligations: DischargedObligation[],
  diagnostics: VerifyDiagnostic[],
  proof: PolicyProofDefinition,
  rule: { readonly param: string; readonly field: string },
  modulePath: string,
): void {
  const obligationId = `${proof.id}#monotonicity_${rule.param}.${rule.field}`
  const message = `Monotonicity rule "${obligationId}" checks nothing: the domain has no "${rule.param}.${rule.field}", or its order has fewer than two values.`
  obligations.push(
    Object.freeze({
      id: obligationId,
      kind: "smt-authz",
      module: modulePath,
      specHash: sha256(message),
      status: "error",
      solverMs: 0,
      error: message,
    }),
  )
  diagnostics.push(
    verifyDiagnostic({
      code: "NF-V103",
      severity: "error",
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(proof.module === undefined ? {} : { file: proof.module }),
      message,
      evidence: [`obligation:${obligationId}`],
      fix: {
        recipe: "Name a param and field the domain declares, with at least two ordered values.",
      },
    }),
  )
}

function recordUndecidedZ3(
  obligations: DischargedObligation[],
  diagnostics: VerifyDiagnostic[],
  kind: "smt-authz" | "smt-contract",
  obligationId: string,
  modulePath: string,
  file: string | undefined,
  specHash: string,
  run: {
    readonly status: "unsat" | "sat" | "unknown" | "error"
    readonly solverMs: number
    readonly error?: string | undefined
  },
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
