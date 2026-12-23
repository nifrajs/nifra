/**
 * Phase 2: Zero-code backend formal proof extraction.
 *
 * Inspects reflected Nifra routes (`reflectRoutes`) and discovered pure backend modules to
 * automatically synthesize:
 *   1. Z3 SMT authorization policy proofs (`definePolicyProof`)
 *   2. Z3 SMT route/handler schema-bound contract proofs (`defineContractProof`)
 *   3. Multi-step write/capability saga interleaving proofs (`defineSagaProof`)
 */

import { createHash } from "node:crypto"
import {
  type ReflectedRoute,
  reflectHooks,
  reflectRouteSites,
  reflectRoutes,
} from "@nifrajs/core/reflection"
import {
  type AnyProofDefinition,
  type DomainType,
  defineContractProof,
  definePolicyProof,
  defineSagaProof,
  v,
} from "@nifrajs/verify-core"
import type { DiscoveredModule, DiscoveredProject } from "./discover.ts"
import { moduleSlug, scalarDomain } from "./discover.ts"
import { createModuleImporter } from "./import-cache.ts"
import { sourcePredicate } from "./predicate.ts"
import { routeAnswersWith } from "./route-binding.ts"
import { buildResponseBoundPostcondition, schemaToDomainRecord } from "./schema-to-domain.ts"

export interface BackendExtractOptions {
  /** Reflected Nifra app (`server()`) instance, when available. */
  readonly source?: unknown
  /** Auto-inferred invariant names to exclude (e.g. `["roleMonotonicity", "guestAlwaysDenied"]`). */
  readonly excludeInvariants?: readonly string[]
}

export interface BackendExtractResult {
  readonly proofs: readonly AnyProofDefinition[]
  readonly includedModules: readonly string[]
  readonly routesDiscovered: number
  readonly routesAutoProved: number
  readonly skipped: readonly string[]
}

const POLICY_FN_NAME_RE =
  /^(?:can[A-Z]|authorize|isAllowed|allow[A-Z]|checkAuth|.*Guard$|.*Policy$)/
// Each can answer in the handler's place, rewrite its answer, or change what the handler reads.
const REPLACING_HOOKS: ReadonlySet<string> = new Set([
  "onRequest",
  "around",
  "derive",
  "beforeHandle",
  "afterHandle",
  "onError",
  "onResponse",
])

function parseFieldTypeToDomain(
  typeText: string,
  mod: DiscoveredModule,
  seen: ReadonlySet<string> = new Set(),
): DomainType | undefined {
  const cleaned = typeText.replace(/^readonly\s+/, "").trim()
  const scalar = scalarDomain(cleaned, mod)
  if (scalar !== undefined) return scalar
  const nested = mod.interfaces[cleaned]
  // A type that reaches itself has no finite domain.
  if (nested !== undefined && !seen.has(cleaned)) {
    return interfaceToDomain(nested.fields, mod, new Set([...seen, cleaned]))
  }
  return undefined
}

function interfaceToDomain(
  fields: Readonly<Record<string, string>>,
  mod: DiscoveredModule,
  seen: ReadonlySet<string>,
): DomainType | undefined {
  const lowered: Record<string, DomainType> = {}
  for (const [name, typeText] of Object.entries(fields)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    const fieldDomain = parseFieldTypeToDomain(typeText, mod, seen)
    if (fieldDomain === undefined) return undefined
    lowered[name] = fieldDomain
  }
  return Object.keys(lowered).length === 0 ? undefined : v.object(lowered)
}

const SAFE_IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

const STANDARD_ROLE_HIERARCHY = ["guest", "viewer", "member", "editor", "admin", "owner"] as const

function detectRoleMonotonicity(
  paramNames: readonly string[],
  domains: Readonly<Record<string, DomainType>>,
  excludeSet: ReadonlySet<string>,
): readonly {
  readonly param: string
  readonly field: string
  readonly order: readonly string[]
}[] {
  if (excludeSet.has("roleMonotonicity")) return []
  for (const param of paramNames) {
    const dom = domains[param]
    if (dom?.kind !== "object") continue
    const roleField = dom.fields.role
    if (roleField?.kind !== "enum") continue
    const ordered = STANDARD_ROLE_HIERARCHY.filter((r) => roleField.values.includes(r))
    if (ordered.length >= 2) {
      return Object.freeze([Object.freeze({ param, field: "role", order: Object.freeze(ordered) })])
    }
  }
  return []
}

