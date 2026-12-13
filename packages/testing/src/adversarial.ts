/**
 * Contract-derived adversarial tests.
 *
 * A contract witness is a request known to satisfy a route's input schemas. From that witness this
 * module derives small hostile mutations, proves each mutation invalid with the route's own Standard
 * Schema validator, and then drives it through one or more real fetch runtimes. Declared success
 * responses are validated off the hot path as part of the same laboratory run.
 */

import type {
  ContractAuthContext,
  ContractCaseContext,
  ContractCaseKind,
  ContractExpectedResponse,
  ContractTarget,
  ContractWitness,
} from "@nifrajs/core/assurance"
import { canonicalJson } from "@nifrajs/core/canonical-json"
import {
  type CompiledRoutePattern,
  compileRoutePattern,
  fillRoutePath,
  type ParamConstraint,
  type RoutePatternSegment,
} from "@nifrajs/core/pattern"
import {
  declaredHeaderNames,
  type JsonSchema,
  type ReflectedRoute,
  reflectMounts,
  reflectRoutes,
  type SchemaReflection,
} from "@nifrajs/core/reflection"
import {
  autoReflectJsonSchema,
  explainAutoReflectJsonSchema,
  generateMockValue,
} from "@nifrajs/mock"

const DEFAULT_ORIGIN = "http://nifra.contract"
const DEFAULT_SEED = 0x4e_49_46_52
const DEFAULT_MAX_MUTATIONS = 32
const DEFAULT_MAX_SHRINK_ATTEMPTS = 12
const DEFAULT_MAX_WITNESS_BYTES = 256 * 1024
const NO_BODY_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"])

/** Sent with every request, as any real client sends them, so a header schema that refuses
 * undeclared headers fails here and not first in production. A witness header of the same name wins. */
const CLIENT_HEADERS: readonly (readonly [string, string])[] = [
  ["accept", "*/*"],
  ["accept-encoding", "gzip, deflate, br"],
  ["accept-language", "*"],
  ["user-agent", "nifra-adversarial/1"],
]

type InputTarget = "headers" | "params" | "body" | "query"

/** In the order a route validates them, so the first input that cannot resolve is the one named. */
const INPUT_TARGETS: readonly InputTarget[] = ["headers", "params", "body", "query"]

/**
 * Header names the harness never invents or mutates: a credential belongs to the witness or
 * `prepareRequest`, and the rest are owned by the fetch runtime.
 */
const CREDENTIAL_HEADER =
  /^(?:authorization|proxy-authorization|cookie|x-api-key)$|-key$|token|secret|signature/
const RUNTIME_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "content-length",
  "expect",
  "host",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
])
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/

export type {
  ContractAuthContext,
  ContractCaseContext,
  ContractCaseKind,
  ContractExpectedResponse,
  ContractTarget,
  ContractWitness,
}

/** Anything that exposes reflected routes and a Web-standard in-process fetch handler. */
export interface ContractTestApp {
  routes(): readonly unknown[]
  fetch(request: Request): Response | Promise<Response>
}

/** A runtime target for the same generated contract cases (for example Bun, Node, and Workers). */
export interface ContractRuntime {
  readonly name: string
  fetch(request: Request): Response | Promise<Response>
}

export interface AdversarialContractOptions {
  /** Base origin for generated requests. Default `http://nifra.contract`. */
  readonly origin?: string
  /** Replayable seed used for deterministic witness generation. */
  readonly seed?: number
  /** Known-good request values keyed by `"METHOD /path"`. Required for opaque Standard Schemas. */
  readonly witnesses?: Readonly<Record<string, ContractWitness>>
  /** Select a subset of reflected routes. */
  readonly include?: (route: ReflectedRoute) => boolean
  /** Execute every case against these targets. Default: the supplied app, named `in-process`. */
  readonly runtimes?: readonly ContractRuntime[]
  /** Maximum validator-proven mutations per body/query schema. Default 32. */
  readonly maxMutationsPerInput?: number
  /** Maximum serialized witness size. Default 256 KiB. */
  readonly maxWitnessBytes?: number
  /** Statuses that prove an invalid input was rejected. Default `[422]`. */
  readonly expectedValidationStatuses?: readonly number[]
  /**
   * Attach auth, tenant, or runtime-specific state. Return a new Request; the input Request is already
   * fresh for this case and runtime.
   */
  readonly prepareRequest?: (
    request: Request,
    context: ContractCaseContext,
  ) => Request | Promise<Request>
  /** Override rejection semantics (for apps with a custom validation response). */
  readonly isRejected?: (
    response: Response,
    context: ContractCaseContext,
  ) => boolean | Promise<boolean>
  /** Validate a real successful response for every declared response schema. Default true. */
  readonly validateResponses?: boolean
  /** Fail the report when a contracted target cannot be exercised. Default true. */
  readonly requireCoverage?: boolean
  /** Greedily minimize an invalid input that unexpectedly reaches the app. Default true. */
  readonly shrinkFailures?: boolean
  /** Cap shrink probes for one failure. Default 12. */
  readonly maxShrinkAttempts?: number
  /** Replay only these stable case IDs. Coverage gaps are advisory when this is set. */
  readonly only?: string | readonly string[]
  /**
   * Derive an inspectable JSON Schema from a validator that carries none (zod/valibot/arktype expose a
   * Standard Schema validator but no `.jsonSchema`). Called for any body/query schema whose `jsonSchema`
   * is undefined; a non-undefined return turns on witness synthesis AND constraint-driven mutation
   * generation for that route. Fail-safe: throwing or returning undefined leaves the schema opaque
   * (NO_WITNESS, as today). Ready-made for zod: `import { zodJsonSchema } from "@nifrajs/testing/zod"`.
   *
   * Defaults to `@nifrajs/mock`'s `autoReflectJsonSchema`, which reads the schema's own Standard JSON
   * Schema converter (`~standard.jsonSchema`, zod 4.2+ and other libraries) and, for an older zod,
   * converts via `z.toJSONSchema` - so these routes get witnesses and constraint-driven mutations with
   * no wiring. Pass a hook to override, or `() => undefined` to force every opaque schema to stay opaque.
   */
  readonly reflectJsonSchema?: (schema: unknown) => JsonSchema | undefined
}

export type ContractCoverageGapCode =
  | "NO_CONTRACT_TARGETS"
  | "NO_VALIDATOR"
  | "NO_WITNESS"
  | "INVALID_WITNESS"
  | "WITNESS_TOO_LARGE"
  | "UNSUPPORTED_BODY_METHOD"
  | "NO_REJECTED_MUTATION"
  | "NO_STATUS_CONTRACT"
  | "NO_RUNTIME"
  | "INVALID_RUNTIME"
  | "CASE_NOT_FOUND"

export interface ContractCoverageGap {
  readonly route?: string
  readonly target?: ContractTarget
  readonly code: ContractCoverageGapCode
  readonly message: string
}

