/**
 * The public command contract for the stable, project-facing nifra commands.
 *
 * This module is deliberately descriptive at the projection boundary: the catalog entry does not run
 * a command, validate permissions, or decide whether a result is safe. Those policies remain in the
 * command implementations and in the adapters (the same split used by `@nifrajs/core/tool-catalog`).
 */

import { resolve } from "node:path"
import { formatAssuranceReport } from "./assure.ts"
import type {
  CapabilityCheckCommandResult,
  CapabilityExplainCommandResult,
  CapabilitySnapshotCommandResult,
} from "./capabilities-tool.ts"
import { cdnCheckSpec } from "./cdn-check.ts"
import { type CheckResult, checkDiagnostics, renderCheckReport } from "./check.ts"
import type { ContractsLock } from "./contracts.ts"
import { dbAuditSpec, dbQuerySpec, dbRoleSpec, dbSchemaSpec } from "./db-tool.ts"
import { readDeploymentAdapterMetadata } from "./deployment-adapters.ts"
import { errorsSpec, explainSpec, logsSpec } from "./dev-feed-tool.ts"
import { toSarifLog } from "./diagnostics.ts"
import type { DoctorResult } from "./doctor.ts"
import { type I18nCheckOutput, i18nCheckPassed, renderI18nCheck } from "./i18n-check.ts"
import type { VerificationLevelsResult } from "./levels-tool.ts"
import type { AppLoader, IntrospectedApp } from "./load.ts"
import type { ManifestEmitCommandResult } from "./manifest-tool.ts"
import type { BrowseReport } from "./mcp-browse.ts"
import type { LayoutMigrationResult } from "./migrate-layout.ts"
import type { OutputSchemaStatus, OutputSchemasReport } from "./output-schemas.ts"
import { collectPortResult, type PortResult, renderReport } from "./port.ts"
import type { ReplayResult } from "./replay.ts"
import { reviewSpec } from "./review.ts"
import type { RouteTypesReport } from "./route-types.ts"
import type { HoleScaffoldResult } from "./scaffold-hole.ts"
import type { SmokeReport } from "./smoke.ts"
import type { StylexMigrationResult } from "./stylex-migrate.ts"
import {
  renderSyncManifestResults,
  type SyncManifestResult,
  syncManifestsOk,
  syncServerManifests,
} from "./sync-manifest.ts"
import {
  collectProjectWorkGraph,
  type ProjectWorkGraphResult,
  renderWorkGraphText,
} from "./work-graph.ts"

export type CommandTransport = "cli" | "mcp"
export type CommandStability = "stable" | "experimental"
export type CommandJsonSchema = Readonly<Record<string, unknown>>

export interface CommandInputSchema<Input> {
  readonly jsonSchema: CommandJsonSchema
  readonly parse: (value: unknown) => Input
}

export interface CommandOutputContract<Output> {
  /** Increment when the structured result changes incompatibly. */
  readonly version: number
  readonly jsonSchema: CommandJsonSchema
  /** Accepts the current result and, where possible, the prior un-enveloped result shape. */
  readonly parse: (value: unknown) => Output
}

export type CommandFlagType = "boolean" | "string" | "number" | "string[]"

export interface CommandFlag<Input> {
  readonly name: string
  readonly field: keyof Input & string
  readonly type: CommandFlagType
  readonly aliases?: readonly string[]
}

/** The small CLI-only binding layer between argv and the same JSON input object MCP receives. */
export interface CommandArgvBinding<Input> {
  readonly positionals?: readonly (keyof Input & string)[]
  readonly flags?: readonly CommandFlag<Input>[]
}

export interface CommandCtx {
  readonly cwd: string
  readonly signal?: AbortSignal
  readonly progress?: (message: string) => void
  readonly cliVersion?: string
  /** Adapter-provided cache for commands that need the loaded app. */
  readonly loadApp?: AppLoader
}

export interface CommandSpec<Input, Output> {
  readonly name: string
  readonly summary: string
  readonly input: CommandInputSchema<Input>
  readonly output: CommandOutputContract<Output>
  readonly transports: readonly CommandTransport[]
  readonly stability: CommandStability
  readonly argv?: CommandArgvBinding<Input>
  /**
   * Input fields only the CLI may set: MCP neither advertises nor accepts them. For a field that acts
   * with the operator's own credentials, such as a signing key, which an agent must not invoke.
   */
  readonly cliOnlyFields?: readonly string[]
  readonly run: (input: Input, ctx: CommandCtx) => Promise<Output>
  readonly render: (out: Output, input?: Input) => readonly string[]
  readonly success?: (out: Output, input: Input) => boolean
  /** Optional command-specific process status. Legacy commands retain the boolean fallback. */
  readonly exitCode?: (out: Output, input: Input) => number
  /** JSON-compatible view. Defaults to the raw command result. */
  readonly json?: (out: Output, input: Input) => unknown
}

export interface CommandCatalogEntry {
  readonly name: string
  readonly summary: string
  readonly inputSchema: CommandJsonSchema
  readonly outputVersion: number
  readonly transports: readonly CommandTransport[]
  readonly stability: CommandStability
  /** {@link CommandSpec.cliOnlyFields}: present in `inputSchema`, absent from the MCP tool's. */
  readonly cliOnlyFields: readonly string[]
}

function freezeJson<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value as Record<string, unknown>)) freezeJson(child)
    Object.freeze(value)
  }
  return value
}

/** Build the single descriptive projection shared by CLI help, MCP tools, and generated cards. */
export function toCommandCatalogEntry<Input, Output>(
  spec: CommandSpec<Input, Output>,
): CommandCatalogEntry {
  return Object.freeze({
    name: spec.name,
    summary: spec.summary,
    inputSchema: freezeJson({ ...spec.input.jsonSchema }),
    outputVersion: spec.output.version,
    transports: Object.freeze([...spec.transports]),
    stability: spec.stability,
    cliOnlyFields: Object.freeze([...(spec.cliOnlyFields ?? [])]),
  })
}

/** The input schema a command's MCP tool advertises: its catalog schema without CLI-only fields. */
export function commandMcpInputSchema(entry: CommandCatalogEntry): CommandJsonSchema {
  const properties = entry.inputSchema.properties
  if (entry.cliOnlyFields.length === 0 || typeof properties !== "object" || properties === null)
    return entry.inputSchema
  return freezeJson({
    ...entry.inputSchema,
    properties: Object.fromEntries(
      Object.entries(properties).filter(([key]) => !entry.cliOnlyFields.includes(key)),
    ),
  })
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new TypeError("command input must be an object")
  return value as Record<string, unknown>
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new TypeError(`${field} must be a string`)
  return value
}

function optionalBoolean(value: unknown, field: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "boolean") throw new TypeError(`${field} must be a boolean`)
  return value
}

function optionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== "number" || !Number.isFinite(value))
    throw new TypeError(`${field} must be a finite number`)
  return value
}

function objectSchema(
  properties: Record<string, unknown>,
  required: readonly string[] = [],
): CommandJsonSchema {
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  }
}

function input<Input>(
  jsonSchema: CommandJsonSchema,
  parse: (value: unknown) => Input,
): CommandInputSchema<Input> {
  return Object.freeze({ jsonSchema: freezeJson({ ...jsonSchema }), parse })
}

function output<Output>(
  jsonSchema: CommandJsonSchema,
  parse: (value: unknown) => Output = (value) => value as Output,
): CommandOutputContract<Output> {
  return Object.freeze({ version: 1, jsonSchema: freezeJson({ ...jsonSchema }), parse })
}

function withDir<T extends Record<string, unknown>>(value: T): T & { dir?: string } {
  const raw = record(value)
  const dir = optionalString(raw.dir, "dir")
  return { ...(value as T), ...(dir === undefined ? {} : { dir }) }
}

function valueAfterFlag(argv: readonly string[], index: number, flag: string): string {
  const value = argv[index + 1]
  if (value === undefined || value.startsWith("-")) throw new Error(`${flag} needs a value`)
  return value
}

/** Bind CLI positionals and flags to the JSON object passed to a command's schema parser. */
export function bindCommandArgv<Input, Output>(
  spec: CommandSpec<Input, Output>,
  argv: readonly string[],
): Input {
  const raw: Record<string, unknown> = {}
  const binding = spec.argv
  const flags = binding?.flags ?? []
  const byName = new Map<string, CommandFlag<Input>>()
  for (const flag of flags) {
    byName.set(`--${flag.name}`, flag)
    for (const alias of flag.aliases ?? []) byName.set(alias, flag)
  }
  const positionals = binding?.positionals ?? []
  let positionalIndex = 0
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!
    if (token.startsWith("-")) {
      const equals = token.indexOf("=")
      const flagName = equals === -1 ? token : token.slice(0, equals)
      const flag = byName.get(flagName)
      if (flag === undefined) throw new Error(`unknown option: ${token}`)
      if (flag.type === "boolean") {
        const value = equals === -1 ? undefined : token.slice(equals + 1)
        if (value !== undefined && value !== "true" && value !== "false")
          throw new Error(`${flagName} must be a boolean`)
        raw[flag.field] = value !== "false"
      } else {
        const value =
          equals === -1 ? valueAfterFlag(argv, index, flagName) : token.slice(equals + 1)
        if (equals === -1) index++
        if (flag.type === "number") {
          const number = Number(value)
          if (!Number.isFinite(number)) throw new Error(`${flagName} must be a number`)
          raw[flag.field] = number
        } else if (flag.type === "string[]") {
          const values = (raw[flag.field] as string[] | undefined) ?? []
          values.push(value)
          raw[flag.field] = values
        } else raw[flag.field] = value
      }
      continue
    }
    const field = positionals[positionalIndex++]
    if (field === undefined) throw new Error(`unexpected positional argument: ${token}`)
    raw[field] = token
  }
  return spec.input.parse(raw)
}

