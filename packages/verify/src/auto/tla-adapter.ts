import { sha256Hex } from "@nifrajs/verify-core"
/**
 * Optional `tla` (`aidenybai/tla-ts`) model-checker backend for `@nifrajs/verify`.
 *
 * Bridges stateful TypeScript/React modules and `*.tla.ts` specs into Nifra's L5
 * `DischargedObligation`, `NF-V201`/`NF-V202` diagnostics, `.nifra/replays/`, and
 * signed `nifra.proof.json` Proof Certificates—with zero hard dependency on `tla`.
 *
 * Gotchas handled explicitly:
 *   1. Non-reentrant `tla.check()`: serialized via a module-level promise mutex.
 *   2. Repo hygiene: runs `compile()` + `check()` purely in-memory (no `.tla`/`.cfg` written to disk).
 *   3. Determinism & resource caps: pins `workers: 1`, `seed: 1n`, `fingerprintPolynomial: 0`,
 *      `isFingerprintDistanceSkipped: true`, `maxStoredValues`, `maxHeapObjects`, and `timeoutMs`.
 *   4. Security: compiles raw TypeScript source text statically to TLA+ (never `import()`s user code).
 *   5. Graceful fallback: returns a clean `NF-V301` diagnostic when `tla` is not installed.
 */

import { createRequire } from "node:module"
import {
  type DischargedObligation,
  type ProofRunReport,
  type VerifyDiagnostic,
  verifyDiagnostic,
} from "@nifrajs/verify-core"
import type { DiscoveredProject } from "./discover.ts"
import { moduleSlug } from "./discover.ts"

export interface TlaModelProofDefinition {
  readonly kind: "tla-model"
  readonly id: string
  readonly module: string
  readonly fileName: string
  readonly source: string
  /** Optional in-memory virtual files map for multi-file `*.tla.ts` specs (never follows symlinks). */
  readonly files?: Readonly<Record<string, string>>
  readonly deadlock?: boolean
  readonly maxStoredValues?: number
  readonly maxHeapObjects?: number
  readonly timeoutMs?: number
}

export interface TlaVerifyOptions {
  readonly maxStoredValues?: number
  readonly maxHeapObjects?: number
  readonly timeoutMs?: number
  /** Optional override for the `tla` module specifier (useful for isolated tests). */
  readonly tlaModuleSpecifier?: string
}

export type TlaErrorClassification = "unsupported" | "typescript" | "syntax" | "other"

export interface TlaProofRunReport extends ProofRunReport {
  readonly tlaVersion?: string
  /** Set when TLA-ts rejected the module due to unsupported TS features or syntax rather than a real bug. */
  readonly errorClassification?: TlaErrorClassification
}

interface TlaCompiledSpecLike {
  readonly name: string
  readonly source: string
  readonly config: string
  readonly loadModule?: (name: string) => string | undefined
  readonly preparedModules?: readonly unknown[]
}

interface TlaTraceStepLike {
  readonly action?: string
  readonly label?: string
  readonly state: Readonly<Record<string, unknown>>
}

interface TlaCheckResultLike {
  readonly status: string
  readonly distinctStates: number
  readonly generatedStates: number
  readonly depth: number
  readonly violation?: {
    readonly name: string
    readonly message?: string
    readonly trace: readonly TlaTraceStepLike[]
  }
  readonly failure?: {
    readonly message: string
    readonly trace: readonly TlaTraceStepLike[]
  }
}

interface TlaModuleApi {
  readonly compile: (options: {
    readonly source: string
    readonly fileName?: string
    readonly files?: Readonly<Record<string, string>>
  }) => Promise<TlaCompiledSpecLike>
  readonly check: (options: Record<string, unknown>) => Promise<TlaCheckResultLike>
  readonly formatValue?: (value: unknown) => string
}

const DEFAULT_MAX_STORED_VALUES = 50_000
const DEFAULT_MAX_HEAP_OBJECTS = 10_000
const DEFAULT_TIMEOUT_MS = 15_000

const TLA_FILE_RE = /\.tla\.tsx?$/
const STATEFUL_TS_RE = /^[ \t]*let[ \t]+[A-Za-z_][A-Za-z0-9_]*\b/m

