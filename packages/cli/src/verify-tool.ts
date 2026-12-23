import { sha256Hex } from "@nifrajs/verify-core"
/**
 * `nifra verify` and the L5 formal verification gate.
 *
 * Runs zero-code auto-extraction (`autoExtractProjectProofs`) merged with any explicit
 * `verification.proofs`, checks the verified TypeScript subset, discharges Z3 SMT and bounded
 * model-checking obligations, emits deterministic counterexample replays in `.nifra/replays/`,
 * and emits or validates the canonical `nifra.proof.json` Proof Certificate bound to L3.
 */

import { existsSync } from "node:fs"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { isAbsolute, join, relative, resolve } from "node:path"
import { type FormalVerificationConfig, matchesAssuranceSelector } from "@nifrajs/core/assurance"
import type { CapabilityDefinition } from "@nifrajs/core/capabilities"
import { parseNifraManifest } from "@nifrajs/core/manifest"
import { reflectRoutes } from "@nifrajs/core/reflection"
import { defineReplayFile } from "@nifrajs/core/replay"
import {
  type AssumedBoundaryRecord,
  type AutoExtractCoverage,
  autoExtractProjectProofs,
  type BoundaryAxiom,
  buildProofCertificate,
  type ContractProofDefinition,
  checkVerifiedSubset,
  computeProofCacheKey,
  type DischargedObligation,
  detectTlaPackageVersion,
  type EquivalenceProofDefinition,
  getZ3Version,
  type PolicyProofDefinition,
  type PredictiveProofDefinition,
  type ProofCertificate,
  type ProofCertificateSignature,
  parseProofCertificate,
  parseProofCertificateSignature,
  readCachedProof,
  type SagaProofDefinition,
  type StateMachineDefinition,
  serializeProofCertificate,
  serializeProofCertificateSignature,
  signProofCertificate,
  type TlaModelProofDefinition,
  type VerifiedModuleDigest,
  type VerifyDiagnostic,
  verifyContractProof,
  verifyDiagnostic,
  verifyEquivalenceProof,
  verifyPolicyProof,
  verifyPredictiveCapability,
  verifyProofCertificateSignature,
  verifySaga,
  verifyStateMachine,
  verifyTlaModel,
  writeCachedProof,
} from "@nifrajs/verify"
import { loadAssuranceConfig } from "./assure.ts"
import { type Diagnostic, toSarifLog } from "./diagnostics.ts"
import { DEFAULT_MANIFEST_FILE } from "./manifest-tool.ts"

export const DEFAULT_PROOF_FILE = "nifra.proof.json"

export interface FormalVerificationResult {
  readonly ok: boolean
  readonly obligations: readonly DischargedObligation[]
  readonly verifiedModules: readonly VerifiedModuleDigest[]
  readonly assumedBoundaries: readonly AssumedBoundaryRecord[]
  readonly diagnostics: readonly VerifyDiagnostic[]
  readonly certificate?: ProofCertificate
  readonly certificatePath: string
  readonly signaturePath?: string
  readonly signatureVerified?: boolean
  readonly solverVersion?: string
  /** Auto-extraction coverage summary when zero-code auto-discovery ran. */
  readonly autoCoverage?: AutoExtractCoverage
  /** Relative `.nifra/replays/` paths emitted for refuted proof obligations. */
  readonly replays?: readonly string[]
  /** Number of proof obligations served from `.nifra/proof-cache/`. */
  readonly cacheHits?: number
  /** Structured agent repair payload when `--explain` is requested. */
  readonly explain?: VerifyExplainReport
}

export interface VerifyExplainEntry {
  readonly obligationId: string
  readonly kind: DischargedObligation["kind"]
  readonly module: string
  readonly status: DischargedObligation["status"]
  readonly counterexample?: Readonly<Record<string, string | number | boolean>>
  readonly minimizedTrace?: readonly string[]
  readonly error?: string
  readonly suggestedFixes: readonly string[]
}

export interface VerifyExplainReport {
  readonly ok: boolean
  readonly failingObligations: readonly VerifyExplainEntry[]
  readonly replays: readonly string[]
  readonly readOnlySpecFiles: readonly string[]
  readonly repairCommand: string
}

export interface CollectFormalVerificationOptions {
  readonly config?: string
  readonly source?: unknown
  readonly verification?: FormalVerificationConfig
  /** Capability definitions for `access` and `zone` route selectors, when no config is loaded. */
  readonly capabilities?: readonly CapabilityDefinition[]
  readonly manifestPath?: string
  readonly emitCert?: boolean
  readonly verifyCert?: boolean
  readonly sign?: string
  /** Override zero-code auto-extraction (`true` by default unless `verification.auto === false`). */
  readonly auto?: boolean
  /** Disable reading/writing `.nifra/proof-cache/`. Automatically forced off during `--sign`. */
  readonly noCache?: boolean
  /** Fail with `NF-V302` during `--verify-cert` if recorded solver versions differ from current solvers. */
  readonly strictSolverVersion?: boolean
  /** Git base ref (e.g. `"origin/main"`) for differential equivalence verification (`NF-V105`). */
  readonly diff?: string
  /** Attach a structured agent-repair `VerifyExplainReport` payload. */
  readonly explain?: boolean
  /** Replay a saved `.nifra/replays/verify-*.json` counterexample file. */
  readonly replay?: string
}

