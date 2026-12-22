/**
 * `nifra levels` - the verification ladder, computed from gates that already exist:
 *
 *   L0 typed contract      - `nifra check` passes (compiler-enforced frontend↔backend contract)
 *   L1 route assurance     - `nifra.assurance.ts` present and every route satisfies its policy
 *   L2 capability lockfile - capability/effect assurance passes and the lockfile is in sync
 *   L3 route manifest      - the emitted manifest hash-verifies and matches the current app
 *   L4 invariant-tested    - every route passes through an explicitly isolated executor
 *   L5 formally verified   - AST subset + Z3/model-checker proofs + Proof Certificate bound to L3
 *
 * A level counts only when every level below it holds - the ladder is cumulative, so "L5" is one
 * honest word for a whole posture. Levels are computed, never self-declared.
 */

import { existsSync } from "node:fs"
import { resolve } from "node:path"
import {
  type AssuranceReport,
  type AssuredRoute,
  applyInvariantSetup,
  type InvariantSetupResult,
  type InvariantsConfig,
} from "@nifrajs/core/assurance"
import { snapshotCapabilities } from "@nifrajs/core/capabilities"
import { buildNifraManifest, parseNifraManifest } from "@nifrajs/core/manifest"
import {
  type AdversarialContractOptions,
  type ContractTestApp,
  runAdversarialContract,
} from "@nifrajs/testing"
import { RESPONSE_CONTRACT_BASELINE_HINT, responseContractGaps } from "./assure.ts"
import {
  type CapabilityProjectReport,
  diffCapabilitySnapshots,
  parseCapabilityLockfile,
} from "./capabilities-tool.ts"
import { DEFAULT_MANIFEST_FILE } from "./manifest-tool.ts"
import { VERIFICATION_GATES, type VerificationGate } from "./verification-gates.ts"

export interface VerificationLevelStatus {
  readonly level: number
  readonly name: string
  readonly ok: boolean
  /** Why the level does not hold - a gate failure or a missing prerequisite. Empty when ok. */
  readonly reasons: readonly string[]
  /** L4 only: the `"METHOD /path"` witnesses `invariants.setup` returned, when it returned any. */
  readonly setupWitnesses?: readonly string[]
}

export interface VerificationLevelsResult {
  /** Highest level whose whole ladder holds; -1 when even L0 fails. */
  readonly achieved: number
  readonly levels: readonly VerificationLevelStatus[]
  /** Response/error runtime enforcement is reported separately from the cumulative L0-L5 ladder. */
  readonly responseContracts: ResponseContractStatus
}

export interface ResponseContractStatus {
  readonly declared: number
  readonly enforced: number
  readonly warnOnly: number
  readonly typedOnly: number
  readonly status: "none" | "partial" | "enforced"
  readonly reasons: readonly string[]
}

export interface CollectLevelsOptions {
  readonly config?: string
  /** Deterministic seed for the L4 invariant run. Default 1. */
  readonly seed?: number
  /** Run the requested prefix when collecting evidence for a proof plan. */
  readonly throughLevel?: VerificationGate["level"]
}

