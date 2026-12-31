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
/** Shared immutable result for unmatched paths. */
const NOT_FOUND: RouterMatch<never> = Object.freeze({ found: false, reason: "not-found" })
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
/** Maximum character-code span eligible for a dense O(1) jump table. */
const MAX_JUMP_SPAN = 64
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

// ============================================================================
// Eval-free per-method compiled prefix/segment dispatcher
// ============================================================================

type CompiledMatcher<T> = (path: string, at: number, len: number) => RouterMatch<T> | undefined

interface FastMixedChild<T> {
  readonly shape: MixedSegmentShape
  readonly parts: readonly MixedPart[]
  readonly checked: readonly MixedPart[] | undefined
  readonly paramCount: number
  readonly node: FastNode<T>
  readonly key: string
}

interface FastNode<T> {
  text: string
  inert: (FastNode<T> | undefined)[] | null
  inertMin: number
  heads: number[] | null
  children: FastNode<T>[] | null
  mixedChildren: FastMixedChild<T>[] | null
  param: FastNode<T> | null
  paramPayload: T | undefined
  paramNames: readonly string[] | null
  payload: T | undefined
  names: readonly string[] | null
  wildPayload: T | undefined
  wildNames: readonly string[] | null
}

interface MethodLane<T> {
  staticMap: Map<string, RouterMatch<T>>
  staticMask: number
  staticMax: number
  root: FastNode<T> | null
  compiled: CompiledMatcher<T> | null
}

function createFastNode<T>(text: string): FastNode<T> {
  return {
    text,
    inert: null,
    inertMin: 0,
    heads: null,
    children: null,
    mixedChildren: null,
    param: null,
    paramPayload: undefined,
    paramNames: null,
    payload: undefined,
    names: null,
    wildPayload: undefined,
    wildNames: null,
  }
}

function createLane<T>(): MethodLane<T> {
  return {
    staticMap: new Map(),
    staticMask: 0,
    staticMax: 0,
    root: null,
    compiled: null,
  }
}

function addFastChild<T>(node: FastNode<T>, child: FastNode<T>): void {
  const code = child.text.charCodeAt(0) | 0
  if (node.heads !== null) {
    node.heads.push(code)
    node.children!.push(child)
    return
  }
  const inert = node.inert
  if (inert === null) {
    node.inert = [child]
    node.inertMin = code
    return
  }
  const min = node.inertMin
  const max = min + inert.length - 1
  if (code >= min && code <= max) {
    inert[code - min] = child
    return
  }
  const nmin = code < min ? code : min
  const nmax = code > max ? code : max
  if (nmax - nmin <= MAX_JUMP_SPAN) {
    const next = new Array<FastNode<T> | undefined>(nmax - nmin + 1)
    const shift = min - nmin
    for (let i = 0; i < inert.length; i++) {
      if (inert[i] !== undefined) next[i + shift] = inert[i]
    }
    next[code - nmin] = child
    node.inert = next
    node.inertMin = nmin
    return
  }
  const heads: number[] = []
  const children: FastNode<T>[] = []
  for (let i = 0; i < inert.length; i++) {
    const item = inert[i]
    if (item !== undefined) {
      heads.push(min + i)
      children.push(item)
    }
  }
  heads.push(code)
  children.push(child)
  node.inert = null
  node.inertMin = 0
  node.heads = heads
  node.children = children
}

function getFastChild<T>(node: FastNode<T>, code: number): FastNode<T> | undefined {
  const inert = node.inert
  if (inert !== null) {
    const idx = (code - node.inertMin) | 0
    return idx >= 0 ? inert[idx] : undefined
  }
  const heads = node.heads
  if (heads !== null) {
    const idx = heads.indexOf(code)
    return idx === -1 ? undefined : node.children![idx]
  }
  return undefined
}

function replaceFastChild<T>(node: FastNode<T>, code: number, child: FastNode<T>): void {
  const inert = node.inert
  if (inert !== null) {
    inert[(code - node.inertMin) | 0] = child
    return
  }
  node.children![node.heads!.indexOf(code)] = child
}

function insertFastText<T>(node: FastNode<T>, text: string): FastNode<T> {
  if (text === "") return node
  const head = text.charCodeAt(0) | 0
  let child = getFastChild(node, head)
  if (child === undefined) {
    const created = createFastNode<T>(text)
    addFastChild(node, created)
    return created
  }
  let shared = 1
  const ct = child.text
  const limit = ct.length < text.length ? ct.length : text.length
  while (shared < limit && ct.charCodeAt(shared) === text.charCodeAt(shared)) shared++
  if (shared < ct.length) {
    const upper = createFastNode<T>(ct.slice(0, shared))
    child.text = ct.slice(shared)
    addFastChild(upper, child)
    replaceFastChild(node, head, upper)
    child = upper
  }
  return insertFastText(child, text.slice(shared))
}

function addFastRoute<T>(root: FastNode<T>, compiled: CompiledRoutePattern, payload: T): void {
  let node = root
  let text = ""
  const segs = compiled.segments
  const paramNames = compiled.paramNames
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!
    if (i > 0) text += "/"
    if (seg.kind === "static") {
      text += seg.value
      continue
    }
    node = insertFastText(node, text)
    text = ""
    if (seg.kind === "param") {
      if (i === segs.length - 1) {
        node.paramPayload = payload
        node.paramNames = paramNames
        return
      }
      if (node.param === null) node.param = createFastNode<T>("")
      node = node.param
    } else if (seg.kind === "wildcard") {
      node.wildPayload = payload
      node.wildNames = paramNames
      return
    } else {
      const parts = seg.parts
      const key = parts
        .map((part) => (part.t === "lit" ? `L${part.v}` : `P${part.c?.key ?? ""}`))
        .join("/")
      let mixed = node.mixedChildren
      if (mixed === null) {
        mixed = []
        node.mixedChildren = mixed
      }
      let child = mixed.find((entry) => entry.key === key)
      if (child === undefined) {
        const shape = mixedSegmentShape(parts)
        child = {
          shape,
          parts,
          checked: constrainedParts(parts),
          paramCount: shape.length - 1,
          node: createFastNode<T>(""),
          key,
        }
        mixed.push(child)
        mixed.sort((a, b) => compareMixedPartsSpecificity(a.parts, b.parts))
      }
      node = child.node
    }
  }
  node = insertFastText(node, text)
  node.payload = payload
  node.names = paramNames
}