/** The definitions a route selector on access, zone or classification reads. */
function capabilityMap(
  definitions: readonly CapabilityDefinition[] | undefined,
): ReadonlyMap<string, CapabilityDefinition> {
  return new Map((definitions ?? []).map((definition) => [definition.id, definition]))
}

function isInsideProject(cwd: string, targetAbs: string): boolean {
  const rel = relative(cwd, targetAbs)
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))
}

function isPolicyProof(value: unknown): value is PolicyProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "policy-proof"
  )
}

function isContractProof(value: unknown): value is ContractProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "contract-proof"
  )
}

function isBoundaryAxiom(value: unknown): value is BoundaryAxiom {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "boundary-axiom"
  )
}

function isStateMachine(value: unknown): value is StateMachineDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "state-machine"
  )
}

function isPredictiveProof(value: unknown): value is PredictiveProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "predictive-ui"
  )
}

function isTlaModelProof(value: unknown): value is TlaModelProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: a non-null object was just established.
    (value as { kind?: unknown }).kind === "tla-model"
  )
}

function isSagaProof(value: unknown): value is SagaProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "saga-proof"
  )
}

function isEquivalenceProof(value: unknown): value is EquivalenceProofDefinition {
  return (
    typeof value === "object" &&
    value !== null &&
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    (value as { kind?: unknown }).kind === "equivalence-proof"
  )
}

/**
 * Minimize a counterexample action trace by removing consecutive duplicate/no-op steps
 * while preserving the first and final violating step.
 */
export function minimizeCounterexampleTrace(trace: readonly string[]): readonly string[] {
  if (trace.length <= 2) return Object.freeze([...trace])
  const out: string[] = []
  for (const step of trace) {
    if (out.length === 0 || out[out.length - 1] !== step) {
      out.push(step)
    }
  }
  return Object.freeze(out)
}

/**
 * Build a structured agent-repair payload (`--explain`) that pairs failing obligations with
 * minimized traces, replay files, and explicit read-only spec guardrails.
 */
export function buildExplainReport(
  result: Pick<FormalVerificationResult, "ok" | "obligations" | "diagnostics" | "replays">,
): VerifyExplainReport {
  const failingObligations: VerifyExplainEntry[] = []
  for (const ob of result.obligations) {
    if (ob.status === "proved") continue
    const matchingDiags = result.diagnostics.filter(
      (d) =>
        d.file === ob.module ||
        d.message.includes(ob.id) ||
        (d.evidence?.some((e) => e.includes(ob.id)) ?? false),
    )
    const suggestedFixes = matchingDiags
      .map((d) => d.fix?.recipe)
      .filter((r): r is string => typeof r === "string" && r.length > 0)
    // TLA reports `actions`, the model checkers `trace`, sagas `schedule`.
    const path = ["actions", "trace", "schedule"]
      .map((field) => ob.counterexample?.[field])
      .find((value): value is string => typeof value === "string")
    const rawActions =
      path !== undefined
        ? path
            .split(/->|>/)
            .map((s) => s.trim())
            .filter((s) => s.length > 0)
        : undefined
    failingObligations.push(
      Object.freeze({
        obligationId: ob.id,
        kind: ob.kind,
        module: ob.module,
        status: ob.status,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(ob.counterexample === undefined ? {} : { counterexample: ob.counterexample }),
        ...(rawActions === undefined
          ? {}
          : { minimizedTrace: minimizeCounterexampleTrace(rawActions) }),
        ...(ob.error === undefined ? {} : { error: ob.error }),
        suggestedFixes: Object.freeze([...new Set(suggestedFixes)]),
      }),
    )
  }

  return Object.freeze({
    ok: result.ok,
    failingObligations: Object.freeze(failingObligations),
    replays: Object.freeze([...(result.replays ?? [])]),
    readOnlySpecFiles: Object.freeze(["nifra.assurance.ts"]),
    repairCommand:
      result.replays !== undefined && result.replays.length > 0
        ? `bunx nifra verify --replay ${result.replays[0]}`
        : "bunx nifra verify --explain --json",
  })
}

export interface ReplayRunResult {
  readonly ok: boolean
  readonly replayPath: string
  readonly obligationId: string
  readonly module?: string
  readonly verification: FormalVerificationResult
}

/**
 * Deterministically re-run formal verification for a saved `.nifra/replays/verify-*.json` file.
 * Validates the replay path stays inside `cwd` before reading.
 */
export async function runVerifyReplay(
  cwd: string,
  replayPath: string,
  options: Omit<CollectFormalVerificationOptions, "replay"> = {},
): Promise<ReplayRunResult> {
  const absReplay = resolve(cwd, replayPath)
  if (!isInsideProject(cwd, absReplay)) {
    throw new Error(`Replay path escapes project root: ${replayPath}`)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const raw = JSON.parse(await readFile(absReplay, "utf8")) as {
    readonly gate?: unknown
    readonly case?: unknown
    readonly meta?: { readonly module?: unknown; readonly "@baseline"?: unknown }
  }
  if (raw.gate !== "verify" || typeof raw.case !== "string") {
    throw new Error(`Invalid verify replay file: ${replayPath}`)
  }
  const recorded = raw.meta?.["@baseline"]
  const diff = typeof recorded === "string" ? recorded : options.diff
  const verification = await collectFormalVerification(cwd, {
    ...options,
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(diff === undefined ? {} : { diff }),
    noCache: true,
  })
  const matching = verification.obligations.find((o) => o.id === raw.case)
  // An obligation that no longer exists was not shown to hold.
  const ok = matching?.status === "proved"
  // The CLI and MCP command report `verification`, so a failed replay has to fail it too.
  const diagnostics =
    matching === undefined
      ? Object.freeze([
          ...verification.diagnostics,
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message: `Replayed obligation "${raw.case}" no longer exists, so it was not shown to hold.`,
          }),
        ])
      : verification.diagnostics
  const reported: FormalVerificationResult = ok
    ? verification
    : Object.freeze({
        ...verification,
        ok: false,
        diagnostics,
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(verification.explain === undefined
          ? {}
          : { explain: Object.freeze({ ...verification.explain, ok: false }) }),
      })
  return Object.freeze({
    ok,
    replayPath,
    obligationId: raw.case,
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(typeof raw.meta?.module === "string" ? { module: raw.meta.module } : {}),
    verification: reported,
  })
}