export interface ContractReplay {
  readonly seed: number
  readonly caseId: string
  readonly runtime: string
}

export interface AdversarialContractResult {
  readonly id: string
  readonly route: string
  readonly runtime: string
  readonly kind: ContractCaseKind
  readonly target: ContractTarget
  readonly mutation?: string
  readonly ok: boolean
  readonly status?: number
  readonly message: string
  /** Number of successful greedy reductions applied to a failing hostile input. */
  readonly shrinkSteps?: number
  readonly replay: ContractReplay
}

export interface AdversarialContractReport {
  readonly ok: boolean
  readonly seed: number
  readonly routeCount: number
  readonly targetCount: number
  readonly runtimeCount: number
  readonly results: readonly AdversarialContractResult[]
  readonly failures: readonly AdversarialContractResult[]
  readonly gaps: readonly ContractCoverageGap[]
  /** Non-fatal notes about coverage that is legitimately absent (does not affect `ok`). */
  readonly advisories: readonly string[]
  readonly counts: {
    readonly passed: number
    readonly failed: number
    readonly gaps: number
  }
}

export class AdversarialContractError extends Error {
  constructor(readonly report: AdversarialContractReport) {
    const details = [
      ...report.failures
        .slice(0, 5)
        .map(
          (failure) =>
            `${failure.runtime}: ${failure.id} - ${failure.message} (replay seed ${report.seed})`,
        ),
      ...report.gaps
        .slice(0, 5)
        .map(
          (gap) =>
            `${gap.route ?? "contract"}${gap.target ? ` ${gap.target}` : ""}: ${gap.message}`,
        ),
    ]
    super(
      `Adversarial contract failed: ${report.failures.length} failure(s), ${report.gaps.length} coverage gap(s)${details.length > 0 ? `\n${details.join("\n")}` : ""}`,
    )
    this.name = "AdversarialContractError"
  }
}

interface Mutation {
  readonly value: unknown
  readonly path: readonly (string | number)[]
  readonly reason: string
}

interface ResolvedInput {
  readonly value: unknown
  readonly reflection: SchemaReflection
}

type ResolveInput =
  | { readonly ok: true; readonly input: ResolvedInput }
  | { readonly ok: false; readonly gap: ContractCoverageGap }

interface RouteLaboratory {
  readonly route: ReflectedRoute
  readonly routeKey: string
  readonly witness: ContractWitness
  readonly inputs: Partial<Record<InputTarget, ResolvedInput>>
  readonly mutations: Readonly<Record<InputTarget, readonly Mutation[]>>
  /** Every declared input, cookies included, has a value its validator accepts. */
  readonly resolved: boolean
}

const recordOf = (value: unknown): Readonly<Record<string, unknown>> | undefined => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrowed non-null, non-array object above
  return value as Readonly<Record<string, unknown>>
}

const asJsonSchema = (value: unknown): JsonSchema | undefined => {
  if (typeof value === "boolean") return value
  const record = recordOf(value)
  if (record === undefined) return undefined
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrowed non-null, non-array object record for JSON Schema inspection
  return record as JsonSchema
}

const own = (value: object, key: PropertyKey): boolean => Object.hasOwn(value, key)

const routeKeyOf = (route: ReflectedRoute): string => `${route.method.toUpperCase()} ${route.path}`

const normalizeSeed = (seed: number | undefined): number =>
  seed !== undefined && Number.isFinite(seed) ? Math.trunc(seed) >>> 0 : DEFAULT_SEED

const positiveInteger = (value: number | undefined, fallback: number): number =>
  value !== undefined && Number.isFinite(value) && value > 0 ? Math.trunc(value) : fallback

const seededRandom = (seed: number): (() => number) => {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    return state / 0x1_0000_0000
  }
}

const hash = (value: string): number => {
  let out = 2_166_136_261
  for (let index = 0; index < value.length; index += 1) {
    out ^= value.charCodeAt(index)
    out = Math.imul(out, 16_777_619)
  }
  return out >>> 0
}

const jsonClone = (value: unknown): unknown => {
  const serialized = JSON.stringify(value)
  if (serialized === undefined) throw new TypeError("value is not JSON serializable")
  const parsed: unknown = JSON.parse(serialized)
  return parsed
}

const valueSize = (value: unknown): number => new TextEncoder().encode(JSON.stringify(value)).length

const displayPath = (target: InputTarget, path: readonly (string | number)[]): string =>
  path.reduce<string>(
    (out, segment) => (typeof segment === "number" ? `${out}[${segment}]` : `${out}.${segment}`),
    target,
  )

const mutationId = (routeKey: string, target: InputTarget, mutation: Mutation): string =>
  `${routeKey} :: ${displayPath(target, mutation.path)} :: ${mutation.reason}`

const responseId = (routeKey: string, witness: ContractWitness): string => {
  if (witness.auth === undefined && witness.expected === undefined) {
    return `${routeKey} :: response-conformance`
  }
  const auth = witness.auth ?? "default"
  const status = witness.expected?.status ?? "success"
  return `${routeKey} :: ${auth} :: ${status} :: response-conformance`
}

const typeKind = (value: unknown): string => {
  if (value === null) return "null"
  if (Array.isArray(value)) return "array"
  return typeof value === "object" ? "object" : typeof value
}

const replacementValues = (value: unknown): readonly unknown[] => {
  const current = typeKind(value)
  const values: readonly unknown[] = [null, "", 0, false, [], {}]
  return values.filter((candidate) => typeKind(candidate) !== current)
}

const replaceAt = (
  value: unknown,
  path: readonly (string | number)[],
  replacement: unknown,
  remove = false,
): unknown => {
  if (path.length === 0) return replacement
  const [head, ...tail] = path
  if (Array.isArray(value)) {
    const clone = value.slice()
    if (typeof head !== "number") return value
    if (tail.length === 0 && remove) clone.splice(head, 1)
    else clone[head] = replaceAt(clone[head], tail, replacement, remove)
    return clone
  }
  const record = recordOf(value)
  if (record === undefined || typeof head !== "string") return value
  const clone: Record<string, unknown> = Object.create(null)
  for (const [key, item] of Object.entries(record)) clone[key] = item
  if (tail.length === 0 && remove) delete clone[head]
  else clone[head] = replaceAt(clone[head], tail, replacement, remove)
  return clone
}

const schemaRecord = (
  schema: JsonSchema | undefined,
): Readonly<Record<string, unknown>> | undefined =>
  schema === false || schema === true ? undefined : schema

