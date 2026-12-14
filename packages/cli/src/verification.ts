/**
 * One project verification, four commands. `nifra check`, `nifra assure`, `nifra levels`, and
 * `nifra capabilities` are not separate audits - they are renderings of the same reflected project: the
 * typed-contract scan, the route-assurance evaluation, and the static capability provenance. Historically
 * each command re-derived the slice it needed, so a caller had to know which command ran which policy (and
 * `levels` paid for the capability walk twice). `collectProjectVerification` runs each underlying policy
 * exactly once and hands back a single value; the commands become thin formatters over subsets of it -
 * `check`/`assure`/`levels` read their view directly, and `capabilities snapshot`/`check` read the same
 * capability report before writing or diffing the lockfile.
 *
 * The typed-contract check is the one heavy pass (source walk + optional `tsc`), and `nifra assure`
 * never needs it, so it is exposed as a lazily-invoked `check()` rather than computed up front.
 */

import { existsSync } from "node:fs"
import { resolve } from "node:path"
import {
  type AssuranceConfig,
  type AssuranceReport,
  evaluateRouteAssurance,
} from "@nifrajs/core/assurance"
import {
  type ProjectEvidenceSnapshot,
  reflectedRoutesFromEvidence,
  snapshotProjectEvidence,
} from "@nifrajs/core/evidence"
import { type BackendEvidenceProvider, NIFRA_BACKEND_EVIDENCE } from "@nifrajs/core/mount"
import {
  type CapabilityProjectReport,
  collectCapabilityProjectReport,
} from "./capabilities-tool.ts"
import { type CheckResult, collectCheckResult } from "./check.ts"
import { createCheckTimer } from "./check-timings.ts"

export interface CollectProjectVerificationOptions {
  /** Assurance config path, default `nifra.assurance.ts`. Honored by the assurance + levels views. */
  readonly config?: string
  /** A config already loaded by the caller, avoiding a second cache-busted import. */
  readonly preloaded?: { readonly config: AssuranceConfig } | { readonly error: unknown }
  /** Skip the `tsc` pass in the check view (the agent inner-loop mode). */
  readonly lintsOnly?: boolean
  readonly incremental?: boolean
  readonly timings?: boolean
  /** Cancels the check view's typecheck. */
  readonly signal?: AbortSignal
  /** Cap the check view's diagnostics (the `levels` L0 and MCP paths set this). */
  readonly maxDiagnostics?: number
}

export interface ProjectVerification {
  readonly cwd: string
  /** Whether `nifra.assurance.ts` (or the requested `config` path) exists. */
  readonly assuranceConfigPresent: boolean
  /** The loaded assurance config, when it loaded cleanly. */
  readonly config?: AssuranceConfig
  /** The error from loading/evaluating the config, if any; the assurance views surface or throw it. */
  readonly configError?: unknown
  /** `evaluateRouteAssurance` over the config's source + policy. Present whenever {@link config} is. */
  readonly routeAssurance?: AssuranceReport
  /** Static capability provenance, when the config declares a capabilities policy. */
  readonly capability?: CapabilityProjectReport
  /** Canonical token-only route/schema/assurance/capability facts shared by offline projections. */
  readonly evidence?: ProjectEvidenceSnapshot
  /**
   * The typed-contract check (scanners + typecheck + the assurance-fed capability/manifest diagnostics).
   * Lazy and memoized: `nifra assure` never calls it, so that command pays nothing for the source walk.
   */
  check(): Promise<CheckResult>
}

function evidenceProviderOf(source: unknown): BackendEvidenceProvider | undefined {
  if ((typeof source !== "object" && typeof source !== "function") || source === null)
    return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
  const provider = (source as { [NIFRA_BACKEND_EVIDENCE]?: unknown })[NIFRA_BACKEND_EVIDENCE]
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to BackendEvidenceProvider per upstream guard/contract
  return typeof provider === "function" ? (provider as BackendEvidenceProvider) : undefined
}

/**
 * Run each verification policy once and return the unified value. The config is loaded (and reflected)
 * a single time; the resulting route-assurance + capability evidence is both returned for the assurance
 * views and fed into the check view, so nothing is computed twice.
 */