function parseBooleanFlags(
  raw: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const field of fields) out[field] = optionalBoolean(raw[field], field)
  return out
}

interface CheckInput {
  readonly lintsOnly?: boolean | undefined
  readonly incremental?: boolean | undefined
  readonly timings?: boolean | undefined
  readonly json?: boolean | undefined
  readonly sarif?: boolean | undefined
  readonly maxDiagnostics?: number | undefined
  readonly dir?: string | undefined
}

interface AssureInput {
  readonly config?: string | undefined
  readonly bundle?: boolean | undefined
  readonly strict?: boolean | undefined
  readonly hydration?: boolean | undefined
  readonly interact?: boolean | undefined
  readonly out?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface LevelsInput {
  readonly config?: string | undefined
  readonly seed?: number | undefined
  readonly min?: number | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface CapabilitiesInput {
  readonly action: "snapshot" | "check" | "explain"
  readonly config?: string | undefined
  readonly out?: string | undefined
  readonly lockfile?: string | undefined
  readonly method?: string | undefined
  readonly path?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ManifestInput {
  readonly action: "emit" | "diff"
  readonly config?: string | undefined
  readonly out?: string | undefined
  readonly sign?: string | undefined
  readonly before?: string | undefined
  readonly after?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface RoutesInput {
  readonly json?: boolean | undefined
  readonly graph?: boolean | undefined
  readonly modes?: boolean | undefined
  readonly hooks?: boolean | undefined
  readonly since?: string | undefined
  readonly target?: string | undefined
  readonly dir?: string | undefined
}

interface ContextInput {
  readonly json?: boolean | undefined
  readonly path?: string | undefined
  readonly kind?: "api" | "pages" | undefined
  readonly dir?: string | undefined
}

interface OpenApiInput {
  readonly json?: boolean | undefined
  readonly format?: "json" | "yaml" | undefined
  readonly path?: string | undefined
  readonly dir?: string | undefined
}

interface DoctorInput {
  readonly json?: boolean | undefined
  readonly autoFix?: boolean | undefined
  readonly strict?: boolean | undefined
  readonly target?: string | undefined
  readonly dir?: string | undefined
}

interface FixInput {
  readonly code?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

/** `migrate layout`, or `migrate --from tailwind --to stylex`; the parser admits only those two. */
interface MigrateInput {
  readonly kind?: "layout" | undefined
  readonly from?: "tailwind" | undefined
  readonly to?: "stylex" | undefined
  readonly write?: boolean | undefined
  /** `migrate layout`: list the folders modules would leave in package.json zones instead. */
  readonly zones?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

/** `scaffold hole <route> <name>`: the parser admits only the `hole` kind. */
interface ScaffoldInput {
  readonly kind: "hole"
  readonly route: string
  readonly name: string
  readonly shared?: boolean | undefined
  readonly interactive?: boolean | undefined
  readonly timeout?: number | undefined
  readonly server?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface TargetInput {
  readonly target?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ShellInput {
  readonly kind?: string | undefined
  readonly origin?: string | undefined
  readonly name?: string | undefined
  readonly id?: string | undefined
  readonly mobile?: "android" | "ios" | "all" | undefined
  readonly force?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ShellOutput {
  readonly ok: boolean
  readonly kind: "tauri"
  readonly files: readonly {
    readonly path: string
    readonly action: string
    readonly note?: string | undefined
  }[]
  readonly origin: string
  readonly id: string
  readonly name: string
  readonly next: readonly string[]
  readonly mobile: readonly {
    readonly platform: string
    readonly ok: boolean
    readonly note: string
  }[]
}

interface TargetOutput {
  readonly ok: boolean
  readonly target: string
  /** The target before this run, when it switched one; `undefined` when none was declared. */
  readonly previous?: string | undefined
  readonly changed: boolean
  /** What `nifra build` now emits, and how it deploys. */
  readonly run: string
}

interface TypesInput {
  readonly check?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface SchemasInput {
  readonly write?: boolean | undefined
  readonly check?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface SnapshotInput {
  readonly out?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface DiffInput {
  readonly baseline?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ContractsInput {
  readonly action: "snapshot" | "check"
  readonly out?: string | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface SyncInput {
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ProveInput {
  readonly files?: readonly string[] | undefined
  readonly minLevel?: number | undefined
  readonly run?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface ReplayInput {
  readonly json?: boolean | undefined
  readonly file: string
  readonly dir?: string | undefined
}

interface PortInput {
  readonly target?: string | undefined
  readonly json?: boolean | undefined
  readonly ci?: boolean | undefined
  readonly strict?: boolean | undefined
  readonly dir?: string | undefined
}

interface SmokeInput {
  readonly fixture?: string | undefined
  readonly inProcess?: boolean | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

interface BrowseCommandInput {
  readonly path?: string | undefined
  readonly steps?: readonly unknown[] | undefined
  readonly json?: boolean | undefined
  readonly dir?: string | undefined
}

type BrowseCommandOutput = BrowseReport | { readonly ok: false; readonly error: string }

interface I18nInput {
  readonly action: "check"
  readonly entry?: string | undefined
  readonly json?: boolean | undefined
  readonly strict?: boolean | undefined
  readonly dir?: string | undefined
}

interface CheckCommandOutput extends CheckResult {}
interface AssureCommandOutput {
  readonly report?: unknown
  readonly bundle?: unknown
  readonly ok: boolean
}
interface LevelsCommandOutput extends VerificationLevelsResult {}
interface RoutesCommandOutput {
  readonly ok: boolean
  readonly mode: "default" | "graph" | "modes" | "hooks"
  readonly data: unknown
  readonly text: string
}
interface ContextCommandOutput {
  readonly ok: true
  readonly text: string
}
interface OpenApiCommandOutput {
  readonly ok: true
  readonly format: "json" | "yaml"
  readonly text: string
}
interface FixCommandOutput {
  readonly ok: boolean
  readonly changed: readonly string[]
  /** Recipes that refused, with the reason. A recipe that cannot act says so here instead of
   * aborting the run or - worse - reporting nothing at all. */
  readonly failed: readonly { readonly code: string; readonly reason: string }[]
  /** Findings whose recipe runs only when its code is named, because its change needs review. */
  readonly skipped: readonly { readonly code: string; readonly reason: string }[]
  readonly diagnostics: readonly unknown[]
}
type MigrateCommandOutput =
  | (StylexMigrationResult & { readonly kind?: undefined })
  | (LayoutMigrationResult & { readonly kind: "layout" })
interface SnapshotCommandOutput {
  readonly ok: true
  readonly file: string
  readonly routes: number
  readonly snapshot: unknown
}
interface DiffCommandOutput {
  readonly ok: boolean
  readonly hasBreaking: boolean
  readonly changes: readonly unknown[]
}
interface RouteDiffCommandOutput extends DiffCommandOutput {
  readonly text: string
}
interface ContractsCommandOutput {
  readonly ok: boolean
  readonly lock?: ContractsLock
  /** `snapshot`: each route whose declared schema the lock records as `null`. */
  readonly unreflected?: readonly { readonly route: string; readonly parts: readonly string[] }[]
  readonly diagnostics?: readonly unknown[]
  readonly present?: boolean
  readonly vacuous?: boolean
}
interface SyncManifestCommandOutput {
  readonly ok: boolean
  readonly results: readonly SyncManifestResult[]
}

interface SmokeCommandOutput extends SmokeReport {}

const CHECK_SCHEMA = input<CheckInput>(
  objectSchema({
    lintsOnly: { type: "boolean" },
    incremental: { type: "boolean" },
    timings: { type: "boolean" },
    json: { type: "boolean" },
    sarif: { type: "boolean" },
    maxDiagnostics: { type: "integer", minimum: 1 },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    const maxDiagnostics = optionalNumber(raw.maxDiagnostics, "maxDiagnostics")
    if (maxDiagnostics !== undefined && (!Number.isInteger(maxDiagnostics) || maxDiagnostics < 1))
      throw new TypeError("maxDiagnostics must be a positive integer")
    return {
      ...parseBooleanFlags(raw, ["lintsOnly", "incremental", "timings", "json", "sarif"]),
      ...(maxDiagnostics === undefined ? {} : { maxDiagnostics }),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    } as CheckInput
  },
)

const ASSURE_SCHEMA = input<AssureInput>(
  objectSchema({
    config: { type: "string" },
    bundle: { type: "boolean" },
    strict: { type: "boolean" },
    hydration: { type: "boolean" },
    interact: { type: "boolean" },
    out: { type: "string" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      ...parseBooleanFlags(raw, ["bundle", "strict", "hydration", "interact", "json"]),
      config: optionalString(raw.config, "config"),
      out: optionalString(raw.out, "out"),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const LEVELS_SCHEMA = input<LevelsInput>(
  objectSchema({
    config: { type: "string" },
    seed: { type: "number" },
    min: { type: "integer", minimum: 0, maximum: 4 },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    const seed = optionalNumber(raw.seed, "seed")
    const min = optionalNumber(raw.min, "min")
    if (seed !== undefined && !Number.isSafeInteger(seed))
      throw new TypeError("seed must be a safe integer")
    if (min !== undefined && (!Number.isInteger(min) || min < 0 || min > 4))
      throw new TypeError("min must be an integer from 0 to 4")
    return {
      ...parseBooleanFlags(raw, ["json"]),
      config: optionalString(raw.config, "config"),
      ...(seed === undefined ? {} : { seed }),
      ...(min === undefined ? {} : { min }),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const CAPABILITIES_SCHEMA = input<CapabilitiesInput>(
  objectSchema(
    {
      action: { type: "string", enum: ["snapshot", "check", "explain"] },
      config: { type: "string" },
      out: { type: "string" },
      lockfile: { type: "string" },
      method: { type: "string" },
      path: { type: "string" },
      json: { type: "boolean" },
      dir: { type: "string" },
    },
    ["action"],
  ),
  (value) => {
    const raw = withDir(record(value))
    if (raw.action !== "snapshot" && raw.action !== "check" && raw.action !== "explain")
      throw new TypeError("action must be snapshot, check, or explain")
    return {
      action: raw.action,
      config: optionalString(raw.config, "config"),
      out: optionalString(raw.out, "out"),
      lockfile: optionalString(raw.lockfile, "lockfile"),
      method: optionalString(raw.method, "method"),
      path: optionalString(raw.path, "path"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const MANIFEST_SCHEMA = input<ManifestInput>(
  objectSchema(
    {
      action: { type: "string", enum: ["emit", "diff"] },
      config: { type: "string" },
      out: { type: "string" },
      sign: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      json: { type: "boolean" },
      dir: { type: "string" },
    },
    ["action"],
  ),
  (value) => {
    const raw = withDir(record(value))
    if (raw.action !== "emit" && raw.action !== "diff")
      throw new TypeError("action must be emit or diff")
    return {
      action: raw.action,
      config: optionalString(raw.config, "config"),
      out: optionalString(raw.out, "out"),
      sign: optionalString(raw.sign, "sign"),
      before: optionalString(raw.before, "before"),
      after: optionalString(raw.after, "after"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const ROUTES_SCHEMA = input<RoutesInput>(
  objectSchema({
    json: { type: "boolean" },
    graph: { type: "boolean" },
    modes: { type: "boolean" },
    hooks: { type: "boolean" },
    since: { type: "string" },
    target: { type: "string" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    if ([raw.graph, raw.modes, raw.hooks].filter((flag) => flag === true).length > 1)
      throw new TypeError("graph, modes and hooks cannot be combined")
    if (raw.since !== undefined && raw.hooks !== true)
      throw new TypeError("since compares hook reports and needs hooks")
    return {
      ...parseBooleanFlags(raw, ["json", "graph", "modes", "hooks"]),
      since: optionalString(raw.since, "since"),
      target: optionalString(raw.target, "target"),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const CONTEXT_SCHEMA = input<ContextInput>(
  objectSchema({
    json: { type: "boolean" },
    path: { type: "string" },
    kind: { type: "string", enum: ["api", "pages"] },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    if (raw.kind !== undefined && raw.kind !== "api" && raw.kind !== "pages")
      throw new TypeError("kind must be api or pages")
    return {
      ...parseBooleanFlags(raw, ["json"]),
      path: optionalString(raw.path, "path"),
      kind: raw.kind as "api" | "pages" | undefined,
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const OPENAPI_SCHEMA = input<OpenApiInput>(
  objectSchema({
    json: { type: "boolean" },
    format: { type: "string", enum: ["json", "yaml"] },
    path: { type: "string" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    if (raw.format !== undefined && raw.format !== "json" && raw.format !== "yaml")
      throw new TypeError("format must be json or yaml")
    return {
      ...parseBooleanFlags(raw, ["json"]),
      format: (raw.format ?? "json") as "json" | "yaml",
      path: optionalString(raw.path, "path"),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const DOCTOR_SCHEMA = input<DoctorInput>(
  objectSchema({
    json: { type: "boolean" },
    autoFix: { type: "boolean" },
    strict: { type: "boolean" },
    target: { type: "string" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      ...parseBooleanFlags(raw, ["json", "autoFix", "strict"]),
      target: optionalString(raw.target, "target"),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const FIX_SCHEMA = input<FixInput>(
  objectSchema({ code: { type: "string" }, json: { type: "boolean" }, dir: { type: "string" } }),
  (value) => {
    const raw = withDir(record(value))
    return {
      code: optionalString(raw.code, "code"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const SCAFFOLD_SCHEMA = input<ScaffoldInput>(
  objectSchema(
    {
      kind: { type: "string", enum: ["hole"] },
      route: { type: "string" },
      name: { type: "string" },
      shared: { type: "boolean" },
      interactive: { type: "boolean" },
      timeout: { type: "integer" },
      server: { type: "boolean" },
      json: { type: "boolean" },
      dir: { type: "string" },
    },
    ["kind", "route", "name"],
  ),
  (value) => {
    const raw = withDir(record(value))
    if (raw.kind !== "hole")
      throw new TypeError("scaffold what: `nifra scaffold hole <route> <name>`")
    const route = optionalString(raw.route, "route")
    const name = optionalString(raw.name, "name")
    if (route === undefined || name === undefined)
      throw new TypeError(
        "`nifra scaffold hole <route> <name>` needs the route and the hole's name",
      )
    const timeout = optionalNumber(raw.timeout, "timeout")
    return {
      kind: "hole",
      route,
      name,
      ...parseBooleanFlags(raw, ["shared", "interactive", "server", "json"]),
      ...(timeout === undefined ? {} : { timeout }),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const MIGRATE_SCHEMA = input<MigrateInput>(
  objectSchema({
    kind: { type: "string", enum: ["layout"] },
    from: { type: "string", enum: ["tailwind"] },
    to: { type: "string", enum: ["stylex"] },
    write: { type: "boolean" },
    zones: { type: "boolean" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    const flags = {
      ...parseBooleanFlags(raw, ["write", "zones", "json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
    const kind = optionalString(raw.kind, "kind")
    if (kind !== undefined) {
      if (kind !== "layout")
        throw new TypeError("the migration must be `layout` (or --from tailwind --to stylex)")
      return { kind, ...flags }
    }
    if (raw.zones === true) throw new TypeError("--zones applies to `migrate layout` only")
    const from = optionalString(raw.from, "from")
    const to = optionalString(raw.to, "to")
    if (from !== "tailwind") throw new TypeError("from must be tailwind")
    if (to !== "stylex") throw new TypeError("to must be stylex")
    return { from, to, ...flags }
  },
)

const SHELL_SCHEMA = input<ShellInput>(
  objectSchema({
    kind: { type: "string", enum: ["tauri"] },
    origin: { type: "string" },
    name: { type: "string" },
    id: { type: "string" },
    mobile: { type: "string", enum: ["android", "ios", "all"] },
    force: { type: "boolean" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    const kind = optionalString(raw.kind, "kind")
    if (kind !== "tauri") throw new TypeError("kind must be tauri: `nifra shell tauri`")
    const mobile = optionalString(raw.mobile, "mobile")
    if (mobile !== undefined && mobile !== "android" && mobile !== "ios" && mobile !== "all")
      throw new TypeError("mobile must be android, ios or all")
    return {
      kind,
      origin: optionalString(raw.origin, "origin"),
      name: optionalString(raw.name, "name"),
      id: optionalString(raw.id, "id"),
      mobile,
      dir: raw.dir,
      ...parseBooleanFlags(raw, ["force", "json"]),
    }
  },
)

const TARGET_SCHEMA = input<TargetInput>(
  objectSchema({ target: { type: "string" }, json: { type: "boolean" }, dir: { type: "string" } }),
  (value) => {
    const raw = withDir(record(value))
    const target = optionalString(raw.target, "target")
    return {
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
      ...(target === undefined ? {} : { target }),
    }
  },
)

const TYPES_SCHEMA = input<TypesInput>(
  objectSchema({ check: { type: "boolean" }, json: { type: "boolean" }, dir: { type: "string" } }),
  (value) => {
    const raw = withDir(record(value))
    return {
      ...parseBooleanFlags(raw, ["check", "json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const SCHEMAS_SCHEMA = input<SchemasInput>(
  objectSchema({
    write: { type: "boolean" },
    check: { type: "boolean" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      ...parseBooleanFlags(raw, ["write", "check", "json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const SNAPSHOT_SCHEMA = input<SnapshotInput>(
  objectSchema({ out: { type: "string" }, json: { type: "boolean" }, dir: { type: "string" } }),
  (value) => {
    const raw = withDir(record(value))
    return {
      out: optionalString(raw.out, "out"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const DIFF_SCHEMA = input<DiffInput>(
  objectSchema({
    baseline: { type: "string" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      baseline: optionalString(raw.baseline, "baseline"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const CONTRACTS_SCHEMA = input<ContractsInput>(
  objectSchema(
    {
      action: { type: "string", enum: ["snapshot", "check"] },
      out: { type: "string" },
      json: { type: "boolean" },
      dir: { type: "string" },
    },
    ["action"],
  ),
  (value) => {
    const raw = withDir(record(value))
    if (raw.action !== "snapshot" && raw.action !== "check")
      throw new TypeError("action must be snapshot or check")
    return {
      action: raw.action,
      out: optionalString(raw.out, "out"),
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const SYNC_SCHEMA = input<SyncInput>(
  objectSchema({ json: { type: "boolean" }, dir: { type: "string" } }),
  (value) => {
    const raw = withDir(record(value))
    return {
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

/** What both sync commands answer, `{ ok, results }`, and their one flag. */
const syncOutput = <Output>(): CommandOutputContract<Output> =>
  output({
    type: "object",
    properties: { ok: { type: "boolean" }, results: { type: "array" } },
    required: ["ok", "results"],
  })
const SYNC_ARGV: CommandArgvBinding<SyncInput> = {
  flags: [{ name: "json", field: "json", type: "boolean" }],
}

const PROVE_SCHEMA = input<ProveInput>(
  objectSchema({
    files: { type: "array", items: { type: "string" } },
    minLevel: { type: "integer", minimum: 0, maximum: 4 },
    run: { type: "boolean" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    let files: readonly string[] | undefined
    if (raw.files !== undefined) {
      if (!Array.isArray(raw.files) || raw.files.some((entry) => typeof entry !== "string"))
        throw new TypeError("files must be an array of strings")
      files = raw.files as readonly string[]
    }
    const minLevel = optionalNumber(raw.minLevel, "minLevel")
    if (minLevel !== undefined && (!Number.isInteger(minLevel) || minLevel < 0 || minLevel > 4))
      throw new TypeError("minLevel must be an integer from 0 to 4")
    return {
      ...(files === undefined ? {} : { files }),
      ...(minLevel === undefined ? {} : { minLevel }),
      ...parseBooleanFlags(raw, ["json", "run"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const REPLAY_SCHEMA = input<ReplayInput>(
  objectSchema({ file: { type: "string" }, dir: { type: "string" }, json: { type: "boolean" } }, [
    "file",
  ]),
  (value) => {
    const raw = withDir(record(value))
    const file = optionalString(raw.file, "file")
    if (file === undefined || file.trim() === "") throw new TypeError("file is required")
    return {
      file,
      ...parseBooleanFlags(raw, ["json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const PORT_SCHEMA = input<PortInput>(
  objectSchema({
    target: { type: "string" },
    json: { type: "boolean" },
    ci: { type: "boolean" },
    strict: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      target: optionalString(raw.target, "target"),
      ...parseBooleanFlags(raw, ["json", "ci", "strict"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const SMOKE_SCHEMA = input<SmokeInput>(
  objectSchema({
    fixture: { type: "string" },
    inProcess: { type: "boolean" },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      fixture: optionalString(raw.fixture, "fixture"),
      ...parseBooleanFlags(raw, ["inProcess", "json"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

// argv carries the steps as JSON text; `browse.ts` validates each one.
function browseSteps(value: unknown): readonly unknown[] | undefined {
  if (value === undefined) return undefined
  let steps = value
  if (typeof value === "string") {
    try {
      steps = JSON.parse(value)
    } catch {
      throw new TypeError("steps must be a JSON array")
    }
  }
  if (!Array.isArray(steps)) throw new TypeError("steps must be a JSON array")
  return steps
}

const BROWSE_SCHEMA = input<BrowseCommandInput>(
  objectSchema({
    path: { type: "string" },
    steps: { type: "array", items: { type: "object" } },
    json: { type: "boolean" },
    dir: { type: "string" },
  }),
  (value) => {
    const raw = withDir(record(value))
    return {
      path: optionalString(raw.path, "path"),
      steps: browseSteps(raw.steps),
      ...parseBooleanFlags(raw, ["json"]),
      // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: an unset dir must stay absent, as in every schema here.
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

const I18N_SCHEMA = input<I18nInput>(
  objectSchema(
    {
      action: { type: "string", enum: ["check"] },
      entry: { type: "string" },
      json: { type: "boolean" },
      strict: { type: "boolean" },
      dir: { type: "string" },
    },
    ["action"],
  ),
  (value) => {
    const raw = withDir(record(value))
    if (raw.action !== "check") {
      throw new TypeError(
        raw.action === undefined
          ? "i18n needs an action: nifra i18n check [entry]"
          : `unknown i18n action: ${String(raw.action)} (the one action is check)`,
      )
    }
    return {
      action: "check",
      entry: optionalString(raw.entry, "entry"),
      ...parseBooleanFlags(raw, ["json", "strict"]),
      ...(raw.dir === undefined ? {} : { dir: raw.dir }),
    }
  },
)

/** The app as the backend readers see it: an API-only app is its `backend/app.ts` alone. */
function backendAppFor(ctx: CommandCtx): Promise<IntrospectedApp> {
  if (ctx.loadApp !== undefined) return ctx.loadApp.backend()
  return import("./load.ts").then(({ loadBackendApp }) => loadBackendApp(ctx.cwd))
}

function checkJson(out: CheckCommandOutput, input?: CheckInput): unknown {
  if (input?.sarif === true) return toSarifLog(checkDiagnostics(out))
  return { ...out, diagnostics: checkDiagnostics(out) }
}

const checkSpec: CommandSpec<CheckInput, CheckCommandOutput> = {
  name: "check",
  summary: "Run the typed-contract, source-lint, and dependency drift gate.",
  input: CHECK_SCHEMA,
  output: output<CheckCommandOutput>({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      diagnostics: { type: "array" },
      timings: {
        type: "object",
        properties: {
          totalMs: { type: "number" },
          phasesMs: { type: "object", additionalProperties: { type: "number" } },
        },
        required: ["totalMs", "phasesMs"],
      },
    },
    required: ["ok", "diagnostics"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "lints-only", field: "lintsOnly", type: "boolean" },
      { name: "incremental", field: "incremental", type: "boolean" },
      { name: "timings", field: "timings", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
      { name: "sarif", field: "sarif", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { collectProjectVerification } = await import("./verification.ts")
    return (
      await collectProjectVerification(ctx.cwd, {
        lintsOnly: value.lintsOnly === true,
        incremental: value.incremental === true,
        timings: value.timings === true,
        ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
        ...(value.maxDiagnostics === undefined ? {} : { maxDiagnostics: value.maxDiagnostics }),
      })
    ).check()
  },
  render: (out, input) =>
    input?.sarif === true
      ? JSON.stringify(checkJson(out, input), null, 2).split("\n")
      : renderCheckReport(out),
  success: (out) => out.ok,
  json: (out, input) => checkJson(out, input),
}

const assureSpec: CommandSpec<AssureInput, AssureCommandOutput> = {
  name: "assure",
  summary: "Evaluate route classification and fail-closed enforcement evidence.",
  input: ASSURE_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "config", field: "config", type: "string" },
      { name: "out", field: "out", type: "string" },
      { name: "json", field: "json", type: "boolean" },
      { name: "bundle", field: "bundle", type: "boolean" },
      { name: "strict", field: "strict", type: "boolean" },
      { name: "hydration", field: "hydration", type: "boolean" },
      { name: "interact", field: "interact", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { collectAssuranceReport, collectAssureBundle } = await import("./assure.ts")
    const bundle =
      value.bundle === true ||
      value.strict === true ||
      value.hydration === true ||
      value.interact === true
    if (bundle) {
      const result = await collectAssureBundle(ctx.cwd, {
        ...(value.config === undefined ? {} : { config: value.config }),
        ...(value.strict === undefined ? {} : { strict: value.strict }),
        ...(value.hydration === undefined ? {} : { hydration: value.hydration }),
        ...(value.interact === undefined ? {} : { interact: value.interact }),
      })
      if (value.out !== undefined)
        await Bun.write(resolve(ctx.cwd, value.out), `${JSON.stringify(result, null, 2)}\n`)
      return { bundle: result, ok: result.verdict === "green" }
    }
    const report = await collectAssuranceReport(ctx.cwd, value.config)
    return { report, ok: report.ok }
  },
  render: (out) => [
    out.bundle === undefined
      ? formatAssuranceReport(out.report as never)
      : JSON.stringify(out.bundle, null, 2),
  ],
  success: (out) => out.ok,
  json: (out) => out.bundle ?? out.report,
}

const levelsSpec: CommandSpec<LevelsInput, LevelsCommandOutput> = {
  name: "levels",
  summary: "Compute the cumulative L0 typed-contract through L4 invariant verification ladder.",
  input: LEVELS_SCHEMA,
  output: output({
    type: "object",
    properties: { achieved: { type: "integer" }, levels: { type: "array" } },
    required: ["achieved", "levels"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "config", field: "config", type: "string" },
      { name: "seed", field: "seed", type: "number" },
      { name: "min", field: "min", type: "number" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    return import("./levels-tool.ts").then(({ collectVerificationLevels }) =>
      collectVerificationLevels(ctx.cwd, {
        ...(value.config === undefined ? {} : { config: value.config }),
        ...(value.seed === undefined ? {} : { seed: value.seed }),
      }),
    )
  },
  render: (out) => [
    ...out.levels.flatMap((s) => [
      `${s.ok ? "✓" : "✖"} L${s.level} ${s.name}`,
      ...s.reasons.map((r) => `    - ${r}`),
      ...(s.setupWitnesses === undefined
        ? []
        : [`    witnesses from setup: ${s.setupWitnesses.join(", ")}`]),
    ]),
    out.achieved < 0
      ? "[nifra] verification level: none (L0 failing)"
      : `[nifra] verification level: L${out.achieved}`,
  ],
  success: (out, value) => out.achieved >= (value.min ?? 0),
}

const capabilitiesSpec: CommandSpec<
  CapabilitiesInput,
  CapabilitySnapshotCommandResult | CapabilityCheckCommandResult | CapabilityExplainCommandResult
> = {
  name: "capabilities",
  summary: "Snapshot, check, or explain token-only capability provenance and lockfile drift.",
  input: CAPABILITIES_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    positionals: ["action", "method", "path"],
    flags: [
      { name: "config", field: "config", type: "string" },
      { name: "out", field: "out", type: "string" },
      { name: "lockfile", field: "lockfile", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    if (value.action === "snapshot")
      return import("./capabilities-tool.ts").then(({ collectCapabilitySnapshot }) =>
        collectCapabilitySnapshot(ctx.cwd, {
          ...(value.config === undefined ? {} : { config: value.config }),
          ...(value.out === undefined ? {} : { out: value.out }),
        }),
      )
    if (value.action === "check")
      return import("./capabilities-tool.ts").then(({ collectCapabilityCheck }) =>
        collectCapabilityCheck(ctx.cwd, {
          ...(value.config === undefined ? {} : { config: value.config }),
          ...(value.lockfile === undefined ? {} : { lockfile: value.lockfile }),
        }),
      )
    if (value.method === undefined || value.path === undefined)
      throw new Error("capabilities explain needs <METHOD> <path>")
    return import("./capabilities-tool.ts").then(({ collectCapabilityExplanation }) =>
      collectCapabilityExplanation(
        ctx.cwd,
        value.method!,
        value.path!,
        value.config === undefined ? {} : { config: value.config },
      ),
    )
  },
  render: (out) => [JSON.stringify(out, null, 2)],
  success: (out) => out.ok,
}

const manifestSpec: CommandSpec<ManifestInput, ManifestEmitCommandResult | DiffCommandOutput> = {
  name: "manifest",
  summary: "Emit or diff the hash-verified route trust manifest.",
  input: MANIFEST_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  // The signer is the operator's KMS/HSM callback; an agent signing its own manifest defeats it.
  cliOnlyFields: ["sign"],
  argv: {
    positionals: ["action", "before", "after"],
    flags: [
      { name: "config", field: "config", type: "string" },
      { name: "out", field: "out", type: "string" },
      { name: "sign", field: "sign", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    if (value.action === "emit")
      return import("./manifest-tool.ts").then(({ collectManifestEmit }) =>
        collectManifestEmit(ctx.cwd, {
          ...(value.config === undefined ? {} : { config: value.config }),
          ...(value.out === undefined ? {} : { out: value.out }),
          ...(value.sign === undefined ? {} : { sign: value.sign }),
        }),
      )
    if (value.before === undefined || value.after === undefined)
      throw new Error("manifest diff needs <before> <after>")
    const diff = await import("./manifest-tool.ts").then(({ collectManifestDiff }) =>
      collectManifestDiff(ctx.cwd, value.before!, value.after!),
    )
    return { ok: !diff.hasBreaking, hasBreaking: diff.hasBreaking, changes: diff.changes }
  },
  render: (out) =>
    "changes" in out
      ? [
          out.ok ? "✓ no breaking manifest changes" : "✖ breaking manifest changes",
          ...(out.changes as readonly { method: string; path: string; message: string }[]).map(
            (c) => `${c.method} ${c.path}: ${c.message}`,
          ),
        ]
      : [
          out.ok
            ? `✓ wrote manifest to ${out.path}`
            : "✖ refusing to emit a manifest from failing assurance",
        ],
  success: (out) => out.ok,
  json: (out) => out,
}

const routesSpec: CommandSpec<RoutesInput, RoutesCommandOutput> = {
  name: "routes",
  summary:
    "List, graph, or target-check every page and API route the app serves, or the hooks each runs.",
  input: ROUTES_SCHEMA,
  output: output({
    type: "object",
    properties: { ok: { type: "boolean" }, mode: { type: "string" }, data: {} },
    required: ["ok", "mode", "data"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "json", field: "json", type: "boolean" },
      { name: "graph", field: "graph", type: "boolean" },
      { name: "modes", field: "modes", type: "boolean" },
      { name: "hooks", field: "hooks", type: "boolean" },
      { name: "since", field: "since", type: "string" },
      { name: "target", field: "target", type: "string" },
    ],
  },
  async run(value, ctx) {
    if (value.hooks === true) {
      const app = await backendAppFor(ctx)
      const hooks = await import("./hooks-report.ts")
      const report = await hooks.collectHookReport(app.backend)
      if (value.since === undefined) {
        return { ok: true, mode: "hooks", data: report, text: hooks.renderHookReport(report) }
      }
      const saved = hooks.parseHookReport(
        await Bun.file(resolve(ctx.cwd, value.since))
          .text()
          .catch(() => ""),
      )
      if (saved === undefined) {
        return {
          ok: false,
          mode: "hooks",
          data: { report, error: `${value.since} is not a saved hook report` },
          text: `[nifra] ${value.since} is not a saved hook report (write one with \`nifra routes --hooks --json\`)`,
        }
      }
      const changes = hooks.diffHookReports(saved, report)
      return {
        ok: true,
        mode: "hooks",
        data: { report, changes },
        text: hooks.renderHookDiff(changes),
      }
    }
    const app = await backendAppFor(ctx)
    if (value.modes === true) {
      if (app.framework === undefined) {
        throw new Error(
          `[nifra] routes --modes reads page routes, and ${ctx.cwd} is an API-only app (backend/app.ts, no web config)`,
        )
      }
      const { buildRouteManifest, renderRouteManifest } = await import(
        "@nifrajs/web/route-manifest"
      )
      const { discoverRoutes } = await import("@nifrajs/web/fs")
      const data = await buildRouteManifest(
        discoverRoutes(app.routesDir),
        value.target === undefined ? {} : { target: value.target },
      )
      return {
        ok: data.conflicts.length === 0,
        mode: "modes",
        data,
        text: renderRouteManifest(data),
      }
    }
    const { describeRoutes, describeRouteGraph } = await import("./introspect.ts")
    const mode = value.graph === true ? "graph" : "default"
    const text = value.graph === true ? await describeRouteGraph(app) : await describeRoutes(app)
    const jsonText =
      value.graph === true
        ? await describeRouteGraph(app, { json: true })
        : await describeRoutes(app, { json: true })
    return { ok: true, mode, data: JSON.parse(jsonText) as unknown, text }
  },
  render: (out) => [out.text],
  success: (out) => out.ok,
  json: (out) => out.data,
}

const contextSpec: CommandSpec<ContextInput, ContextCommandOutput> = {
  name: "context",
  summary: "Print the project route index and framework conventions for an agent.",
  input: CONTEXT_SCHEMA,
  output: output({
    type: "object",
    properties: { ok: { type: "boolean" }, text: { type: "string" } },
    required: ["ok", "text"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  cliOnlyFields: ["json"],
  argv: {
    flags: [
      { name: "path", field: "path", type: "string" },
      { name: "kind", field: "kind", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    return {
      ok: true,
      text: (await import("./introspect.ts")).describeProject(await backendAppFor(ctx), {
        ...(value.path === undefined ? {} : { path: value.path }),
        ...(value.kind === undefined ? {} : { kind: value.kind }),
      }),
    }
  },
  render: (out) => [out.text],
}

const openApiSpec: CommandSpec<OpenApiInput, OpenApiCommandOutput> = {
  name: "openapi",
  summary:
    "Generate the backend OpenAPI document, including supported build-time response inference.",
  input: OPENAPI_SCHEMA,
  output: output({
    type: "object",
    properties: { ok: { type: "boolean" }, format: { type: "string" }, text: { type: "string" } },
    required: ["ok", "format", "text"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    flags: [
      { name: "format", field: "format", type: "string" },
      { name: "path", field: "path", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const app = await backendAppFor(ctx)
    const { renderOpenApiWithTypes } = await import("./openapi-tool.ts")
    const format = value.json === true ? "json" : (value.format ?? "json")
    return {
      ok: true,
      format,
      text: await renderOpenApiWithTypes(app, format, value.path),
    }
  },
  render: (out) => [out.text],
  json: (out) => (out.format === "json" ? JSON.parse(out.text) : out.text),
}

// `render` cannot load doctor.ts, so each run's report is built beside its result.
const doctorReports = new WeakMap<DoctorResult, readonly string[]>()

const doctorSpec: CommandSpec<DoctorInput, DoctorResult> = {
  name: "doctor",
  summary: "Find undeclared imports, duplicate identity installs, and pipeline readiness drift.",
  input: DOCTOR_SCHEMA,
  output: output({
    type: "object",
    properties: { ok: { type: "boolean" }, findings: { type: "array" } },
    required: ["ok"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "json", field: "json", type: "boolean" },
      { name: "auto-fix", field: "autoFix", type: "boolean" },
      { name: "fix", field: "autoFix", type: "boolean" },
      { name: "strict", field: "strict", type: "boolean" },
      { name: "target", field: "target", type: "string" },
    ],
  },
  async run(value, ctx) {
    const mod = await import("./doctor.ts")
    const options = {
      ...(value.target === undefined ? {} : { target: value.target }),
      ...(value.strict === undefined ? {} : { strict: value.strict }),
      ...(ctx.cliVersion === undefined ? {} : { cliVersion: ctx.cliVersion }),
    }
    const result =
      value.autoFix === true
        ? await mod.applyDoctorAutoFix(ctx.cwd, options)
        : await mod.collectDoctorResult(ctx.cwd, options)
    doctorReports.set(result, mod.doctorReport(result, ctx.cliVersion))
    return result
  },
  render: (out) =>
    doctorReports.get(out) ?? [
      out.ok ? "✓ doctor passed" : "✖ doctor found issues",
      ...out.findings.map((f) => `  ${f.file}:${f.line} ${f.package}`),
    ],
  success: (out) => out.ok,
}

const fixSpec: CommandSpec<FixInput, FixCommandOutput> = {
  name: "fix",
  summary: "Apply registered mechanical diagnostic recipes and return remaining findings.",
  input: FIX_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      changed: { type: "array" },
      failed: { type: "array" },
      skipped: { type: "array" },
      diagnostics: { type: "array" },
    },
    required: ["ok", "diagnostics"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "code", field: "code", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { collectCheckResult } = await import("./check.ts")
    const { applyDiagnosticRecipe, getFixRecipe } = await import("./fix-recipes.ts")
    const result = await collectCheckResult(ctx.cwd, {
      lintsOnly: true,
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    })
    const changed: string[] = []
    const failed: { code: string; reason: string }[] = []
    const skipped: { code: string; reason: string }[] = []
    for (const diagnostic of result.structuredDiagnostics ?? []) {
      if (value.code !== undefined && diagnostic.code !== value.code) continue
      const recipe =
        diagnostic.fix?.recipe === undefined ? undefined : getFixRecipe(diagnostic.fix.recipe)
      if (value.code === undefined && recipe?.onlyWhenNamed === true) {
        if (!skipped.some((entry) => entry.code === diagnostic.code))
          skipped.push({
            code: diagnostic.code,
            reason: `${recipe.description} Review the finding, then run \`nifra fix --code ${diagnostic.code}\`.`,
          })
        continue
      }
      // One recipe that cannot act must not cancel the others, and must not pass silently either:
      // record why and keep going, so a run over many diagnostics still reports every outcome.
      try {
        changed.push(...(await applyDiagnosticRecipe(ctx.cwd, diagnostic)))
      } catch (error) {
        failed.push({
          code: diagnostic.code,
          reason: error instanceof Error ? error.message : String(error),
        })
      }
    }
    const final = await collectCheckResult(ctx.cwd, {
      lintsOnly: true,
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    })
    return {
      ok: final.ok,
      changed,
      failed,
      skipped,
      diagnostics: final.structuredDiagnostics ?? final.diagnostics,
    }
  },
  render: (out) => [
    out.ok ? "✓ fixes applied" : "✖ unresolved diagnostics remain",
    ...out.changed.map((file) => `  changed ${file}`),
    ...out.failed.map((f) => `  could not fix ${f.code}: ${f.reason}`),
    ...out.skipped.map((s) => `  needs review ${s.code}: ${s.reason}`),
    ...out.diagnostics.map((d) => `  ${String((d as { code?: unknown }).code ?? "diagnostic")}`),
  ],
  success: (out) => out.ok,
}

const migrateSpec: CommandSpec<MigrateInput, MigrateCommandOutput> = {
  name: "migrate",
  summary:
    "Move an app onto the frontend/backend split (`migrate layout`), or migrate static Tailwind utilities to StyleX.",
  input: MIGRATE_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      kind: { type: "string" },
      from: { type: "string" },
      to: { type: "string" },
      write: { type: "boolean" },
      scanned: { type: "integer" },
      changed: { type: "array" },
      written: { type: "array" },
      issues: { type: "array" },
      files: { type: "array" },
      splits: { type: "array" },
      moves: { type: "array" },
      rewritten: { type: "array" },
      tooling: { type: "array" },
      followUps: { type: "array" },
      mode: { type: "string" },
    },
    required: ["ok", "write", "issues"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    positionals: ["kind"],
    flags: [
      { name: "from", field: "from", type: "string" },
      { name: "to", field: "to", type: "string" },
      { name: "write", field: "write", type: "boolean" },
      { name: "zones", field: "zones", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
      { name: "dir", field: "dir", type: "string" },
    ],
  },
  async run(value, ctx) {
    const dir = resolve(ctx.cwd, value.dir ?? ".")
    const write = value.write === undefined ? {} : { write: value.write }
    if (value.kind === "layout") {
      const { migrateLayout } = await import("./migrate-layout.ts")
      const options = { ...write, zones: value.zones === true }
      return { kind: "layout" as const, ...(await migrateLayout(dir, options)) }
    }
    const { migrateTailwindToStylex } = await import("./stylex-migrate.ts")
    return migrateTailwindToStylex(dir, write)
  },
  render: (out) => {
    if (out.kind === "layout") {
      return [
        out.ok
          ? `✓ ${out.mode === "api" ? "API-only app" : `${out.splits.length} route file${out.splits.length === 1 ? "" : "s"} split`}, ${out.moves.length} file${out.moves.length === 1 ? "" : "s"} moved`
          : `⚠ ${out.issues.length} issue${out.issues.length === 1 ? "" : "s"} need a decision; everything else is planned`,
        ...out.splits.map(
          (split) =>
            `  split ${split.file} → ${split.backend} (${split.moved.join(", ")})${split.shared === undefined ? "" : `, shared data → ${split.shared}`}`,
        ),
        ...out.moves.map((move) => `  move  ${move.from} → ${move.to}`),
        ...out.rewritten.map((file) => `  edit  ${file} (imports)`),
        ...out.tooling.map((edit) => `  edit  ${edit.file} (${edit.change})`),
        ...out.schemas
          .filter((entry) => entry.reason === undefined)
          .map(
            (entry) =>
              `  draft ${entry.file} ${entry.schema} - review what it lets the browser see${entry.omitted === undefined ? "" : `; leaves out ${entry.omitted.join(", ")}`}${entry.open === undefined ? "" : `; admits any value at ${entry.open.join(", ")}, typed any or unknown`}`,
          ),
        ...out.issues.map((issue) => `  ⚠ ${issue.file}: ${issue.reason}`),
        ...out.followUps.map(
          (step) =>
            `  next  ${step.file}: ${step.reason}${step.command === undefined ? "" : ` - \`${step.command}\``}`,
        ),
        ...(out.write ? [] : ["  dry run: pass --write to apply"]),
      ]
    }
    return [
      out.ok
        ? `✓ migrated ${out.changed.length} file${out.changed.length === 1 ? "" : "s"}`
        : `⚠ migrated ${out.changed.length} safe file${out.changed.length === 1 ? "" : "s"}; ${out.issues.length} manual issue${out.issues.length === 1 ? "" : "s"} remain`,
      `  scanned ${out.scanned} source file${out.scanned === 1 ? "" : "s"}`,
      ...(out.write
        ? [`  wrote ${out.written.length} file${out.written.length === 1 ? "" : "s"}`]
        : out.changed.length > 0
          ? ["  dry run: pass --write to apply the safe changes"]
          : []),
      ...out.issues
        .slice(0, 30)
        .map((issue) => `  ${issue.file}:${issue.line} ${issue.token} — ${issue.reason}`),
      ...(out.issues.length > 30
        ? [`  … ${out.issues.length - 30} more issue${out.issues.length - 30 === 1 ? "" : "s"}`]
        : []),
    ]
  },
  success: (out) => out.ok,
}

const scaffoldSpec: CommandSpec<ScaffoldInput, HoleScaffoldResult> = {
  name: "scaffold",
  summary:
    "Add a partially prerendered hole to a route (`scaffold hole <route> <name>`): its definition and `<Hole>` in the page, its loader in the backend half.",
  input: SCAFFOLD_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      page: { type: "string" },
      backend: { type: "string" },
      changed: { type: "array" },
      snippets: { type: "array" },
      next: { type: "array" },
      reason: { type: "string" },
    },
    required: ["ok", "page", "backend", "changed", "snippets", "next"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    positionals: ["kind", "route", "name"],
    flags: [
      { name: "shared", field: "shared", type: "boolean" },
      { name: "interactive", field: "interactive", type: "boolean" },
      { name: "timeout", field: "timeout", type: "number" },
      { name: "server", field: "server", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
      { name: "dir", field: "dir", type: "string" },
    ],
  },
  async run(value, ctx) {
    const dir = resolve(ctx.cwd, value.dir ?? ".")
    const app =
      ctx.loadApp !== undefined && value.dir === undefined
        ? await ctx.loadApp()
        : await import("./load.ts").then(({ loadApp }) => loadApp(dir))
    const { frameworkFromClientModule } = await import("./scaffold.ts")
    const { holeRouteFiles, routeTypeScript, scaffoldHole } = await import("./scaffold-hole.ts")
    const framework = frameworkFromClientModule(app.framework.clientModule)
    const { page, backend } = holeRouteFiles(value.route, framework)
    const loaded = await routeTypeScript(dir, [page, backend])
    if (loaded.unsupported !== undefined) throw loaded.unsupported
    if (loaded.compiler === undefined)
      throw new Error(
        "[nifra] scaffold hole places each edit through the route's syntax tree, so it needs TypeScript - run `bun add -d typescript`, then rerun it",
      )
    try {
      return await scaffoldHole(
        dir,
        value.route,
        value.name,
        framework,
        {
          shared: value.shared,
          interactive: value.interactive,
          timeout: value.timeout,
          server: value.server,
        },
        loaded.compiler,
      )
    } finally {
      await loaded.session?.close()
    }
  },
  render: (out) => [
    out.ok ? `✓ hole scaffolded on ${out.page}` : `✖ ${out.reason ?? "not scaffolded"}`,
    ...out.changed.map((file) => `  edit  ${file}`),
    ...out.snippets.flatMap((snippet) => [`  paste into ${snippet.file}:`, "", snippet.code, ""]),
    ...out.next.map((step) => `  next  ${step}`),
  ],
  success: (out) => out.ok,
}

const shellSpec: CommandSpec<ShellInput, ShellOutput> = {
  name: "shell",
  summary:
    "Add a Tauri 2 shell to the app (`shell tauri`): the transport module and a src-tauri/ project that wraps a static build made with --transport. Writes files only and keeps any that exist unless --force.",
  input: SHELL_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      kind: { type: "string" },
      files: { type: "array" },
      origin: { type: "string" },
      id: { type: "string" },
      name: { type: "string" },
      next: { type: "array" },
      mobile: { type: "array" },
    },
    required: ["ok", "kind", "files", "origin", "id", "name", "next", "mobile"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    positionals: ["kind"],
    flags: [
      { name: "dir", field: "dir", type: "string" },
      { name: "json", field: "json", type: "boolean" },
      { name: "origin", field: "origin", type: "string" },
      { name: "name", field: "name", type: "string" },
      { name: "id", field: "id", type: "string" },
      { name: "mobile", field: "mobile", type: "string" },
      { name: "force", field: "force", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { initMobile, runShellInit, shellNextSteps } = await import("./shell-init.ts")
    const dir = resolve(ctx.cwd, value.dir ?? ".")
    const result = await runShellInit(dir, {
      origin: value.origin,
      name: value.name,
      id: value.id,
      force: value.force === true,
    })
    const platforms: readonly ("android" | "ios")[] =
      value.mobile === undefined ? [] : value.mobile === "all" ? ["android", "ios"] : [value.mobile]
    const mobile = await initMobile(dir, platforms)
    return {
      ok: mobile.every((m) => m.ok),
      kind: "tauri",
      ...result,
      next: shellNextSteps(),
      mobile,
    }
  },
  render: (out) => [
    ...out.files.map(
      (file) => `${file.action.padEnd(8)} ${file.path}${file.note ? `  (${file.note})` : ""}`,
    ),
    `server origin ${out.origin}, bundle id ${out.id} (change both if they are not yours)`,
    ...out.mobile.map((m) => (m.ok ? `✓ tauri ${m.platform} init` : `✖ ${m.platform}: ${m.note}`)),
    ...out.next.map((step, i) => `  ${i + 1}. ${step}`),
  ],
  success: (out) => out.ok,
}

const targetSpec: CommandSpec<TargetInput, TargetOutput> = {
  name: "target",
  summary:
    "Show or switch the build target. Besides built-ins, an installed deploymentAdapter can select its custom target id.",
  input: TARGET_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      target: { type: "string" },
      previous: { type: "string" },
      changed: { type: "boolean" },
      run: { type: "string" },
    },
    required: ["ok", "target", "changed", "run"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    positionals: ["target"],
    flags: [
      { name: "json", field: "json", type: "boolean" },
      { name: "dir", field: "dir", type: "string" },
    ],
  },
  /** Show or switch built-in targets and configured adapter IDs without importing adapter code. */
  async run(value, ctx) {
    const dir = resolve(ctx.cwd, value.dir ?? ".")
    const { isBuildTarget, parseBuildTarget, planBuildTarget } = await import("@nifrajs/web/build")
    const { readConfigTarget, writeConfigTarget } = await import("./config-target.ts")
    const current = readConfigTarget(dir)
    const requested = value.target ?? current ?? "bun"
    // A custom id is accepted only when an installed package declares it, so a typo cannot be written.
    const adapterMetadata = isBuildTarget(requested)
      ? undefined
      : readDeploymentAdapterMetadata(dir, requested)
    const target =
      adapterMetadata?.id ??
      parseBuildTarget(
        requested,
        value.target === undefined ? "target in nifra.config.ts" : "target",
      )
    const changed = value.target !== undefined && value.target !== current
    if (changed) writeConfigTarget(dir, target)
    const run = isBuildTarget(target)
      ? planBuildTarget(target, "dist").run
      : `custom deployment adapter "${target}"${adapterMetadata === undefined ? "" : ` (base ${adapterMetadata.baseTarget})`}; configure deploymentAdapter in nifra.config.ts`
    return {
      ok: true,
      target,
      ...(changed && current !== undefined ? { previous: current } : {}),
      changed,
      run,
    }
  },
  render: (out) => [
    out.changed
      ? `✓ target: ${out.target}${out.previous === undefined ? "" : ` (was ${out.previous})`}`
      : `target: ${out.target}`,
    `  nifra build → ${out.run}`,
  ],
  success: (out) => out.ok,
}

const typesSpec: CommandSpec<TypesInput, RouteTypesReport> = {
  name: "types",
  summary:
    "Generate each route's `./+types` module (params, schema-typed data, typed `api`) and `.nifra/types/routes.d.ts`, the route table `href()` checks links against; `--check` fails when one is stale.",
  input: TYPES_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      check: { type: "boolean" },
      written: { type: "array" },
      removed: { type: "array" },
      stale: { type: "array" },
      tsconfig: { type: "string" },
    },
    required: ["ok", "check", "written", "removed", "stale"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    flags: [
      { name: "check", field: "check", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
      { name: "dir", field: "dir", type: "string" },
    ],
  },
  async run(value, ctx) {
    const { routeTypes } = await import("./route-types.ts")
    return routeTypes(resolve(ctx.cwd, value.dir ?? "."), { check: value.check === true })
  },
  render: (out) => [
    out.check
      ? out.ok
        ? "✓ route types are up to date"
        : `✖ ${out.stale.length} route type file${out.stale.length === 1 ? " is" : "s are"} stale - run \`nifra types\``
      : `✓ route types: ${out.written.length} written, ${out.removed.length} removed`,
    ...out.stale.map((file) => `  stale ${file}`),
    ...(out.tsconfig === undefined ? [] : [`  ⚠ ${out.tsconfig}`]),
  ],
  success: (out) => out.ok,
}

const SCHEMA_STATUS_LINE: Readonly<Record<OutputSchemaStatus, string>> = {
  missing: "+ would write",
  generated: "+ wrote",
  stale: "↻ stale",
  regenerated: "↻ rewrote",
  current: "✓ current",
  declared: "· hand-written",
  "no-data": "· no data",
  unreadable: "⚠ unreadable",
}

const schemasSpec: CommandSpec<SchemasInput, OutputSchemasReport> = {
  name: "schemas",
  summary:
    "Write a reviewable `loaderOutput`/`actionOutput` from the loader's or action's return type where a route has none (`--write`), keep generated ones current, and list returned fields a hand-written schema drops.",
  input: SCHEMAS_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      write: { type: "boolean" },
      entries: { type: "array" },
      written: { type: "array" },
      warnings: { type: "array" },
    },
    required: ["ok", "write", "entries", "written", "warnings"],
  }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    flags: [
      { name: "write", field: "write", type: "boolean" },
      { name: "check", field: "check", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
      { name: "dir", field: "dir", type: "string" },
    ],
  },
  async run(value, ctx) {
    const { outputSchemas } = await import("./output-schemas.ts")
    return outputSchemas(resolve(ctx.cwd, value.dir ?? "."), {
      write: value.write === true,
      check: value.check === true,
    })
  },
  render: (out) => {
    const shown = out.entries.filter(
      (entry) =>
        (entry.status !== "current" || entry.open !== undefined) &&
        entry.status !== "no-data" &&
        (entry.status !== "declared" || entry.dropped.length > 0),
    )
    const current = out.entries.filter((entry) => entry.status === "current").length
    return [
      ...out.warnings.map((warning) => `⚠ ${warning}`),
      `${out.ok ? "✓" : "✖"} ${out.entries.length} output schema${out.entries.length === 1 ? "" : "s"} read, ${current} generated and current`,
      ...shown.map((entry) => {
        const detail =
          entry.reason ??
          (entry.edited === true
            ? "edited by hand under its nifra:generated line"
            : entry.dropped.length > 0
              ? `drops ${entry.dropped.join(", ")}`
              : entry.omitted !== undefined
                ? `leaves out ${entry.omitted.join(", ")}`
                : undefined)
        const open =
          entry.open === undefined
            ? []
            : [
                `      admits any value at ${entry.open.join(", ")}: the type there is any or unknown, so the output guard drops nothing below it`,
              ]
        return [
          `  ${SCHEMA_STATUS_LINE[entry.status]} ${entry.file}:${entry.line} ${entry.schema}${detail === undefined ? "" : ` - ${detail}`}`,
          ...open,
        ].join("\n")
      }),
      ...(out.write || !out.entries.some((e) => e.status === "missing" || e.status === "stale")
        ? []
        : ["  dry run: pass --write to apply"]),
    ]
  },
  success: (out) => out.ok,
}

const snapshotSpec: CommandSpec<SnapshotInput, SnapshotCommandOutput> = {
  name: "snapshot",
  summary: "Write the backend API contract as a versioned JSON baseline.",
  input: SNAPSHOT_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      file: { type: "string" },
      routes: { type: "integer" },
      snapshot: { type: "object" },
    },
    required: ["ok", "file", "routes"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "out", field: "out", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const mod = await import("./diff-tool.ts")
    const file = value.out ?? mod.DEFAULT_SNAPSHOT_FILE
    const snapshot = await mod.writeSnapshot(ctx.cwd, file)
    return { ok: true, file, routes: snapshot.routes.length, snapshot }
  },
  render: (out) => [
    `[nifra] wrote ${out.routes} route${out.routes === 1 ? "" : "s"} to ${out.file}`,
  ],
}

const diffSpec: CommandSpec<DiffInput, RouteDiffCommandOutput> = {
  name: "diff",
  summary: "Compare the current backend contract with a baseline and fail on breaking changes.",
  input: DIFF_SCHEMA,
  output: output({
    type: "object",
    properties: {
      ok: { type: "boolean" },
      hasBreaking: { type: "boolean" },
      changes: { type: "array" },
    },
    required: ["ok", "hasBreaking", "changes"],
  }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: { positionals: ["baseline"], flags: [{ name: "json", field: "json", type: "boolean" }] },
  async run(value, ctx) {
    const { diffAgainstBaseline, formatDiff } = await import("./diff-tool.ts")
    const diff = await diffAgainstBaseline(ctx.cwd, value.baseline)
    return {
      ok: !diff.hasBreaking,
      hasBreaking: diff.hasBreaking,
      changes: diff.changes,
      text: formatDiff(diff),
    }
  },
  render: (out) => [out.text],
  json: ({ ok, hasBreaking, changes }) => ({ ok, hasBreaking, changes }),
  success: (out) => out.ok,
}

const contractsSpec: CommandSpec<ContractsInput, ContractsCommandOutput> = {
  name: "contracts",
  summary: "Snapshot or check the deterministic route contract lock.",
  input: CONTRACTS_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    positionals: ["action"],
    flags: [
      { name: "out", field: "out", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const mod = await import("./contracts.ts")
    if (value.action === "snapshot")
      return { ok: true, ...(await mod.snapshotContractsReport(ctx.cwd, value.out)) }
    const result = await mod.checkContractsLock(ctx.cwd, value.out)
    return { ok: result.present && result.diagnostics.length === 0, ...result }
  },
  render: (out, input) => {
    const file = input?.out ?? "contracts.lock.json"
    if (input?.action === "snapshot")
      return [
        `✓ wrote ${file} (${Object.keys(out.lock?.routes ?? {}).length} routes)`,
        ...(out.unreflected ?? []).map(
          (entry) =>
            `  ⚠ ${entry.route}: ${entry.parts.join(", ")} declares a schema nifra cannot read, locked as null - a change to it goes unnoticed`,
        ),
      ]
    return [
      out.ok
        ? "✓ contracts are current"
        : out.present === false
          ? `✖ no ${file}: run \`nifra contracts snapshot\``
          : "✖ contract drift",
      ...(out.diagnostics ?? []).map((d) => `  ${(d as { message: string }).message}`),
    ]
  },
  success: (out) => out.ok,
}

const syncManifestSpec: CommandSpec<SyncInput, SyncManifestCommandOutput> = {
  name: "sync-manifest",
  summary: "Regenerate generated server-manifest route tables without a full build.",
  input: SYNC_SCHEMA,
  output: syncOutput(),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: SYNC_ARGV,
  async run(_value, ctx) {
    const results = await syncServerManifests(ctx.cwd)
    return { ok: syncManifestsOk(results), results }
  },
  render: (out) => renderSyncManifestResults(out.results),
  success: (out) => out.ok,
}

const proveSpec: CommandSpec<ProveInput, ProjectWorkGraphResult> = {
  name: "prove",
  summary:
    "Plan cumulative verification gates and optionally run them against the current source and build.",
  input: PROVE_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "file", field: "files", type: "string[]" },
      { name: "min", field: "minLevel", type: "number" },
      { name: "run", field: "run", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    return collectProjectWorkGraph(ctx.cwd, {
      ...(value.files === undefined ? {} : { changedFiles: value.files }),
      ...(value.minLevel === undefined ? {} : { minLevel: value.minLevel }),
      ...(value.run === true ? { execute: true } : {}),
      ...(ctx.signal === undefined ? {} : { signal: ctx.signal }),
    })
  },
  render: (out) => [renderWorkGraphText(out)],
  success: (out) => out.evidence.stop.done,
}

const replaySpec: CommandSpec<ReplayInput, ReplayResult> = {
  name: "replay",
  summary: "Validate a token-only verification metadata file and dispatch it against its gate.",
  input: REPLAY_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  cliOnlyFields: ["json"],
  argv: { positionals: ["file"], flags: [{ name: "json", field: "json", type: "boolean" }] },
  async run(value, ctx) {
    const { runReplay } = await import("./replay.ts")
    return runReplay(ctx.cwd, value.file)
  },
  render: (out) => [JSON.stringify(out, null, 2)],
  success: (out) => out.ok,
}

const smokeSpec: CommandSpec<SmokeInput, SmokeCommandOutput> = {
  name: "smoke",
  summary:
    "Run the declared production SSR, mounted-API, 404, header, auth, contract, and hydration smoke checks.",
  input: SMOKE_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "fixture", field: "fixture", type: "string" },
      { name: "in-process", field: "inProcess", type: "boolean" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { loadSmokeFixture, runSmoke } = await import("./smoke.ts")
    const fixture = await loadSmokeFixture(ctx.cwd, value.fixture)
    return runSmoke(fixture, { inProcess: value.inProcess === true })
  },
  render: (out) =>
    out.checks.map(
      (check) =>
        `${check.status === "pass" ? "✓" : check.status === "skip" ? "•" : "✖"} ${check.id}${check.message === undefined ? "" : ` - ${check.message}`}`,
    ),
  success: (out) => out.ok,
}

const browseSpec: CommandSpec<BrowseCommandInput, BrowseCommandOutput> = {
  name: "browse",
  summary:
    "Use the app in a real browser with no dev server: build the client, serve it on a loopback port, open `path`, run `steps` and report each result, the final page outline, browser problems and server errors. A step is one of {goto}, {tap}, {fill, value}, {press, key}, {expect, hidden?, contains?} or {expectUrl}; an element is {role, name?}, {label}, {text} or {testId}. Runs the real backend, so a submit writes to the app's database. Needs @nifrajs/e2e and playwright in the project.",
  input: BROWSE_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    positionals: ["path"],
    flags: [
      { name: "steps", field: "steps", type: "string" },
      { name: "json", field: "json", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { runBrowseChild } = await import("./mcp-exec.ts")
    return runBrowseChild(ctx.cwd, { path: value.path, steps: value.steps }, ctx.signal)
  },
  render: (out) => {
    if ("error" in out) return [`[nifra] ${out.error}`]
    return [
      ...out.steps.map(
        (step) =>
          `${step.ok ? "✓" : "✖"} ${step.step}${step.error === undefined ? "" : ` - ${step.error}`}`,
      ),
      "",
      `at ${out.url}`,
      out.outline,
      ...out.problems.map((problem) => `${problem.kind}: ${problem.message}`),
      ...(out.droppedProblems === undefined
        ? []
        : [`${out.droppedProblems} more browser problems were not kept`]),
      ...out.serverErrors.map((error) => `server: ${error.message}`),
    ]
  },
  success: (out) => out.ok,
}

const portSpec: CommandSpec<PortInput, PortResult> = {
  name: "port",
  summary:
    "Print a feature by deploy-target portability matrix with file:line evidence and gate against an unsupported target.",
  input: PORT_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli", "mcp"],
  stability: "stable",
  argv: {
    flags: [
      { name: "target", field: "target", type: "string" },
      { name: "json", field: "json", type: "boolean" },
      { name: "ci", field: "ci", type: "boolean" },
      { name: "strict", field: "strict", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    return collectPortResult(ctx.cwd, {
      ...(value.target === undefined ? {} : { target: value.target }),
      ...(value.strict === true ? { strict: true } : {}),
    })
  },
  render: (out, input) => {
    const report = renderReport(out, { strict: input?.strict === true })
    const gating = input?.ci === true || input?.target !== undefined
    if (gating && out.resolved === undefined)
      return [
        report,
        "",
        "[nifra] --ci needs a deploy target to gate against, and none was detected. Pass --target <bun|node|deno|cloudflare|vercel>.",
      ]
    return [report]
  },
  success: (out, input) => {
    const gating = input.ci === true || input.target !== undefined
    if (!gating) return true
    if (out.resolved === undefined) return false
    return out.json.blocked.length === 0
  },
  json: (out) => out.json,
}

// CLI only: it imports app code (the catalogs), which a long-lived MCP server process would cache.
const i18nSpec: CommandSpec<I18nInput, I18nCheckOutput> = {
  name: "i18n",
  summary:
    "Check i18n catalogs (imports the module exporting `locales` and `catalogs`): coverage, missing and unused keys, ICU syntax, placeholder and tag parity, plural cases, script purity, untranslated messages.",
  input: I18N_SCHEMA,
  output: output({ type: "object" }),
  transports: ["cli"],
  stability: "stable",
  argv: {
    positionals: ["action", "entry"],
    flags: [
      { name: "json", field: "json", type: "boolean" },
      { name: "strict", field: "strict", type: "boolean" },
    ],
  },
  async run(value, ctx) {
    const { runI18nCheck } = await import("./i18n-check.ts")
    return runI18nCheck(value.dir === undefined ? ctx.cwd : resolve(ctx.cwd, value.dir), {
      entry: value.entry,
    })
  },
  render: (out) => renderI18nCheck(out),
  success: (out, input) => i18nCheckPassed(out, input.strict === true),
  json: (out) => out,
}

export const commandSpecs = Object.freeze([
  checkSpec,
  reviewSpec,
  assureSpec,
  levelsSpec,
  capabilitiesSpec,
  manifestSpec,
  routesSpec,
  contextSpec,
  openApiSpec,
  doctorSpec,
  fixSpec,
  migrateSpec,
  scaffoldSpec,
  targetSpec,
  shellSpec,
  typesSpec,
  schemasSpec,
  snapshotSpec,
  diffSpec,
  contractsSpec,
  syncManifestSpec,
  proveSpec,
  replaySpec,
  smokeSpec,
  browseSpec,
  portSpec,
  i18nSpec,
  errorsSpec,
  explainSpec,
  logsSpec,
  cdnCheckSpec,
  dbSchemaSpec,
  dbQuerySpec,
  dbRoleSpec,
  dbAuditSpec,
] as const)

const commandByName = new Map(commandSpecs.map((spec) => [spec.name, spec]))

export function findCommandSpec(name: string): CommandSpec<unknown, unknown> | undefined {
  return commandByName.get(name) as CommandSpec<unknown, unknown> | undefined
}

export const commandCatalog = Object.freeze(
  commandSpecs.map((spec) => toCommandCatalogEntry(spec as CommandSpec<unknown, unknown>)),
)

export function commandMcpName(name: string): string {
  return `nifra_${name.replaceAll("-", "_")}`
}

export function commandUsage<Input, Output>(spec: CommandSpec<Input, Output>): string {
  const positionals = (spec.argv?.positionals ?? []).map((field) => `<${field}>`).join(" ")
  const flags = (spec.argv?.flags ?? [])
    .filter((flag, index, all) => all.findIndex((x) => x.field === flag.field) === index)
    .map((flag) => (flag.type === "boolean" ? `[--${flag.name}]` : `[--${flag.name} <value>]`))
    .join(" ")
  return [positionals, flags].filter(Boolean).join(" ")
}

/** Stable one-line help/card projection; command-specific prose lives only in the catalog. */
export function renderCommandCatalogLines(prefix = "nifra"): readonly string[] {
  return commandCatalog.map((entry) => {
    const spec = findCommandSpec(entry.name) as CommandSpec<unknown, unknown>
    const usage = commandUsage(spec)
    return `${prefix} ${entry.name}${usage === "" ? "" : ` ${usage}`} - ${entry.summary}`
  })
}

export function renderCommandCatalogHelp(): string {
  return ["", "Stable project command catalog:", ...renderCommandCatalogLines("  nifra")].join("\n")
}

export function parseCommandOutput<Input, Output>(
  spec: CommandSpec<Input, Output>,
  value: unknown,
): Output {
  const raw = record(value)
  if (raw.nifraCommand !== undefined && raw.version !== undefined && raw.result !== undefined) {
    if (raw.version !== spec.output.version)
      throw new Error(`unsupported ${spec.name} output version: ${String(raw.version)}`)
    return spec.output.parse(raw.result)
  }
  return spec.output.parse(value)
}

/** Serialize a result as an envelope without forcing existing raw --json consumers to migrate. */
export function envelopeCommandOutput<Input, Output>(
  spec: CommandSpec<Input, Output>,
  value: Output,
): { readonly nifraCommand: string; readonly version: number; readonly result: Output } {
  return { nifraCommand: spec.name, version: spec.output.version, result: value }
}