/** Serialize all `tla.check()` invocations because `tla` runs one check at a time in-process. */
let tlaCheckQueue: Promise<unknown> = Promise.resolve()

function enqueueTlaCheck<T>(fn: (track: Track) => Promise<T>, waitMs: number): Promise<T> {
  // A timeout answers the caller but does not stop the check, so the queue also waits for it.
  const running: Promise<unknown>[] = []
  const track: Track = (promise) => {
    running.push(promise)
    return promise
  }
  let started = false
  let expired = false
  const turn = tlaCheckQueue.then(() => {
    if (expired) return undefined
    started = true
    return fn(track)
  })
  const settled = () => Promise.allSettled(running)
  tlaCheckQueue = turn.then(settled, settled)
  return new Promise<T>((resolvePromise, reject) => {
    const timer = setTimeout(() => {
      if (started) return
      expired = true
      reject(new Error(`tla-ts timed out after ${waitMs}ms waiting for an earlier check`))
    }, waitMs)
    turn.then(
      (value) => {
        clearTimeout(timer)
        if (value !== undefined) resolvePromise(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      },
    )
  })
}

type Track = <P>(promise: Promise<P>) => Promise<P>

function isTlaModuleApi(value: unknown): value is TlaModuleApi {
  if (typeof value !== "object" || value === null) return false
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
  const rec = value as Record<string, unknown>
  return typeof rec.compile === "function" && typeof rec.check === "function"
}

const loadedTlaCache = new Map<string, TlaModuleApi | undefined>()
let cachedTlaVersion: string | undefined

export function detectTlaPackageVersion(): string {
  if (cachedTlaVersion !== undefined) return cachedTlaVersion
  try {
    const req = createRequire(import.meta.url)
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: shape verified by preceding runtime/AST guard or local contract.
    const pkg = req("tla/package.json") as { readonly version?: unknown }
    if (typeof pkg.version === "string" && pkg.version.length > 0) {
      cachedTlaVersion = `tla@${pkg.version}`
      return cachedTlaVersion
    }
  } catch {
    // Fallback when tla is resolved via a custom specifier or test mock
  }
  cachedTlaVersion = "tla-ts"
  return cachedTlaVersion
}

export function classifyTlaError(err: unknown): TlaErrorClassification {
  const name = err instanceof Error ? err.constructor.name || err.name : ""
  if (/Unsupported/i.test(name)) return "unsupported"
  if (/TypeScript/i.test(name)) return "typescript"
  if (/Syntax/i.test(name)) return "syntax"
  return "other"
}

async function loadTlaApi(specifier = "tla"): Promise<TlaModuleApi | undefined> {
  if (loadedTlaCache.has(specifier)) return loadedTlaCache.get(specifier)
  try {
    const mod: unknown = await import(specifier)
    const api = isTlaModuleApi(mod) ? mod : undefined
    loadedTlaCache.set(specifier, api)
    return api
  } catch {
    loadedTlaCache.set(specifier, undefined)
    return undefined
  }
}

/** Check whether the optional `tla` (`aidenybai/tla-ts`) package is resolvable at runtime. */
export async function isTlaAvailable(specifier = "tla"): Promise<boolean> {
  return (await loadTlaApi(specifier)) !== undefined
}

/** Declare a TLA-ts model-checking proof obligation bound to a TypeScript module. */
export function defineTlaModelProof(
  spec: Omit<TlaModelProofDefinition, "kind">,
): TlaModelProofDefinition {
  return Object.freeze({
    kind: "tla-model",
    ...spec,
  })
}

function formatTraceCounterexample(
  trace: readonly TlaTraceStepLike[],
  formatValue: ((value: unknown) => string) | undefined,
  violationName?: string,
): Readonly<Record<string, string | number | boolean>> {
  const out: Record<string, string | number | boolean> = {
    traceLength: trace.length,
  }
  if (violationName !== undefined) out.violatedProperty = violationName
  const actions = trace
    .slice(1)
    .map((step) => step.action ?? step.label ?? "<step>")
    .join(" -> ")
  if (actions.length > 0) out.actions = actions

  const last = trace[trace.length - 1]
  if (last !== undefined) {
    for (const [key, val] of Object.entries(last.state)) {
      if (typeof val === "string" || typeof val === "number" || typeof val === "boolean") {
        out[`final.${key}`] = val
      } else {
        out[`final.${key}`] = formatValue !== undefined ? formatValue(val) : String(val)
      }
    }
  }
  return Object.freeze(out)
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`tla-ts timed out after ${timeoutMs}ms (${label})`)),
      timeoutMs,
    )
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== undefined) clearTimeout(timer)
  })
}

