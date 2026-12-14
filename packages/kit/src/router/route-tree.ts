import { type MixedSegmentShape, matchMixedSegment } from "./mixed.ts"
import type { MixedPart } from "./segments.ts"
/** The standard HTTP methods: the ones the typed registry and the typed client know. Each has a server
 * builder except `QUERY` (RFC 9110's safe, idempotent read with a body), which `method()` registers. */
export const METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
  "QUERY",
] as const
/** A built-in router method. */
export type Method = (typeof METHODS)[number]
/** A built-in or application-defined route method. */
export type RouteMethod = Method | (string & {})
const REGISTRABLE_METHOD = /^(?!(TRAC[EK]|CONNECT)$)[A-Z][A-Z\d-]{0,31}$/
/** Check the route method grammar and exclude methods reserved by the transport. */
export function isRegistrableMethod(method: string): boolean {
  return REGISTRABLE_METHOD.test(method)
}
/** ASCII path separator used during trie traversal. */
export const SLASH = 47
/** Shared immutable result for routes without captures. */
export const EMPTY_PARAMS: Record<string, string> = Object.freeze({})
/** Maximum number of admitted dynamic path matches per router. */
export const DYNAMIC_MATCH_CACHE_MAX = 2048
// The client picks every key, so their length is bounded too: 2048 paths of 8 KiB held 16 MiB.
/** Total character budget for dynamic cache keys. */
export const DYNAMIC_MATCH_CACHE_CHARS = 256 * 1024
/** A method-specific route match or the reason dispatch must continue. */
export type RouterMatch<T> =
  | { readonly found: true; readonly payload: T; readonly params: Record<string, string> }
  | { readonly found: false; readonly reason: "not-found" }
  | { readonly found: false; readonly reason: "method-not-allowed"; readonly allowed: string[] }
/** Registered method handlers sharing one path and capture order. */
export interface Terminal<T> {
  readonly handlers: Map<string, T>
  readonly paramNames: readonly string[]
  readonly staticMatches?: Map<string, RouterMatch<T>>
}
/** Terminal and raw captures reusable for one dynamic path. */
export interface DynamicMatchCacheEntry<T> {
  readonly terminal: Terminal<T>
  readonly values: readonly string[]
}
/** Maximum number of distinct paths awaiting a repeat hit. */
export const DYNAMIC_MATCH_PENDING_MAX = 256
/** Longest path eligible for dynamic cache admission. */
export const DYNAMIC_MATCH_PENDING_CHARS = 512
/** Per-router admission window and bounded cache for repeated path matches. */
export interface DynamicMatchCacheState<T> {
  cache: Map<string, DynamicMatchCacheEntry<T>> | undefined
  /** Total length of the cached paths. */
  chars: number
  /** Bounded 2-hit admission window so interleaved hot dynamic paths still promote to cache. */
  pending: Set<string> | undefined
}
/** One trie position with separate branches for each segment kind. */
export interface RouteNode<T> {
  /** Exact-segment children keyed by literal segment. */
  readonly staticChildren: Map<string, RouteNode<T>>
  /** Single `:param` child, if any. */
  paramChild: RouteNode<T> | undefined

  mixedChildren: MixedChild<T>[] | undefined
  /** Catch-all `*` child, if any - always terminal. */
  wildcardChild: RouteNode<T> | undefined
  /** Set once this node terminates one or more routes. */
  terminal: Terminal<T> | undefined
}
interface MixedChild<T> {
  readonly shape: MixedSegmentShape
  /** Parsed parts used by the same total specificity comparator as the browser router. */
  readonly parts: readonly MixedPart[]
  /** `parts` when a parameter has a constraint to test after the scan, else `undefined`. */
  readonly checked: readonly MixedPart[] | undefined
  readonly node: RouteNode<T>

