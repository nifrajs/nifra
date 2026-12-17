import { canCheckCopies, recordKitCopy } from "../copies.ts"

import { RouteConfigError } from "../errors.ts"

// One URL path segment, encoded and decoded. Every place that spells a value into a path calls this
// module, so a link, a prerendered file, a client request and a public asset agree on one spelling.

const HEX = "0123456789ABCDEF"

const UNRESERVED = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"

function rawTable(chars: string): Uint8Array {
  const table = new Uint8Array(128)
  for (let i = 0; i < chars.length; i++) table[chars.charCodeAt(i)] = 1
  return table
}

const CANONICAL = /* @__PURE__ */ rawTable(`${UNRESERVED}!$&'()*+,:=@`)

// What a browser leaves as written in a path: the canonical set plus `;`, `[`, `]` and `|`.
const BROWSER = /* @__PURE__ */ rawTable(`${UNRESERVED}!$&'()*+,:=@;[]|`)

function encodeNonAscii(run: string): string {
  try {
    return encodeURIComponent(run)
  } catch {
    throw new RangeError("[nifra/core] a path segment cannot hold a lone surrogate")
  }
}

function encodeWith(raw: Uint8Array, value: string): string {
  if (value === "." || value === "..") {
    throw new RangeError(
      `[nifra/core] a path segment cannot be ${JSON.stringify(value)}: every spelling of it is a dot segment to a URL parser`,
    )
  }
  const length = value.length
  let out = ""
  let start = 0
  let i = 0
  while (i < length) {
    const code = value.charCodeAt(i)
    if (code < 128 && raw[code] === 1) {
      i++
      continue
    }
    out += value.slice(start, i)
    if (code < 128) {
      out += `%${HEX[code >> 4]}${HEX[code & 15]}`
      i++
    } else {
      let end = i + 1
      while (end < length && value.charCodeAt(end) >= 128) end++
      out += encodeNonAscii(value.slice(i, end))
      i = end
    }
    start = i
  }
  return start === 0 ? value : out + value.slice(start)
}

/** Encode a parameter as a single path segment and reject dot segments. */
export function encodePathSegment(value: string): string {
  return encodeWith(CANONICAL, value)
}

/** Apply the browser's path spelling to a single segment. */
export function browserPathSegment(value: string): string {
  return encodeWith(BROWSER, value)
}

/** Decode a single path segment, returning undefined for malformed escapes. */
export function decodePathSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw)
  } catch {
    return undefined
  }
}

/** Accept absolute paths that stay on the same origin after browser normalization. */
export function isSameOriginPath(value: string): boolean {
  if (!value.startsWith("/") || value.startsWith("//")) return false
  // Scanned by character code rather than matched by regex: no control characters have to be written
  // into a pattern, and the check is a single pass over a short string.
  for (let i = 1; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code === 0x5c /* \ */ || code <= 0x1f || code === 0x7f) return false
  }
  return (
    !(value.includes(".") || value.includes("%")) ||
    !new URL(value, "http://n.invalid").pathname.startsWith("//")
  )
}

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

