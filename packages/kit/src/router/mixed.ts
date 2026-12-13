import { escapeRegex, paramConstraint, satisfies } from "./constraint.ts"
import type { MixedPart } from "./segments.ts"
/** Separate literal text and named captures within a mixed segment. */
export function splitMixed(value: string): MixedPart[] | undefined {
  const parts: MixedPart[] = []
  let literal = ""
  let sawParam = false
  for (let i = 0; i < value.length; i++) {
    if (value[i] !== ":") {
      literal += value[i]
      continue
    }
    const rest = value.slice(i + 1)
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest)?.[0]
    // A `:` not followed by a valid name start is literal text, not a malformed parameter.
    if (name === undefined) {
      literal += ":"
      continue
    }
    const paramEnd = i + 1 + name.length
    const previous = i > 0 ? value[i - 1] : undefined
    const precededByBoundary = previous === undefined || !/[A-Za-z0-9_]/.test(previous)
    if (!precededByBoundary && paramEnd === value.length) {
      literal += `:${name}`
      i += name.length
      continue
    }
    if (literal !== "") {
      parts.push({ t: "lit", v: literal })
      literal = ""
    }
    // A constraint belongs to the parameter; braces that are not one stay literal text.
    const constraint = paramConstraint(value.slice(paramEnd))
    parts.push({ t: "param", name, c: constraint })
    sawParam = true
    i = paramEnd - 1 + (constraint ? constraint.source.length + 2 : 0)
  }
  if (!sawParam) return undefined
  if (literal !== "") parts.push({ t: "lit", v: literal })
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