/** `param.key` of a positional call whose parameters are named `params`. */
function field(
  args: readonly unknown[],
  params: readonly string[],
  param: string,
  key: string,
): unknown {
  return Reflect.get(Object(args[params.indexOf(param)]), key)
}

function buildPolicyInvariants(
  paramNames: readonly string[],
  domains: Readonly<Record<string, DomainType>>,
  excludeSet: ReadonlySet<string>,
): Readonly<Record<string, (...args: unknown[]) => boolean>> {
  const seenParams = new Set<string>()
  for (const name of paramNames) {
    if (!SAFE_IDENT_RE.test(name) || name === "__allowed" || seenParams.has(name)) {
      return {}
    }
    seenParams.add(name)
  }

  const invariants: Record<string, (...args: unknown[]) => boolean> = {}
  const tenantParams: string[] = []
  let roleParam: string | undefined

  for (const param of paramNames) {
    const dom = domains[param]
    if (dom?.kind !== "object") continue
    if (dom.fields.tenantId !== undefined) tenantParams.push(param)
    const roleField = dom.fields.role
    if (
      roleParam === undefined &&
      roleField?.kind === "enum" &&
      roleField.values.includes("guest")
    ) {
      roleParam = param
    }
  }

  if (tenantParams.length >= 2 && !excludeSet.has("noCrossTenantAccess")) {
    const left = tenantParams[0]!
    const right = tenantParams[1]!
    invariants.noCrossTenantAccess = sourcePredicate(
      [...paramNames, "__allowed"],
      `!__allowed || ${left}.tenantId === ${right}.tenantId`,
      (args) =>
        !args.at(-1) ||
        field(args, paramNames, left, "tenantId") === field(args, paramNames, right, "tenantId"),
    )
  }

  if (roleParam !== undefined && !excludeSet.has("guestAlwaysDenied")) {
    const guarded = roleParam
    invariants.guestAlwaysDenied = sourcePredicate(
      [...paramNames, "__allowed"],
      `${roleParam}.role !== "guest" || !__allowed`,
      (args) => field(args, paramNames, guarded, "role") !== "guest" || !args.at(-1),
    )
  }

  return invariants
}

function defaultStateFromInterface(
  fields: Readonly<Record<string, string>>,
): Record<string, unknown> | undefined {
  const state: Record<string, unknown> = {}
  for (const [key, typeText] of Object.entries(fields)) {
    const cleaned = typeText.replace(/^readonly\s+/, "").trim()
    if (cleaned === "boolean") state[key] = false
    else if (cleaned === "number") state[key] = 0
    else if (cleaned === "string") state[key] = ""
    else return undefined
  }
  return Object.keys(state).length === 0 ? undefined : state
}

function routeInputDomain(route: ReflectedRoute):
  | {
      readonly location: "body" | "query" | "params"
      readonly domains: Readonly<Record<string, DomainType>>
    }
  | undefined {
  for (const location of ["body", "query", "params"] as const) {
    const domains = schemaToDomainRecord(route.schema?.[location]?.jsonSchema)
    if (domains !== undefined) return { location, domains }
  }
  return undefined
}

/**
 * Automatically extract backend SMT policy proofs, schema-contract proofs, and pure saga
 * proofs from a discovered Nifra project without requiring manual proof boilerplate.
 */
