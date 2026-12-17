import type { ReflectedRoute } from "../reflection.ts"

/** Isolated request executor used by adversarial contract verification. */
export type InvariantExecutor = (request: Request) => Response | Promise<Response>

/** Identify the part of a request exercised by a case. */
export type ContractTarget = "headers" | "cookies" | "params" | "body" | "query" | "response"

/** Distinguish rejected input from response conformance checks. */
export type ContractCaseKind = "input-rejection" | "response-conformance"

/** Specify the credentials available to a contract case. */
export type ContractAuthContext = "authenticated" | "unauthenticated"

/** Describe the expected response to a contract probe. */
export interface ContractExpectedResponse {
  readonly status: number
  readonly contentType?: "json" | "text"
  readonly headers?: Readonly<Record<string, string>>
  /** When present, the decoded body is compared byte-structure-wise to this value. */
  readonly body?: unknown
}

/** A known-good request. Missing body/query values are synthesized from inspectable JSON Schema. */
export interface ContractWitness {
  readonly params?: Readonly<Record<string, string>>
  readonly query?: unknown
  readonly body?: unknown
  readonly headers?: ConstructorParameters<typeof Headers>[0]
  /** Explicit auth state for the prepareRequest hook; the harness never invents credentials. */
  readonly auth?: ContractAuthContext
  /** Expected response for a guard/error witness. Omit for the normal success witness. */
  readonly expected?: ContractExpectedResponse
}

/** Stable context passed to request/rejection hooks. It contains no request payloads or secrets. */
export interface ContractCaseContext {
  readonly seed: number
  readonly caseId: string
  readonly route: ReflectedRoute
  readonly runtime: string
  readonly kind: ContractCaseKind
  readonly target: ContractTarget
  readonly auth?: ContractAuthContext
  readonly mutation?: string
}

/** What `invariants.setup` provisions for one L4 run. */
export interface InvariantSetupResult {
  /** The isolated target for this run. Replaces `invariants.executor`. */
  readonly executor?: InvariantExecutor
  /**
   * Known-good requests that name what only exists once the target is up - a real slug, a row id,
   * a signed-in session - keyed by `"METHOD /path"`. Merged over `invariants.witnesses`: a key in
   * both takes this one. Validated as the static ones are.
   */
  readonly witnesses?: Readonly<Record<string, ContractWitness>>
  /** Replaces `invariants.prepareRequest` for this run, so it can attach what setup created. */
  readonly prepareRequest?: InvariantRunOptions["prepareRequest"]
  /** Called once the run ends, after a failure too. */
  readonly teardown?: () => void | Promise<void>
}

/**
 * Provisions a throwaway L4 target. Called once per L4 run, before its first case is generated, so
 * the witnesses it returns are known to every case - never on import.
 */
// biome-ignore lint/suspicious/noConfusingVoidType: `void` lets a setup that provisions nothing be written as `async () => {}`.
export type InvariantSetup = () => Promise<InvariantSetupResult | undefined | void>

/** Fixture options handed to the L4 contract runner (`runAdversarialContract` in `@nifrajs/testing`). */
export interface InvariantRunOptions {
  /** Known-good request values keyed by `"METHOD /path"`. Required for opaque Standard Schemas. */
  readonly witnesses?: Readonly<Record<string, ContractWitness>>
  /** Attach a session, real row ids or signed tokens. Return a new Request. */
  readonly prepareRequest?: (
    request: Request,
    context: ContractCaseContext,
  ) => Request | Promise<Request>
  /** Override rejection semantics, for an app with a custom validation response. */
  readonly isRejected?: (
    response: Response,
    context: ContractCaseContext,
  ) => boolean | Promise<boolean>
  /** Run L4 on a subset of the reflected routes. */
  readonly include?: (route: ReflectedRoute) => boolean
  /** Maximum validator-proven mutations per body/query schema. Default 32. */
  readonly maxMutationsPerInput?: number
}

/** L4 configuration: an isolated `executor`, a `setup` that provisions one, or both. */
export type InvariantsConfig = InvariantRunOptions &
  (
    | { readonly executor: InvariantExecutor; readonly setup?: InvariantSetup }
    | { readonly executor?: InvariantExecutor; readonly setup: InvariantSetup }
  )