function candidateMutations(
  root: unknown,
  schema: JsonSchema | undefined,
  maxCandidates: number,
): Mutation[] {
  const candidates: Mutation[] = []
  const add = (path: readonly (string | number)[], reason: string, value: unknown): void => {
    if (candidates.length < maxCandidates * 6) candidates.push({ path, reason, value })
  }

  const visit = (
    current: unknown,
    currentSchema: JsonSchema | undefined,
    path: readonly (string | number)[],
    depth: number,
  ): void => {
    if (depth > 8 || candidates.length >= maxCandidates * 6) return
    for (const replacement of replacementValues(current)) {
      add(path, `wrong-type-${typeKind(replacement)}`, replaceAt(root, path, replacement))
    }

    const raw = schemaRecord(currentSchema)
    if (raw !== undefined) {
      if (own(raw, "const")) {
        add(path, "const", replaceAt(root, path, "__nifra_not_const__"))
      }
      if (Array.isArray(raw.enum)) {
        add(path, "enum", replaceAt(root, path, "__nifra_not_enum__"))
      }
      if (typeof current === "string") {
        if (typeof raw.minLength === "number" && raw.minLength > 0 && raw.minLength <= 4096) {
          add(
            path,
            "below-minLength",
            replaceAt(root, path, "a".repeat(Math.max(0, raw.minLength - 1))),
          )
        }
        if (typeof raw.maxLength === "number" && raw.maxLength >= 0 && raw.maxLength < 4096) {
          add(path, "above-maxLength", replaceAt(root, path, "a".repeat(raw.maxLength + 1)))
        }
        if (typeof raw.pattern === "string") add(path, "pattern", replaceAt(root, path, ""))
        if (typeof raw.format === "string") {
          add(path, `format-${raw.format}`, replaceAt(root, path, "not-a-valid-format"))
        }
      }
      if (typeof current === "number") {
        if (typeof raw.minimum === "number") {
          add(path, "below-minimum", replaceAt(root, path, raw.minimum - 1))
        }
        if (typeof raw.maximum === "number") {
          add(path, "above-maximum", replaceAt(root, path, raw.maximum + 1))
        }
        if (typeof raw.exclusiveMinimum === "number") {
          add(path, "exclusive-minimum", replaceAt(root, path, raw.exclusiveMinimum))
        }
        if (typeof raw.exclusiveMaximum === "number") {
          add(path, "exclusive-maximum", replaceAt(root, path, raw.exclusiveMaximum))
        }
        if (raw.type === "integer") add(path, "non-integer", replaceAt(root, path, current + 0.5))
      }
      if (Array.isArray(current)) {
        if (typeof raw.minItems === "number" && raw.minItems > 0) {
          add(path, "below-minItems", replaceAt(root, path, current.slice(0, raw.minItems - 1)))
        }
        if (typeof raw.maxItems === "number" && raw.maxItems < 128) {
          const expanded = current.slice()
          const item = current[0] ?? null
          while (expanded.length <= raw.maxItems) expanded.push(item)
          add(path, "above-maxItems", replaceAt(root, path, expanded))
        }
        if (raw.uniqueItems === true && current.length > 0) {
          add(path, "duplicate-item", replaceAt(root, path, [current[0], current[0]]))
        }
      }
    }

    const currentRecord = recordOf(current)
    if (currentRecord !== undefined) {
      const properties = recordOf(raw?.properties)
      const required = Array.isArray(raw?.required)
        ? raw.required.filter((key): key is string => typeof key === "string")
        : []
      for (const key of required) {
        if (own(currentRecord, key)) {
          add([...path, key], "required-property", replaceAt(root, [...path, key], undefined, true))
        }
      }
      add(
        [...path, "__nifra_unexpected"],
        "additional-property",
        replaceAt(root, [...path, "__nifra_unexpected"], true),
      )
      for (const [key, item] of Object.entries(currentRecord)) {
        if (!required.includes(key)) {
          add([...path, key], "missing-property", replaceAt(root, [...path, key], undefined, true))
        }
        visit(item, asJsonSchema(properties?.[key]), [...path, key], depth + 1)
      }
    } else if (Array.isArray(current) && current.length > 0) {
      add(path, "missing-array-item", replaceAt(root, path, current.slice(0, -1)))
      visit(current[0], asJsonSchema(raw?.items), [...path, 0], depth + 1)
    }
  }

  visit(root, schema, [], 0)
  return candidates
}

/** The validator's issues for `value`, as the route's slot would feed it, or `undefined` when it passes. */
async function validatorIssues(
  reflection: SchemaReflection,
  target: InputTarget,
  value: unknown,
): Promise<readonly unknown[] | undefined> {
  const validator = reflection.standard
  if (validator === undefined) return undefined
  const names = target === "headers" ? declaredHeaderNames(validator) : undefined
  const result = await validator["~standard"].validate(
    names === undefined ? value : declaredOnly(value, names),
  )
  return result.issues
}

const rejectedByValidator = async (
  reflection: SchemaReflection,
  target: InputTarget,
  value: unknown,
): Promise<boolean> => (await validatorIssues(reflection, target, value)) !== undefined

/** A closed header schema sees only the names it declares; header records here are lower-cased. */
function declaredOnly(value: unknown, names: readonly string[]): Record<string, unknown> {
  const record = recordOf(value) ?? {}
  const out: Record<string, unknown> = {}
  for (const name of names) {
    const lower = name.toLowerCase()
    if (own(record, lower)) out[name] = record[lower]
  }
  return out
}

/** `: name - message; ...` for up to five issues. */
function issueList(issues: readonly unknown[]): string {
  const listed = issues.slice(0, 5).map((issue: unknown) => {
    const path: unknown = Reflect.get(Object(issue), "path")
    const where = Array.isArray(path) && path.length > 0 ? path.join(".") : "(root)"
    return `${where} - ${String(Reflect.get(Object(issue), "message"))}`
  })
  return `: ${listed.join("; ")}${issues.length > 5 ? "; ..." : ""}`
}

/**
 * Validator-proven hostile values for one input. A header mutation touches only a field the harness
 * owns, and an extra header proves nothing (servers tolerate them). `constrained` reports whether any
 * transportable candidate came from a schema constraint rather than a bare type swap: a params or
 * headers validator that accepts every type swap may simply accept any text.
 */
async function provenMutations(
  input: ResolvedInput,
  target: InputTarget,
  maxMutations: number,
  paramNames: readonly string[],
): Promise<{ readonly mutations: Mutation[]; readonly constrained: boolean }> {
  const candidates = candidateMutations(input.value, input.reflection.jsonSchema, maxMutations)
  const mutations: Mutation[] = []
  const seen = new Set<string>()
  let constrained = false
  for (const candidate of candidates) {
    if (target === "headers") {
      const name = candidate.path[0]
      if (typeof name !== "string" || !harnessOwnsHeader(name)) continue
      if (candidate.reason === "additional-property") continue
    }
    let serialized: string
    let value: unknown
    try {
      value = transported(target, candidate.value, paramNames)
      if (value === undefined) continue
      serialized = JSON.stringify(value)
    } catch {
      continue
    }
    if (seen.has(serialized)) continue
    seen.add(serialized)
    if (!candidate.reason.startsWith("wrong-type-")) constrained = true
    try {
      if (await rejectedByValidator(input.reflection, target, value))
        mutations.push({ ...candidate, value })
    } catch {
      // A validator that throws for one hostile value violates Standard Schema, but do not let it
      // abort discovery of other mutations. If none are usable the route gets a fail-closed gap.
    }
    if (mutations.length >= maxMutations) break
  }
  return { mutations, constrained }
}

