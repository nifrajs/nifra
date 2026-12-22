/**
 * Phase 3: Zero-code UI formal proof extraction.
 *
 * Automatically synthesizes bounded model-checking obligations for UI correctness without
 * requiring manual `defineStateMachine` or `definePredictiveProof` declarations:
 *   1. Predictive UI (`defineAgentCapability` with `predict` + `reconcile` in pure modules, or
 *      pure frontend `predictX` / `applyXServer` / `reconcileX` triples) -> `verifyPredictiveCapability`
 *   2. Frontend state machines (`*Transition` / `*Reducer` over a string-literal event union)
 *      -> `verifyStateMachine` with built-in safety and liveness invariants
 */

import {
  type AnyProofDefinition,
  definePredictiveProof,
  defineStateMachine,
  type StateMachineLivenessRule,
} from "@nifrajs/verify-core"
import type { DiscoveredProject } from "./discover.ts"
import { createModuleImporter } from "./import-cache.ts"

export interface UiExtractResult {
  readonly proofs: readonly AnyProofDefinition[]
  readonly includedModules: readonly string[]
  readonly stateMachinesAutoProved: number
  readonly predictiveCapabilitiesAutoProved: number
  readonly skipped: readonly string[]
}

const TRANSITION_FN_RE = /(?:Transition|Reducer)$/
const AUTH_CACHE_FIELD_RE = /(?:tenant|user|cache|session|token|email)/i
const NON_NEGATIVE_FIELD_RE = /(?:count|total|quantity|balance|remaining|size|length)/i

function defaultValueForType(typeText: string): unknown {
  const cleaned = typeText.replace(/^readonly\s+/, "").trim()
  if (cleaned === "boolean") return false
  if (cleaned === "number") return 0
  if (cleaned === "string") return ""
  if (cleaned.endsWith("[]") || cleaned.startsWith("Array<") || cleaned.startsWith("readonly ")) {
    return []
  }
  return undefined
}

function synthesizeInitialState(
  fields: Readonly<Record<string, string>>,
): Record<string, unknown> | undefined {
  const state: Record<string, unknown> = {}
  for (const [key, typeText] of Object.entries(fields)) {
    const val = defaultValueForType(typeText)
    if (val === undefined) return undefined
    state[key] = val
  }
  return Object.keys(state).length === 0 ? undefined : state
}

function synthesizeActionsForInterface(
  fields: Readonly<Record<string, string>>,
  limit = 2,
): readonly Record<string, unknown>[] {
  const entries = Object.entries(fields)
  if (entries.length === 0) return []
  const candidates: Array<readonly [string, readonly unknown[]]> = []
  for (const [key, typeText] of entries) {
    const cleaned = typeText.replace(/^readonly\s+/, "").trim()
    if (cleaned === "number") candidates.push([key, [1, 2]])
    else if (cleaned === "boolean") candidates.push([key, [false, true]])
    else if (cleaned === "string") candidates.push([key, ["a", "b"]])
    else return []
  }
  let combos: Record<string, unknown>[] = [{}]
  for (const [key, values] of candidates) {
    const next: Record<string, unknown>[] = []
    for (const combo of combos) {
      for (const value of values) {
        next.push({ ...combo, [key]: value })
        if (next.length >= limit) break
      }
      if (next.length >= limit) break
    }
    combos = next
  }
  return combos
}