/** Compute the ladder. Each level is evaluated independently, then gated on the levels below. */
export async function collectVerificationLevels(
  cwd: string,
  options: CollectLevelsOptions = {},
): Promise<VerificationLevelsResult> {
  // The ladder is the fullest view over the one project verification: L0 is the check view, L1/L2 read
  // the route-assurance + capability evidence the same collector already computed (no second walk), and
  // only the ladder-specific L3 (manifest) and L4 (invariants) are evaluated here.
  const { collectProjectVerification } = await import("./verification.ts")
  const verification = await collectProjectVerification(
    cwd,
    (() => {
      const obj: { maxDiagnostics: number; config?: string } = {
        maxDiagnostics: 5,
      }
      if (options.config !== undefined) obj.config = options.config
      return obj
    })(),
  )
  const [typed, route, capabilities, manifest, invariants, formal] = VERIFICATION_GATES
  const through = options.throughLevel ?? formal.level
  const statuses: LevelStatusDraft[] = []

  // L0 - typed contract (`nifra check`).
  const check = await verification.check()
  statuses.push({
    level: typed.level,
    name: typed.name,
    ok: check.ok && check.typecheck === "pass",
    reasons:
      check.typecheck === "skipped"
        ? [`typecheck skipped: ${check.typecheckNote ?? "no compiler result"}`]
        : check.ok && check.typecheck === "pass"
          ? []
          : check.diagnostics.map((d) => `${d.rule}: ${d.message}`).slice(0, 5),
  })
  if (through === typed.level) return finalize(statuses, verification.routeAssurance?.routes ?? [])

  // L1-L4 all hang off the assurance config; without it the ladder stops at L0 by definition.
  if (verification.config === undefined) {
    const reason =
      verification.configError instanceof Error
        ? verification.configError.message
        : String(verification.configError)
    for (const { level, name } of VERIFICATION_GATES.slice(1, through + 1)) {
      statuses.push({ level, name, ok: false, reasons: [reason] })
    }
    return finalize(statuses, [])
  }
  const config = verification.config

  // L1 - route assurance.
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to AssuranceReport per upstream guard/contract
  const assurance = verification.routeAssurance as AssuranceReport
  statuses.push({
    level: route.level,
    name: route.name,
    ok: assurance.ok,
    reasons: assurance.findings.map((f) => f.message).slice(0, 5),
  })
  if (through === route.level) return finalize(statuses, assurance.routes)

  // L2 - capability assurance + lockfile in sync.
  const l2Reasons: string[] = []
  const capabilityReport = verification.capability?.report
  if (config.capabilities === undefined) {
    l2Reasons.push("nifra.assurance.ts declares no capabilities policy")
  } else {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to CapabilityProjectReport per upstream guard/contract
    const project = verification.capability as CapabilityProjectReport
    if (!project.report.ok) {
      l2Reasons.push(...project.report.findings.map((f) => f.message).slice(0, 5))
    }
    const lockfilePath = resolve(cwd, config.capabilities.lockfile ?? "capabilities.lock.json")
    if (!existsSync(lockfilePath)) {
      l2Reasons.push(`capability lockfile missing (${lockfilePath})`)
    } else if (project.report.ok) {
      const recorded = parseCapabilityLockfile(await Bun.file(lockfilePath).text(), lockfilePath)
      const drift = diffCapabilitySnapshots(recorded, snapshotCapabilities(project.report))
      if (drift.length > 0) l2Reasons.push(...drift.slice(0, 5))
    }
  }
  statuses.push({
    level: capabilities.level,
    name: capabilities.name,
    ok: l2Reasons.length === 0,
    reasons: l2Reasons,
  })
  if (through === capabilities.level) return finalize(statuses, assurance.routes)

  // L3 - emitted manifest hash-verifies AND matches the current app.
  const l3Reasons: string[] = []
  const manifestPath = resolve(cwd, config.manifest?.path ?? DEFAULT_MANIFEST_FILE)
  if (!existsSync(manifestPath)) {
    l3Reasons.push(`manifest missing (${manifestPath}) - run \`nifra manifest emit\``)
  } else {
    try {
      const recorded = await parseNifraManifest(await Bun.file(manifestPath).text(), manifestPath)
      if (assurance.ok && (capabilityReport === undefined || capabilityReport.ok)) {
        const current = await buildNifraManifest(
          (() => {
            const obj: {
              capabilities?: import("@nifrajs/core/capabilities").CapabilityAssuranceReport
              assurance: AssuranceReport
              evidence?: import("@nifrajs/core/evidence").ProjectEvidenceSnapshot
              source: unknown
            } = {
              source: config.source,
              assurance,
            }
            if (verification.evidence !== undefined) obj.evidence = verification.evidence
            if (capabilityReport !== undefined) obj.capabilities = capabilityReport
            return obj
          })(),
        )
        if (current.contentHash !== recorded.contentHash) {
          l3Reasons.push("manifest is stale - the app changed since it was emitted")
        }
      } else {
        l3Reasons.push("manifest cannot be validated while assurance is failing")
      }
    } catch (err) {
      l3Reasons.push(err instanceof Error ? err.message : String(err))
    }
  }
  statuses.push({
    level: manifest.level,
    name: manifest.name,
    ok: l3Reasons.length === 0,
    reasons: l3Reasons,
  })
  if (through === manifest.level) return finalize(statuses, assurance.routes)

  // L4 - contract-generated invariants against an explicitly isolated executor.
  const l4 =
    config.invariants === undefined
      ? {
          reasons: [
            "no isolated invariant executor configured - add `invariants.executor` in nifra.assurance.ts",
          ],
          setupWitnesses: [],
        }
      : await runInvariants(config.source, config.invariants, options.seed ?? 1)
  const l4Status: LevelStatusDraft = {
    level: invariants.level,
    name: invariants.name,
    ok: l4.reasons.length === 0,
    reasons: l4.reasons,
  }
  if (l4.setupWitnesses.length > 0) l4Status.setupWitnesses = l4.setupWitnesses
  statuses.push(l4Status)
  if (through === invariants.level) return finalize(statuses, assurance.routes)

  // L5 - formal verification (verifiable TS subset + Z3/model-checker proofs + Proof Certificate).
  const l5Reasons: string[] = []
  const { collectFormalVerification } = await import("./verify-tool.ts")
  const l5 = await collectFormalVerification(cwd, {
    source: config.source,
    capabilities: config.capabilities?.definitions ?? [],
    // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
    ...(config.verification === undefined ? {} : { verification: config.verification }),
    ...(config.manifest?.path === undefined ? {} : { manifestPath: config.manifest.path }),
    verifyCert: true,
  })
  if (!l5.ok) {
    l5Reasons.push(...l5.diagnostics.map((d) => `${d.code}: ${d.message}`).slice(0, 5))
    // A failed result may carry no diagnostic; the level still does not hold.
    if (l5Reasons.length === 0) l5Reasons.push("formal verification did not pass")
  }
  statuses.push({
    level: formal.level,
    name: formal.name,
    ok: l5Reasons.length === 0,
    reasons: l5Reasons,
  })

  return finalize(statuses, assurance.routes)
}