export async function extractBackendProofs(
  project: DiscoveredProject,
  options: BackendExtractOptions = {},
): Promise<BackendExtractResult> {
  const proofs: AnyProofDefinition[] = []
  const includedModules = new Set<string>()
  const skipped: string[] = []
  const provedRouteKeys = new Set<string>()
  const importModuleSafe = createModuleImporter(project)
  const excludeSet = new Set<string>(options.excludeInvariants ?? [])

  const routes: readonly ReflectedRoute[] =
    options.source === undefined ? [] : reflectRoutes(options.source)
  const sites = options.source === undefined ? new Map() : reflectRouteSites(options.source)

  const backendPureModules = project.pureModules.filter((mod) => mod.target === "backend")

  // 1. Auto-extract Z3 SMT authorization policy proofs from pure backend boolean guards
  for (const mod of backendPureModules) {
    const policyFns = mod.exportedFunctions.filter(
      (fn) =>
        !fn.isAsync &&
        fn.returnTypeText === "boolean" &&
        fn.params.length >= 1 &&
        (POLICY_FN_NAME_RE.test(fn.name) ||
          fn.params.some(
            (p) => p.typeText !== undefined && mod.interfaces[p.typeText] !== undefined,
          )),
    )
    if (policyFns.length === 0) continue

    const loaded = await importModuleSafe(mod.absPath)
    if (loaded === undefined) {
      skipped.push(`${mod.relPath}: could not import module for auto policy extraction`)
      continue
    }

    for (const fnMeta of policyFns) {
      const fnVal = loaded[fnMeta.name]
      if (typeof fnVal !== "function") continue
      const domains: Record<string, DomainType> = {}
      let allLowered = true
      for (const param of fnMeta.params) {
        if (param.typeText === undefined) {
          allLowered = false
          break
        }
        const dom = parseFieldTypeToDomain(param.typeText, mod)
        if (dom === undefined) {
          allLowered = false
          break
        }
        domains[param.name] = dom
      }
      if (!allLowered) continue

      const paramNames = fnMeta.params.map((p) => p.name)
      const invariants = buildPolicyInvariants(paramNames, domains, excludeSet)
      if (Object.keys(invariants).length === 0) continue
      const monotonicity = detectRoleMonotonicity(paramNames, domains, excludeSet)

      includedModules.add(mod.relPath)
      proofs.push(
        definePolicyProof({
          id: `auto.policy.${moduleSlug(mod.relPath)}.${fnMeta.name}`,
          module: mod.relPath,
          domain: domains,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          guard: fnVal as (...args: unknown[]) => boolean,
          invariants,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(monotonicity.length === 0 ? {} : { monotonicity }),
        }),
      )
    }
  }

  const hooked = new Map(
    (options.source === undefined ? [] : reflectHooks(options.source).routes).map((route) => [
      `${route.method.toUpperCase()} ${route.path}`,
      route.hooks.find((hook) => REPLACING_HOOKS.has(hook.kind))?.kind,
    ]),
  )

  // 2. Auto-extract Z3 SMT contract proofs for routes whose input/response schemas match pure helpers
  for (const route of routes) {
    const routeKey = `${route.method.toUpperCase()} ${route.path}`
    const input = routeInputDomain(route)
    const responseSchema = route.schema?.response?.jsonSchema
    const site = sites.get(routeKey)
    if (input === undefined || responseSchema === undefined) continue
    const inputDomains = input.domains

    const replacing = hooked.get(routeKey)
    if (replacing !== undefined) {
      skipped.push(`${routeKey}: a ${replacing} hook can replace what the handler answers`)
      continue
    }

    const inputKeys = Object.keys(inputDomains).sort().join(",")
    const candidates = backendPureModules.flatMap((mod) =>
      mod.exportedFunctions
        .filter(
          (fn) =>
            !fn.isAsync &&
            fn.params.length > 0 &&
            [...fn.params.map((p) => p.name)].sort().join(",") === inputKeys,
        )
        .map((matchingFn) => ({ mod, matchingFn })),
    )
    for (const { mod, matchingFn } of candidates) {
      const helperParams = matchingFn.params.map((p) => p.name)
      if (site === undefined) {
        // The CLI records sites while it loads the app; another caller has to ask for them.
        skipped.push(
          `${routeKey}: no registration site recorded - load the app with NIFRA_ROUTE_SITES=1`,
        )
        continue
      }
      const bound = { method: route.method, path: route.path, site, location: input.location }
      if (!routeAnswersWith(project, bound, mod, matchingFn.name, helperParams)) {
        skipped.push(
          `${routeKey}: ${mod.relPath}#${matchingFn.name} shares its parameter names but the handler does not answer with it`,
        )
        continue
      }
      const loaded = await importModuleSafe(mod.absPath)
      const fnVal = loaded?.[matchingFn.name]
      if (typeof fnVal !== "function") continue

      const paramNames = matchingFn.params.map((p) => p.name)
      const postcondition = buildResponseBoundPostcondition(responseSchema, paramNames)
      if (postcondition === undefined) continue

      const orderedInput: Record<string, DomainType> = {}
      for (const name of paramNames) {
        const dom = inputDomains[name]
        if (dom !== undefined) orderedInput[name] = dom
      }

      includedModules.add(mod.relPath)
      provedRouteKeys.add(routeKey)
      proofs.push(
        defineContractProof({
          // The hash keeps `/a-b` and `/a/b` apart; the slug is for the reader.
          id: `auto.contract.${route.method.toLowerCase()}.${route.path.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "") || "root"}.${createHash("sha256").update(routeKey).digest("hex").slice(0, 8)}`,
          module: mod.relPath,
          route: { method: route.method, path: route.path },
          input: orderedInput,
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          handler: fnVal as (...args: unknown[]) => unknown,
          ensures: { responseBoundsHold: postcondition },
        }),
      )
      break
    }
  }

  // 3. Auto-extract real saga interleaving proofs from pure `execute<Step>` / `compensate<Step>` pairs
  for (const mod of backendPureModules) {
    const execFns = mod.exportedFunctions.filter(
      (fn) => !fn.isAsync && fn.name.startsWith("execute") && fn.params.length === 1,
    )
    if (execFns.length === 0) continue

    const byStateType = new Map<
      string,
      Array<{ readonly stepName: string; readonly execName: string; readonly compName: string }>
    >()
    for (const fn of execFns) {
      const stem = fn.name.slice("execute".length)
      const stateType = fn.params[0]?.typeText
      if (stem.length === 0 || stateType === undefined || mod.interfaces[stateType] === undefined) {
        continue
      }
      const compName = `compensate${stem}`
      const hasComp = mod.exportedFunctions.some(
        (cand) => !cand.isAsync && cand.name === compName && cand.params.length === 1,
      )
      if (!hasComp) continue
      const list = byStateType.get(stateType) ?? []
      list.push({ stepName: stem.toLowerCase(), execName: fn.name, compName })
      byStateType.set(stateType, list)
    }

    if (byStateType.size === 0) continue
    const loaded = await importModuleSafe(mod.absPath)
    if (loaded === undefined) continue

    for (const [stateType, stepSpecs] of byStateType.entries()) {
      const iface = mod.interfaces[stateType]
      if (iface === undefined) continue
      const initialState = defaultStateFromInterface(iface.fields)
      if (initialState === undefined) continue

      const steps = stepSpecs
        .map((spec) => {
          const execute = loaded[spec.execName]
          const compensate = loaded[spec.compName]
          if (typeof execute !== "function" || typeof compensate !== "function") return undefined
          return {
            name: spec.stepName,
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
            execute: execute as (state: Record<string, unknown>) => Record<string, unknown>,
            // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
            compensate: compensate as (state: Record<string, unknown>) => Record<string, unknown>,
          }
        })
        .filter((item): item is NonNullable<typeof item> => item !== undefined)

      if (steps.length === 0) continue

      const boolFields = Object.entries(iface.fields)
        .filter(([, typeText]) => typeText.replace(/^readonly\s+/, "").trim() === "boolean")
        .map(([field]) => field)
      const numFields = Object.entries(iface.fields)
        .filter(([, typeText]) => typeText.replace(/^readonly\s+/, "").trim() === "number")
        .map(([field]) => field)

      const terminalInvariants: Record<string, (state: Record<string, unknown>) => boolean> = {}
      if (boolFields.length >= 2 && !excludeSet.has("allOrNothingCommit")) {
        terminalInvariants.allOrNothingCommit = (state) => {
          const values = boolFields.map((field) => Boolean(state[field]))
          return values.every(Boolean) || values.every((val) => !val)
        }
      }
      for (const field of numFields) {
        if (excludeSet.has(`nonNegative_${field}`)) continue
        terminalInvariants[`nonNegative_${field}`] = (state) =>
          // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
          typeof state[field] === "number" && (state[field] as number) >= 0
      }
      if (Object.keys(terminalInvariants).length === 0) continue

      includedModules.add(mod.relPath)
      proofs.push(
        defineSagaProof<Record<string, unknown>>({
          id: `auto.saga.${moduleSlug(mod.relPath)}.${stateType.toLowerCase()}`,
          module: mod.relPath,
          initialState,
          steps,
          terminalInvariants,
        }),
      )
    }
  }

  return Object.freeze({
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze([...includedModules].sort()),
    routesDiscovered: routes.length,
    routesAutoProved: provedRouteKeys.size,
    skipped: Object.freeze(skipped),
  })
}
