import { canCheckCopies, recordKitCopy } from "../copies.ts"
import { escapeRegex } from "./constraint.ts"
import type { MixedSegmentShape } from "./mixed.ts"
import { constrainedParts, matchMixedSegment, mixedSegmentShape } from "./mixed.ts"
import type { CompiledRoutePattern, MixedPart, RoutePatternMatch } from "./segments.ts"
import { COMPILED_ROUTE_PATTERN, decodeRouteParams } from "./segments.ts"

export { compileRoutePattern, expandOptionalParams } from "./compile.ts"
export { paramConstraint } from "./constraint.ts"
export type { FilledRoutePath } from "./fill.ts"
export { fillRoutePath } from "./fill.ts"
export type { MixedSegmentShape } from "./mixed.ts"
export {
  constrainedParts,
  matchMixedSegment,
  mixedSegmentShape,
  mixedSegmentSource,
} from "./mixed.ts"
export { browserPathSegment, decodePathSegment, encodePathSegment } from "./path-codec.ts"
export { isSameOriginPath } from "./same-origin-path.ts"
export type {
  CompiledRoutePattern,
  MixedPart,
  ParamConstraint,
  RoutePatternMatch,
  RoutePatternSegment,
} from "./segments.ts"
export { decodeRouteParams } from "./segments.ts"
export {
  compareMixedPartsSpecificity,
  compareRoutePatternSpecificity,
  sortRoutesBySpecificity,
} from "./specificity.ts"

/** What {@link matchRoutePattern} needs per compiled pattern: the whole-path regex, and for each mixed
 * segment its shape and, when it has a constraint, its parts (both indexed like `segments`,
 * `undefined` elsewhere). */
interface PatternMatcher {
  readonly regex: RegExp
  readonly shapes: readonly (MixedSegmentShape | undefined)[]
  readonly checked: readonly (readonly MixedPart[] | undefined)[]
}

const MATCHER_CACHE = new WeakMap<CompiledRoutePattern, PatternMatcher>()
function matcherOf(compiled: CompiledRoutePattern): PatternMatcher {
  let matcher = MATCHER_CACHE.get(compiled)
  if (matcher === undefined) {
    if (compiled[COMPILED_ROUTE_PATTERN] !== true) {
      throw new TypeError("route pattern was not produced by compileRoutePattern()")
    }
    const parts = compiled.segments.map((segment) =>
      segment.kind === "static"
        ? escapeRegex(segment.value)
        : segment.kind === "wildcard"
          ? "(.+)"
          : "([^/]+)",
    )
    matcher = {
      regex: new RegExp(parts.length === 0 ? "^/$" : `^/${parts.join("/")}$`),
      shapes: compiled.segments.map((segment) =>
        segment.kind === "mixed" ? mixedSegmentShape(segment.parts) : undefined,
      ),
      checked: compiled.segments.map((segment) =>
        segment.kind === "mixed" ? constrainedParts(segment.parts) : undefined,
      ),
    }
    MATCHER_CACHE.set(compiled, matcher)
  }
  return matcher
}
/** Match one compiled pattern and return decoded captures. The caller decides cross-pattern order. */
export function matchRoutePattern(
  compiled: CompiledRoutePattern,
  pathname: string,
): RoutePatternMatch {
  const matcher = matcherOf(compiled)
  const match = matcher.regex.exec(pathname)
  if (match === null) return { matched: false, reason: "not-found" }
  const params: Record<string, string> = {}
  const names = compiled.paramNames
  // One capture group per dynamic segment, in order. A mixed segment's group is the whole segment,
  // which the scanner splits into that segment's parameters.
  let group = 1
  let name = 0
  let captures: string[] | undefined
  for (let i = 0; i < compiled.segments.length; i++) {
    if (compiled.segments[i]!.kind === "static") continue
    const value = match[group++] ?? ""
    const shape = matcher.shapes[i]
    if (shape === undefined) {
      params[names[name++]!] = value
      continue
    }
    captures ??= []
    captures.length = 0
    if (!matchMixedSegment(shape, value, captures, matcher.checked[i])) {
      return { matched: false, reason: "not-found" }
    }
    for (const capture of captures) params[names[name++]!] = capture
  }
  const decoded = decodeRouteParams(params)
  return decoded === null
    ? { matched: false, reason: "malformed" }
    : { matched: true, params: decoded }
}

if (canCheckCopies && process.env.NODE_ENV !== "production") recordKitCopy()