/**
 * Discharge a `TlaModelProofDefinition` in-memory using the optional `tla` package.
 * Guarantees deterministic single-worker execution, strict resource caps, and serialized
 * access to `tla.check()`.
 */
export async function verifyTlaModel(
  proof: TlaModelProofDefinition,
  options: TlaVerifyOptions = {},
): Promise<TlaProofRunReport> {
  const started = Date.now()
  // Everything the model reads or is checked against is part of its identity.
  const specHash = sha256Hex(
    JSON.stringify([
      proof.id,
      proof.module,
      proof.fileName,
      proof.source,
      Object.entries(proof.files ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)),
      proof.deadlock ?? false,
      proof.maxStoredValues ?? null,
      proof.maxHeapObjects ?? null,
      proof.timeoutMs ?? null,
    ]),
  )
  const api = await loadTlaApi(options.tlaModuleSpecifier ?? "tla")

  if (api === undefined) {
    const diag = verifyDiagnostic({
      code: "NF-V301",
      severity: "error",
      file: proof.module,
      message: `TLA-ts backend requested for "${proof.id}", but optional package "tla" is not installed.`,
      evidence: ["missing:tla-package", `proof:${proof.id}`],
      fix: {
        recipe:
          'Install the optional TLA-ts backend (`bun add -d tla`) or set `verification.modelChecker: "nifra-bmc"`.',
        command: "bun add -d tla",
      },
    })
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([
        Object.freeze({
          id: proof.id,
          kind: "tla-model" as const,
          module: proof.module,
          specHash,
          status: "error" as const,
          solverMs: Date.now() - started,
          error: diag.message,
        }),
      ]),
      diagnostics: Object.freeze([diag]),
    })
  }

  const maxStoredValues =
    proof.maxStoredValues ?? options.maxStoredValues ?? DEFAULT_MAX_STORED_VALUES
  const maxHeapObjects = proof.maxHeapObjects ?? options.maxHeapObjects ?? DEFAULT_MAX_HEAP_OBJECTS
  const timeoutMs = proof.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS

  const failed = (err: unknown): TlaProofRunReport => {
    const solverMs = Date.now() - started
    const message = err instanceof Error ? err.message : String(err)
    const errorClassification = classifyTlaError(err)
    const diag = verifyDiagnostic({
      code: "NF-V301",
      severity: "error",
      file: proof.module,
      message: `TLA-ts failed on "${proof.id}" (${errorClassification}): ${message}`,
      evidence: [
        `tla-error:${err instanceof Error ? err.constructor.name : "Error"}`,
        `tla-classification:${errorClassification}`,
      ],
    })
    return Object.freeze({
      ok: false,
      obligations: Object.freeze([
        Object.freeze({
          id: proof.id,
          kind: "tla-model" as const,
          module: proof.module,
          specHash,
          status: "error" as const,
          solverMs,
          error: message,
        }),
      ]),
      diagnostics: Object.freeze([diag]),
      tlaVersion: detectTlaPackageVersion(),
      errorClassification,
    })
  }

  return enqueueTlaCheck(async (track) => {
    const compiled = await withTimeout(
      track(
        api.compile({
          source: proof.source,
          fileName: proof.fileName,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(proof.files === undefined ? {} : { files: proof.files }),
        }),
      ),
      timeoutMs,
      `compile ${proof.fileName}`,
    )

    const result = await withTimeout(
      track(
        api.check({
          source: compiled.source,
          config: compiled.config,
          // biome-ignore lint/plugin/noConditionalEmptyObjectSpread: preserves exactOptionalPropertyTypes without emitting undefined keys.
          ...(compiled.loadModule === undefined ? {} : { loadModule: compiled.loadModule }),
          ...(compiled.preparedModules === undefined
            ? {}
            : { preparedModules: compiled.preparedModules }),
          workers: 1,
          seed: 1n,
          fingerprintPolynomial: 0,
          isFingerprintDistanceSkipped: true,
          deadlock: proof.deadlock ?? false,
          maxStoredValues,
          maxHeapObjects,
        }),
      ),
      timeoutMs,
      `check ${proof.fileName}`,
    )

    const solverMs = Date.now() - started
    if (result.status === "success") {
      const obligation: DischargedObligation = Object.freeze({
        id: proof.id,
        kind: "tla-model",
        module: proof.module,
        specHash,
        status: "proved",
        solverMs,
        exploredStates: result.distinctStates,
      })
      return Object.freeze({
        ok: true,
        obligations: Object.freeze([obligation]),
        diagnostics: Object.freeze([]),
        tlaVersion: detectTlaPackageVersion(),
      })
    }

    const isLiveness =
      result.status === "liveness-violation" || result.status === "property-violation"
    const trace = result.violation?.trace ?? result.failure?.trace ?? []
    const violationName = result.violation?.name ?? result.status
    const counterexample = formatTraceCounterexample(trace, api.formatValue, violationName)
    const message =
      result.violation?.message ??
      result.failure?.message ??
      `TLA-ts refuted "${proof.id}" (${result.status}: ${violationName})`

    const diag: VerifyDiagnostic = verifyDiagnostic({
      code: isLiveness ? "NF-V202" : "NF-V201",
      severity: "error",
      file: proof.module,
      message,
      evidence: [
        `tla-status:${result.status}`,
        `property:${violationName}`,
        ...(typeof counterexample.actions === "string" ? [`trace:${counterexample.actions}`] : []),
      ],
      fix: {
        recipe: `Fix the state transition or invariant "${violationName}" in ${proof.module} so the counterexample trace is eliminated.`,
      },
    })

    const obligation: DischargedObligation = Object.freeze({
      id: proof.id,
      kind: "tla-model",
      module: proof.module,
      specHash,
      status: "refuted",
      solverMs,
      exploredStates: result.distinctStates,
      counterexample,
    })

    return Object.freeze({
      ok: false,
      obligations: Object.freeze([obligation]),
      diagnostics: Object.freeze([diag]),
      tlaVersion: detectTlaPackageVersion(),
    })
  }, timeoutMs).catch(failed)
}