  readonly key: string
}
/** Allocate an empty trie position. */
export function createNode<T>(): RouteNode<T> {
  return {
    staticChildren: new Map(),
    paramChild: undefined,
    mixedChildren: undefined,
    wildcardChild: undefined,
    terminal: undefined,
  }
}
/** Check that two handlers sharing a terminal agree on parameter names and order. */
export function sameNames(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}
/** Descend a route trie with backtracking in segment specificity order. */
export function matchNode<T>(
  node: RouteNode<T>,
  path: string,
  start: number,
  len: number,
  paramValues: string[],
): Terminal<T> | undefined {
  const slash = path.indexOf("/", start)
  const isLast = slash === -1
  const end = isLast ? len : slash
  const seg = path.slice(start, end)

  if (node.staticChildren.size > 0) {
    const staticChild = node.staticChildren.get(seg)
    if (staticChild !== undefined) {
      if (isLast) {
        if (staticChild.terminal !== undefined) return staticChild.terminal
      } else {
        const found = matchNode(staticChild, path, end + 1, len, paramValues)
        if (found !== undefined) return found
      }
    }
  }

  const mixedChildren = node.mixedChildren
  if (mixedChildren !== undefined && seg.length > 0) {
    for (const child of mixedChildren) {
      if (!matchMixedSegment(child.shape, seg, paramValues, child.checked)) continue
      if (isLast) {
        if (child.node.terminal !== undefined) return child.node.terminal
      } else {
        const found = matchNode(child.node, path, end + 1, len, paramValues)
        if (found !== undefined) return found
      }
      // Backtrack: a mixed segment pushed a value per parameter, not a single one, so unwind exactly
      // that many or every later param reads a value belonging to an abandoned branch.
      for (let i = 1; i < child.shape.length; i++) paramValues.pop()
    }
  }

  const paramChild = node.paramChild
  if (paramChild !== undefined && seg.length > 0) {
    paramValues.push(seg)
    if (isLast) {
      if (paramChild.terminal !== undefined) return paramChild.terminal
    } else {
      const found = matchNode(paramChild, path, end + 1, len, paramValues)
      if (found !== undefined) return found
    }
    paramValues.pop() // backtrack: this branch failed deeper down
  }

  const wildcard = node.wildcardChild
  if (wildcard !== undefined && wildcard.terminal !== undefined) {
    // Capture the rest of the path verbatim from this segment's start.
    paramValues.push(path.slice(start))
    return wildcard.terminal
  }

  return undefined
}
/** Pair captured values with a terminal's ordered names. */
export function buildParams(
  names: readonly string[],
  values: readonly string[],
): Record<string, string> {
  const len = names.length
  if (len === 0) return EMPTY_PARAMS
  if (len === 1) return { [names[0]!]: values[0]! }
  const params: Record<string, string> = {}
  for (let i = 0; i < len; i++) {
    // names and values align: one value was pushed per param/wildcard node along
    // the matched path, in declaration order.
    params[names[i]!] = values[i]!
  }
  return params
}
/** Resolve a method against the handlers registered at a terminal. */
export function resolve<T>(
  terminal: Terminal<T>,
  method: string,
  params: Record<string, string>,
): RouterMatch<T> {
  if (terminal.staticMatches !== undefined && params === EMPTY_PARAMS) {
    const direct = terminal.staticMatches.get(method)
    if (direct !== undefined) return direct
    // Only a hit is cached, and only under a method the terminal serves, so the cache is bounded by
    // the registered methods and an arbitrary request token never grows it.
    const cacheable =
      terminal.handlers.has(method) || (method === "HEAD" && terminal.handlers.has("GET"))
    if (!cacheable) return resolveDirect(terminal, method, params)

    const res = resolveDirect(terminal, method, params)
    terminal.staticMatches.set(method, res)
    return res
  }
  return resolveDirect(terminal, method, params)
}

function resolveDirect<T>(
  terminal: Terminal<T>,
  method: string,
  params: Record<string, string>,
): RouterMatch<T> {
  const payload = terminal.handlers.get(method)
  if (payload !== undefined) return { found: true, payload, params }
  if (method === "HEAD") {
    const get = terminal.handlers.get("GET")
    if (get !== undefined) return { found: true, payload: get, params }
  }
  const allowed = [...terminal.handlers.keys()]
  // Advertise the implicit HEAD support granted above.
  if (terminal.handlers.has("GET") && !terminal.handlers.has("HEAD")) allowed.push("HEAD")
  return { found: false, reason: "method-not-allowed", allowed }
}
