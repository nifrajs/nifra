import { type ProtoPoisoning, parseJsonGuarded } from "@nifrajs/kit/server/proto-guard"
import type { ToolApproval } from "../tool-contract.ts"
import { type Flag, RESERVED } from "./flags.ts"
import type { ToolCliStreams } from "./types.ts"

const INTEGER = /^-?(?:0|[1-9]\d*)$/
const DECIMAL = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/

interface Invocation {
  readonly input: unknown
  readonly dryRun: boolean
  readonly approval: ToolApproval | undefined
  readonly json: boolean
}

type Parsed =
  | { readonly kind: "help" }
  | { readonly kind: "run"; readonly invocation: Invocation }
  | { readonly kind: "usage"; readonly message: string }

/** Parse and combine JSON input with individual flags. */
export async function parseInvocation(
  args: readonly string[],
  flags: ReadonlyMap<string, Flag>,
  context: { readonly io: ToolCliStreams; readonly cap: number; readonly policy: ProtoPoisoning },
): Promise<Parsed> {
  const fields = new Map<string, unknown>()
  let inputText: string | undefined
  let inputFromStdin = false
  let dryRun = false
  let yes = false
  let level: number | undefined
  let json = false

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? ""
    if (arg === "--help" || arg === "-h") return { kind: "help" }
    if (!arg.startsWith("--") || arg === "--") {
      return { kind: "usage", message: `unexpected argument ${JSON.stringify(arg)}` }
    }
    const equals = arg.indexOf("=")
    const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals)
    const inline = equals === -1 ? undefined : arg.slice(equals + 1)
    const takeValue = (): string | undefined => {
      if (inline !== undefined) return inline
      const next = args[index + 1]
      if (next === undefined || next.startsWith("--")) return undefined
      index += 1
      return next
    }

    if (RESERVED.has(name)) {
      if (name === "dry-run" || name === "yes" || name === "json") {
        if (inline !== undefined) return { kind: "usage", message: `--${name} takes no value` }
        if (name === "dry-run") dryRun = true
        else if (name === "yes") yes = true
        else json = true
        continue
      }
      const value = takeValue()
      if (value === undefined) return { kind: "usage", message: `--${name} needs a value` }
      if (name === "approve-level") {
        if (!INTEGER.test(value) || Number(value) <= 0) {
          return { kind: "usage", message: "--approve-level needs a positive integer" }
        }
        level = Number(value)
        continue
      }
      if (inputText !== undefined || inputFromStdin) {
        return { kind: "usage", message: "--input given twice" }
      }
      if (value === "-") inputFromStdin = true
      else inputText = value
      continue
    }

    const negated = name.startsWith("no-") ? flags.get(name.slice(3)) : undefined
    if (
      negated !== undefined &&
      negated.kind === "boolean" &&
      inline === undefined &&
      !flags.has(name)
    ) {
      if (fields.has(negated.name))
        return { kind: "usage", message: `--${negated.name} given twice` }
      fields.set(negated.name, false)
      continue
    }
    const flag = flags.get(name)
    if (flag === undefined) return { kind: "usage", message: `unknown option --${name}` }
    if (!flag.repeated && fields.has(flag.name)) {
      return { kind: "usage", message: `--${flag.name} given twice` }
    }
    let raw: string | undefined
    if (flag.kind === "boolean" && !flag.repeated && inline === undefined) raw = "true"
    else raw = takeValue()
    if (raw === undefined) return { kind: "usage", message: `--${flag.name} needs a value` }
    const value = coerce(raw, flag.kind, context.policy)
    if (!value.ok) return { kind: "usage", message: `--${flag.name}: ${value.message}` }
    if (flag.repeated) {
      const items = fields.get(flag.name)
      if (Array.isArray(items)) items.push(value.value)
      else fields.set(flag.name, [value.value])
    } else {
      fields.set(flag.name, value.value)
    }
  }

  let input: unknown
  if (inputText !== undefined || inputFromStdin) {
    const text = inputFromStdin ? await readStdin(context.io, context.cap) : inputText
    if (text === undefined) return { kind: "usage", message: "--input - needs a readable stdin" }
    if (typeof text === "object") return { kind: "usage", message: text.message }
    if (new TextEncoder().encode(text).byteLength > context.cap) {
      return { kind: "usage", message: `--input exceeds ${context.cap} bytes` }
    }
    const parsed = parseJson(text, context.policy)
    if (!parsed.ok) return { kind: "usage", message: `--input: ${parsed.message}` }
    input = parsed.value
  }
  if (fields.size > 0) {
    if (
      input !== undefined &&
      (input === null || typeof input !== "object" || Array.isArray(input))
    ) {
      return { kind: "usage", message: "options need --input to be a JSON object" }
    }
    const merged: Record<string, unknown> = {}
    if (input !== undefined)
      for (const [key, value] of Object.entries(input)) define(merged, key, value)
    for (const [key, value] of fields) define(merged, key, value)
    input = merged
  }

  let approval: ToolApproval | undefined
  if (level !== undefined) approval = { granted: true, level }
  else if (yes) approval = { granted: true }
  return { kind: "run", invocation: { input: input ?? {}, dryRun, approval, json } }
}

// `__proto__` as a declared property name must become an own field, never the prototype.
function define(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  })
}

function coerce(
  raw: string,
  kind: Flag["kind"],
  policy: ProtoPoisoning,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string } {
  switch (kind) {
    case "string":
      return { ok: true, value: raw }
    case "boolean":
      if (raw === "true") return { ok: true, value: true }
      if (raw === "false") return { ok: true, value: false }
      return { ok: false, message: "expected true or false" }
    case "integer": {
      if (!INTEGER.test(raw)) return { ok: false, message: "expected an integer" }
      const value = Number(raw)
      return Number.isSafeInteger(value)
        ? { ok: true, value }
        : { ok: false, message: "integer is out of the safe range" }
    }
    case "number": {
      if (!DECIMAL.test(raw)) return { ok: false, message: "expected a number" }
      const value = Number(raw)
      return Number.isFinite(value)
        ? { ok: true, value }
        : { ok: false, message: "number is not finite" }
    }
    default:
      return parseJson(raw, policy)
  }
}

function parseJson(
  text: string,
  policy: ProtoPoisoning,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly message: string } {
  try {
    return {
      ok: true,
      value: policy === "ignore" ? JSON.parse(text) : parseJsonGuarded(text, policy),
    }
  } catch {
    return { ok: false, message: "expected JSON" }
  }
}

async function readStdin(
  io: ToolCliStreams,
  cap: number,
): Promise<string | { readonly message: string } | undefined> {
  if (io.stdin === undefined) return undefined
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  let total = 0
  for await (const chunk of io.stdin) {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk
    total += bytes.byteLength
    if (total > cap) return { message: `--input exceeds ${cap} bytes` }
    parts.push(bytes.slice())
  }
  const joined = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.byteLength
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(joined)
  } catch {
    return { message: "--input: stdin is not UTF-8" }
  }
}
