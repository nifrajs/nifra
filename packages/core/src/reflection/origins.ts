import {
  adoptionsOf,
  type HookKind,
  type MergeAuthGapTag,
  mergeAuthGapsOf,
  routeSitesOf,
} from "../internal/hook-origins.ts"
import { recordOf } from "./schema.ts"

/** One hook that runs for a route or an unmatched path: what it is, who added it, and where. */
export interface ReflectedHook {
  readonly kind: HookKind
  /** The plugin that registered it, else the function's own name, else `(anonymous)`. */
  readonly name: string
  /** Where it was registered: `app`, `group /api`, `merge #1`, `mount /auth`, or `unknown`; `route`
   * for a runtime the route resolved at registration (`responseContract`, `effectLedger`,
   * `idempotency`), whose `name` is the contract mode or the runtime. */
  readonly site: string
  /** The header names a static `responseHeaders()` declaration sets. */
  readonly headers?: readonly string[]
}

/** List hooks in execution order for one route. */
export interface ReflectedRouteHooks {
  readonly method: string
  readonly path: string
  /** In the order they run: request hooks, the route chain, then response hooks innermost first. */
  readonly hooks: readonly ReflectedHook[]
}

/** The hooks a path under `prefix` that no route matches still runs - its 404s and 405s. */
export interface ReflectedUnmatchedHooks {
  readonly prefix: string
  readonly hooks: readonly ReflectedHook[]
}

/** Collect route and unmatched hooks with their origin coverage. */
export interface ReflectedHookReport {
  /**
   * False when a hook has no recorded origin and is listed with site `unknown`. Origins are recorded
   * only outside production builds, so reflect a development load of the app.
   */
  readonly complete: boolean
  readonly routes: readonly ReflectedRouteHooks[]
  readonly unmatched: readonly ReflectedUnmatchedHooks[]
}

/** One server in the chain a request passes through: the app, then each mounted child it reaches. */
export interface HookFrame {
  readonly server: Readonly<Record<string, unknown>>
  /** What this server's own paths are prefixed with in the report (a stripped mount's path). */
  readonly base: string
}

/** Pair a server with the request shape used for reflection. */
export interface HookStep {
  readonly server: Readonly<Record<string, unknown>>
  readonly probe: HookProbe
}

/** Describe a matched or unmatched request in server coordinates. */
export interface HookProbe {
  readonly method: string
  /** A route's pattern path, or an unmatched path, in the frame's own coordinates. */
  readonly path: string
  readonly matched: boolean
}

// A middleware method's own name says nothing about who registered it.
/** Recognize the registration fields used for hook attribution. */
export const HOOK_FIELD_NAMES = new Set([
  "onRequest",
  "onResponse",
  "onResponseHeaders",
  "onResponseFinalized",
  "around",
  "derive",
  "beforeHandle",
  "afterHandle",
  "onError",
  "run",
  "web",
])

/** Provide a synthetic path segment for unmatched requests. */
export const UNMATCHED_PROBE = "__nifra_unmatched__"

/** Read a reflected collection with an empty fallback. */
export const listOf = (
  server: Readonly<Record<string, unknown>>,
  field: string,
): readonly unknown[] => {
  const value = server[field]
  return Array.isArray(value) ? value : []
}

/** Recognize server objects during mount traversal. */
export const isServerRecord = (value: unknown): value is Readonly<Record<string, unknown>> => {
  const record = recordOf(value)
  return (
    record !== undefined &&
    Array.isArray(record.onRequestHooks) &&
    typeof recordOf(record.catalog)?.entries === "function"
  )
}

/** Locate the route catalog for a reflected server. */
export const catalogOf = (
  server: Readonly<Record<string, unknown>>,
): readonly { readonly method: string; readonly path: string; readonly entry: unknown }[] => {
  const entries = recordOf(server.catalog)?.entries
  const list: unknown =
    typeof entries === "function" ? Reflect.apply(entries, server.catalog, []) : []
  const routes: { method: string; path: string; entry: unknown }[] = []
  for (const candidate of Array.isArray(list) ? list : []) {
    const route = recordOf(candidate)
    if (typeof route?.method === "string" && typeof route.path === "string") {
      routes.push({ method: route.method, path: route.path, entry: route.entry })
    }
  }
  return routes
}

/** Combine a mount base with a child path. */
export const joinPath = (base: string, path: string): string =>
  base === "" ? path : path === "/" ? base : `${base}${path}`

/** A `merge()` that authenticates none of its routes under a parent that authenticates its own. */
export type ReflectedMergeAuthGap = MergeAuthGapTag

/** Every `merge()` in the app, its merged servers included, whose server authenticates none of its routes while the parent's order-scoped auth - an `authenticate()` stage, or `authenticated` evidence scoped to subsequent routes - covers the parent's own: that auth never runs for a merged route. */
export function reflectMergeAuthGaps(source: unknown): readonly ReflectedMergeAuthGap[] {
  if (!isServerRecord(source)) return []
  const gaps: ReflectedMergeAuthGap[] = []
  const seen = new Set<object>()
  const visit = (server: object): void => {
    if (seen.has(server)) return
    seen.add(server)
    gaps.push(...mergeAuthGapsOf(server))
    for (const adoption of adoptionsOf(server)) visit(adoption.source)
  }
  visit(source)
  return gaps
}

/** Where each route was registered: `METHOD /path` (`WS` for a socket) mapped to the `file:line:col` of the call outside nifra's core that registered it, through every `group()` and `merge()`. */
export function reflectRouteSites(source: unknown): ReadonlyMap<string, string> {
  const sites = new Map<string, string>()
  if (!isServerRecord(source)) return sites
  const seen = new Set<object>()
  const visit = (server: object): void => {
    if (seen.has(server)) return
    seen.add(server)
    for (const [key, site] of routeSitesOf(server)) if (!sites.has(key)) sites.set(key, site)
    for (const adoption of adoptionsOf(server)) visit(adoption.source)
  }
  visit(source)
  return sites
}