/** The header names the harness may set or mutate. */
const harnessOwnsHeader = (name: string): boolean => {
  const lower = name.toLowerCase()
  return !CREDENTIAL_HEADER.test(lower) && !RUNTIME_HEADERS.has(lower)
}

const scalarText = (value: unknown): string | undefined =>
  typeof value === "string"
    ? value
    : (typeof value === "number" && Number.isFinite(value)) || typeof value === "boolean"
      ? String(value)
      : undefined

/** Path params as the router hands them over: exactly the route's names, each a non-empty segment
 * text that survives URL normalization (no `.` or `..` part). Anything else cannot be sent. */
const paramsInput = (
  value: unknown,
  names: readonly string[],
): Record<string, string> | undefined => {
  const record = recordOf(value)
  if (record === undefined || Object.keys(record).length !== names.length) return undefined
  const entries: [string, string][] = []
  for (const name of names) {
    const text = own(record, name) ? scalarText(record[name]) : undefined
    if (
      text === undefined ||
      text.split("/").some((part) => part === "" || part === "." || part === "..")
    )
      return undefined
    entries.push([name, text])
  }
  return Object.fromEntries(entries)
}

/** Headers as a server reads them: lower-case names to values `Headers` carries unchanged. */
const headersInput = (value: unknown): Record<string, string> | undefined => {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const entries: [string, string][] = []
  for (const [name, item] of Object.entries(record)) {
    if (item === undefined) continue
    const text = scalarText(item)
    if (
      text === undefined ||
      !HEADER_NAME.test(name) ||
      text !== text.trim() ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: a header value may carry none of these
      /[\r\n\u0000]|[^\u0000-\u00ff]/.test(text)
    )
      return undefined
    entries.push([name.toLowerCase(), text])
  }
  return Object.fromEntries(entries)
}

/** The names a route pattern binds, each with a value its own matcher accepts. */
function placeholderParams(path: string): Record<string, string> {
  let segments: readonly RoutePatternSegment[]
  try {
    segments = compileRoutePattern(path).segments
  } catch {
    return {}
  }
  const entries: [string, string][] = []
  for (const segment of segments) {
    if (segment.kind === "param") entries.push([segment.name, `${segment.name}-contract`])
    else if (segment.kind === "wildcard") {
      entries.push([segment.name, `${segment.name === "*" ? "path" : segment.name}/contract`])
    } else if (segment.kind === "mixed") {
      for (const part of segment.parts) {
        if (part.t !== "lit") {
          entries.push([
            part.name,
            part.c === undefined ? `${part.name}-contract` : satisfying(part.c),
          ])
        }
      }
    }
  }
  return Object.fromEntries(entries)
}

/** `value` when it is a record of strings, as a resolved params input always is. */
const stringRecordOf = (value: unknown): Readonly<Record<string, string>> | undefined => {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const entries = Object.entries(record)
  return entries.every((entry): entry is [string, string] => typeof entry[1] === "string")
    ? Object.fromEntries(entries)
    : undefined
}

/** `value` in the form `target` travels in, or `undefined` when no request could carry it. */
function transported(target: InputTarget, value: unknown, paramNames: readonly string[]): unknown {
  if (target === "query") return queryInput(value)
  if (target === "headers") return headersInput(value)
  if (target === "params") return paramsInput(value, paramNames)
  return jsonClone(value)
}

const queryPairs = (value: unknown): readonly [string, string][] | undefined => {
  const record = recordOf(value)
  if (record === undefined) return undefined
  const pairs: [string, string][] = []
  for (const [key, item] of Object.entries(record)) {
    if (item === undefined) continue
    const values = Array.isArray(item) ? item : [item]
    for (const entry of values) {
      const encoded =
        entry !== null && typeof entry === "object" ? JSON.stringify(entry) : String(entry)
      pairs.push([key, encoded])
    }
  }
  return pairs
}

const queryInput = (value: unknown): unknown | undefined => {
  const pairs = queryPairs(value)
  if (pairs === undefined) return undefined
  const result: Record<string, string | string[]> = Object.create(null)
  for (const [key, value] of pairs) {
    const previous = result[key]
    if (previous === undefined) result[key] = value
    else if (Array.isArray(previous)) previous.push(value)
    else result[key] = [previous, value]
  }
  return result
}

/** Return a reflection with `jsonSchema` backfilled from `reflect(standard)` when it is otherwise absent.
 * No-op when the reflection already has a JSON Schema, has no validator, or no hook is supplied. A hook
 * that throws is swallowed - the schema stays opaque, exactly as before the hook existed. This is what
 * lets an opaque validator (zod/valibot) get witness synthesis + constraint-driven mutations. */
const withReflectedJsonSchema = (
  declared: SchemaReflection,
  reflect: AdversarialContractOptions["reflectJsonSchema"],
): SchemaReflection => {
  // A converter's own output may carry `$ref`, which mutation generation cannot follow, so the hook
  // reads such a schema the way it reads one that carries nothing.
  const { converted, ...carried } = declared
  const reflection: SchemaReflection =
    converted === true ? { ...carried, jsonSchema: undefined, fields: undefined } : declared
  if (
    reflect === undefined ||
    reflection.jsonSchema !== undefined ||
    reflection.standard === undefined
  ) {
    return reflection
  }
  try {
    const jsonSchema = reflect(reflection.standard)
    return jsonSchema === undefined ? reflection : { ...reflection, jsonSchema }
  } catch {
    return reflection
  }
}

/** What a route's witness and its schema give one input before it is validated. */
interface InputSource {
  /** The witness's own value, already in a form `transported` reads; `undefined` when it has none. */
  readonly given: unknown
  /** Merge a synthesized value with what the witness gave (headers and params fill gaps around it). */
  readonly merge?: (synthesized: unknown | undefined) => unknown
  readonly paramNames: readonly string[]
  /** Why an opaque schema could not be read, for the gap message. */
  readonly opaqueReason: string | undefined
}

