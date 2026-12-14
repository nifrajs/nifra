import { canCheckCopies, recordKitCopy } from "../copies.ts"
import { RouteConfigError } from "../errors.ts"
import { compileRoutePattern } from "./compile.ts"
import { constrainedParts, mixedSegmentShape } from "./mixed.ts"
import type {
  DynamicMatchCacheEntry,
  DynamicMatchCacheState,
  RouteNode,
  RouterMatch,
  Terminal,
} from "./route-tree.ts"
import {
  buildParams,
  createNode,
  DYNAMIC_MATCH_CACHE_CHARS,
  DYNAMIC_MATCH_CACHE_MAX,
  DYNAMIC_MATCH_PENDING_CHARS,
  DYNAMIC_MATCH_PENDING_MAX,
  EMPTY_PARAMS,
  isRegistrableMethod,
  matchNode,
  resolve,
  SLASH,
  sameNames,
} from "./route-tree.ts"
import type { CompiledRoutePattern } from "./segments.ts"
import { compareMixedPartsSpecificity } from "./specificity.ts"

export type { Method, RouteMethod, RouterMatch } from "./route-tree.ts"
export { EMPTY_PARAMS, isRegistrableMethod, METHODS } from "./route-tree.ts"
/** Match registered routes by method and encoded path using a segment trie. */
export class Router<T> {
  private readonly root: RouteNode<T>

  private readonly staticRoutes: Map<string, Terminal<T>>

  private readonly paramValuesScratch: string[]
  private dynamicCache: DynamicMatchCacheState<T> | undefined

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
    }
  }

  find(method: string, path: string): RouterMatch<T> {
    const len = path.length
    const leading = len > 0 && path.charCodeAt(0) === SLASH

    // Fast path: a fully-static path resolves in one map lookup, no trie walk.
    if (leading) {
      const staticTerminal = this.staticRoutes.get(path)
      if (staticTerminal !== undefined) {
        return resolve(staticTerminal, method, EMPTY_PARAMS)
      }
    }

    return this.findDynamic(method, path, leading, len)
  }

  private findDynamic(method: string, path: string, leading: boolean, len: number): RouterMatch<T> {
    if (leading) {
      const cached = this.dynamicCache?.cache?.get(path)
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
      if (leading && terminal.paramNames.length > 0) {
        this.maybeCacheDynamicMatch(path, terminal, paramValues)
      }
      return resolve(terminal, method, buildParams(terminal.paramNames, paramValues))
    } finally {
      paramValues.length = 0
    }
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