export interface TlaExtractResult {
  readonly proofs: readonly TlaModelProofDefinition[]
  readonly includedModules: readonly string[]
  readonly skipped: readonly string[]
}

/**
 * Auto-discover TLA-ts verifiable modules (`*.tla.ts` specs and stateful frontend/TS modules
 * with top-level `let` state + exported actions/invariants that fall outside Nifra's pure subset).
 */
export function extractTlaProofs(project: DiscoveredProject): TlaExtractResult {
  const proofs: TlaModelProofDefinition[] = []
  const includedModules: string[] = []
  const skipped: string[] = []

  for (const mod of project.modules) {
    const isExplicitTla = TLA_FILE_RE.test(mod.relPath)
    const isStatefulModel =
      !mod.subsetOk &&
      mod.target === "frontend" &&
      STATEFUL_TS_RE.test(mod.content) &&
      mod.exportedFunctions.length >= 2

    if (!isExplicitTla && !isStatefulModel) continue

    includedModules.push(mod.relPath)
    proofs.push(
      defineTlaModelProof({
        id: `auto.tla.${moduleSlug(mod.relPath)}`,
        module: mod.relPath,
        fileName: mod.relPath,
        source: mod.content,
      }),
    )
  }

  return Object.freeze({
    proofs: Object.freeze(proofs),
    includedModules: Object.freeze([...new Set(includedModules)].sort()),
    skipped: Object.freeze(skipped),
  })
}