/** Monomorphic prefix comparison assuming `path.charCodeAt(at) === text.charCodeAt(0)`. */
function matchRun(text: string, tlen: number, path: string, at: number, end: number): boolean {
  if (tlen < 15) {
    for (let i = 1; i < tlen; i++) {
      if (text.charCodeAt(i) !== path.charCodeAt((at + i) | 0)) return false
    }
    return true
  }
  return path.slice(at, end) === text
}

/** Monomorphic slice comparison starting at index 0 (used for mixed segment heads and tails). */
function matchSliceEq(text: string, tlen: number, path: string, at: number): boolean {
  if (tlen < 15) {
    for (let i = 0; i < tlen; i++) {
      if (text.charCodeAt(i) !== path.charCodeAt((at + i) | 0)) return false
    }
    return true
  }
  return path.slice(at, (at + tlen) | 0) === text
}

// Synchronous capture scratchpad used only by branching-after-param routes.
const cap: string[] = new Array(32)

function makeParamsFromCap(names: readonly string[], count: number): Record<string, string> {
  const params: Record<string, string> = {}
  for (let i = 0; i < count; i++) params[names[i]!] = cap[i]!
  return params
}

/** Unwrap an empty wrapper node (`text === ""`) with a single static child and no fallbacks. */
function unwrapSingle<T>(node: FastNode<T>): FastNode<T> {
  if (
    node.text === "" &&
    node.payload === undefined &&
    node.mixedChildren === null &&
    node.param === null &&
    node.paramPayload === undefined &&
    node.wildPayload === undefined &&
    node.heads === null &&
    node.inert !== null
  ) {
    const inert = node.inert
    let count = 0
    let only: FastNode<T> | undefined
    for (let i = 0; i < inert.length; i++) {
      const item = inert[i]
      if (item !== undefined) {
        count++
        only = item
      }
    }
    if (count === 1 && only !== undefined) return only
  }
  return node
}

interface LinearChain<T> {
  readonly statics: readonly string[]
  readonly names: readonly string[]
  readonly payload: T
  readonly endsStatic: boolean
}

/** Detect a branch-free parameter chain below `node.param`. Wildcard siblings on `node` are still
 * tried after the chain returns `undefined`. */
function extractLinearChain<T>(node: FastNode<T>): LinearChain<T> | null {
  if (node.param === null || node.paramPayload !== undefined) return null
  const statics: string[] = []
  let cur = unwrapSingle(node.param)
  for (;;) {
    if (
      cur.inert !== null ||
      cur.heads !== null ||
      cur.mixedChildren !== null ||
      cur.wildPayload !== undefined
    )
      return null
    if (cur.param !== null && cur.paramPayload === undefined && cur.payload === undefined) {
      statics.push(cur.text)
      cur = unwrapSingle(cur.param)
      continue
    }
    if (cur.param === null && cur.payload === undefined && cur.paramPayload !== undefined) {
      statics.push(cur.text)
      return { statics, names: cur.paramNames!, payload: cur.paramPayload, endsStatic: false }
    }
    if (cur.param === null && cur.paramPayload === undefined && cur.payload !== undefined) {
      statics.push(cur.text)
      return { statics, names: cur.names!, payload: cur.payload, endsStatic: true }
    }
    return null
  }
}

