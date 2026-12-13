import type {
  CompiledRoutePattern,
  MixedPart,
  ParamConstraint,
  RoutePatternSegment,
} from "./segments.ts"

/** Weight for {@link compareRoutePatternSpecificity}. A mixed segment constrains more than a bare
 * param (it pins literal text) and less than a fully static one, so it sits between them. */
const SPECIFICITY: Readonly<Record<RoutePatternSegment["kind"], number>> = {
  static: 4,
  mixed: 3,
  param: 2,
  wildcard: 1,
}
/** Rank mixed segments by literal weight and constraint specificity. */
export function compareMixedPartsSpecificity(
  left: readonly MixedPart[],
  right: readonly MixedPart[],
): number {
  const literalWeight = (parts: readonly MixedPart[]): number =>
    parts.reduce((sum, part) => (part.t === "lit" ? sum + part.v.length : sum), 0)
  const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0)
  const rank = (constraint: ParamConstraint | undefined): number =>
    constraint ? (constraint.oneOf ? 0 : 1) : 2

  const weightDifference = literalWeight(right) - literalWeight(left)
  if (weightDifference !== 0) return weightDifference

  const length = Math.max(left.length, right.length)
  for (let i = 0; i < length; i++) {
    const a = left[i]
    const b = right[i]
    if (a === undefined || b === undefined) return b === undefined ? -1 : 1
    if (a.t !== b.t) return a.t === "lit" ? -1 : 1
    if (a.t === "lit" && b.t === "lit" && a.v !== b.v) {
      return a.v.length === b.v.length ? order(a.v, b.v) : b.v.length - a.v.length
    }
    if (a.t === "param" && b.t === "param") {
      const x = a.c
      const y = b.c
      const difference =
        rank(x) - rank(y) ||
        (x && y && (x.size - y.size || x.max - x.min - (y.max - y.min) || order(x.key, y.key)))
      if (difference) return difference
    }
  }

  // Same kinds in the same order with the same literals and constraints: the two are one shape.
  // Parameter names do not enter into what a segment matches, so they do not order it either.
  return 0
}
/** Core precedence: static > mixed > param > wildcard at the first differing segment, independent of
 * registration order. */
export function compareRoutePatternSpecificity(
  left: CompiledRoutePattern,
  right: CompiledRoutePattern,
): number {
  const length = Math.max(left.segments.length, right.segments.length)
  for (let i = 0; i < length; i++) {
    const a = left.segments[i]
    const b = right.segments[i]
    if (a === undefined || b === undefined) return b === undefined ? -1 : 1
    const aWeight = SPECIFICITY[a.kind]
    const bWeight = SPECIFICITY[b.kind]
    if (aWeight !== bWeight) return bWeight - aWeight
    if (a.kind === "mixed" && b.kind === "mixed") {
      const mixed = compareMixedPartsSpecificity(a.parts, b.parts)
      if (mixed !== 0) return mixed
    }
  }
  return 0
}
/** Order routes in place using the trie's precedence rules. */
export function sortRoutesBySpecificity<T extends { readonly pattern: CompiledRoutePattern }>(
  routes: T[],
): T[] {
  return routes.sort((left, right) => compareRoutePatternSpecificity(left.pattern, right.pattern))
}
