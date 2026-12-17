import { isRecord } from "../../internal/record.ts"
import type { ResponseContractDefinition } from "./types.ts"

const MAX_STRIPPED_NAMES = 20

const MAX_NAME_LENGTH = 64

const MAX_REPORTED_SETS = 32

/** Paths in what the handler returned that are absent from what was sent, array items as `name[]`.
 * Stops one past {@link MAX_STRIPPED_NAMES}, so the log can say there were more. */
export function collectStripped(
  sent: unknown,
  kept: unknown,
  path: string,
  out: Set<string>,
): void {
  if (Array.isArray(sent)) {
    if (!Array.isArray(kept)) return
    const items = `${path}[]`
    for (let i = 0; i < sent.length && i < kept.length; i++) {
      collectStripped(sent[i], kept[i], items, out)
      if (out.size > MAX_STRIPPED_NAMES) return
    }
    return
  }
  if (!isRecord(sent) || !isRecord(kept)) return
  for (const key of Object.keys(sent)) {
    const short = key.length > MAX_NAME_LENGTH ? `${key.slice(0, MAX_NAME_LENGTH)}...` : key
    const name = path === "" ? short : `${path}.${short}`
    if (!Object.hasOwn(kept, key)) out.add(name)
    else collectStripped(sent[key], kept[key], name, out)
    if (out.size > MAX_STRIPPED_NAMES) return
  }
}

/** The log line for a route's stripped names the first time it sends that set, else `undefined`. */
export function firstReport(
  reported: WeakMap<ResponseContractDefinition, Set<string>>,
  definition: ResponseContractDefinition,
  fields: readonly string[],
): string | undefined {
  if (fields.length === 0) return undefined
  let seen = reported.get(definition)
  if (seen === undefined) {
    seen = new Set()
    reported.set(definition, seen)
  }
  const key = fields.join("\n")
  if (seen.size >= MAX_REPORTED_SETS || seen.has(key)) return undefined
  seen.add(key)
  const last =
    seen.size === MAX_REPORTED_SETS ? " Further sets of fields on this route are not logged." : ""
  return `${strippedMessage(fields)}${last}`
}

export function strippedMessage(fields: readonly string[]): string {
  const listed =
    fields.length > MAX_STRIPPED_NAMES
      ? `${fields.slice(0, MAX_STRIPPED_NAMES).join(", ")}, and more`
      : fields.join(", ")
  return `response carried fields its contract does not declare: ${listed}. They were not sent.`
}

/** Top-level keys present in the handler's result but absent from the validated value. */
export function droppedKeys(result: unknown, value: unknown): string[] {
  if (!isRecord(result) || !isRecord(value)) return []
  return Object.keys(result).filter((k) => !(k in value))
}