function compileLinearChain<T>(chain: LinearChain<T>): CompiledMatcher<T> | null {
  const { statics, names, payload, endsStatic } = chain
  const count = statics.length
  if (endsStatic && count === 1) {
    // `<p0><s0>$` (e.g. `/a/:x/c/f`)
    const s0 = statics[0]!
    const l0 = s0.length
    const n0 = names[0]!
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl1 = path.indexOf("/", at) | 0
      const end = (sl1 + l0) | 0
      if (sl1 === -1 || end !== len || !matchRun(s0, l0, path, sl1, end)) return undefined
      const params: Record<string, string> = {}
      params[n0] = path.slice(at, sl1)
      return { found: true, payload, params }
    }
  }
  if (!endsStatic && count === 1) {
    // `<p0><s0><p1>$`
    const s0 = statics[0]!
    const l0 = s0.length
    const n0 = names[0]!
    const n1 = names[1]!
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl1 = path.indexOf("/", at) | 0
      const a2 = (sl1 + l0) | 0
      if (sl1 === -1 || a2 >= len || !matchRun(s0, l0, path, sl1, a2)) return undefined
      if (path.charCodeAt(a2) === SLASH || path.indexOf("/", a2) !== -1) return undefined
      const params: Record<string, string> = {}
      params[n0] = path.slice(at, sl1)
      params[n1] = path.slice(a2, len)
      return { found: true, payload, params }
    }
  }
  if (!endsStatic && count === 2) {
    // `<p0><s0><p1><s1><p2>$`
    const s0 = statics[0]!
    const s1 = statics[1]!
    const l0 = s0.length
    const l1 = s1.length
    const n0 = names[0]!
    const n1 = names[1]!
    const n2 = names[2]!
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl1 = path.indexOf("/", at) | 0
      const a2 = (sl1 + l0) | 0
      if (sl1 === -1 || a2 >= len || !matchRun(s0, l0, path, sl1, a2)) return undefined
      if (path.charCodeAt(a2) === SLASH) return undefined
      const sl2 = path.indexOf("/", a2) | 0
      const a3 = (sl2 + l1) | 0
      if (sl2 === -1 || a3 >= len || !matchRun(s1, l1, path, sl2, a3)) return undefined
      if (path.charCodeAt(a3) === SLASH || path.indexOf("/", a3) !== -1) return undefined
      const params: Record<string, string> = {}
      params[n0] = path.slice(at, sl1)
      params[n1] = path.slice(a2, sl2)
      params[n2] = path.slice(a3, len)
      return { found: true, payload, params }
    }
  }
  if (!endsStatic && count === 3) {
    // `<p0><s0><p1><s1><p2><s2><p3>$`
    const s0 = statics[0]!
    const s1 = statics[1]!
    const s2 = statics[2]!
    const l0 = s0.length
    const l1 = s1.length
    const l2 = s2.length
    const n0 = names[0]!
    const n1 = names[1]!
    const n2 = names[2]!
    const n3 = names[3]!
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl1 = path.indexOf("/", at) | 0
      const a2 = (sl1 + l0) | 0
      if (sl1 === -1 || a2 >= len || !matchRun(s0, l0, path, sl1, a2)) return undefined
      if (path.charCodeAt(a2) === SLASH) return undefined
      const sl2 = path.indexOf("/", a2) | 0
      const a3 = (sl2 + l1) | 0
      if (sl2 === -1 || a3 >= len || !matchRun(s1, l1, path, sl2, a3)) return undefined
      if (path.charCodeAt(a3) === SLASH) return undefined
      const sl3 = path.indexOf("/", a3) | 0
      const a4 = (sl3 + l2) | 0
      if (sl3 === -1 || a4 >= len || !matchRun(s2, l2, path, sl3, a4)) return undefined
      if (path.charCodeAt(a4) === SLASH || path.indexOf("/", a4) !== -1) return undefined
      const params: Record<string, string> = {}
      params[n0] = path.slice(at, sl1)
      params[n1] = path.slice(a2, sl2)
      params[n2] = path.slice(a3, sl3)
      params[n3] = path.slice(a4, len)
      return { found: true, payload, params }
    }
  }
  return null
}

type MixedMatcher<T> = (
  path: string,
  at: number,
  segEnd: number,
  len: number,
) => RouterMatch<T> | undefined

interface CompiledMixed<T> {
  /** 0 = 1-param unconstrained leaf, 1 = 1-param unconstrained sub,
   *  2 = 2-param unconstrained leaf, 3 = 2-param unconstrained sub, 4 = general. */
  readonly kind: 0 | 1 | 2 | 3 | 4
  readonly head: string
  readonly headLen: number
  readonly sep: string
  readonly sepLen: number
  readonly tail: string
  readonly tailLen: number
  readonly tailLast: number
  readonly shape: MixedSegmentShape
  readonly checked: readonly MixedPart[] | undefined
  readonly paramCount: number
  readonly payload: T | undefined
  readonly names: readonly string[] | null
  readonly childFn: CompiledMatcher<T> | null
  readonly childText: string
  readonly childLen: number
}

function compileMixedEntry<T>(entry: FastMixedChild<T>, depth: number): CompiledMixed<T> {
  const shape = entry.shape
  const head = shape[0]!
  const tail = shape[shape.length - 1]!
  const sep = entry.paramCount === 2 ? shape[1]! : ""
  const tailLen = tail.length
  const child = unwrapSingle(entry.node)
  const isPureLeaf =
    child.text === "" &&
    child.payload !== undefined &&
    child.inert === null &&
    child.heads === null &&
    child.mixedChildren === null &&
    child.param === null &&
    child.paramPayload === undefined &&
    child.wildPayload === undefined
  const childFn = isPureLeaf ? null : compileFastBody(child, depth + entry.paramCount)
  const childText = isPureLeaf ? "" : child.text
  const childLen = childText.length
  let kind: 0 | 1 | 2 | 3 | 4 = 4
  if (entry.checked === undefined) {
    if (entry.paramCount === 1) kind = isPureLeaf ? 0 : 1
    else if (entry.paramCount === 2) kind = isPureLeaf ? 2 : 3
  }
  return {
    kind,
    head,
    headLen: head.length,
    sep,
    sepLen: sep.length,
    tail,
    tailLen,
    tailLast: tailLen > 0 ? tail.charCodeAt(tailLen - 1) : -1,
    shape,
    checked: entry.checked,
    paramCount: entry.paramCount,
    payload: child.payload,
    names: child.names,
    childFn,
    childText,
    childLen,
  }
}