async function writeCounterexampleReplay(
  cwd: string,
  obligation: DischargedObligation,
  diff: string | undefined,
): Promise<string> {
  const inputsDigest = sha256Hex(
    JSON.stringify({
      id: obligation.id,
      kind: obligation.kind,
      module: obligation.module,
      specHash: obligation.specHash,
      counterexample: obligation.counterexample ?? {},
    }),
  )
  const replay = defineReplayFile({
    gate: "verify",
    case: obligation.id,
    seed: "1",
    inputsDigest,
    meta: {
      kind: obligation.kind,
      module: obligation.module,
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(obligation.counterexample ?? {}),
      // No input can be named `@baseline`, so a counterexample cannot overwrite it.
      ...(diff === undefined ? {} : { "@baseline": diff }),
    },
  })
  const rel = `.nifra/replays/verify-${inputsDigest.slice(0, 16)}.json`
  await mkdir(join(cwd, ".nifra", "replays"), { recursive: true })
  await writeFile(resolve(cwd, rel), `${JSON.stringify(replay, null, 2)}\n`, "utf8")
  return rel
}

/** Run the L5 formal verification pipeline for a project. */
export async function collectFormalVerification(
  cwd: string,
  options: CollectFormalVerificationOptions = {},
): Promise<FormalVerificationResult> {
  let verification = options.verification
  let source = options.source
  let manifestRelPath = options.manifestPath ?? DEFAULT_MANIFEST_FILE
  let manifestSigner:
    | NonNullable<Awaited<ReturnType<typeof loadAssuranceConfig>>["manifest"]>["signer"]
    | undefined

  let definitions: ReadonlyMap<string, CapabilityDefinition> | undefined =
    options.capabilities === undefined ? undefined : capabilityMap(options.capabilities)
  if (verification === undefined && source === undefined) {
    const config = await loadAssuranceConfig(cwd, options.config)
    verification = config.verification
    source = config.source
    definitions = capabilityMap(config.capabilities?.definitions)
    manifestSigner = config.manifest?.signer
    if (config.manifest?.path !== undefined) manifestRelPath = config.manifest.path
  }

  // On unless turned off: one explicit proof must not silently drop every extracted one.
  const autoEnabled = options.auto ?? verification?.auto ?? true
  const effectiveVerification: FormalVerificationConfig = verification ?? { auto: autoEnabled }
  const certificatePath = resolve(cwd, effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE)

  const manualProofs = effectiveVerification.proofs ?? []
  const manualProofIds = new Set<string>(
    manualProofs
      .filter(
        (item): item is { readonly id: string } =>
          typeof item === "object" &&
          item !== null &&
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          typeof (item as { id?: unknown }).id === "string",
      )
      .map((item) => item.id),
  )

  const autoReport = autoEnabled
    ? await autoExtractProjectProofs(cwd, {
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(source === undefined ? {} : { source }),
        existingProofIds: manualProofIds,
        ...(effectiveVerification.modelChecker === undefined
          ? {}
          : { modelChecker: effectiveVerification.modelChecker }),
        ...(effectiveVerification.excludeInvariants === undefined
          ? {}
          : { excludeInvariants: effectiveVerification.excludeInvariants }),
        ...(effectiveVerification.allowCrossTenantQueries === undefined
          ? {}
          : { allowCrossTenantQueries: effectiveVerification.allowCrossTenantQueries }),
        ...(options.diff === undefined ? {} : { diffBaseRef: options.diff }),
      })
    : undefined

  // SQL tenant-scope obligations are not proof entries, so they are counted apart.
  const nothingExtracted =
    autoReport === undefined ||
    (autoReport.proofs.length === 0 && autoReport.sqlScope.obligations.length === 0)
  if (verification === undefined && nothingExtracted) {
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([]),
      verifiedModules: Object.freeze([]),
      assumedBoundaries: Object.freeze([]),
      diagnostics: Object.freeze([
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "nifra.assurance.ts declares no `verification` config and zero-code auto-extraction found no verifiable obligations.",
          evidence: ["missing:verification-config"],
          fix: {
            recipe:
              "Add a pure backend guard, schema-typed route, UI transition/predictive capability, or a `verification: { include: [...], proofs: [...] }` block in nifra.assurance.ts.",
          },
        }),
      ]),
      certificatePath,
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
      ...(autoReport === undefined ? {} : { autoCoverage: autoReport.coverage }),
    })
  }

  const diagnostics: VerifyDiagnostic[] = []
  const verifiedModules: VerifiedModuleDigest[] = []
  const obligations: DischargedObligation[] = []
  const assumedBoundaries: AssumedBoundaryRecord[] = []
  let solverVersion: string | undefined

  const boundaryIds = new Set<string>()
  for (const item of [
    ...(effectiveVerification.boundaries ?? []),
    ...(autoReport?.inferredBoundaries ?? []),
  ]) {
    if (!isBoundaryAxiom(item) || boundaryIds.has(item.id)) continue
    boundaryIds.add(item.id)
    assumedBoundaries.push(
      Object.freeze({
        id: item.id,
        module: item.module ?? "<inline>",
        runtimeSchemaEnforced: item.validateOutput !== undefined,
        assumptions: item.assumptions,
      }),
    )
  }

  if (!isInsideProject(cwd, certificatePath)) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: `Proof Certificate path escapes project root: ${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`,
        evidence: ["path-escape:certificatePath"],
      }),
    )
  }

  // 1. AST subset check + module hashing (deduplicate by canonical relative path; manual includes require directive)
  const includeMap = new Map<
    string,
    {
      readonly fileSpec: string
      readonly absPath: string
      requireDirective: boolean
      skipPureSubset: boolean
    }
  >()
  for (const fileSpec of effectiveVerification.include ?? []) {
    const absPath = resolve(cwd, fileSpec)
    const key = isInsideProject(cwd, absPath)
      ? relative(cwd, absPath).replaceAll("\\", "/")
      : fileSpec
    includeMap.set(key, { fileSpec, absPath, requireDirective: true, skipPureSubset: false })
  }
  const addAutoInclude = (fileSpec: string, skipPureSubset: boolean) => {
    const absPath = resolve(cwd, fileSpec)
    const key = isInsideProject(cwd, absPath)
      ? relative(cwd, absPath).replaceAll("\\", "/")
      : fileSpec
    if (!includeMap.has(key)) {
      includeMap.set(key, { fileSpec, absPath, requireDirective: false, skipPureSubset })
    }
  }
  for (const fileSpec of autoReport?.includedModules ?? []) addAutoInclude(fileSpec, false)
  for (const fileSpec of autoReport?.tlaModules ?? []) addAutoInclude(fileSpec, true)

  for (const { fileSpec, absPath, requireDirective, skipPureSubset } of includeMap.values()) {
    const relPath = relative(cwd, absPath).replaceAll("\\", "/")
    if (!isInsideProject(cwd, absPath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file: fileSpec,
          message: `Verified module path escapes project root: ${fileSpec}`,
          evidence: ["path-escape:include"],
        }),
      )
      continue
    }
    if (!existsSync(absPath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V001",
          severity: "error",
          file: relPath,
          message: `Verified module not found: ${relPath}`,
          evidence: [`missing:${relPath}`],
        }),
      )
      continue
    }
    const content = await readFile(absPath, "utf8")
    if (!skipPureSubset) {
      const subset = checkVerifiedSubset(relPath, content, {
        requireDirective,
        allowedBoundaries: boundaryIds,
      })
      diagnostics.push(...subset.diagnostics)
    }
    verifiedModules.push(Object.freeze({ path: relPath, sha256: sha256Hex(content) }))
  }

  // 2. Discharge Z3 SMT + frontend state-machine & predictive UI obligations
  const z3Opts = {
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(effectiveVerification.z3Rlimit === undefined
      ? {}
      : { rlimit: effectiveVerification.z3Rlimit }),
    ...(effectiveVerification.timeoutMs === undefined
      ? {}
      : { timeoutMs: effectiveVerification.timeoutMs }),
  }
  const mcOpts = {
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(effectiveVerification.maxStates === undefined
      ? {}
      : { maxStates: effectiveVerification.maxStates }),
  }
  // Merge static Drizzle SQL tenant-scope checks from auto-extraction (Track 2B)
  if (autoReport !== undefined) {
    obligations.push(...autoReport.sqlScope.obligations)
    diagnostics.push(...autoReport.sqlScope.diagnostics)
  }

  let usedSmt = false
  let usedModelChecker = false
  let usedTla = false
  let tlaVersion: string | undefined
  let cacheHits = 0
  const useCache = options.noCache !== true && options.sign === undefined
  const moduleHashByPath = new Map(verifiedModules.map((m) => [m.path, m.sha256]))
  const provedRoutes = new Set<string>()
  const allProofs: readonly unknown[] = [...manualProofs, ...(autoReport?.proofs ?? [])]

  type CachedProofReport = {
    readonly ok: boolean
    readonly obligations: readonly DischargedObligation[]
    readonly diagnostics: readonly VerifyDiagnostic[]
    readonly solverVersion?: string
    readonly tlaVersion?: string
  }
  const runWithCache = async (
    proofId: string,
    kind: DischargedObligation["kind"],
    moduleRel: string | undefined,
    engineKey: string,
    solverOptions: Readonly<Record<string, string | number | boolean>>,
    specSeed: string,
    execute: () => Promise<CachedProofReport>,
  ): Promise<CachedProofReport> => {
    if (!useCache) return execute()
    const version =
      engineKey === "z3-equivalence" ? await getZ3Version() : detectTlaPackageVersion()
    if (version === undefined) return execute()
    const key = computeProofCacheKey({
      obligationId: proofId,
      kind,
      specHash: sha256Hex(specSeed),
      moduleSha256:
        (moduleRel !== undefined ? moduleHashByPath.get(moduleRel) : undefined) ?? "inline",
      solverEngine: engineKey,
      solverVersion: version,
      solverOptions,
    })
    const cached = await readCachedProof(cwd, key)
    if (cached !== undefined && cached.status === "proved") {
      cacheHits += 1
      return Object.freeze({
        ok: true,
        obligations: Object.freeze([cached]),
        diagnostics: Object.freeze([]),
        ...(engineKey === "z3-equivalence" ? { solverVersion: version } : { tlaVersion: version }),
      })
    }
    const fresh = await execute()
    if (fresh.ok && fresh.obligations.length === 1 && fresh.obligations[0]?.status === "proved") {
      await writeCachedProof(cwd, key, fresh.obligations[0])
    }
    return fresh
  }

  for (const item of allProofs) {
    if (isPolicyProof(item) || isContractProof(item)) {
      usedSmt = true
      const report = isPolicyProof(item)
        ? await verifyPolicyProof(item, z3Opts)
        : await verifyContractProof(item, z3Opts)
      if (report.solverVersion !== undefined) solverVersion = report.solverVersion
      if (report.ok && item.route !== undefined) {
        provedRoutes.add(`${item.route.method.toUpperCase()} ${item.route.path}`)
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isStateMachine(item)) {
      usedModelChecker = true
      const report = verifyStateMachine(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isPredictiveProof(item)) {
      usedModelChecker = true
      const report = verifyPredictiveCapability(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isSagaProof(item)) {
      usedModelChecker = true
      const report = verifySaga(item, mcOpts)
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isEquivalenceProof(item)) {
      usedSmt = true
      const report = await runWithCache(
        item.id,
        "smt-equivalence",
        item.module,
        "z3-equivalence",
        z3Opts,
        JSON.stringify([item.id, item.domain, String(item.before), String(item.after)]),
        () => verifyEquivalenceProof(item, z3Opts),
      )
      if ("solverVersion" in report && typeof report.solverVersion === "string") {
        solverVersion = report.solverVersion
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else if (isTlaModelProof(item)) {
      usedTla = true
      const tlaOpts = {
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(effectiveVerification.maxStates === undefined
          ? {}
          : { maxStoredValues: effectiveVerification.maxStates }),
        ...(effectiveVerification.timeoutMs === undefined
          ? {}
          : { timeoutMs: effectiveVerification.timeoutMs }),
      }
      const report = await runWithCache(
        item.id,
        "tla-model",
        item.module,
        "tla-ts",
        tlaOpts,
        JSON.stringify([
          item.fileName,
          item.source,
          Object.entries(item.files ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
          item.deadlock ?? false,
          item.maxStoredValues ?? null,
          item.maxHeapObjects ?? null,
          item.timeoutMs ?? null,
        ]),
        () => verifyTlaModel(item, tlaOpts),
      )
      if ("tlaVersion" in report && typeof report.tlaVersion === "string") {
        tlaVersion = report.tlaVersion
      }
      obligations.push(...report.obligations)
      diagnostics.push(...report.diagnostics)
    } else {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "Unrecognized proof entry in `verification.proofs` (expected policy, contract, state-machine, predictive-ui, or saga proof).",
          evidence: ["invalid:verification.proofs"],
        }),
      )
    }
  }

  // SQL tenant-scope obligations are not proof entries, but they are obligations.
  if (allProofs.length === 0 && obligations.length === 0) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: "No formal proof obligations configured or auto-discovered.",
        evidence: ["empty:verification.proofs"],
        fix: {
          recipe:
            "Register at least one proof in `verification.proofs` or export verifiable guards/state machines.",
        },
      }),
    )
  }

  // Emit deterministic counterexample replay artifacts in `.nifra/replays/` for coding agents
  const replays: string[] = []
  for (const obligation of obligations) {
    if (obligation.status === "refuted" && obligation.counterexample !== undefined) {
      try {
        replays.push(await writeCounterexampleReplay(cwd, obligation, options.diff))
      } catch {
        // Replay emission is best-effort when running in read-only directories.
      }
    }
  }

  if ((effectiveVerification.requireRouteProofs?.length ?? 0) > 0) {
    if (source === undefined) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "`verification.requireRouteProofs` is configured, but no app `source` was provided to reflect routes.",
          evidence: ["missing:assurance.source"],
        }),
      )
    } else if (
      definitions === undefined &&
      effectiveVerification.requireRouteProofs!.some(
        (selector) => selector.access !== undefined || selector.zone !== undefined,
      )
    ) {
      // Without them the selector matches no route, and every route would pass unchecked.
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message:
            "`verification.requireRouteProofs` selects by `access` or `zone`, but no capability definitions were provided.",
          evidence: ["missing:capability-definitions"],
        }),
      )
    } else {
      for (const route of reflectRoutes(source)) {
        const required = effectiveVerification.requireRouteProofs!.some((selector) =>
          matchesAssuranceSelector(route, selector, definitions),
        )
        if (!required) continue
        const routeKey = `${route.method.toUpperCase()} ${route.path}`
        if (!provedRoutes.has(routeKey)) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message: `Route ${routeKey} matches \`verification.requireRouteProofs\` but has no discharged policy or contract proof.`,
              evidence: [`uncovered-route:${routeKey}`],
              fix: {
                recipe: `Bind a \`definePolicyProof\` or \`defineContractProof\` with \`route: { method: "${route.method}", path: "${route.path}" }\` in \`verification.proofs\`.`,
              },
            }),
          )
        }
      }
    }
  }

  // 3. Build / emit / sign / verify Proof Certificate bound to L3 manifest
  let certificate: ProofCertificate | undefined
  let signaturePath: string | undefined
  let signatureVerified: boolean | undefined
  const manifestAbs = resolve(cwd, manifestRelPath)
  const shouldEmit = options.emitCert === true || options.sign !== undefined
  const canBuildCert =
    diagnostics.length === 0 &&
    obligations.length > 0 &&
    obligations.every((o) => o.status === "proved")

  if (canBuildCert && existsSync(manifestAbs)) {
    const manifest = await parseNifraManifest(await readFile(manifestAbs, "utf8"), manifestAbs)
    certificate = buildProofCertificate({
      manifestContentHash: manifest.contentHash,
      solvers: {
        // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
        ...(usedSmt
          ? {
              smt: {
                engine: "z3",
                version: solverVersion ?? "unknown",
                seed: 1,
                rlimit: effectiveVerification.z3Rlimit ?? 500_000,
              },
            }
          : {}),
        ...(usedModelChecker || usedTla
          ? {
              modelChecker: {
                engine: usedTla ? (usedModelChecker ? "nifra-bmc+tla-ts" : "tla-ts") : "nifra-bmc",
                version: usedTla ? (tlaVersion ?? "tla-ts") : "1.0.0",
                maxStates: effectiveVerification.maxStates ?? 50_000,
              },
            }
          : {}),
      },
      verifiedModules,
      obligations,
      assumedBoundaries,
    })

    let signature: ProofCertificateSignature | undefined
    if (options.sign !== undefined) {
      const signerFactory = effectiveVerification.signer ?? manifestSigner
      if (signerFactory === undefined) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message:
              "--sign requires verification.signer or manifest.signer in nifra.assurance.ts; keep private keys behind that KMS/HSM callback.",
            evidence: ["missing:verification.signer"],
            fix: {
              recipe:
                "Configure `verification.signer` (or `manifest.signer`) in nifra.assurance.ts.",
            },
          }),
        )
      } else {
        try {
          const signer = await signerFactory(options.sign)
          signature = await signProofCertificate(certificate, signer)
        } catch (err) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message: err instanceof Error ? err.message : String(err),
              evidence: [`sign:${options.sign}`],
            }),
          )
        }
      }
    }

    // A failed signer writes neither file, so the previous certificate and signature stay a pair.
    if (shouldEmit && (options.sign === undefined || signature !== undefined)) {
      await writeFile(certificatePath, `${serializeProofCertificate(certificate)}\n`, "utf8")
    }
    if (signature !== undefined) {
      signaturePath = `${certificatePath}.sig`
      await writeFile(signaturePath, `${serializeProofCertificateSignature(signature)}\n`, "utf8")
    }
  } else if ((shouldEmit || options.verifyCert === true) && !existsSync(manifestAbs)) {
    diagnostics.push(
      verifyDiagnostic({
        code: "NF-V301",
        severity: "error",
        message: `L3 manifest missing (${manifestRelPath}) - run \`nifra manifest emit\` before emitting or verifying a Proof Certificate.`,
        evidence: [`missing:${manifestRelPath}`],
        fix: { recipe: "Emit the L3 route manifest first.", command: "bunx nifra manifest emit" },
      }),
    )
  }

  if (options.verifyCert === true && diagnostics.length === 0) {
    if (!existsSync(certificatePath)) {
      diagnostics.push(
        verifyDiagnostic({
          code: "NF-V301",
          severity: "error",
          message: `Proof Certificate missing (${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}) - run \`nifra verify --emit-cert\`.`,
          evidence: [`missing:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`],
          fix: {
            recipe: "Emit the L5 Proof Certificate.",
            command: "bunx nifra verify --emit-cert",
          },
        }),
      )
    } else if (certificate !== undefined) {
      try {
        const recorded = parseProofCertificate(
          await readFile(certificatePath, "utf8"),
          certificatePath,
        )
        if (recorded.manifestContentHash !== certificate.manifestContentHash) {
          diagnostics.push(
            verifyDiagnostic({
              code: "NF-V301",
              severity: "error",
              message:
                "Proof Certificate is stale - L3 manifest hash changed since proof was emitted.",
              evidence: [
                `cert:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`,
                `expected:${certificate.manifestContentHash}`,
              ],
              fix: {
                recipe: "Re-emit the L5 Proof Certificate.",
                command: "bunx nifra verify --emit-cert",
              },
            }),
          )
        } else {
          const recordedModules = new Map(recorded.verifiedModules.map((m) => [m.path, m.sha256]))
          for (const mod of verifiedModules) {
            if (recordedModules.get(mod.path) !== mod.sha256) {
              diagnostics.push(
                verifyDiagnostic({
                  code: "NF-V301",
                  severity: "error",
                  file: mod.path,
                  message: `Proof Certificate is stale - verified module ${mod.path} changed.`,
                  evidence: [`module:${mod.path}`, `expected:${mod.sha256}`],
                  fix: {
                    recipe: "Re-emit the L5 Proof Certificate.",
                    command: "bunx nifra verify --emit-cert",
                  },
                }),
              )
            }
          }
          if (recorded.verifiedModules.length !== verifiedModules.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - verified module set changed since proof was emitted.",
                evidence: [
                  `recordedModules:${recorded.verifiedModules.length}`,
                  `currentModules:${verifiedModules.length}`,
                ],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          }
          const recordedObligations = new Map(
            recorded.obligations.map((o) => [
              o.id,
              `${o.kind}:${o.module}:${o.specHash}:${o.status}`,
            ]),
          )
          if (recorded.obligations.length !== certificate.obligations.length) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - obligation set changed since proof was emitted.",
                evidence: [
                  `recordedObligations:${recorded.obligations.length}`,
                  `currentObligations:${certificate.obligations.length}`,
                ],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          } else {
            for (const ob of certificate.obligations) {
              const key = `${ob.kind}:${ob.module}:${ob.specHash}:${ob.status}`
              if (recordedObligations.get(ob.id) !== key) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    file: ob.module,
                    message: `Proof Certificate is stale - proof obligation "${ob.id}" changed since proof was emitted.`,
                    evidence: [`obligation:${ob.id}`, `expected:${ob.specHash}`],
                    fix: {
                      recipe: "Re-emit the L5 Proof Certificate.",
                      command: "bunx nifra verify --emit-cert",
                    },
                  }),
                )
              }
            }
          }
          if (options.strictSolverVersion === true) {
            const recSmt = recorded.solvers.smt?.version
            const curSmt = certificate.solvers.smt?.version
            if (recSmt !== curSmt) {
              diagnostics.push(
                verifyDiagnostic({
                  code: "NF-V302",
                  severity: "error",
                  message: `Strict solver version mismatch for SMT solver: certificate recorded "${recSmt ?? "none"}", current is "${curSmt ?? "none"}".`,
                  evidence: [`recorded-smt:${recSmt ?? "none"}`, `current-smt:${curSmt ?? "none"}`],
                  fix: {
                    recipe:
                      "Pin the exact Z3 version in CI or re-emit nifra.proof.json with the upgraded solver.",
                    command: "bunx nifra verify --emit-cert",
                  },
                }),
              )
            }
            const recMc = recorded.solvers.modelChecker?.version
            const curMc = certificate.solvers.modelChecker?.version
            if (recMc !== curMc) {
              diagnostics.push(
                verifyDiagnostic({
                  code: "NF-V302",
                  severity: "error",
                  message: `Strict solver version mismatch for model checker: certificate recorded "${recMc ?? "none"}", current is "${curMc ?? "none"}".`,
                  evidence: [`recorded-mc:${recMc ?? "none"}`, `current-mc:${curMc ?? "none"}`],
                  fix: {
                    recipe:
                      "Pin the exact model-checker version in CI or re-emit nifra.proof.json.",
                    command: "bunx nifra verify --emit-cert",
                  },
                }),
              )
            }
          }
          if (
            JSON.stringify(recorded.assumedBoundaries) !==
            JSON.stringify(certificate.assumedBoundaries)
          ) {
            diagnostics.push(
              verifyDiagnostic({
                code: "NF-V301",
                severity: "error",
                message:
                  "Proof Certificate is stale - assumedBoundaries changed since proof was emitted.",
                evidence: ["drift:assumedBoundaries"],
                fix: {
                  recipe: "Re-emit the L5 Proof Certificate.",
                  command: "bunx nifra verify --emit-cert",
                },
              }),
            )
          }

          if (diagnostics.length === 0) {
            const sidecarPath = `${certificatePath}.sig`
            const sidecarRel = `${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}.sig`
            if (!existsSync(sidecarPath)) {
              if (effectiveVerification.requireSignature === true) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    message: `Proof Certificate signature missing (${sidecarRel}) - run \`nifra verify --emit-cert --sign <key-ref>\`.`,
                    evidence: [`missing:${sidecarRel}`],
                    fix: {
                      recipe: "Sign the L5 Proof Certificate with an operator Ed25519 key.",
                      command: "bunx nifra verify --emit-cert --sign <key-ref>",
                    },
                  }),
                )
              }
            } else {
              const signature = parseProofCertificateSignature(
                await readFile(sidecarPath, "utf8"),
                sidecarPath,
              )
              if (signature.contentHash !== recorded.contentHash) {
                diagnostics.push(
                  verifyDiagnostic({
                    code: "NF-V301",
                    severity: "error",
                    message: `Proof Certificate signature (${sidecarRel}) does not match the recorded certificate contentHash.`,
                    evidence: [`sig:${sidecarRel}`, `expected:${recorded.contentHash}`],
                    fix: {
                      recipe: "Re-sign the L5 Proof Certificate.",
                      command: "bunx nifra verify --emit-cert --sign <key-ref>",
                    },
                  }),
                )
              } else if (effectiveVerification.publicKey === undefined) {
                if (effectiveVerification.requireSignature === true) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message:
                        "verification.requireSignature is true, but nifra.assurance.ts declares no verification.publicKey resolver.",
                      evidence: ["missing:verification.publicKey"],
                      fix: {
                        recipe: "Configure `verification.publicKey` in nifra.assurance.ts.",
                      },
                    }),
                  )
                }
              } else {
                const publicKey = await effectiveVerification.publicKey(signature.keyId)
                const valid = await verifyProofCertificateSignature(recorded, signature, publicKey)
                if (!valid) {
                  diagnostics.push(
                    verifyDiagnostic({
                      code: "NF-V301",
                      severity: "error",
                      message: `Proof Certificate Ed25519 signature verification failed for keyId "${signature.keyId}".`,
                      evidence: [`sig:${sidecarRel}`, `keyId:${signature.keyId}`],
                      fix: {
                        recipe: "Re-sign the L5 Proof Certificate with the trusted operator key.",
                        command: "bunx nifra verify --emit-cert --sign <key-ref>",
                      },
                    }),
                  )
                } else {
                  signaturePath = sidecarPath
                  signatureVerified = true
                }
              }
            }
          }
        }
      } catch (err) {
        diagnostics.push(
          verifyDiagnostic({
            code: "NF-V301",
            severity: "error",
            message: err instanceof Error ? err.message : String(err),
            evidence: [`cert:${effectiveVerification.certificatePath ?? DEFAULT_PROOF_FILE}`],
          }),
        )
      }
    }
  }

  const baseResult: FormalVerificationResult = Object.freeze({
    ok:
      diagnostics.length === 0 &&
      obligations.length > 0 &&
      obligations.every((o) => o.status === "proved"),
    obligations: Object.freeze(obligations),
    verifiedModules: Object.freeze(verifiedModules),
    assumedBoundaries: Object.freeze(assumedBoundaries),
    diagnostics: Object.freeze(diagnostics),
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(certificate === undefined ? {} : { certificate }),
    certificatePath,
    ...(signaturePath === undefined ? {} : { signaturePath }),
    ...(signatureVerified === undefined ? {} : { signatureVerified }),
    ...(solverVersion === undefined ? {} : { solverVersion }),
    ...(autoReport === undefined ? {} : { autoCoverage: autoReport.coverage }),
    ...(replays.length === 0 ? {} : { replays: Object.freeze(replays) }),
    ...(cacheHits === 0 ? {} : { cacheHits }),
  })

  if (options.explain === true) {
    return Object.freeze({
      ...baseResult,
      explain: buildExplainReport(baseResult),
    })
  }
  return baseResult
}