function buildUiStateMachineProperties(fields: Readonly<Record<string, string>>): {
  readonly invariants: Readonly<Record<string, (state: Record<string, unknown>) => boolean>>
  readonly liveness: readonly StateMachineLivenessRule<Record<string, unknown>>[]
} {
  const invariants: Record<string, (state: Record<string, unknown>) => boolean> = {}
  const liveness: StateMachineLivenessRule<Record<string, unknown>>[] = []

  const hasAuth = fields.authenticated === "boolean"
  const hasSubmitting = fields.submitting === "boolean"
  const hasLoading = fields.loading === "boolean"

  if (hasAuth && hasSubmitting) {
    invariants.noUnauthSubmit = (s) => !(Boolean(s.submitting) && !s.authenticated)
  }
  if (hasAuth && hasLoading) {
    invariants.noUnauthLoad = (s) => !(Boolean(s.loading) && !s.authenticated)
  }
  if (hasAuth) {
    for (const [field, typeText] of Object.entries(fields)) {
      if (
        typeText.replace(/^readonly\s+/, "").trim() === "string" &&
        AUTH_CACHE_FIELD_RE.test(field)
      ) {
        invariants[`${field}ClearedOnSignOut`] = (s) => Boolean(s.authenticated) || s[field] === ""
      }
    }
  }

  addNonNegativeInvariants(fields, invariants)

  if (hasSubmitting) {
    liveness.push({
      name: "submittingAlwaysSettles",
      from: (s) => Boolean(s.submitting),
      canReach: (s) => !s.submitting,
    })
  }
  if (hasLoading) {
    liveness.push({
      name: "loadingAlwaysSettles",
      from: (s) => Boolean(s.loading),
      canReach: (s) => !s.loading,
    })
  }

  return { invariants, liveness }
}

/**
 * Automatically extract UI state-machine and predictive-UI model-checking obligations from
 * discovered frontend modules and exported `@nifrajs/webmcp` capabilities.
 */
export interface UiExtractOptions {
  /** Auto-inferred invariant names to exclude (e.g. `["noPrototypePollution"]`). */
  readonly excludeInvariants?: readonly string[]
}