function compileMixedMatcher<T>(
  mixed: readonly FastMixedChild<T>[],
  depth: number,
): MixedMatcher<T> {
  const entries = mixed.map((entry) => compileMixedEntry(entry, depth))
  // Ultra-fast specialization for a single unconstrained 1-param leaf at depth 0 (e.g. `/:key.txt`).
  if (entries.length === 1 && entries[0]!.kind === 0 && depth === 0) {
    const e = entries[0]!
    const { head, headLen, tail, tailLen, tailLast } = e
    const payload = e.payload!
    const n0 = e.names![0]!
    return (path, at, segEnd, len) => {
      if (segEnd !== len) return undefined
      if (tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== tailLast) return undefined
      const valStart = (at + headLen) | 0
      const valEnd = (segEnd - tailLen) | 0
      if (valEnd <= valStart) return undefined
      if (headLen > 0 && !matchSliceEq(head, headLen, path, at)) return undefined
      if (tailLen > 1 && !matchSliceEq(tail, tailLen, path, valEnd)) return undefined
      const params: Record<string, string> = {}
      params[n0] = path.slice(valStart, valEnd)
      return { found: true, payload, params }
    }
  }
  // Ultra-fast specialization for a single unconstrained 2-param sub at depth 0 (e.g. `/v:major.:minor/info`).
  if (entries.length === 1 && entries[0]!.kind === 3 && depth === 0) {
    const e = entries[0]!
    const { head, headLen, sep, sepLen, tail, tailLen, tailLast, childText, childLen } = e
    const childFn = e.childFn!
    return (path, at, segEnd, len) => {
      if (tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== tailLast) return undefined
      const valStart = (at + headLen) | 0
      const valEnd = (segEnd - tailLen) | 0
      if (valEnd - valStart < 2 + sepLen) return undefined
      if (headLen > 0 && !matchSliceEq(head, headLen, path, at)) return undefined
      if (tailLen > 1 && !matchSliceEq(tail, tailLen, path, valEnd)) return undefined
      const sepIdx = path.indexOf(sep, (valStart + 1) | 0) | 0
      const val2Start = (sepIdx + sepLen) | 0
      if (sepIdx === -1 || val2Start >= valEnd) return undefined
      const nextAt = (segEnd + childLen) | 0
      if (nextAt > len || (childLen > 0 && !matchSliceEq(childText, childLen, path, segEnd))) {
        return undefined
      }
      cap[0] = path.slice(valStart, sepIdx)
      cap[1] = path.slice(val2Start, valEnd)
      return childFn(path, nextAt, len)
    }
  }
  return (path, at, segEnd, len) => {
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i]!
      const kind = e.kind
      if (kind === 0) {
        if (segEnd !== len) continue
        if (e.tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== e.tailLast) continue
        const valStart = (at + e.headLen) | 0
        const valEnd = (segEnd - e.tailLen) | 0
        if (valEnd <= valStart) continue
        if (e.headLen > 0 && !matchSliceEq(e.head, e.headLen, path, at)) continue
        if (e.tailLen > 1 && !matchSliceEq(e.tail, e.tailLen, path, valEnd)) continue
        const params: Record<string, string> = {}
        const val = path.slice(valStart, valEnd)
        if (depth === 0) params[e.names![0]!] = val
        else {
          cap[depth] = val
          for (let k = 0; k <= depth; k++) params[e.names![k]!] = cap[k]!
        }
        return { found: true, payload: e.payload!, params }
      }
      if (kind === 1) {
        if (e.tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== e.tailLast) continue
        const valStart = (at + e.headLen) | 0
        const valEnd = (segEnd - e.tailLen) | 0
        if (valEnd <= valStart) continue
        if (e.headLen > 0 && !matchSliceEq(e.head, e.headLen, path, at)) continue
        if (e.tailLen > 1 && !matchSliceEq(e.tail, e.tailLen, path, valEnd)) continue
        const nextAt = (segEnd + e.childLen) | 0
        if (
          nextAt > len ||
          (e.childLen > 0 && !matchSliceEq(e.childText, e.childLen, path, segEnd))
        ) {
          continue
        }
        cap[depth] = path.slice(valStart, valEnd)
        const hit = e.childFn!(path, nextAt, len)
        if (hit !== undefined) return hit
        continue
      }
      if (kind === 2) {
        if (segEnd !== len) continue
        if (e.tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== e.tailLast) continue
        const valStart = (at + e.headLen) | 0
        const valEnd = (segEnd - e.tailLen) | 0
        if (valEnd - valStart < 2 + e.sepLen) continue
        if (e.headLen > 0 && !matchSliceEq(e.head, e.headLen, path, at)) continue
        if (e.tailLen > 1 && !matchSliceEq(e.tail, e.tailLen, path, valEnd)) continue
        const sepIdx = path.indexOf(e.sep, (valStart + 1) | 0) | 0
        const val2Start = (sepIdx + e.sepLen) | 0
        if (sepIdx === -1 || val2Start >= valEnd) continue
        const params: Record<string, string> = {}
        const v0 = path.slice(valStart, sepIdx)
        const v1 = path.slice(val2Start, valEnd)
        if (depth === 0) {
          params[e.names![0]!] = v0
          params[e.names![1]!] = v1
        } else {
          cap[depth] = v0
          cap[depth + 1] = v1
          for (let k = 0; k <= depth + 1; k++) params[e.names![k]!] = cap[k]!
        }
        return { found: true, payload: e.payload!, params }
      }
      if (kind === 3) {
        if (e.tailLast !== -1 && path.charCodeAt((segEnd - 1) | 0) !== e.tailLast) continue
        const valStart = (at + e.headLen) | 0
        const valEnd = (segEnd - e.tailLen) | 0
        if (valEnd - valStart < 2 + e.sepLen) continue
        if (e.headLen > 0 && !matchSliceEq(e.head, e.headLen, path, at)) continue
        if (e.tailLen > 1 && !matchSliceEq(e.tail, e.tailLen, path, valEnd)) continue
        const sepIdx = path.indexOf(e.sep, (valStart + 1) | 0) | 0
        const val2Start = (sepIdx + e.sepLen) | 0
        if (sepIdx === -1 || val2Start >= valEnd) continue
        const nextAt = (segEnd + e.childLen) | 0
        if (
          nextAt > len ||
          (e.childLen > 0 && !matchSliceEq(e.childText, e.childLen, path, segEnd))
        ) {
          continue
        }
        cap[depth] = path.slice(valStart, sepIdx)
        cap[depth + 1] = path.slice(val2Start, valEnd)
        const hit = e.childFn!(path, nextAt, len)
        if (hit !== undefined) return hit
        continue
      }
      // General fallback: handles constrained params and 3+ captures per segment.
      const seg = path.slice(at, segEnd)
      const values: string[] = []
      if (!matchMixedSegment(e.shape, seg, values, e.checked)) continue
      if (e.childFn === null) {
        if (segEnd !== len) continue
        const params: Record<string, string> = {}
        const total = depth + values.length
        for (let k = 0; k < values.length; k++) cap[depth + k] = values[k]!
        for (let k = 0; k < total; k++) params[e.names![k]!] = cap[k]!
        return { found: true, payload: e.payload!, params }
      }
      const nextAt = (segEnd + e.childLen) | 0
      if (
        nextAt > len ||
        (e.childLen > 0 && !matchSliceEq(e.childText, e.childLen, path, segEnd))
      ) {
        continue
      }
      for (let k = 0; k < values.length; k++) cap[depth + k] = values[k]!
      const hit = e.childFn(path, nextAt, len)
      if (hit !== undefined) return hit
    }
    return undefined
  }
}