interface LevelStatusDraft {
  level: number
  name: string
  ok: boolean
  reasons: string[]
  setupWitnesses?: readonly string[]
}

/**
 * Run L4 against the configured target. `setup` runs once, before the runner generates its first
 * case, so the witnesses and prepareRequest it returns reach every case; its `teardown` runs once the
 * run ends - after a failure too, a malformed setup result included.
 */
async function runInvariants(
  source: unknown,
  invariants: InvariantsConfig,
  seed: number,
): Promise<{ reasons: string[]; setupWitnesses: readonly string[] }> {
  const reasons: string[] = []
  let provisioned: InvariantSetupResult | undefined
  let setupWitnesses: readonly string[] = []
  try {
    let run = invariants
    if (invariants.setup !== undefined) {
      try {
        provisioned = (await invariants.setup()) ?? undefined
      } catch (error) {
        throw new Error(`invariants.setup failed: ${messageOf(error)}`)
      }
      const applied = applyInvariantSetup(invariants, provisioned)
      run = applied.invariants
      setupWitnesses = applied.setupWitnesses
    }
    const executor = run.executor
    if (executor === undefined) {
      throw new Error(
        "no invariant executor: invariants.setup returned none and invariants.executor is not set",
      )
    }
    const runOptions: Record<string, unknown> = {}
    for (const name of INVARIANT_RUN_OPTIONS) {
      if (run[name] !== undefined) runOptions[name] = run[name]
    }
    const options: AdversarialContractOptions = {
      seed,
      runtimes: [{ name: "isolated", fetch: executor }],
      expectedValidationStatuses: [400, 422],
      requireCoverage: true,
    }
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ContractTestApp, per upstream guard/contract
    const report = await runAdversarialContract(source as ContractTestApp, {
      ...options,
      ...runOptions,
    })
    if (!report.ok) {
      reasons.push(
        ...report.failures
          .slice(0, 5)
          .map(
            (failure) =>
              `${failure.runtime}: ${failure.id} - ${failure.message} (replay seed ${failure.replay.seed})`,
          ),
      )
      reasons.push(
        ...report.gaps
          .slice(0, Math.max(0, 5 - reasons.length))
          .map(
            (gap) =>
              `${gap.route ?? "contract"}${gap.target ? ` ${gap.target}` : ""}: ${gap.message}`,
          ),
      )
    }
  } catch (error) {
    reasons.push(messageOf(error))
  } finally {
    if (typeof provisioned?.teardown === "function") {
      try {
        await provisioned.teardown()
      } catch (error) {
        reasons.push(`invariants teardown failed: ${messageOf(error)}`)
      }
    }
  }
  return { reasons, setupWitnesses }
}

