/** Grammar for a single named capture. */
export const PARAM_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
/** Prototype names that cannot safely become route parameter keys. */
export const RESERVED_PARAM_NAMES = new Set(["__proto__", "constructor", "prototype"])
/** Private brand for validated, compiled patterns. */
export const COMPILED_ROUTE_PATTERN: unique symbol = Symbol("nifra.compiled-route-pattern")
/** One static, mixed, parameter or wildcard segment of a compiled path. */
export type RoutePatternSegment =
  | { readonly kind: "static"; readonly value: string }
  | { readonly kind: "param"; readonly name: string }
  | { readonly kind: "wildcard"; readonly name: string }
  /** A segment that is part literal, part parameter: `:key.txt`, `feed.:format`, `v:major.:minor`. */
  | { readonly kind: "mixed"; readonly parts: readonly MixedPart[] }
/** One literal or constrained capture in a mixed segment. */
export type MixedPart =
  | { readonly t: "lit"; readonly v: string }
  | { readonly t: "param"; readonly name: string; readonly c?: ParamConstraint | undefined }
/** Validated character bounds or a finite list of allowed values. */
export interface ParamConstraint {
  /** The text between the braces, as written. */
  readonly source: string
  /** The accepted values, for a list (`en|fr|de`), in the order written. */
  readonly oneOf?: readonly string[] | undefined
  /** The same values as the keys of an object with no prototype, which is what a value is looked up in. */
  readonly index?: Readonly<Record<string, 1>> | undefined

  readonly mask: string
  /** For a class: the fewest and the most characters a value may have. */
  readonly min: number
  readonly max: number
  /** How many characters the class holds, or how many values the list has. */
  readonly size: number

  readonly key: string
}
/** Frozen route grammar and ordered capture names shared by matching and path generation. */
export interface CompiledRoutePattern {
  readonly [COMPILED_ROUTE_PATTERN]: true
  readonly pattern: string
  readonly segments: readonly RoutePatternSegment[]
  readonly paramNames: readonly string[]
}
/** Decoded captures or the reason a standalone match failed. */
export type RoutePatternMatch =
  | { readonly matched: true; readonly params: Record<string, string> }
  | { readonly matched: false; readonly reason: "not-found" | "malformed" }
/** Decode router captures under one rule. Plain values take the zero-allocation path; malformed
 * escapes return `null`, allowing HTTP to emit 400 while client navigation declines the match. */
export function decodeRouteParams(raw: Record<string, string>): Record<string, string> | null {
  let out: Record<string, string> | undefined
  for (const key in raw) {
    const value = raw[key]!
    if (!value.includes("%")) continue
    try {
      out ??= { ...raw }
      out[key] = decodeURIComponent(value)
    } catch {
      return null
    }
  }
  return out ?? raw
}
