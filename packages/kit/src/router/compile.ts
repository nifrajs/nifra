import { RouteConfigError } from "../errors.ts"
import { paramNameHint, validParamName } from "./constraint.ts"
import { splitMixed } from "./mixed.ts"
import type { CompiledRoutePattern, RoutePatternSegment } from "./segments.ts"
import { COMPILED_ROUTE_PATTERN } from "./segments.ts"

/** Whether a segment is `:name?` or `:name{constraint}?` and nothing else. The caller has seen
 * that the pattern ends in `?`; a segment before the last one is tested for it here. */
function isOptionalParam(segment: string): boolean {
  const parts = segment.endsWith("?") ? splitMixed(segment.slice(0, -1)) : undefined
  return parts?.length === 1 && parts[0]!.t === "param"
}
/** Expand trailing optional parameters into concrete patterns before registration. */
export function expandOptionalParams(pattern: string): readonly string[] {
  if (pattern.charCodeAt(pattern.length - 1) !== 63 /* ? */) return [pattern]
  const segments = pattern.split("/")
  let first = segments.length
  while (first > 1 && isOptionalParam(segments[first - 1]!)) first--
  let form = segments.slice(0, first).join("/")
  const forms = [form || "/"]
  for (let i = first; i < segments.length; i++) {
    form += `/${segments[i]!.slice(0, -1)}`
    forms.push(form)
  }
  return forms
}
/** Parse and validate Nifra's strict route grammar once. Trailing slashes remain significant. */
export function compileRoutePattern(path: string): CompiledRoutePattern {
  if (path.length === 0 || path.charCodeAt(0) !== 47 /* / */) {
    throw new RouteConfigError("INVALID_PATH", `path must start with "/": "${path}"`)
  }
  // Routing compares the raw request path, and a browser sends `/café` as `/caf%C3%A9`: literal text
  // is registered as a request spells it. Only controls, space and non-ASCII are encoded.
  const pattern = path.normalize("NFC").replace(/[^!-~]/gu, encodeURIComponent)
  const raw = pattern === "/" ? [] : pattern.slice(1).split("/")
  const segments: RoutePatternSegment[] = []
  const paramNames: string[] = []
  const capture = (name: string, wildcard = false) => {
    if (paramNames.includes(name))
      throw new RouteConfigError(
        "DUPLICATE_PARAM",
        `duplicate parameter "${wildcard ? "" : ":"}${name}" in "${pattern}"`,
      )
    paramNames.push(name)
  }
  const invalid = (name: string): never => {
    throw new RouteConfigError(
      "INVALID_PARAM_NAME",
      `invalid parameter ":${name}" in "${pattern}"${paramNameHint(name)}`,
    )
  }
  for (let i = 0; i < raw.length; i++) {
    const value = raw[i]!
    const first = value.charCodeAt(0)
    if (first === 58 && validParamName(value.slice(1))) {
      const name = value.slice(1)
      capture(name)
      segments.push(Object.freeze({ kind: "param", name }))
      continue
    }
    if (first === 42 /* * */) {
      if (i !== raw.length - 1) {
        throw new RouteConfigError(
          "WILDCARD_NOT_LAST",
          `wildcard must be the final segment in "${pattern}"`,
        )
      }
      const name = value.length === 1 ? "*" : value.slice(1)
      if (name !== "*" && !validParamName(name)) {
        throw new RouteConfigError(
          "INVALID_PARAM_NAME",
          `invalid wildcard "*${name}" in "${pattern}"`,
        )
      }
      capture(name, true)
      segments.push(Object.freeze({ kind: "wildcard", name }))
      continue
    }
    const mixed = value.includes(":") ? splitMixed(value) : undefined
    if (mixed !== undefined) {
      for (const part of mixed) {
        if (part.t !== "param") continue
        if (!validParamName(part.name)) invalid(part.name)
        capture(part.name)
      }
      segments.push(Object.freeze({ kind: "mixed", parts: Object.freeze(mixed) }))
      continue
    }
    if (first === 58) invalid(value.slice(1))
    segments.push(Object.freeze({ kind: "static", value }))
  }
  const compiled = Object.freeze<CompiledRoutePattern>({
    [COMPILED_ROUTE_PATTERN]: true,
    pattern,
    segments: Object.freeze(segments),
    paramNames: Object.freeze(paramNames),
  })
  return compiled
}