export async function collectProjectVerification(
  cwd: string,
  options: CollectProjectVerificationOptions = {},
): Promise<ProjectVerification> {
  const timer = options.timings === true ? createCheckTimer() : undefined
  const started = performance.now()
  const { loadAssuranceConfig, DEFAULT_ASSURANCE_CONFIG } = await import("./assure.ts")
  const configPath = resolve(cwd, options.config ?? DEFAULT_ASSURANCE_CONFIG)
  const assuranceConfigPresent = existsSync(configPath)

  let config: AssuranceConfig | undefined
  let configError: unknown
  let routeAssurance: AssuranceReport | undefined
  let capability: CapabilityProjectReport | undefined
  let evidence: ProjectEvidenceSnapshot | undefined
  // One try mirrors `check`'s single catch: any failure to load or reflect the config becomes the
  // `configError` each view then renders in its own idiom (a diagnostic, a throw, a failed rung).
  try {
    if (options.preloaded !== undefined) {
      if ("config" in options.preloaded) config = options.preloaded.config
      else throw options.preloaded.error
    } else {
      config = await loadAssuranceConfig(cwd, options.config)
    }
    const composedProvider = evidenceProviderOf(config.source)
    const composedEvidence =
      composedProvider === undefined ? undefined : await composedProvider.call(config.source)
    if (composedEvidence === undefined) {
      routeAssurance = evaluateRouteAssurance(
        config.source,
        config.policy,
        (() => {
          const obj: {
            definitions?: readonly import("@nifrajs/core/capabilities").CapabilityDefinition[]
          } = {}
          if (config.capabilities !== undefined) obj.definitions = config.capabilities.definitions
          return obj
        })(),
      )
      if (config.capabilities !== undefined) {
        capability = await collectCapabilityProjectReport(cwd, config.source, config.capabilities)
      }
      evidence = snapshotProjectEvidence(
        config.source,
        (() => {
          const obj: {
            capabilities?: import("@nifrajs/core/capabilities").CapabilityAssuranceReport
            assurance?: AssuranceReport
          } = {}
          if (routeAssurance !== undefined) obj.assurance = routeAssurance
          if (capability !== undefined) obj.capabilities = capability.report
          return obj
        })(),
      )
    } else {
      const reflectedRoutes = reflectedRoutesFromEvidence(composedEvidence)
      routeAssurance = evaluateRouteAssurance(
        config.source,
        config.policy,
        (() => {
          const obj: {
            routes: readonly import("@nifrajs/core/reflection").ReflectedRoute[]
            definitions?: readonly import("@nifrajs/core/capabilities").CapabilityDefinition[]
          } = {
            routes: reflectedRoutes,
          }
          if (config.capabilities !== undefined) obj.definitions = config.capabilities.definitions
          return obj
        })(),
      )
      const mounts = composedEvidence.mounts ?? []
      if (config.capabilities !== undefined) {
        capability = await collectCapabilityProjectReport(cwd, config.source, config.capabilities, {
          routes: reflectedRoutes,
          mounts,
        })
      }
      evidence = snapshotProjectEvidence(
        config.source,
        (() => {
          const obj: {
            capabilities?: import("@nifrajs/core/capabilities").CapabilityAssuranceReport
            assurance?: AssuranceReport
            routes: readonly import("@nifrajs/core/reflection").ReflectedRoute[]
            mounts: readonly import("@nifrajs/core/reflection").ReflectedMount[]
          } = {
            routes: reflectedRoutes,
            mounts,
          }
          if (routeAssurance !== undefined) obj.assurance = routeAssurance
          if (capability !== undefined) obj.capabilities = capability.report
          return obj
        })(),
      )
    }
  } catch (error) {
    configError = error
    config = undefined
    routeAssurance = undefined
    capability = undefined
  }
  timer?.record("assurance", started)

  // The check view's assurance inputs. Fed to `check()` only when no custom config path was requested,
  // so `nifra check` (which always reads the default `nifra.assurance.ts`) and `levels` L0 keep reading
  // exactly the config they read before; a `--config` override stays a route-assurance/levels concern.
  const checkContext: {
    evidence?: ProjectEvidenceSnapshot
    capability?: CapabilityProjectReport
    routeAssurance?: AssuranceReport
    error?: unknown
    config?: AssuranceConfig
    present: boolean
  } = {
    present: assuranceConfigPresent,
  }
  if (config !== undefined) checkContext.config = config
  if (configError !== undefined) checkContext.error = configError
  if (routeAssurance !== undefined) checkContext.routeAssurance = routeAssurance
  if (capability !== undefined) checkContext.capability = capability
  if (evidence !== undefined) checkContext.evidence = evidence

  let checkResult: Promise<CheckResult> | undefined
  return Object.freeze(
    (() => {
      const obj: {
        check: () => Promise<CheckResult>
        evidence?: ProjectEvidenceSnapshot
        capability?: CapabilityProjectReport
        routeAssurance?: AssuranceReport
        configError?: unknown
        config?: AssuranceConfig
        cwd: string
        assuranceConfigPresent: boolean
      } = {
        cwd,
        assuranceConfigPresent,
        check(): Promise<CheckResult> {
          checkResult ??= collectCheckResult(
            cwd,
            (() => {
              const obj: {
                assurance?: {
                  evidence?: ProjectEvidenceSnapshot
                  capability?: CapabilityProjectReport
                  routeAssurance?: AssuranceReport
                  error?: unknown
                  config?: AssuranceConfig
                  present: boolean
                }
                maxDiagnostics?: number
                signal?: AbortSignal
                timer?: {
                  record(phase: string, started: number): void
                  measure<T>(phase: string, run: () => T | Promise<T>): Promise<T>
                  snapshot(): import("./check-timings.ts").CheckTimings
                }
                lintsOnly: boolean
                incremental: boolean
              } = {
                lintsOnly: options.lintsOnly ?? false,
                incremental: options.incremental ?? false,
              }
              if (!(timer === undefined)) obj.timer = timer
              if (options.signal !== undefined) obj.signal = options.signal
              if (options.maxDiagnostics !== undefined) obj.maxDiagnostics = options.maxDiagnostics
              if (options.config === undefined) obj.assurance = checkContext
              return obj
            })(),
          )
          return checkResult
        },
      }
      if (config !== undefined) obj.config = config
      if (configError !== undefined) obj.configError = configError
      if (routeAssurance !== undefined) obj.routeAssurance = routeAssurance
      if (capability !== undefined) obj.capability = capability
      if (evidence !== undefined) obj.evidence = evidence
      return obj
    })(),
  )
}