function compileFastBody<T>(node: FastNode<T>, depth: number): CompiledMatcher<T> {
  const inert = node.inert
  const heads = node.heads
  const hasStatic = inert !== null || heads !== null
  const hasMixed = node.mixedChildren !== null
  const hasParamLeaf = node.paramPayload !== undefined
  const hasParamSub = node.param !== null
  const hasWild = node.wildPayload !== undefined
  const hasPayload = node.payload !== undefined

  let singleCode = -1
  let singleChild: CompiledMatcher<T> | null = null
  let singleText = ""
  let singleLen = 0
  let jump: (CompiledMatcher<T> | undefined)[] | null = null
  let jumpMin = 0
  let jumpTexts: string[] | null = null
  let jumpLens: Int32Array | null = null
  let sparseHeads: number[] | null = null
  let sparseChildren: CompiledMatcher<T>[] | null = null
  let sparseTexts: string[] | null = null

  if (inert !== null) {
    let count = 0
    let onlyIdx = -1
    for (let i = 0; i < inert.length; i++) {
      if (inert[i] !== undefined) {
        count++
        onlyIdx = i
      }
    }
    if (count === 1) {
      const ch = inert[onlyIdx]!
      singleCode = node.inertMin + onlyIdx
      singleChild = compileFastBody(ch, depth)
      singleText = ch.text
      singleLen = ch.text.length
    } else {
      jumpMin = node.inertMin
      jump = new Array<CompiledMatcher<T> | undefined>(inert.length)
      jumpTexts = new Array<string>(inert.length)
      jumpLens = new Int32Array(inert.length)
      for (let i = 0; i < inert.length; i++) {
        const ch = inert[i]
        if (ch !== undefined) {
          jump[i] = compileFastBody(ch, depth)
          jumpTexts[i] = ch.text
          jumpLens[i] = ch.text.length
        }
      }
    }
  } else if (heads !== null) {
    sparseHeads = heads
    sparseChildren = node.children!.map((ch) => compileFastBody(ch, depth))
    sparseTexts = node.children!.map((ch) => ch.text)
  }

  // Case A: only a single static child.
  if (
    singleChild !== null &&
    !hasPayload &&
    !hasMixed &&
    !hasParamLeaf &&
    !hasParamSub &&
    !hasWild
  ) {
    if (singleLen === 1) {
      return (path, at, len) =>
        at < len && path.charCodeAt(at) === singleCode
          ? singleChild(path, (at + 1) | 0, len)
          : undefined
    }
    return (path, at, len) => {
      const end = (at + singleLen) | 0
      return end <= len &&
        path.charCodeAt(at) === singleCode &&
        matchRun(singleText, singleLen, path, at, end)
        ? singleChild(path, end, len)
        : undefined
    }
  }

  // Case B: only a dense O(1) static jump table.
  if (jump !== null && !hasPayload && !hasMixed && !hasParamLeaf && !hasParamSub && !hasWild) {
    const jTexts = jumpTexts!
    const jLens = jumpLens!
    return (path, at, len) => {
      if (at >= len) return undefined
      const idx = (path.charCodeAt(at) - jumpMin) | 0
      const child = idx >= 0 ? jump[idx] : undefined
      if (child === undefined) return undefined
      const tlen = jLens[idx]!
      const end = (at + tlen) | 0
      if (end > len) return undefined
      if (tlen > 1 && !matchRun(jTexts[idx]!, tlen, path, at, end)) return undefined
      return child(path, end, len)
    }
  }

  // Case C: only a wildcard leaf.
  if (!hasStatic && !hasPayload && !hasMixed && !hasParamLeaf && !hasParamSub && hasWild) {
    const wp = node.wildPayload!
    const wn = node.wildNames!
    if (depth === 0) {
      const n0 = wn[0]!
      return (path, at, len) => {
        const params: Record<string, string> = {}
        params[n0] = path.slice(at, len)
        return { found: true, payload: wp, params }
      }
    }
    return (path, at, len) => {
      cap[depth] = path.slice(at, len)
      return { found: true, payload: wp, params: makeParamsFromCap(wn, depth + 1) }
    }
  }

  // Case D: only a trailing `:param` leaf.
  if (!hasStatic && !hasPayload && !hasMixed && hasParamLeaf && !hasParamSub && !hasWild) {
    const pp = node.paramPayload!
    const pn = node.paramNames!
    if (depth === 0) {
      const n0 = pn[0]!
      return (path, at, len) => {
        if (at >= len || path.charCodeAt(at) === SLASH || path.indexOf("/", at) !== -1) {
          return undefined
        }
        const params: Record<string, string> = {}
        params[n0] = path.slice(at, len)
        return { found: true, payload: pp, params }
      }
    }
    if (depth === 1) {
      const n0 = pn[0]!
      const n1 = pn[1]!
      return (path, at, len) => {
        if (at >= len || path.charCodeAt(at) === SLASH || path.indexOf("/", at) !== -1) {
          return undefined
        }
        const params: Record<string, string> = {}
        params[n0] = cap[0]!
        params[n1] = path.slice(at, len)
        return { found: true, payload: pp, params }
      }
    }
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH || path.indexOf("/", at) !== -1) {
        return undefined
      }
      cap[depth] = path.slice(at, len)
      return { found: true, payload: pp, params: makeParamsFromCap(pn, depth + 1) }
    }
  }

  // Case M: only mixed segments (e.g. `/v:major.:minor/info`, `/files/:name.json` + `:name.txt`).
  if (!hasStatic && !hasPayload && hasMixed && !hasParamLeaf && !hasParamSub && !hasWild) {
    const mixedFn = compileMixedMatcher(node.mixedChildren!, depth)
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl = path.indexOf("/", at) | 0
      return mixedFn(path, at, sl === -1 ? len : sl, len)
    }
  }

  // Case E: `:param` leaf + `:param/...` subtree (common REST `/users/:id` + `/users/:id/posts/:postId`).
  if (
    !hasStatic &&
    !hasPayload &&
    !hasMixed &&
    hasParamLeaf &&
    hasParamSub &&
    !hasWild &&
    depth === 0
  ) {
    const pp = node.paramPayload!
    const n0 = node.paramNames![0]!
    const sub = unwrapSingle(node.param!)
    const subText = sub.text
    const subLen = subText.length
    if (
      sub.inert === null &&
      sub.heads === null &&
      sub.param === null &&
      sub.wildPayload === undefined &&
      sub.paramPayload !== undefined
    ) {
      const pl2 = sub.payload
      const pp2 = sub.paramPayload
      const pn2_0 = sub.paramNames![0]!
      const pn2_1 = sub.paramNames![1]!
      return (path, at, len) => {
        if (at >= len || path.charCodeAt(at) === SLASH) return undefined
        const sl = path.indexOf("/", at) | 0
        if (sl === -1) {
          const params: Record<string, string> = {}
          params[n0] = path.slice(at, len)
          return { found: true, payload: pp, params }
        }
        const a2 = (sl + subLen) | 0
        if (a2 > len || (subLen > 1 && !matchRun(subText, subLen, path, sl, a2))) return undefined
        if (a2 === len) {
          if (pl2 === undefined) return undefined
          const params: Record<string, string> = {}
          params[n0] = path.slice(at, sl)
          return { found: true, payload: pl2, params }
        }
        if (path.charCodeAt(a2) === SLASH || path.indexOf("/", a2) !== -1) return undefined
        const params: Record<string, string> = {}
        params[pn2_0] = path.slice(at, sl)
        params[pn2_1] = path.slice(a2, len)
        return { found: true, payload: pp2, params }
      }
    }
    const subFn = compileFastBody(sub, 1)
    return (path, at, len) => {
      if (at >= len || path.charCodeAt(at) === SLASH) return undefined
      const sl = path.indexOf("/", at) | 0
      if (sl === -1) {
        const params: Record<string, string> = {}
        params[n0] = path.slice(at, len)
        return { found: true, payload: pp, params }
      }
      const end = (sl + subLen) | 0
      if (end > len || (subLen > 1 && !matchRun(subText, subLen, path, sl, end))) return undefined
      cap[0] = path.slice(at, sl)
      return subFn(path, end, len)
    }
  }

  // Case F: terminal + `:param` leaf + `:param/...` subtree at depth 1.
  if (
    !hasStatic &&
    hasPayload &&
    !hasMixed &&
    hasParamLeaf &&
    hasParamSub &&
    !hasWild &&
    depth === 1
  ) {
    const pl = node.payload!
    const n0 = node.names![0]!
    const pp = node.paramPayload!
    const pn0 = node.paramNames![0]!
    const pn1 = node.paramNames![1]!
    const sub = unwrapSingle(node.param!)
    const subFn = compileFastBody(sub, 2)
    const subText = sub.text
    const subLen = subText.length
    return (path, at, len) => {
      if (at === len) {
        const params: Record<string, string> = {}
        params[n0] = cap[0]!
        return { found: true, payload: pl, params }
      }
      if (path.charCodeAt(at) === SLASH) return undefined
      const sl = path.indexOf("/", at) | 0
      if (sl === -1) {
        const params: Record<string, string> = {}
        params[pn0] = cap[0]!
        params[pn1] = path.slice(at, len)
        return { found: true, payload: pp, params }
      }
      const end = (sl + subLen) | 0
      if (end > len || (subLen > 1 && !matchRun(subText, subLen, path, sl, end))) return undefined
      cap[1] = path.slice(at, sl)
      return subFn(path, end, len)
    }
  }

  // Case G: general node with exact static > mixed > param > wildcard backtracking and linear chain fusion.
  const mixedFn = hasMixed ? compileMixedMatcher(node.mixedChildren!, depth) : null
  const linear = depth === 0 ? extractLinearChain(node) : null
  const linearFn = linear !== null ? compileLinearChain(linear) : null
  const sub = hasParamSub ? unwrapSingle(node.param!) : null
  const subFn = sub !== null ? compileFastBody(sub, depth + 1) : null
  const subText = sub !== null ? sub.text : ""
  const subLen = sub !== null ? subText.length : 0
  const pl = node.payload
  const nm = node.names
  const pp = node.paramPayload
  const pn = node.paramNames
  const wp = node.wildPayload
  const wn = node.wildNames

  return (path, at, len) => {
    if (at === len) {
      if (hasPayload) {
        return {
          found: true,
          payload: pl!,
          params: depth === 0 ? EMPTY_PARAMS : makeParamsFromCap(nm!, depth),
        }
      }
      if (hasWild) {
        cap[depth] = ""
        return { found: true, payload: wp!, params: makeParamsFromCap(wn!, depth + 1) }
      }
      return undefined
    }
    const code = path.charCodeAt(at) | 0
    if (singleChild !== null) {
      if (code === singleCode) {
        const end = (at + singleLen) | 0
        if (end <= len && (singleLen === 1 || matchRun(singleText, singleLen, path, at, end))) {
          const hit = singleChild(path, end, len)
          if (hit !== undefined) return hit
        }
      }
    } else if (jump !== null) {
      const idx = (code - jumpMin) | 0
      const child = idx >= 0 ? jump[idx] : undefined
      if (child !== undefined) {
        const tlen = jumpLens![idx]!
        const end = (at + tlen) | 0
        if (end <= len && (tlen === 1 || matchRun(jumpTexts![idx]!, tlen, path, at, end))) {
          const hit = child(path, end, len)
          if (hit !== undefined) return hit
        }
      }
    } else if (sparseHeads !== null) {
      const idx = sparseHeads.indexOf(code)
      if (idx !== -1) {
        const t = sparseTexts![idx]!
        const tlen = t.length
        const end = (at + tlen) | 0
        if (end <= len && (tlen === 1 || matchRun(t, tlen, path, at, end))) {
          const hit = sparseChildren![idx]!(path, end, len)
          if (hit !== undefined) return hit
        }
      }
    }

    if (mixedFn !== null && code !== SLASH) {
      const sl = path.indexOf("/", at) | 0
      const hit = mixedFn(path, at, sl === -1 ? len : sl, len)
      if (hit !== undefined) return hit
    }

    if (linearFn !== null && code !== SLASH) {
      const hit = linearFn(path, at, len)
      if (hit !== undefined) return hit
    } else if ((hasParamLeaf || hasParamSub) && code !== SLASH) {
      const sl = path.indexOf("/", at) | 0
      if (sl === -1) {
        if (hasParamLeaf) {
          const params: Record<string, string> = {}
          const val = path.slice(at, len)
          if (depth === 0) params[pn![0]!] = val
          else if (depth === 1) {
            params[pn![0]!] = cap[0]!
            params[pn![1]!] = val
          } else {
            cap[depth] = val
            for (let i = 0; i <= depth; i++) params[pn![i]!] = cap[i]!
          }
          return { found: true, payload: pp!, params }
        }
      } else if (hasParamSub) {
        const end = (sl + subLen) | 0
        if (end <= len && (subLen === 1 || matchRun(subText, subLen, path, sl, end))) {
          cap[depth] = path.slice(at, sl)
          const hit = subFn!(path, end, len)
          if (hit !== undefined) return hit
        }
      }
    }

    if (hasWild) {
      const params: Record<string, string> = {}
      const val = path.slice(at, len)
      if (depth === 0) params[wn![0]!] = val
      else {
        cap[depth] = val
        for (let i = 0; i <= depth; i++) params[wn![i]!] = cap[i]!
      }
      return { found: true, payload: wp!, params }
    }
    return undefined
  }
}