// No pattern text ever becomes a RegExp. This recognises the constraint grammar, anchored at a `{`:
// group 1 is a class, 2 its count (3 and 4 the bounds), 5 a list of values.
const CONSTRAINT =
  /^\{(?:(\[(?:[\w.~!$&'()+,;=@-]|\\[dw])+]|\\[dw])(\+|\{(\d+)(?:,(\d*))?})?|([\w.~-]+(?:\|[\w.~-]+)+))}/
/** Parse a fixed constraint grammar without compiling arbitrary regular expressions. */
export function paramConstraint(text: string): ParamConstraint | undefined {
  const found = CONSTRAINT.exec(text)
  if (found === null) return undefined
  const oneOf = found[5]?.split("|")
  const table: number[] = new Array(128).fill(0)
  let min = 1
  let max = 1
  const set = (from: number, to: number): unknown => table.fill(1, from, to + 1)
  // A list has no class to read: `body` is empty for it, and so is the count.
  const body = found[1] ?? ""
  const members = body.length > 2 ? body.slice(1, -1) : body
  for (let i = 0; i < members.length; i++) {
    const from = members.charCodeAt(i)
    let to = from
    if (from === 92 /* \ */) {
      if (members[++i] === "w") {
        set(65, 90)
        set(95, 95)
        set(97, 122)
      }
      set(48, 57)
      continue
    }
    // `x-y` is a range when something follows the hyphen; a hyphen at either end is itself.
    if (members[i + 1] === "-" && i + 2 < members.length) {
      i += 2
      to = members.charCodeAt(i)
      // A range that takes in `%` would let a percent-escape through, and the handler would then
      // see a value other than the one tested.
      if (to === 92 || to < from || (from < 37 && to > 37)) return undefined
    }
    set(from, to)
  }
  if (found[2] !== undefined) {
    min = Number(found[3] ?? 1)
    max = found[2] === "+" || found[4] === "" ? Infinity : Number(found[4] ?? found[3])
    if (min < 1 || max < min) return undefined
  }
  const mask = table.join("")
  let index: Record<string, 1> | undefined
  if (oneOf) {
    const entries: Record<string, 1> = Object.create(null)
    for (const value of oneOf) entries[value] = 1
    index = entries
  }
  return Object.freeze({
    source: found[0].slice(1, -1),
    oneOf: oneOf && Object.freeze(oneOf),
    index: index && Object.freeze(index),
    mask,
    min,
    max,
    size: oneOf ? oneOf.length : mask.split("1").length - 1,
    key: oneOf ? [...oneOf].sort().join("|") : `${mask},${min},${max}`,
  })
}
// Runs per request: lookups hit a string or a frozen object, as a frozen array reads several times slower.
/** Check a raw path capture against its optional constraint. */
export function satisfies(constraint: ParamConstraint | undefined, value: string): boolean {
  if (!constraint) return true
  if (constraint.index) return constraint.index[value] === 1
  let i = value.length
  if (i < constraint.min || i > constraint.max) return false
  const mask = constraint.mask
  // A code past 127 reads outside the mask, which is `NaN` and so not a `1`.
  while (i-- > 0) if (mask.charCodeAt(value.charCodeAt(i)) !== 49 /* 1 */) return false
  return true
}
/** Accept a parameter identifier only if its name is safe to store. */
export function validParamName(name: string): boolean {
  return PARAM_NAME.test(name) && !RESERVED_PARAM_NAMES.has(name)
}
/** Explain why a parameter identifier cannot be registered. */
export function paramNameHint(name: string): string {
  if (RESERVED_PARAM_NAMES.has(name)) return ` - "${name}" is reserved (prototype key)`
  if (name.length === 0) return ` - ":" needs a name after it`
  // No "a segment is wholly static or wholly a parameter" case here any more: mixed segments made
  // that message obsolete. `:id.json` was the shape it explained, and `:id.json` now compiles.
  return ` - a name must match ${PARAM_NAME.source}`
}
/** Quote literal path text for the standalone route matcher. */
export function escapeRegex(value: string): string {
  return value.replace(/[.*+?^()|[\]\\{}$]/g, "\\$&")
}

/** Separate literal text and named captures within a mixed segment. */
export function splitMixed(value: string): MixedPart[] | undefined {
  const parts: MixedPart[] = []
  let start = 0
  for (let i = value.indexOf(":"); i !== -1; i = value.indexOf(":", i + 1)) {
    const name = /^[A-Za-z_]\w*/.exec(value.slice(i + 1))?.[0]
    if (!name) continue
    const end = i + 1 + name.length
    if (end === value.length && i > 0 && /\w/.test(value[i - 1]!)) continue
    if (start < i) parts.push({ t: "lit", v: value.slice(start, i) })
    const c = paramConstraint(value.slice(end))
    parts.push({ t: "param", name, c })
    start = end + (c ? c.source.length + 2 : 0)
    i = start - 1
  }
  if (!parts.length) return undefined
  if (start < value.length) parts.push({ t: "lit", v: value.slice(start) })
  return parts
}
/** Build an escaped matcher source that also identifies equivalent mixed shapes. */
export function mixedSegmentSource(parts: readonly MixedPart[]): string {
  let source = ""
  for (const part of parts) {
    source +=
      part.t === "lit"
        ? escapeRegex(part.v)
        : part.c === undefined
          ? "([^/]+?)"
          : `(${part.c.oneOf?.map(escapeRegex).join("|") ?? part.c.source})`
  }
  return source
}
/** Ordered literals and capture positions used by the mixed-segment scanner. */
export type MixedSegmentShape = readonly string[]
/** Lay a mixed segment's parts out as a {@link MixedSegmentShape}. Done once, at registration. */
export function mixedSegmentShape(parts: readonly MixedPart[]): MixedSegmentShape {
  // Two literals are never adjacent, so a literal fills the open slot and a parameter opens the next.
  const shape = [""]
  for (const part of parts) {
    if (part.t === "lit") shape[shape.length - 1] = part.v
    else shape.push("")
  }
  return shape
}
/** Return the parts that need a constraint check after capture. */
export function constrainedParts(parts: readonly MixedPart[]): readonly MixedPart[] | undefined {
  return parts.some((part) => part.t === "param" && part.c) ? parts : undefined
}
/** Capture one mixed segment without compiling user-supplied regular expressions. */
export function matchMixedSegment(
  shape: MixedSegmentShape,
  segment: string,
  out: string[],
  checked?: readonly MixedPart[],
): boolean {
  const last = shape.length - 1
  const head = shape[0]!
  const tail = shape[last]!
  let at = head.length
  const end = segment.length - tail.length
  // The first parameter needs a character between the two end literals. This also refuses end
  // literals that would overlap in the text (`a.:x.b` against `a.b`).
  if (at >= end) return false
  if (at !== 0 && !segment.startsWith(head)) return false
  if (end !== segment.length && !segment.endsWith(tail)) return false
  const base = out.length
  for (let i = 1; i < last; i++) {
    const separator = shape[i]!
    // An empty separator is found right here, which gives the parameter before it one character.
    const found = segment.indexOf(separator, at + 1)
    const next = found + separator.length
    // The parameter after this separator needs a character before the trailing literal. A first
    // occurrence that leaves none means every later one does too.
    if (found === -1 || next >= end) {
      out.length = base
      return false
    }
    out.push(segment.slice(at, found))
    at = next
  }
  out.push(segment.slice(at, end))
  if (checked !== undefined) {
    let value = base
    for (const part of checked) {
      if (part.t === "param" && !satisfies(part.c, out[value++]!)) {
        out.length = base
        return false
      }
    }
  }
  return true
}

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
      segments.push(
        Object.freeze({
          kind: "mixed",
          parts: Object.freeze(mixed.map((part) => Object.freeze(part))),
        }),
      )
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
          ? "(.*)"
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

/** Encoded path or the names of missing and invalid arguments. */
export type FilledRoutePath =
  | { readonly ok: true; readonly path: string }
  | {
      readonly ok: false
      /** Params the pattern names that `params` leaves out or holds as the empty string. */
      readonly missing: readonly string[]
      /** Params whose value cannot be carried or would be split differently by this pattern. */
      readonly invalid: readonly string[]
    }
/** Encode route parameters and report values that cannot round-trip through the pattern. */
export function fillRoutePath(
  pattern: string | CompiledRoutePattern,
  params: Readonly<Record<string, string | undefined>>,
): FilledRoutePath {
  const compiled = typeof pattern === "string" ? compileRoutePattern(pattern) : pattern
  // Built as one string, with the two problem lists made only when a param is bad: a path that fills
  // allocates nothing else.
  let path = ""
  let missing: string[] | undefined
  let invalid: string[] | undefined
  const segments = compiled.segments
  for (let s = 0; s < segments.length; s++) {
    const segment = segments[s]!
    if (segment.kind === "static") {
      path += `/${segment.value}`
    } else if (segment.kind === "param") {
      const value = fillValue(params, segment.name)
      if (value === undefined) {
        missing = noted(missing, segment.name)
        path += "/"
        continue
      }
      const encoded = spell(value)
      if (encoded === undefined) invalid = noted(invalid, segment.name)
      path += `/${encoded ?? ""}`
    } else if (segment.kind === "wildcard") {
      const value = fillValue(params, segment.name)
      let joined = ""
      let any = false
      if (value !== undefined) {
        for (const piece of value.split("/")) {
          // Empty pieces are dropped on purpose: keeping them would let a value such as "/evil.com"
          // build "//evil.com", a path that leaves the origin (the origin-escape tests cover it).
          if (piece === "") continue
          const encoded = spell(piece)
          if (encoded === undefined) invalid = noted(invalid, segment.name)
          joined += any ? `/${encoded ?? ""}` : (encoded ?? "")
          any = true
        }
      }
      if (!any) missing = noted(missing, segment.name)
      path += `/${joined}`
    } else {
      let text = ""
      const shape = segment.parts
      for (let i = 0; i < shape.length; i++) {
        const part = shape[i]!
        if (part.t === "lit") {
          text += part.v
          continue
        }
        const value = fillValue(params, part.name)
        if (value === undefined) {
          missing = noted(missing, part.name)
          continue
        }
        const encoded = spell(value)
        if (encoded === undefined || !satisfies(part.c, encoded)) {
          invalid = noted(invalid, part.name)
          continue
        }
        const next = shape[i + 1]
        // With no separating literal the matcher gives this parameter exactly one raw character.
        // Splitting a percent-escape here would also make the captured parameters malformed.
        if (next?.t === "param" && encoded.length !== 1) invalid = noted(invalid, part.name)
        else if (next?.t === "lit" && shape[i + 2] !== undefined) {
          if ((encoded + next.v).indexOf(next.v, 1) !== encoded.length)
            invalid = noted(invalid, part.name)
        }
        text += encoded
      }
      path += `/${text}`
    }
  }
  return missing !== undefined || invalid !== undefined
    ? { ok: false, missing: missing ?? [], invalid: invalid ?? [] }
    : { ok: true, path: path === "" ? "/" : path }
}
/** A param's value when it is a non-empty string the caller gave, not one inherited from the prototype. */
function fillValue(
  params: Readonly<Record<string, string | undefined>>,
  name: string,
): string | undefined {
  const value = Object.hasOwn(params, name) ? params[name] : undefined
  return typeof value === "string" && value !== "" ? value : undefined
}
/** `value` spelled as one path segment, or undefined when no segment can carry it. */
function spell(value: string): string | undefined {
  try {
    return encodePathSegment(value)
  } catch {
    return undefined
  }
}
/** `list` with `name` in it once, made when there was none. */
function noted(list: string[] | undefined, name: string): string[] {
  if (list === undefined) return [name]
  if (!list.includes(name)) list.push(name)
  return list
}
