import type { ParamConstraint } from "./segments.ts"
import { PARAM_NAME, RESERVED_PARAM_NAMES } from "./segments.ts"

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