/** Unified compressed prefix tree owning validation, mixed segments, constraints, 405 reporting,
 * empty-path handling, and explicit-HEAD precedence. */
class FallbackRouter<T> {
  readonly root: RouteNode<T>
  constructor(root: RouteNode<T>) {
    this.root = root
  }
  private readonly staticRoutes = new Map<string, Terminal<T>>()
  private staticLengths = 0
  private dynamicCache: DynamicMatchCacheState<T> | undefined
  private cacheRest = 0
  private cacheProbes = 0
  private cacheHits = 0

  add(method: string, pattern: string | CompiledRoutePattern, payload: T): CompiledRoutePattern {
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
    return compiled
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
    if (terminal === undefined) return NOT_FOUND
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

function routeShapeKey(compiled: CompiledRoutePattern): string {
  const segs = compiled.segments
  let key = ""
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]!
    key += "/"
    if (seg.kind === "static") key += seg.value
    else if (seg.kind === "param") key += ":"
    else if (seg.kind === "wildcard") key += "*"
    else {
      key += "\x01"
      for (let j = 0; j < seg.parts.length; j++) {
        const part = seg.parts[j]!
        key += part.t === "lit" ? `L${part.v}` : `P${part.c?.key ?? ""}`
        if (j + 1 < seg.parts.length) key += "\0"
      }
    }
  }
  return key
}