async function resolveInput(
  routeKey: string,
  target: InputTarget,
  reflection: SchemaReflection,
  source: InputSource,
  seed: number,
  maxWitnessBytes: number,
): Promise<ResolveInput> {
  if (reflection.standard === undefined) {
    return {
      ok: false,
      gap: {
        route: routeKey,
        target,
        code: "NO_VALIDATOR",
        message: `${target} metadata has no Standard Schema validator`,
      },
    }
  }

  let value: unknown
  if (source.given !== undefined && source.merge === undefined) {
    value = source.given
  } else if (reflection.jsonSchema !== undefined) {
    try {
      const synthesized = generateMockValue(
        reflection.jsonSchema,
        target,
        seededRandom(seed ^ hash(`${routeKey}:${target}`)),
      )
      value = source.merge === undefined ? synthesized : source.merge(synthesized)
    } catch (error) {
      return {
        ok: false,
        gap: {
          route: routeKey,
          target,
          code: "NO_WITNESS",
          message: `could not synthesize a ${target} witness: ${error instanceof Error ? error.message : String(error)}`,
        },
      }
    }
  } else if (source.merge !== undefined && source.given !== undefined) {
    value = source.merge(undefined)
  } else {
    return {
      ok: false,
      gap: {
        route: routeKey,
        target,
        code: "NO_WITNESS",
        message: `opaque ${target} schema${source.opaqueReason === undefined ? "" : ` (${source.opaqueReason})`} needs witnesses[${JSON.stringify(routeKey)}].${target}`,
      },
    }
  }

  try {
    value = transported(target, value, source.paramNames)
    if (value === undefined) throw new TypeError(`${target} witness is not transport-serializable`)
    if (valueSize(value) > maxWitnessBytes) {
      return {
        ok: false,
        gap: {
          route: routeKey,
          target,
          code: "WITNESS_TOO_LARGE",
          message: `${target} witness exceeds maxWitnessBytes (${maxWitnessBytes})`,
        },
      }
    }
    const issues = await validatorIssues(reflection, target, value)
    if (issues !== undefined) {
      const open =
        target === "headers"
          ? ". Every client sends headers a route does not declare, so a header schema must accept them"
          : ""
      return {
        ok: false,
        gap: {
          route: routeKey,
          target,
          code: "INVALID_WITNESS",
          message: `${target} witness is rejected by its Standard Schema validator${issueList(issues)}${open}`,
        },
      }
    }
    return { ok: true, input: { value, reflection } }
  } catch (error) {
    return {
      ok: false,
      gap: {
        route: routeKey,
        target,
        code: "INVALID_WITNESS",
        message: `could not validate ${target} witness: ${error instanceof Error ? error.message : String(error)}`,
      },
    }
  }
}

/**
 * A value `constraint` accepts: its first listed value, or one accepted character repeated to the
 * shortest accepted length. Every character a constraint can name is legal in a path as written.
 */
function satisfying(constraint: ParamConstraint): string {
  if (constraint.oneOf !== undefined) return constraint.oneOf[0]!
  // Digits and letters first, so the usual classes give a value that reads like one.
  let code = 48
  while (constraint.mask[code] !== "1") code = code === 127 ? 33 : code + 1
  return String.fromCharCode(code).repeat(constraint.min)
}

/** Params filled from the witness or a placeholder the route accepts, split by the router's compiler. */
function materializePath(
  path: string,
  params: Readonly<Record<string, string>> | undefined,
): string {
  let compiled: CompiledRoutePattern
  try {
    compiled = compileRoutePattern(path)
  } catch {
    return path
  }
  const values: Record<string, string> = {}
  const place = (name: string, constraint?: ParamConstraint): void => {
    values[name] =
      params?.[name] ?? (constraint === undefined ? `${name}-contract` : satisfying(constraint))
  }
  for (const segment of compiled.segments) {
    if (segment.kind === "param") place(segment.name)
    else if (segment.kind === "wildcard") {
      values[segment.name] =
        params?.[segment.name] ?? `${segment.name === "*" ? "path" : segment.name}/contract`
    } else if (segment.kind === "mixed") {
      for (const part of segment.parts) if (part.t === "param") place(part.name, part.c)
    }
  }
  const filled = fillRoutePath(compiled, values)
  return filled.ok ? filled.path : path
}

const paramNamesOf = (laboratory: RouteLaboratory): readonly string[] =>
  Object.keys(recordOf(laboratory.inputs.params?.value) ?? {})

/** The laboratory's resolved inputs, with `target` replaced by `value` when one is given. */
function inputValues(
  laboratory: RouteLaboratory,
  target?: InputTarget,
  value?: unknown,
): Partial<Record<InputTarget, unknown>> {
  const values: Partial<Record<InputTarget, unknown>> = {}
  for (const name of INPUT_TARGETS) {
    const current = name === target ? value : laboratory.inputs[name]?.value
    if (current !== undefined) values[name] = current
  }
  return values
}

function requestFor(
  laboratory: RouteLaboratory,
  origin: string,
  values: Partial<Record<InputTarget, unknown>>,
): Request {
  const params = stringRecordOf(values.params)
  const path = materializePath(laboratory.route.path, params ?? laboratory.witness.params)
  const url = new URL(path, origin)
  for (const [key, value] of queryPairs(values.query) ?? []) url.searchParams.append(key, value)
  const headers = new Headers()
  for (const [name, value] of CLIENT_HEADERS) headers.set(name, value)
  for (const [name, value] of new Headers(laboratory.witness.headers)) headers.set(name, value)
  const headerValues = recordOf(values.headers)
  if (headerValues !== undefined) {
    // The resolved record holds the witness's headers too, so a mutation that drops one drops it here.
    for (const name of Object.keys(recordOf(laboratory.inputs.headers?.value) ?? {})) {
      headers.delete(name)
    }
    for (const [name, value] of Object.entries(headerValues)) headers.set(name, String(value))
  }
  const init: RequestInit = { method: laboratory.route.method, headers }
  if (
    laboratory.route.schema?.body !== undefined &&
    !NO_BODY_METHODS.has(laboratory.route.method)
  ) {
    if (!headers.has("content-type")) headers.set("content-type", "application/json")
    init.body = JSON.stringify(values.body)
  }
  return new Request(url.toString(), init)
}

const onlySet = (only: string | readonly string[] | undefined): ReadonlySet<string> | undefined =>
  only === undefined ? undefined : new Set(typeof only === "string" ? [only] : only)

const simplerValues = (value: unknown): readonly unknown[] => {
  if (typeof value === "string")
    return value.length === 0 ? [] : ["", value.slice(0, value.length / 2)]
  if (typeof value === "number") return value === 0 ? [] : [0, Math.trunc(value / 2)]
  if (Array.isArray(value)) return value.length === 0 ? [] : [[], value.slice(0, value.length / 2)]
  const record = recordOf(value)
  if (record !== undefined) {
    const entries = Object.entries(record)
    if (entries.length === 0) return []
    return [
      {},
      ...entries.map(([removed]) => {
        const clone: Record<string, unknown> = Object.create(null)
        for (const [key, item] of entries) if (key !== removed) clone[key] = item
        return clone
      }),
    ]
  }
  return value === null || value === false ? [] : [null, false]
}

async function preparedRequest(
  request: Request,
  context: ContractCaseContext,
  prepare: AdversarialContractOptions["prepareRequest"],
): Promise<Request> {
  return prepare === undefined ? request : await prepare(request, context)
}