export async function extractUiProofs(
  project: DiscoveredProject,
  options: UiExtractOptions = {},
): Promise<UiExtractResult> {
  const excludeSet = new Set<string>(options.excludeInvariants ?? [])
  const proofs: AnyProofDefinition[] = []
  const includedModules = new Set<string>()
  const skipped: string[] = []
  let stateMachinesAutoProved = 0
  let predictiveCapabilitiesAutoProved = 0
  const importModuleSafe = createModuleImporter(project)

  const frontendPureModules = project.pureModules.filter((mod) => mod.target === "frontend")

  // 1. Auto-extract UI state machines from pure frontend modules
  for (const mod of frontendPureModules) {
    const candidates = mod.exportedFunctions.filter(
      (fn) =>
        !fn.isAsync &&
        fn.params.length === 2 &&
        (TRANSITION_FN_RE.test(fn.name) ||
          (fn.params[0]?.typeText !== undefined &&
            mod.interfaces[fn.params[0].typeText] !== undefined &&
            fn.params[1]?.typeText !== undefined &&
            mod.typeAliases[fn.params[1].typeText]?.stringLiterals !== undefined)),
    )
    if (candidates.length === 0) continue

    const loaded = await importModuleSafe(mod.absPath)
    if (loaded === undefined) {
      skipped.push(`${mod.relPath}: could not import module for UI state-machine extraction`)
      continue
    }

    for (const fnMeta of candidates) {
      const fnVal = loaded[fnMeta.name]
      if (typeof fnVal !== "function") continue
      const stateType = fnMeta.params[0]?.typeText
      const eventType = fnMeta.params[1]?.typeText
      if (stateType === undefined || eventType === undefined) continue
      const stateIface = mod.interfaces[stateType]
      const events = mod.typeAliases[eventType]?.stringLiterals
      if (stateIface === undefined || events === undefined || events.length === 0) continue

      const initial = synthesizeInitialState(stateIface.fields)
      if (initial === undefined) continue

      const built = buildUiStateMachineProperties(stateIface.fields)
      const invariants = without(built.invariants, excludeSet)
      const liveness = built.liveness.filter((rule) => !excludeSet.has(rule.name))
      if (Object.keys(invariants).length === 0 && liveness.length === 0) continue

      includedModules.add(mod.relPath)
      stateMachinesAutoProved += 1
      proofs.push(
        defineStateMachine({
          id: `auto.ui.state-machine.${mod.relPath.replace(/\.tsx?$/, "").replaceAll("/", ".")}.${fnMeta.name}`,
          module: mod.relPath,
          initial,
          events,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          transition: fnVal as (
            state: Record<string, unknown>,
            event: string,
          ) => Record<string, unknown>,
          invariants,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(liveness.length === 0 ? {} : { liveness }),
        }),
      )
    }
  }

  // 2. Auto-extract Predictive UI proofs from pure `predictX` / `applyXServer` / `reconcileX` triples
  for (const mod of frontendPureModules) {
    const predictFns = mod.exportedFunctions.filter(
      (fn) => !fn.isAsync && fn.name.startsWith("predict") && fn.params.length === 2,
    )
    if (predictFns.length === 0) continue

    const loaded = await importModuleSafe(mod.absPath)
    if (loaded === undefined) continue

    for (const predictMeta of predictFns) {
      const stem = predictMeta.name.slice("predict".length)
      if (stem.length === 0) continue
      const applyName = `apply${stem}Server`
      const reconcileName = `reconcile${stem}`
      const predictFn = loaded[predictMeta.name]
      const applyFn = loaded[applyName]
      const reconcileFn = loaded[reconcileName]
      if (
        typeof predictFn !== "function" ||
        typeof applyFn !== "function" ||
        typeof reconcileFn !== "function"
      ) {
        continue
      }

      const stateType = predictMeta.params[0]?.typeText
      const actionType = predictMeta.params[1]?.typeText
      if (stateType === undefined || actionType === undefined) continue
      const stateIface = mod.interfaces[stateType]
      const actionIface = mod.interfaces[actionType]
      if (stateIface === undefined || actionIface === undefined) continue

      const initialState = synthesizeInitialState(stateIface.fields)
      const actions = synthesizeActionsForInterface(actionIface.fields, 2)
      if (initialState === undefined || actions.length === 0) continue

      const invariants: Record<string, (state: Record<string, unknown>) => boolean> = {}
      addNonNegativeInvariants(stateIface.fields, invariants)
      const kept = without(invariants, excludeSet)

      includedModules.add(mod.relPath)
      predictiveCapabilitiesAutoProved += 1
      proofs.push(
        definePredictiveProof({
          id: `auto.ui.predictive.${mod.relPath.replace(/\.tsx?$/, "").replaceAll("/", ".")}.${stem.toLowerCase()}`,
          module: mod.relPath,
          initialState,
          actions,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          predict: predictFn as (
            state: Record<string, unknown>,
            input: Record<string, unknown>,
          ) => Record<string, unknown>,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          applyServer: applyFn as (
            state: Record<string, unknown>,
            input: Record<string, unknown>,
          ) => { readonly state: Record<string, unknown>; readonly output: unknown },
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          reconcile: reconcileFn as (ctx: {
            readonly previous: Record<string, unknown>
            readonly input: Record<string, unknown>
            readonly output: unknown
          }) => Record<string, unknown>,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(Object.keys(kept).length === 0 ? {} : { invariants: kept }),
        }),
      )
    }
  }

  // 3. A `defineAgentCapability` predictor has no server model beside it. Deriving one from the
  // predictor proves only that the predictor agrees with itself, so none is claimed.
  for (const mod of project.modules) {
    for (const exportName of mod.exportedCapabilities) {
      skipped.push(
        `${mod.relPath}#${exportName}: no authoritative server model - declare definePredictiveProof with applyServer to verify convergence`,
      )
    }
  }

  return Object.freeze({
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze([...includedModules].sort()),
    stateMachinesAutoProved,
    predictiveCapabilitiesAutoProved,
    skipped: Object.freeze(skipped),
  })
}

function without<T>(
  rules: Readonly<Record<string, T>>,
  excluded: ReadonlySet<string>,
): Record<string, T> {
  return Object.fromEntries(Object.entries(rules).filter(([name]) => !excluded.has(name)))
}

function addNonNegativeInvariants(
  fields: Readonly<Record<string, string>>,
  invariants: Record<string, (state: Record<string, unknown>) => boolean>,
): void {
  for (const [field, typeText] of Object.entries(fields)) {
    if (
      typeText.replace(/^readonly\s+/, "").trim() === "number" &&
      NON_NEGATIVE_FIELD_RE.test(field)
    ) {
      invariants[`nonNegative_${field}`] = (s) => {
        const value = s[field]
        return typeof value === "number" && value >= 0
      }
    }
  }
}