/** Match registered routes by method and encoded path using per-method static maps and
 * eval-free compiled prefix/segment dispatchers, backed by a unified trie for validation,
 * empty-path handling, explicit-HEAD precedence, and 405 reporting. */
export class Router<T> {
  private readonly root: RouteNode<T> = createNode<T>()
  private readonly fallback = new FallbackRouter<T>(this.root)
  // Direct hot slots for GET and POST avoid a method-map lookup on the majority of traffic.
  private readonly getStatic = new Map<string, RouterMatch<T>>()
  private getStaticMask = 0
  private getStaticMax = 0
  private getRoot: FastNode<T> | null = null
  private getCompiled: CompiledMatcher<T> | null = null

  private readonly postStatic = new Map<string, RouterMatch<T>>()
  private postStaticMask = 0
  private postStaticMax = 0
  private postRoot: FastNode<T> | null = null
  private postCompiled: CompiledMatcher<T> | null = null

  private otherLanes: Map<string, MethodLane<T>> | undefined
  private hasHead = false

  // Fast 404 reject filter: static length ceiling/bitmask, ASCII first chars after `/`,
  // and dynamic shapes registered on non-GET methods that GET does not also cover.
  private anyStaticMask = 0
  private anyStaticMax = 0
  private readonly anyFirst = new Uint8Array(128)
  private readonly anyDynamicFirst = new Uint8Array(128)
  private readonly getDynamicShapes = new Set<string>()
  private readonly uncoveredDynamic = new Set<string>()
  private hasWildRoot = false