const INVARIANT_RUN_OPTIONS = [
  "witnesses",
  "prepareRequest",
  "isRejected",
  "include",
  "maxMutationsPerInput",
] as const

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

function finalize(
  statuses: readonly LevelStatusDraft[],
  routes: readonly AssuredRoute[],
): VerificationLevelsResult {
  // Cumulative: the achieved level is the last rung with every rung below it also holding.
  let achieved = -1
  for (const status of statuses) {
    if (!status.ok) break
    achieved = status.level
  }
  const declared = routes.filter((route) => route.responseContract !== undefined)
  const enforced = declared.filter((route) => route.responseContract === "enforce").length
  const warnOnly = declared.filter((route) => route.responseContract === "warn").length
  const typedOnly = declared.filter((route) => route.responseContract === "unchecked").length
  const gaps = responseContractGaps(routes)
  const responseContracts: ResponseContractStatus = {
    declared: declared.length,
    enforced,
    warnOnly,
    typedOnly,
    status:
      declared.length === 0 ? "none" : typedOnly === 0 && warnOnly === 0 ? "enforced" : "partial",
    reasons:
      declared.length === 0
        ? ["no response/error schemas declared"]
        : [
            ...(gaps.typedOnlyReason === undefined ? [] : [gaps.typedOnlyReason]),
            ...(gaps.warnOnlyReason === undefined ? [] : [gaps.warnOnlyReason]),
            ...(typedOnly + warnOnly > 0 ? [RESPONSE_CONTRACT_BASELINE_HINT] : []),
          ],
  }
  return Object.freeze({
    achieved,
    levels: Object.freeze(
      statuses.map((status) =>
        Object.freeze({ ...status, reasons: Object.freeze([...status.reasons]) }),
      ),
    ),
    responseContracts: Object.freeze({
      ...responseContracts,
      reasons: Object.freeze([...responseContracts.reasons]),
    }),
  })
}

/** CLI entry: print the ladder (or JSON) and return whether the requested floor is met. */
export async function runLevels(
  cwd: string,
  options: CollectLevelsOptions & { readonly json?: boolean; readonly min?: number } = {},
): Promise<boolean> {
  const result = await collectVerificationLevels(cwd, options)
  if (options.json === true) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    for (const status of result.levels) {
      const mark = status.ok ? "✓" : "✗"
      console.log(`${mark} L${status.level} ${status.name}`)
      for (const reason of status.reasons) console.log(`    - ${reason}`)
      if (status.setupWitnesses !== undefined) {
        console.log(`    witnesses from setup: ${status.setupWitnesses.join(", ")}`)
      }
    }
    console.log(
      `[nifra] response contracts: ${result.responseContracts.status} (${result.responseContracts.enforced} enforced, ${result.responseContracts.warnOnly} warn-only, ${result.responseContracts.typedOnly} typed-only)`,
    )
    for (const reason of result.responseContracts.reasons) console.log(`    - ${reason}`)
    console.log(
      result.achieved < 0
        ? "[nifra] verification level: none (L0 failing)"
        : `[nifra] verification level: L${result.achieved}`,
    )
  }
  const min = options.min ?? 0
  return result.achieved >= min
}
