import { canCheckCopies, recordKitCopy } from "../copies.ts"
import { RouteConfigError } from "../errors.ts"
import {
  type CompiledRoutePattern,
  compareMixedPartsSpecificity,
  compileRoutePattern,
  constrainedParts,
  type MixedPart,
  type MixedSegmentShape,
  matchMixedSegment,
  mixedSegmentShape,
} from "./pattern.ts"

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
/** Lookups the cache is judged over, and how many it sits out after failing. */
const DYNAMIC_MATCH_SAMPLE = 1024
const DYNAMIC_MATCH_REST = 15 * DYNAMIC_MATCH_SAMPLE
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
  /** The same children by first character: matching compares text in place, so a path is never
   * sliced or hashed to find them. */
  staticEdges: Map<number, StaticEdge<T>[]> | undefined
  /** Single `:param` child, if any. */
  paramChild: RouteNode<T> | undefined

  mixedChildren: MixedChild<T>[] | undefined
  /** Catch-all `*` child, if any - always terminal. */
  wildcardChild: RouteNode<T> | undefined
  /** Set once this node terminates one or more routes. */
  terminal: Terminal<T> | undefined
}
interface StaticEdge<T> {
  readonly segment: string
  readonly node: RouteNode<T>
}
/** An empty segment has no first character; it files under the separator that ends it. */
const edgeKey = (text: string, at: number): number =>
  at < text.length ? text.charCodeAt(at) : SLASH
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
    staticEdges: undefined,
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
  const edges = node.staticEdges?.get(edgeKey(path, start))
  if (edges !== undefined) {
    for (let i = 0; i < edges.length; i++) {
      const edge = edges[i]!
      const stop = start + edge.segment.length
      // The segment must end where the path's does, so `/user` never matches `/users`.
      if (stop < len ? path.charCodeAt(stop) !== SLASH : stop !== len) continue
      if (!path.startsWith(edge.segment, start)) continue
      if (stop === len) {
        if (edge.node.terminal !== undefined) return edge.node.terminal
      } else {
        const found = matchNode(edge.node, path, stop + 1, len, paramValues)
        if (found !== undefined) return found
      }
      break
    }
  }

  const slash = path.indexOf("/", start)
  const isLast = slash === -1
  const end = isLast ? len : slash
  const seg = path.slice(start, end)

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
  // Assigned even for one name: on V8 a computed key in a literal costs several times more once
  // routes use different names. Assignment is safe because registration refuses `__proto__`.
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
  // One `get` per hit on the per-request path: a route registered with an `undefined` payload reads
  // as absent, so register a defined entry.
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

/** Match registered routes by method and encoded path using a segment trie. */
export class Router<T> {
  private readonly root: RouteNode<T>

  private readonly staticRoutes: Map<string, Terminal<T>>
  /** V8 hashes a new string before it can miss a lookup; a length no static route has skips that. */
  private readonly staticLengths = new Set<number>()

  private readonly paramValuesScratch: string[]
  private dynamicCache: DynamicMatchCacheState<T> | undefined
  /** Lookups left to skip the cache, and the current sample of how often it answers. */
  private cacheRest = 0
  private cacheProbes = 0
  private cacheHits = 0

  constructor() {
    this.root = createNode<T>()
    this.staticRoutes = new Map()
    this.paramValuesScratch = []
  }

  add(method: string, pattern: string | CompiledRoutePattern, payload: T): void {
    this.dynamicCache = undefined
    const upper = method.toUpperCase()
    if (!isRegistrableMethod(upper)) {
      throw new RouteConfigError("INVALID_METHOD", `unsupported HTTP method "${method}"`)
    }
    const compiled = typeof pattern === "string" ? compileRoutePattern(pattern) : pattern
    const path = compiled.pattern
    const paramNames = compiled.paramNames
    const isStatic = paramNames.length === 0
    let node = this.root

    for (const segment of compiled.segments) {
      if (segment.kind === "param") {
        node.paramChild ??= createNode<T>()
        node = node.paramChild
      } else if (segment.kind === "wildcard") {
        node.wildcardChild ??= createNode<T>()
        node = node.wildcardChild
      } else if (segment.kind === "mixed") {
        const parts = segment.parts
        const key = parts
          .map((part) => (part.t === "lit" ? `L${part.v}` : `P${part.c?.key ?? ""}`))
          .join("/")
        node.mixedChildren ??= []
        let child = node.mixedChildren.find((entry) => entry.key === key)
        if (child === undefined) {
          child = {
            shape: mixedSegmentShape(parts),
            parts,
            checked: constrainedParts(parts),
            node: createNode<T>(),
            key,
          }
          node.mixedChildren.push(child)
          node.mixedChildren.sort((a, b) => compareMixedPartsSpecificity(a.parts, b.parts))
        }
        node = child.node
      } else {
        let child = node.staticChildren.get(segment.value)
        if (child === undefined) {
          child = createNode<T>()
          node.staticChildren.set(segment.value, child)
          node.staticEdges ??= new Map()
          const key = edgeKey(segment.value, 0)
          const edges = node.staticEdges.get(key)
          if (edges === undefined)
            node.staticEdges.set(key, [{ segment: segment.value, node: child }])
          else edges.push({ segment: segment.value, node: child })
        }
        node = child
      }
    }

    const existing = node.terminal
    let terminal: Terminal<T>
    if (existing !== undefined) {
      if (!sameNames(existing.paramNames, paramNames)) {
        throw new RouteConfigError(
          "PARAM_NAME_CONFLICT",
          `conflicting parameter names for "${path}": [${existing.paramNames.join(", ")}] vs [${paramNames.join(", ")}]`,
        )
      }
      if (existing.handlers.has(upper)) {
        throw new RouteConfigError("DUPLICATE_ROUTE", `duplicate route: ${upper} ${path}`)
      }
      existing.handlers.set(upper, payload)
      existing.staticMatches?.clear()
      terminal = existing
    } else {
      terminal = isStatic
        ? {
            handlers: new Map([[upper, payload]]),
            paramNames,
            staticMatches: new Map(),
          }
        : {
            handlers: new Map([[upper, payload]]),
            paramNames,
          }
      node.terminal = terminal
    }

    // Mirror fully-static routes into the fast-path map (same Terminal object).
    if (isStatic) {
      this.staticRoutes.set(path, terminal)
      this.staticLengths.add(path.length)
    }
  }

