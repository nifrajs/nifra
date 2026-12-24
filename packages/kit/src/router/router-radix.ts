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
/** Match below a node whose own text ends at `at`, backtracking in segment specificity order:
 * static text, mixed segments, a parameter, then a wildcard. */
export function matchNode<T>(
  node: RouteNode<T>,
  path: string,
  at: number,
  len: number,
  paramValues: string[],
): Terminal<T> | undefined {
  if (at === len) {
    if (node.terminal !== undefined) return node.terminal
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
        const found = matchNode(child, path, end, len, paramValues)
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
        if (!matchMixedSegment(child.shape, seg, paramValues, child.checked)) continue
        const found = matchNode(child.node, path, end, len, paramValues)
        if (found !== undefined) return found
        // Backtrack: a mixed segment pushed a value per parameter, not a single one, so unwind
        // exactly that many or every later param reads a value of an abandoned branch.
        for (let i = 1; i < child.shape.length; i++) paramValues.pop()
      }
    }
    if (paramChild !== undefined) {
      paramValues.push(seg)
      const found = matchNode(paramChild, path, end, len, paramValues)
      if (found !== undefined) return found
      paramValues.pop()
    }
  }

  const wildcard = node.wildcardChild
  if (wildcard !== undefined && wildcard.terminal !== undefined) {
    // Capture the rest of the path verbatim from this segment's start.
    paramValues.push(path.slice(at))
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

/** Match registered routes by method and encoded path using a compressed prefix tree. */
export class Router<T> {
  private readonly root: RouteNode<T> = createNode<T>()

  private readonly staticRoutes = new Map<string, Terminal<T>>()
  /** One bit per static path length, modulo 32. Looking a new string up means hashing it, and
   * most parameterized paths have a length no static route has. */
  private staticLengths = 0

  add(method: string, pattern: string | CompiledRoutePattern, payload: T): void {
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

    // A new array each time: emptying a shared one drops its storage, which then grows again.
    const paramValues: string[] = []
    const target = leading ? path : `/${path}`
    const terminal = matchNode(this.root, target, 0, target.length, paramValues)
    // An empty path is not `/`: only a root wildcard, which captures nothing, answers it.
    if (terminal === undefined || (len === 0 && terminal.paramNames.length === 0)) {
      return { found: false, reason: "not-found" }
    }
    return resolve(terminal, method, buildParams(terminal.paramNames, paramValues))
  }
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