/** The issues of a validation 422 body, so a refused witness says what was refused. */
async function refusedFields(response: Response): Promise<string> {
  let issues: unknown
  try {
    issues = Reflect.get(Object(await response.json()), "issues")
  } catch {
    return ""
  }
  return Array.isArray(issues) && issues.length > 0 ? issueList(issues) : ""
}

async function discardResponse(response: Response): Promise<void> {
  if (response.body === null || response.bodyUsed) return
  try {
    await response.body.cancel()
  } catch {
    // A custom rejection predicate may have locked the stream. Disposal is best-effort only.
  }
}

async function executeRejection(
  runtime: ContractRuntime,
  laboratory: RouteLaboratory,
  target: InputTarget,
  mutation: Mutation,
  id: string,
  options: AdversarialContractOptions,
  seed: number,
  origin: string,
  statuses: ReadonlySet<number>,
): Promise<{ readonly rejected: boolean; readonly status?: number; readonly error?: string }> {
  const context: {
    seed: number
    caseId: string
    route: ReflectedRoute
    runtime: string
    kind: ContractCaseKind
    target: ContractTarget
    auth?: ContractAuthContext
    mutation: string
  } = {
    seed,
    caseId: id,
    route: laboratory.route,
    runtime: runtime.name,
    kind: "input-rejection",
    target,
    mutation: `${displayPath(target, mutation.path)} ${mutation.reason}`,
  }
  if (laboratory.witness.auth !== undefined) context.auth = laboratory.witness.auth
  try {
    const request = await preparedRequest(
      requestFor(laboratory, origin, inputValues(laboratory, target, mutation.value)),
      context,
      options.prepareRequest,
    )
    const response = await runtime.fetch(request)
    const rejected =
      options.isRejected === undefined
        ? statuses.has(response.status)
        : await options.isRejected(response, context)
    await discardResponse(response)
    return { rejected, status: response.status }
  } catch (error) {
    return { rejected: false, error: error instanceof Error ? error.message : String(error) }
  }
}

async function shrinkFailure(
  runtime: ContractRuntime,
  laboratory: RouteLaboratory,
  target: InputTarget,
  mutation: Mutation,
  id: string,
  options: AdversarialContractOptions,
  seed: number,
  origin: string,
  statuses: ReadonlySet<number>,
  maxAttempts: number,
): Promise<{ readonly mutation: Mutation; readonly steps: number; readonly status?: number }> {
  let current = mutation
  let steps = 0
  let attempts = 0
  let status: number | undefined
  while (attempts < maxAttempts) {
    let improved = false
    for (const value of simplerValues(current.value)) {
      attempts += 1
      if (attempts > maxAttempts) break
      const reflection = laboratory.inputs[target]?.reflection
      const carried = transported(target, value, paramNamesOf(laboratory))
      if (carried === undefined) continue
      if (reflection === undefined) continue
      try {
        if (!(await rejectedByValidator(reflection, target, carried))) continue
      } catch {
        continue
      }
      const candidate = { ...current, value: carried }
      const result = await executeRejection(
        runtime,
        laboratory,
        target,
        candidate,
        id,
        options,
        seed,
        origin,
        statuses,
      )
      status = result.status
      if (!result.rejected && result.error === undefined) {
        current = candidate
        steps += 1
        improved = true
        break
      }
    }
    if (!improved) break
  }
  const out: { mutation: Mutation; steps: number; status?: number } = { mutation: current, steps }
  if (status !== undefined) out.status = status
  return out
}

const resultForFailure = (
  base: Omit<AdversarialContractResult, "ok" | "message" | "replay">,
  seed: number,
  message: string,
): AdversarialContractResult => ({
  ...base,
  ok: false,
  message,
  replay: { seed, caseId: base.id, runtime: base.runtime },
})

/** A witness's headers as the lower-case record a server validates. */
function headerRecordOf(init: ContractWitness["headers"]): Record<string, string> {
  const entries: [string, string][] = []
  new Headers(init).forEach((value, name) => {
    entries.push([name, value])
  })
  return Object.fromEntries(entries)
}

/** The `required` property names a JSON Schema object states. */
const requiredNames = (schema: JsonSchema | undefined): readonly string[] => {
  const required = schemaRecord(schema)?.required
  return Array.isArray(required)
    ? required.filter((name): name is string => typeof name === "string")
    : []
}