export interface RunVerifyOptions extends CollectFormalVerificationOptions {
  readonly json?: boolean
  readonly sarif?: boolean
}

export function renderFormalVerification(
  result: FormalVerificationResult,
  options: { readonly emitCert?: boolean | undefined; readonly sign?: string | undefined } = {},
): readonly string[] {
  const lines: string[] = []
  for (const obligation of result.obligations) {
    const mark = obligation.status === "proved" ? "✓" : "✗"
    lines.push(`${mark} [${obligation.kind}] ${obligation.id} (${obligation.solverMs}ms)`)
  }
  for (const diag of result.diagnostics) {
    const loc =
      diag.file !== undefined
        ? ` (${diag.file}${diag.line !== undefined ? `:${diag.line}` : ""})`
        : ""
    lines.push(`✗ ${diag.code}${loc}: ${diag.message}`)
    if (diag.evidence !== undefined && diag.evidence.length > 0) {
      lines.push(`    evidence: ${diag.evidence.join(" | ")}`)
    }
  }
  if (result.autoCoverage !== undefined) {
    const c = result.autoCoverage
    lines.push(
      `[nifra] auto-extracted: ${c.autoProofCount} proof(s) (${c.pureModulesFound}/${c.modulesScanned} pure modules, ${c.routesAutoProved}/${c.routesDiscovered} routes, ${c.stateMachinesAutoProved} UI state machines, ${c.predictiveCapabilitiesAutoProved} predictive capabilities)`,
    )
  }
  if (result.replays !== undefined && result.replays.length > 0) {
    lines.push(`[nifra] counterexample replay(s): ${result.replays.join(", ")}`)
  }
  if (result.cacheHits !== undefined && result.cacheHits > 0) {
    lines.push(`[nifra] proof cache hits: ${result.cacheHits}`)
  }
  if (result.explain !== undefined && result.explain.failingObligations.length > 0) {
    lines.push(
      `[nifra] explain: ${result.explain.failingObligations.length} failing obligation(s); do not modify: ${result.explain.readOnlySpecFiles.join(", ")}`,
    )
    lines.push(`[nifra] repair replay command: ${result.explain.repairCommand}`)
  }
  if ((options.emitCert === true || options.sign !== undefined) && result.ok) {
    lines.push(`[nifra] emitted Proof Certificate: ${result.certificatePath}`)
    if (result.signaturePath !== undefined) {
      lines.push(`[nifra] signed Proof Certificate: ${result.signaturePath}`)
    }
  }
  if (result.signatureVerified === true && result.signaturePath !== undefined) {
    lines.push(`[nifra] verified Proof Certificate signature: ${result.signaturePath}`)
  }
  lines.push(
    result.ok
      ? `[nifra] formal verification passed (${result.obligations.length} obligations proved)`
      : `[nifra] formal verification failed (${result.diagnostics.length} diagnostic(s))`,
  )
  return lines
}

/** CLI entry point for `nifra verify`. */
export async function runVerify(cwd: string, options: RunVerifyOptions = {}): Promise<boolean> {
  const result = await collectFormalVerification(cwd, options)
  if (options.sarif === true) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    console.log(JSON.stringify(toSarifLog(result.diagnostics as readonly Diagnostic[]), null, 2))
  } else if (options.json === true) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    for (const line of renderFormalVerification(result, {
      emitCert: options.emitCert,
      sign: options.sign,
    })) {
      console.log(line)
    }
  }
  return result.ok
}