  add(method: string, pattern: string | CompiledRoutePattern, payload: T): void {
    // Validate and commit to the unified trie first so any RouteConfigError leaves fast tables clean.
    const compiled = this.fallback.add(method, pattern, payload)
    const upper = method.toUpperCase()
    const path = compiled.pattern
    if (upper === "HEAD") this.hasHead = true

    if (compiled.paramNames.length === 0) {
      const match: RouterMatch<T> = { found: true, payload, params: EMPTY_PARAMS }
      const plen = path.length
      const bit = 1 << plen
      this.anyStaticMask |= bit
      if (plen > this.anyStaticMax) this.anyStaticMax = plen
      if (plen > 1) {
        const firstCode = path.charCodeAt(1)
        if (firstCode < 128) this.anyFirst[firstCode] = 1
        else this.hasWildRoot = true
      }
      if (upper === "GET") {
        this.getStatic.set(path, match)
        this.getStaticMask |= bit
        if (plen > this.getStaticMax) this.getStaticMax = plen
      } else if (upper === "POST") {
        this.postStatic.set(path, match)
        this.postStaticMask |= bit
        if (plen > this.postStaticMax) this.postStaticMax = plen
      } else {
        const lane = this.getOrCreateLane(upper)
        lane.staticMap.set(path, match)
        lane.staticMask |= bit
        if (plen > lane.staticMax) lane.staticMax = plen
      }
      return
    }

    const seg0 = compiled.segments[0]!
    if (seg0.kind === "static") {
      const firstCode = seg0.value.charCodeAt(0)
      if (firstCode < 128) {
        this.anyFirst[firstCode] = 1
        this.anyDynamicFirst[firstCode] = 1
      } else {
        this.hasWildRoot = true
      }
    } else {
      this.hasWildRoot = true
    }

    const shape = routeShapeKey(compiled)
    if (upper === "GET") {
      this.getDynamicShapes.add(shape)
      this.uncoveredDynamic.delete(shape)
      if (this.getRoot === null) this.getRoot = createFastNode<T>("/")
      addFastRoute(this.getRoot, compiled, payload)
      this.getCompiled = null
      return
    }
    if (!this.getDynamicShapes.has(shape)) this.uncoveredDynamic.add(shape)
    if (upper === "POST") {
      if (this.postRoot === null) this.postRoot = createFastNode<T>("/")
      addFastRoute(this.postRoot, compiled, payload)
      this.postCompiled = null
      return
    }
    const lane = this.getOrCreateLane(upper)
    if (lane.root === null) lane.root = createFastNode<T>("/")
    addFastRoute(lane.root, compiled, payload)
    lane.compiled = null
  }

  private getOrCreateLane(method: string): MethodLane<T> {
    let lanes = this.otherLanes
    if (lanes === undefined) {
      lanes = new Map()
      this.otherLanes = lanes
    }
    let lane = lanes.get(method)
    if (lane === undefined) {
      lane = createLane<T>()
      lanes.set(method, lane)
    }
    return lane
  }

  find(method: string, path: string): RouterMatch<T> {
    const len = path.length | 0
    if (len > 0 && path.charCodeAt(0) === SLASH) {
      if (method === "GET") {
        if (len <= this.getStaticMax && (this.getStaticMask & (1 << len)) !== 0) {
          const hit = this.getStatic.get(path)
          if (hit !== undefined) return hit
        }
        if (this.getRoot !== null) {
          let fn = this.getCompiled
          if (fn === null) fn = this.getCompiled = compileFastBody(this.getRoot, 0)
          const hit = fn(path, 1, len)
          if (hit !== undefined) return hit
        }
        // If GET covers every non-GET dynamic shape and this length cannot hit any static route,
        // a miss here is guaranteed to be a 404.
        if (
          this.uncoveredDynamic.size === 0 &&
          (len > this.anyStaticMax || (this.anyStaticMask & (1 << len)) === 0)
        ) {
          return NOT_FOUND
        }
      } else if (method === "POST") {
        if (len <= this.postStaticMax && (this.postStaticMask & (1 << len)) !== 0) {
          const hit = this.postStatic.get(path)
          if (hit !== undefined) return hit
        }
        if (this.postRoot !== null) {
          let fn = this.postCompiled
          if (fn === null) fn = this.postCompiled = compileFastBody(this.postRoot, 0)
          const hit = fn(path, 1, len)
          if (hit !== undefined) return hit
        }
      } else if (method === "HEAD") {
        if (this.hasHead) return this.fallback.find(method, path)
        if (len <= this.getStaticMax && (this.getStaticMask & (1 << len)) !== 0) {
          const hit = this.getStatic.get(path)
          if (hit !== undefined) return hit
        }
        if (this.getRoot !== null) {
          let fn = this.getCompiled
          if (fn === null) fn = this.getCompiled = compileFastBody(this.getRoot, 0)
          const hit = fn(path, 1, len)
          if (hit !== undefined) return hit
        }
        if (
          this.uncoveredDynamic.size === 0 &&
          (len > this.anyStaticMax || (this.anyStaticMask & (1 << len)) === 0)
        ) {
          return NOT_FOUND
        }
      } else if (this.otherLanes !== undefined) {
        const lane = this.otherLanes.get(method)
        if (lane !== undefined) {
          if (len <= lane.staticMax && (lane.staticMask & (1 << len)) !== 0) {
            const hit = lane.staticMap.get(path)
            if (hit !== undefined) return hit
          }
          if (lane.root !== null) {
            let fn = lane.compiled
            if (fn === null) fn = lane.compiled = compileFastBody(lane.root, 0)
            const hit = fn(path, 1, len)
            if (hit !== undefined) return hit
          }
        }
      }

      // Fast 404 reject: skip the fallback trie when the first char or length cannot match any route.
      if (!this.hasWildRoot && len > 1) {
        const c = path.charCodeAt(1) | 0
        if (c < 128 && this.anyFirst[c] === 0) return NOT_FOUND
        if (
          (len > this.anyStaticMax || (this.anyStaticMask & (1 << len)) === 0) &&
          (c >= 128 || this.anyDynamicFirst[c] === 0)
        ) {
          return NOT_FOUND
        }
      }
    }

    return this.fallback.find(method, path)
  }
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