  find(method: string, path: string): RouterMatch<T> {
    const len = path.length
    const leading = len > 0 && path.charCodeAt(0) === SLASH

    // Fast path: a fully-static path resolves in one map lookup, no trie walk.
    if (leading && this.staticLengths.has(len)) {
      const staticTerminal = this.staticRoutes.get(path)
      if (staticTerminal !== undefined) {
        return resolve(staticTerminal, method, EMPTY_PARAMS)
      }
    }

    return this.findDynamic(method, path, leading, len)
  }

  private findDynamic(method: string, path: string, leading: boolean, len: number): RouterMatch<T> {
    // Looking a new string up means hashing it, so paths that never repeat make the cache a cost.
    let caching = leading
    if (this.cacheRest > 0) {
      this.cacheRest--
      caching = false
    }
    if (caching) {
      const cached = this.dynamicCache?.cache?.get(path)
      this.sampleCache(cached !== undefined)
      if (cached !== undefined) {
        return resolve(
          cached.terminal,
          method,
          buildParams(cached.terminal.paramNames, cached.values),
        )
      }
    }

    const paramValues = this.paramValuesScratch
    paramValues.length = 0
    try {
      const terminal = matchNode(this.root, path, leading ? 1 : 0, len, paramValues)
      if (terminal === undefined) {
        return { found: false, reason: "not-found" }
      }
      if (caching && terminal.paramNames.length > 0) {
        this.maybeCacheDynamicMatch(path, terminal, paramValues)
      }
      return resolve(terminal, method, buildParams(terminal.paramNames, paramValues))
    } finally {
      paramValues.length = 0
    }
  }

  /** Rest the cache when it answered under half of the last sample, then sample again. */
  private sampleCache(hit: boolean): void {
    if (hit) this.cacheHits++
    if (++this.cacheProbes < DYNAMIC_MATCH_SAMPLE) return
    if (this.cacheHits * 2 < DYNAMIC_MATCH_SAMPLE) this.cacheRest = DYNAMIC_MATCH_REST
    this.cacheProbes = 0
    this.cacheHits = 0
  }

  private maybeCacheDynamicMatch(
    path: string,
    terminal: Terminal<T>,
    values: readonly string[],
  ): void {
    // Candidates are client-chosen, so only short ones are remembered: a hot route's path is short.
    if (path.length > DYNAMIC_MATCH_PENDING_CHARS) return
    this.dynamicCache ??= {
      cache: undefined,
      chars: 0,
      pending: undefined,
    }
    const state = this.dynamicCache
    state.pending ??= new Set<string>()
    const pending = state.pending
    if (!pending.delete(path)) {
      if (pending.size >= DYNAMIC_MATCH_PENDING_MAX) pending.clear()
      pending.add(path)
      return
    }
    let cache = state.cache
    if (cache === undefined) {
      cache = new Map<string, DynamicMatchCacheEntry<T>>()
      state.cache = cache
    }
    for (const oldest of cache.keys()) {
      if (
        cache.size < DYNAMIC_MATCH_CACHE_MAX &&
        state.chars + path.length <= DYNAMIC_MATCH_CACHE_CHARS
      )
        break
      cache.delete(oldest)
      state.chars -= oldest.length
    }
    cache.set(path, {
      terminal,
      values: values.slice(0, terminal.paramNames.length),
    })
    state.chars += path.length
  }
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