async function buildLaboratories(
  routes: readonly ReflectedRoute[],
  options: AdversarialContractOptions,
  seed: number,
  gaps: ContractCoverageGap[],
): Promise<{ readonly laboratories: RouteLaboratory[]; readonly targetCount: number }> {
  const laboratories: RouteLaboratory[] = []
  const maxMutations = positiveInteger(options.maxMutationsPerInput, DEFAULT_MAX_MUTATIONS)
  const maxWitnessBytes = positiveInteger(options.maxWitnessBytes, DEFAULT_MAX_WITNESS_BYTES)
  let targetCount = 0

  for (const route of routes) {
    const routeKey = routeKeyOf(route)
    const witness = options.witnesses?.[routeKey] ?? {}
    const schema = route.schema
    const witnessKey = `witnesses[${JSON.stringify(routeKey)}]`
    const witnessHeaders = headerRecordOf(witness.headers)
    const placeholders = placeholderParams(route.path)
    const paramNames = Object.keys(placeholders)
    const sendsBody = !NO_BODY_METHODS.has(route.method)
    const inputs: Partial<Record<InputTarget, ResolvedInput>> = {}
    let resolved = true

    if (schema?.cookies !== undefined && witnessHeaders.cookie === undefined) {
      resolved = false
      gaps.push({
        route: routeKey,
        target: "cookies",
        code: "NO_WITNESS",
        message: `cookies are credentials and are never synthesized: set ${witnessKey}.headers.cookie`,
      })
    }

    for (const target of INPUT_TARGETS) {
      const declared = schema?.[target]
      if (declared === undefined) continue
      targetCount += 1
      if (target === "body" && !sendsBody) {
        resolved = false
        gaps.push({
          route: routeKey,
          target: "body",
          code: "UNSUPPORTED_BODY_METHOD",
          message: `${route.method} cannot carry a request body`,
        })
        continue
      }
      const reflection = withReflectedJsonSchema(
        declared,
        options.reflectJsonSchema ?? autoReflectJsonSchema,
      )
      const opaqueReason =
        reflection.jsonSchema === undefined && options.reflectJsonSchema === undefined
          ? explainAutoReflectJsonSchema(reflection.standard)
          : undefined
      const source: InputSource =
        target === "params"
          ? {
              given: witness.params,
              merge: (synthesized) => ({
                ...placeholders,
                ...Object.fromEntries(
                  Object.entries(recordOf(synthesized) ?? {}).filter(([name]) =>
                    own(placeholders, name),
                  ),
                ),
                ...witness.params,
              }),
              paramNames,
              opaqueReason,
            }
          : target === "headers"
            ? {
                given: witness.headers === undefined ? undefined : witnessHeaders,
                merge: (synthesized) => {
                  const merged: Record<string, unknown> = {
                    ...Object.fromEntries(
                      CLIENT_HEADERS.filter(([name]) => !own(witnessHeaders, name)),
                    ),
                    ...Object.fromEntries(
                      Object.entries(recordOf(synthesized) ?? {}).filter(
                        ([name]) =>
                          harnessOwnsHeader(name) && !own(witnessHeaders, name.toLowerCase()),
                      ),
                    ),
                    ...witnessHeaders,
                  }
                  // The request carries this for a body, so the validator must see it too.
                  if (schema?.body !== undefined && sendsBody && !own(merged, "content-type"))
                    merged["content-type"] = "application/json"
                  return merged
                },
                paramNames,
                opaqueReason,
              }
            : {
                given: own(witness, target) ? witness[target] : undefined,
                paramNames,
                opaqueReason,
              }
      const result = await resolveInput(routeKey, target, reflection, source, seed, maxWitnessBytes)
      if (result.ok) {
        inputs[target] = result.input
        continue
      }
      resolved = false
      const credentials =
        target === "headers" && result.gap.code === "INVALID_WITNESS"
          ? requiredNames(reflection.jsonSchema).filter(
              (name) => !harnessOwnsHeader(name) && !own(witnessHeaders, name.toLowerCase()),
            )
          : []
      gaps.push(
        credentials.length === 0
          ? result.gap
          : {
              ...result.gap,
              code: "NO_WITNESS",
              message: `the harness never invents credentials: set ${credentials.join(", ")} in ${witnessKey}.headers (prepareRequest may replace them per runtime)`,
            },
      )
    }

    const expectedStatus = witness.expected?.status
    const expectedResponseSchema =
      expectedStatus !== undefined && (expectedStatus < 200 || expectedStatus >= 300)
        ? schema?.errors?.[expectedStatus]
        : schema?.response
    if (options.validateResponses !== false && expectedResponseSchema !== undefined)
      targetCount += 1

    const mutations: Record<InputTarget, Mutation[]> = {
      headers: [],
      params: [],
      body: [],
      query: [],
    }
    for (const target of INPUT_TARGETS) {
      const input = inputs[target]
      if (input === undefined || !resolved) continue
      const proven = await provenMutations(input, target, maxMutations, paramNames)
      mutations[target] = proven.mutations
      // A params or headers field typed as bare text accepts every type swap, so only a constraint
      // the schema states is a rejection to expect there.
      const expectRejection = target === "body" || target === "query" || proven.constrained
      if (proven.mutations.length === 0 && expectRejection) {
        gaps.push({
          route: routeKey,
          target,
          code: "NO_REJECTED_MUTATION",
          message: `the ${target} validator accepted every generated hostile mutation`,
        })
      }
    }
    laboratories.push({ route, routeKey, witness, inputs, mutations, resolved })
  }

  return { laboratories, targetCount }
}

/**
 * Execute contract-derived hostile inputs and declared-response conformance against a runtime matrix.
 * Runtime/request failures are captured in the report; inspect `report.ok`, `failures`, and `gaps`
 * (or use {@link assertAdversarialContract} for a throwing test assertion).
 */
