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
/** ASCII path separator used during tree traversal. */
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
/** One position in the compressed tree. Static text is stored in runs that may span segments;
 * a parameter, mixed segment or wildcard only ever hangs off a run that ends in a separator. */
export interface RouteNode<T> {
  /** Text a path must carry here before anything below this node applies. */
  text: string
  /** First character code of each static child, parallel to `children`. */
  readonly heads: number[]
  readonly children: RouteNode<T>[]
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
/** Allocate an empty tree position. */
export function createNode<T>(text = ""): RouteNode<T> {
  return {
    text,
    heads: [],
    children: [],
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
/** The node reached from `node` by exactly `text`, splitting a stored run where they diverge. */
function insertText<T>(node: RouteNode<T>, text: string): RouteNode<T> {
  if (text === "") return node
  const head = text.charCodeAt(0)
  const at = node.heads.indexOf(head)
  if (at === -1) {
    const created = createNode<T>(text)
    node.heads.push(head)
    node.children.push(created)
    return created
  }
  let child = node.children[at]!
  let shared = 1
  while (shared < child.text.length && child.text.charCodeAt(shared) === text.charCodeAt(shared)) {
    shared++
  }
  if (shared < child.text.length) {
    const upper = createNode<T>(child.text.slice(0, shared))
    child.text = child.text.slice(shared)
    upper.heads.push(child.text.charCodeAt(0))
    upper.children.push(child)
    node.children[at] = upper
    child = upper
  }
  return insertText(child, text.slice(shared))
}
// The params of the match being built. A match is synchronous and only a successful branch writes,
// so one slot serves every router and a dead end leaves nothing to undo.
let captured: Record<string, string> = EMPTY_PARAMS
let unfilled = 0

/** Start the params of a matched route, with its keys already in declaration order. */
function open<T>(terminal: Terminal<T>): Terminal<T> {
  const names = terminal.paramNames
  unfilled = names.length
  captured = unfilled === 0 ? EMPTY_PARAMS : {}
  // Values arrive last-first as the match returns; one key alone needs no placeholder.
  if (unfilled > 1) for (let i = 0; i < unfilled; i++) captured[names[i]!] = ""
  return terminal
}
/** Store the value of the last param still empty. */
function fill<T>(terminal: Terminal<T>, value: string): void {
  // Assigned, not a computed-key literal, which V8 makes several times slower once routes use
  // different names. Assignment is safe because registration refuses `__proto__`.
  captured[terminal.paramNames[--unfilled]!] = value
}

/** Match below a node whose own text ends at `at`, backtracking in segment specificity order:
 * static text, mixed segments, a parameter, then a wildcard. */
function matchNode<T>(
  node: RouteNode<T>,
  path: string,
  at: number,
  len: number,
): Terminal<T> | undefined {
  if (at === len) {
    if (node.terminal !== undefined) return open(node.terminal)
  } else {
    const head = path.charCodeAt(at)
    const heads = node.heads
    for (let i = 0; i < heads.length; i++) {
      if (heads[i] !== head) continue
      const child = node.children[i]!
      const text = child.text
      const end = at + text.length
      // Compared in place: on these short runs a character loop beats `startsWith` on every runtime.
      let same = end <= len
      for (let k = 1; same && k < text.length; k++) {
        same = text.charCodeAt(k) === path.charCodeAt(at + k)
      }
      if (same) {
        const found = matchNode(child, path, end, len)
        if (found !== undefined) return found
      }
      break
    }
  }

  const mixedChildren = node.mixedChildren
  const paramChild = node.paramChild
  // A parameter or mixed segment never matches an empty segment.
  if (
    (mixedChildren !== undefined || paramChild !== undefined) &&
    at < len &&
    path.charCodeAt(at) !== SLASH
  ) {
    const slash = path.indexOf("/", at)
    const end = slash === -1 ? len : slash
    const seg = path.slice(at, end)
    if (mixedChildren !== undefined) {
      for (const child of mixedChildren) {
        const values: string[] = []
        if (!matchMixedSegment(child.shape, seg, values, child.checked)) continue
        const found = matchNode(child.node, path, end, len)
        if (found === undefined) continue
        for (let i = values.length - 1; i >= 0; i--) fill(found, values[i]!)
        return found
      }
    }
    if (paramChild !== undefined) {
      const found = matchNode(paramChild, path, end, len)
      if (found !== undefined) {
        fill(found, seg)
        return found
      }
    }
  }

  const wildcard = node.wildcardChild
  if (wildcard !== undefined && wildcard.terminal !== undefined) {
    // Capture the rest of the path verbatim from this segment's start.
    open(wildcard.terminal)
    fill(wildcard.terminal, path.slice(at))
    return wildcard.terminal
  }

  return undefined
}
/** An empty path is not `/`: only a root wildcard, which captures nothing, answers it. */
function matchEmpty<T>(root: RouteNode<T>): Terminal<T> | undefined {
  const slash = root.children[root.heads.indexOf(SLASH)]
  const terminal = slash?.text === "/" ? slash.wildcardChild?.terminal : undefined
  if (terminal === undefined) return undefined
  open(terminal)
  fill(terminal, "")
  return terminal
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

/** Match registered routes by method and encoded path using a compressed prefix tree. */
export class Router<T> {
  private readonly root: RouteNode<T> = createNode<T>()

  private readonly staticRoutes = new Map<string, Terminal<T>>()
  /** One bit per static path length, modulo 32. Looking a new string up means hashing it, and
   * most parameterized paths have a length no static route has. */
  private staticLengths = 0

  private dynamicCache: DynamicMatchCacheState<T> | undefined
  /** Lookups left to skip the cache, and the current sample of how often it answers. */
  private cacheRest = 0
  private cacheProbes = 0
  private cacheHits = 0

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
    // Static text not yet in the tree: every segment contributes its separator, empty ones too.
    let text = ""

    for (const segment of compiled.segments) {
      text += "/"
      if (segment.kind === "static") {
        text += segment.value
        continue
      }
      node = insertText(node, text)
      text = ""
      if (segment.kind === "param") {
        node.paramChild ??= createNode<T>()
        node = node.paramChild
      } else if (segment.kind === "wildcard") {
        node.wildcardChild ??= createNode<T>()
        node = node.wildcardChild
      } else {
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
      }
    }
    node = insertText(node, compiled.segments.length === 0 ? "/" : text)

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
      this.staticLengths |= 1 << path.length
    }
  }

  find(method: string, path: string): RouterMatch<T> {
    const len = path.length
    const leading = len > 0 && path.charCodeAt(0) === SLASH

    // Fast path: a fully-static path resolves in one map lookup, no tree walk.
    if (leading && (this.staticLengths & (1 << len)) !== 0) {
      const staticTerminal = this.staticRoutes.get(path)
      if (staticTerminal !== undefined) {
        return resolve(staticTerminal, method, EMPTY_PARAMS)
      }
    }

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
        const names = cached.terminal.paramNames
        return resolve(cached.terminal, method, buildParams(names, cached.values))
      }
    }

    const target = leading ? path : `/${path}`
    const terminal =
      len === 0 ? matchEmpty(this.root) : matchNode(this.root, target, 0, target.length)
    if (terminal === undefined) return { found: false, reason: "not-found" }
    if (caching && terminal.paramNames.length > 0) {
      this.maybeCacheDynamicMatch(path, terminal, captured)
    }
    return resolve(terminal, method, captured)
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
    params: Record<string, string>,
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
      values: terminal.paramNames.map((name) => params[name]!),
    })
    state.chars += path.length
  }
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