export async function runAdversarialContract(
  app: ContractTestApp,
  options: AdversarialContractOptions = {},
): Promise<AdversarialContractReport> {
  const seed = normalizeSeed(options.seed)
  const origin = options.origin ?? DEFAULT_ORIGIN
  const routes = reflectRoutes(app).filter((route) => options.include?.(route) ?? true)
  const runtimes = options.runtimes ?? [
    { name: "in-process", fetch: (request) => app.fetch(request) },
  ]
  const statuses = new Set(options.expectedValidationStatuses ?? [422])
  const gaps: ContractCoverageGap[] = []
  const results: AdversarialContractResult[] = []
  const only = onlySet(options.only)
  const { laboratories, targetCount } = await buildLaboratories(routes, options, seed, gaps)

  if (runtimes.length === 0) {
    gaps.push({ code: "NO_RUNTIME", message: "at least one contract runtime is required" })
  }
  const runtimeNames = new Set<string>()
  for (const runtime of runtimes) {
    const name = runtime.name.trim()
    if (!name || runtimeNames.has(name)) {
      gaps.push({
        code: "INVALID_RUNTIME",
        message: !name
          ? "contract runtime names must be non-empty"
          : `duplicate contract runtime name ${JSON.stringify(name)}`,
      })
    }
    runtimeNames.add(name)
  }
  if (targetCount === 0) {
    gaps.push({
      code: "NO_CONTRACT_TARGETS",
      message: "selected routes declare no headers, params, body, query, or response contracts",
    })
  }

  for (const laboratory of laboratories) {
    for (const target of INPUT_TARGETS) {
      for (const mutation of laboratory.mutations[target]) {
        const id = mutationId(laboratory.routeKey, target, mutation)
        if (only !== undefined && !only.has(id)) continue
        for (const runtime of runtimes) {
          const base = {
            id,
            route: laboratory.routeKey,
            runtime: runtime.name,
            kind: "input-rejection" as const,
            target,
            mutation: `${displayPath(target, mutation.path)} ${mutation.reason}`,
          }
          const outcome = await executeRejection(
            runtime,
            laboratory,
            target,
            mutation,
            id,
            options,
            seed,
            origin,
            statuses,
          )
          if (outcome.rejected) {
            const passed: {
              id: string
              route: string
              runtime: string
              kind: "input-rejection"
              target: InputTarget
              mutation: string
              ok: true
              status?: number
              message: string
              replay: ContractReplay
            } = {
              ...base,
              ok: true,
              message: "hostile input rejected at the request boundary",
              replay: { seed, caseId: id, runtime: runtime.name },
            }
            if (outcome.status !== undefined) passed.status = outcome.status
            results.push(passed)
            continue
          }

          let shrinkSteps = 0
          let status = outcome.status
          if (options.shrinkFailures !== false && outcome.error === undefined) {
            const shrunk = await shrinkFailure(
              runtime,
              laboratory,
              target,
              mutation,
              id,
              options,
              seed,
              origin,
              statuses,
              positiveInteger(options.maxShrinkAttempts, DEFAULT_MAX_SHRINK_ATTEMPTS),
            )
            shrinkSteps = shrunk.steps
            status = shrunk.status ?? status
          }
          const failureBase: {
            id: string
            route: string
            runtime: string
            kind: "input-rejection"
            target: InputTarget
            mutation: string
            status?: number
            shrinkSteps?: number
          } = { ...base }
          if (status !== undefined) failureBase.status = status
          if (shrinkSteps !== 0) failureBase.shrinkSteps = shrinkSteps
          results.push(
            resultForFailure(
              failureBase,
              seed,
              outcome.error === undefined
                ? `expected validation status ${[...statuses].join("/")}, received ${status ?? "no response"}`
                : `runtime threw: ${outcome.error}`,
            ),
          )
        }
      }
    }

    const expected = laboratory.witness.expected
    const responseSchema =
      expected !== undefined && (expected.status < 200 || expected.status >= 300)
        ? laboratory.route.schema?.errors?.[expected.status]
        : laboratory.route.schema?.response
    if (options.validateResponses === false) continue
    const id = responseId(laboratory.routeKey, laboratory.witness)
    if (only !== undefined && !only.has(id)) continue
    if (responseSchema === undefined) {
      if (expected !== undefined && (expected.status < 200 || expected.status >= 300)) {
        gaps.push({
          route: laboratory.routeKey,
          target: "response",
          code: "NO_STATUS_CONTRACT",
          message: `expected status ${expected.status} has no declared error response contract`,
        })
      }
      continue
    }
    if (responseSchema.standard === undefined) {
      gaps.push({
        route: laboratory.routeKey,
        target: "response",
        code: "NO_VALIDATOR",
        message: "response metadata has no Standard Schema validator",
      })
      continue
    }
    if (!laboratory.resolved) continue

    for (const runtime of runtimes) {
      const context: {
        seed: number
        caseId: string
        route: ReflectedRoute
        runtime: string
        kind: ContractCaseKind
        target: ContractTarget
        auth?: ContractAuthContext
      } = {
        seed,
        caseId: id,
        route: laboratory.route,
        runtime: runtime.name,
        kind: "response-conformance",
        target: "response",
      }
      if (laboratory.witness.auth !== undefined) context.auth = laboratory.witness.auth
      const base = {
        id,
        route: laboratory.routeKey,
        runtime: runtime.name,
        kind: "response-conformance" as const,
        target: "response" as const,
      }
      try {
        const request = await preparedRequest(
          requestFor(laboratory, origin, inputValues(laboratory)),
          context,
          options.prepareRequest,
        )
        const response = await runtime.fetch(request)
        const status = response.status
        if (expected === undefined ? !response.ok : response.status !== expected.status) {
          const refused = status === 422 ? await refusedFields(response) : ""
          await discardResponse(response)
          results.push(
            resultForFailure(
              { ...base, status },
              seed,
              expected === undefined
                ? `valid witness returned non-success status ${status}${refused}`
                : `expected status ${expected.status}, received ${status}${refused}`,
            ),
          )
          continue
        }
        const text = await response.text()
        let value: unknown
        try {
          value =
            expected?.contentType === "text"
              ? text
              : text.length === 0
                ? undefined
                : JSON.parse(text)
        } catch {
          results.push(
            resultForFailure(
              { ...base, status },
              seed,
              "declared response contract received a non-JSON response body",
            ),
          )
          continue
        }
        if (expected !== undefined) {
          const expectedContentType =
            expected.contentType === "text" ? "text/plain" : "application/json"
          const actualContentType = response.headers.get("content-type")?.split(";", 1)[0] ?? ""
          const headersMatch = Object.entries(expected.headers ?? {}).every(
            ([name, headerValue]) => response.headers.get(name) === headerValue,
          )
          const bodyMatch =
            !Object.hasOwn(expected, "body") ||
            canonicalJson(value) === canonicalJson(expected.body)
          if (actualContentType !== expectedContentType || !headersMatch || !bodyMatch) {
            results.push(
              resultForFailure(
                { ...base, status },
                seed,
                `expected response envelope ${expectedContentType} ${canonicalJson(expected.body)}, received ${actualContentType || "(missing content type)"} ${canonicalJson(value)}`,
              ),
            )
            continue
          }
        }
        const validation = await responseSchema.standard["~standard"].validate(value)
        if (validation.issues !== undefined) {
          const first = validation.issues[0]
          const at = first?.path?.map((segment) =>
            typeof segment === "object" && segment !== null && "key" in segment
              ? String(segment.key)
              : String(segment),
          )
          results.push(
            resultForFailure(
              { ...base, status },
              seed,
              `response violates its contract${at && at.length > 0 ? ` at ${at.join(".")}` : ""}${first?.message ? `: ${first.message}` : ""}`,
            ),
          )
          continue
        }
        results.push({
          ...base,
          status,
          ok: true,
          message: "successful response satisfies its declared contract",
          replay: { seed, caseId: id, runtime: runtime.name },
        })
      } catch (error) {
        results.push(
          resultForFailure(
            base,
            seed,
            `runtime threw: ${error instanceof Error ? error.message : String(error)}`,
          ),
        )
      }
    }
  }

  const failures = results.filter((result) => !result.ok)
  if (only !== undefined) {
    for (const id of only) {
      if (!results.some((result) => result.id === id)) {
        gaps.push({
          code: "CASE_NOT_FOUND",
          message: `replay case ${JSON.stringify(id)} was not generated for the selected contract`,
        })
      }
    }
  }
  const coverageRequired = options.requireCoverage ?? options.only === undefined
  const fatalGap = gaps.some(
    (gap) =>
      gap.code === "NO_RUNTIME" || gap.code === "INVALID_RUNTIME" || gap.code === "CASE_NOT_FOUND",
  )
  // Non-fatal: surface the silent-zero-coverage trap. Response conformance needs a DECLARED `response`
  // schema; a response type inferred from the handler return is a client-side contract the laboratory
  // cannot see. Left as an advisory (not a gap) so an inference-only app's suite stays green.
  const advisories: string[] = []
  if (
    options.validateResponses !== false &&
    routes.length > 0 &&
    !laboratories.some(
      (laboratory) =>
        laboratory.route.schema?.response !== undefined ||
        Object.keys(laboratory.route.schema?.errors ?? {}).length > 0,
    )
  ) {
    advisories.push(
      "validateResponses is on, but no selected route declares a `response` or status-specific `errors` schema, so response " +
        "conformance checked 0 targets. Response types inferred from a handler's return are a client-side " +
        "contract only - declare `response:` or `errors:` on the routes you want the laboratory to verify.",
    )
  }
  // Declared on an opaque mount's word: listed so the run states what it could not test.
  for (const mount of reflectMounts(app)) {
    for (const route of mount.routes ?? []) {
      advisories.push(
        `${route.method} ${route.path} is declared by the opaque mount ${mount.path} (${mount.opaque}) and has no contract to test`,
      )
    }
  }
  return {
    ok: failures.length === 0 && !fatalGap && (!coverageRequired || gaps.length === 0),
    seed,
    routeCount: routes.length,
    targetCount,
    runtimeCount: runtimes.length,
    results,
    failures,
    gaps,
    advisories,
    counts: {
      passed: results.length - failures.length,
      failed: failures.length,
      gaps: gaps.length,
    },
  }
}

/** Run the contract laboratory and throw an {@link AdversarialContractError} unless it is fully green. */
export async function assertAdversarialContract(
  app: ContractTestApp,
  options: AdversarialContractOptions = {},
): Promise<AdversarialContractReport> {
  const report = await runAdversarialContract(app, options)
  if (!report.ok) throw new AdversarialContractError(report)
  return report
}
