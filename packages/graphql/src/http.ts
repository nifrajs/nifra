/**
 * The GraphQL-over-HTTP transport - a plain Web `fetch` handler you mount at `POST /graphql` (and
 * optionally `GET /graphql`). It parses, validates, and executes against your `GraphQLSchema` using
 * `graphql`'s own `parse`/`validate`/`execute`; no server framework is re-bundled and no second HTTP
 * trust boundary is created - the request body is read through core's one bounded/proto-guarded lane
 * (`@nifrajs/core/edge-kit`'s {@link readBodyFramed}).
 *
 * Spec: https://graphql.github.io/graphql-over-http/draft/. POST carries `{query, operationName?,
 * variables?, extensions?}` as `application/json` (any other media type answers 415, so a cross-site
 * form cannot post a mutation); GET carries them as query-string params and may run
 * **queries only** (never a mutation) so it stays a safe, cacheable idempotent method. Responses use the
 * `application/graphql-response+json` media type with spec status codes by default; set
 * `legacyJsonResponse` for the old always-200 `application/json` shape older clients expect.
 *
 * PRIVACY: the handler never logs the query text, variables, or the request body. GraphQL documents are
 * user payloads; keeping them out of this package's output is the guardrail (a payload sink is an
 * operated concern, not a public-package one).
 */

import {
  EMPTY_RESPONSE_CONTROLS,
  type ProtoPoisoning,
  plainError,
  queryObjectOf,
  type ResponseResult,
  readBodyFramed,
  searchOf,
  toResponse,
} from "@nifrajs/core/edge-kit"
import {
  type DocumentNode,
  type ExecutionResult,
  execute,
  GraphQLError,
  type GraphQLSchema,
  getOperationAST,
  parse,
  Source,
} from "graphql"
import {
  buildContext,
  type GraphqlContextBuilder,
  type GraphqlContextInput,
  type NifraContextLike,
} from "./context.ts"
import {
  documentLimitError,
  documentMetrics,
  type GraphqlLimits,
  graphqlLimits,
  overlapLimitError,
  requestLimitError,
  safeFormattedError,
  validateDocument,
} from "./limits.ts"

const DEFAULT_MAX_BODY_BYTES = 1_000_000
const GRAPHQL_RESPONSE_JSON = "application/graphql-response+json; charset=utf-8"
const JSON_UTF8 = "application/json; charset=utf-8"

const CORS_BASE: Record<string, string> = {
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
  "access-control-max-age": "86400",
}

export interface GraphqlHttpOptions<Context = unknown, Env = unknown> {
  /** The executable schema (types + resolvers), e.g. from `graphql`'s `buildSchema` or a schema builder. */
  readonly schema: GraphQLSchema
  /** Build the resolver `contextValue` from the request (and nifra context when mounted). */
  readonly context?: GraphqlContextBuilder<Context, Env>
  /** The nifra route context, when the caller has one (supplied by `mountGraphql`). */
  readonly nifra?: NifraContextLike<Env>
  /** Maximum request body size in bytes. Default 1 MB. Rejected bodies answer 413. */
  readonly maxBodyBytes?: number
  /** Maximum UTF-8 query size. Default 64 KiB, applied to POST and GET. */
  readonly maxQueryBytes?: number
  /** Maximum UTF-8 serialized variables size. Default 256 KiB. */
  readonly maxVariablesBytes?: number
  /** Maximum expanded field depth. Default 20. */
  readonly maxDepth?: number
  /** Maximum aliases in one document. Default 100. */
  readonly maxAliases?: number
  /** Maximum simple field complexity in one document. Default 1,000. */
  readonly maxComplexity?: number
  /** Maximum operation definitions in one document. Default 10. */
  readonly maxOperations?: number
  /**
   * Maximum pairs of fields sharing a response name in one selection set, counted through fragments.
   * Validation compares every such pair, so this bounds its cost. Default 2,000.
   */
  readonly maxFieldOverlaps?: number
  /**
   * Maximum selections that fragments, named and inline, bring into the selection sets holding them,
   * summed over the document. Validation walks each one per selection set, so a long chain of
   * fragments that select almost nothing costs quadratic work within the depth and complexity limits.
   * Default 20,000.
   */
  readonly maxFragmentExpansion?: number
  /**
   * Maximum fragment comparisons validation makes: in each selection set it compares every two
   * fragments spread there and, pair by pair, the fragments each reaches. Many fragments that select
   * few fields cost work in the square of their count within the other limits. The default admits a
   * binary tree of 255 fragments. Default 100,000.
   */
  readonly maxFragmentComparisons?: number
  /**
   * Maximum asynchronous resolver execution time. Default 10 seconds. The execution's abort signal,
   * which a resolver reads through `info.getAbortSignal()`, is aborted at this deadline and when the
   * request itself is aborted.
   */
  readonly executionTimeoutMs?: number
  /** Prototype-pollution policy for the parsed JSON body. Default `"reject"`. */
  readonly protoPoisoning?: ProtoPoisoning
  /**
   * Answer introspection queries (`__schema`, `__type`). Default `true`. Set `false` to refuse them
   * as a validation error (400); `__typename` still resolves. Shared with `subscriptions`.
   */
  readonly introspection?: boolean
  /** Optional root value passed to the executor. */
  readonly rootValue?: unknown
  /**
   * Origin allowlist for the CORS `access-control-allow-origin` header. Omit to reflect any origin
   * (`*`) - correct for a public API; set it to lock the browser callers down.
   */
  readonly allowedOrigins?: readonly string[]
  /**
   * Per-request authorization, run after the origin check and before the body is read or parsed; a
   * CORS preflight (`OPTIONS`) skips it. Return `false` to answer `401` with a GraphQL error envelope. A throw
   * is logged and answers a `500`, masked by the default formatter; `formatError` receives a thrown `Error`
   * as `originalError`, and any other value as the `cause` of an `Error` there, and decides what it shows.
   * A thrown `Response` is sent as is, unlogged.
   */
  readonly authorize?: (request: Request) => boolean | Promise<boolean>
  /** Emit the legacy always-200 `application/json` response shape instead of `application/graphql-response+json`. */
  readonly legacyJsonResponse?: boolean
  /** Format request/execution errors. The default masks resolver messages and preserves request errors. */
  readonly formatError?: (error: GraphQLError, phase: "request" | "execution") => unknown
}

/** A parsed GraphQL request payload (POST body or GET query string), before validation. */
interface GraphqlParams {
  readonly query: string
  readonly operationName: string | null
  readonly variables: Record<string, unknown> | null
}

function assertByteLimit(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("GraphQL maxBodyBytes must be a non-negative safe integer")
  }
}

function assertExecutionTimeout(value: number): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("GraphQL executionTimeoutMs must be a non-negative safe integer")
  }
}

function corsFor(
  request: Request,
  allowedOrigins: readonly string[] | undefined,
): Record<string, string> | null {
  if (allowedOrigins === undefined) return { ...CORS_BASE, "access-control-allow-origin": "*" }
  const origin = request.headers.get("origin")
  if (origin === null) return { ...CORS_BASE, vary: "Origin" }
  if (allowedOrigins.includes(origin)) {
    return { ...CORS_BASE, "access-control-allow-origin": origin, vary: "Origin" }
  }
  return null
}

/** Render a rejection from readBodyFramed - a `Response` passes through, a `ResponseResult` is rendered
 * through the same core renderer the full Server uses, so the wire bytes match. */
function render(r: Response | ResponseResult): Response {
  return r instanceof Response ? r : toResponse(r, EMPTY_RESPONSE_CONTROLS)
}

/** Serialize an execution/error payload to a JSON `Response` with the negotiated media type + status.
 * `payload` is any JSON-serializable GraphQL result (`{data?, errors?}`); GraphQLError values serialize
 * via their own `toJSON`. */
function graphqlResponse(
  payload: unknown,
  status: number,
  legacy: boolean,
  cors: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status: legacy ? 200 : status,
    headers: { "content-type": legacy ? JSON_UTF8 : GRAPHQL_RESPONSE_JSON, ...cors },
  })
}

/** A request-level (parse/validate/auth/method) failure: `{ errors: [...] }`, no `data` key. */
function requestError(
  message: string,
  status: number,
  legacy: boolean,
  cors: Record<string, string>,
  errors?: readonly GraphQLError[],
  formatter?: GraphqlHttpOptions["formatError"],
): Response {
  const payload = errors ?? [new GraphQLError(message)]
  return graphqlResponse(
    { errors: payload.map((e) => safeFormattedError(e, "request", formatter)) },
    status,
    legacy,
    cors,
  )
}

/** Coerce a `?variables=<json>` string (GET) into an object, or throw a GraphQLError on bad JSON. */
function parseVariables(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null || raw === "") return null
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: raw was checked !== null above and typeof === "object" here.
  if (typeof raw === "object") return raw as Record<string, unknown>
  if (typeof raw !== "string") throw new GraphQLError("Variables must be a JSON object.")
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new GraphQLError("Variables are invalid JSON.")
  }
  if (parsed === null) return null
  if (typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new GraphQLError("Variables must be a JSON object.")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: parsed was verified as a non-null, non-array object immediately above.
  return parsed as Record<string, unknown>
}

/** `application/json` or a structured `+json` type, parameters ignored. */
function isJsonMediaType(header: string | null): boolean {
  const essence = header?.split(";", 1)[0]?.trim().toLowerCase() ?? ""
  return essence === "application/json" || /^application\/[a-z0-9.+-]+\+json$/.test(essence)
}

/** Read `{query, operationName, variables}` from a parsed POST body. Throws GraphQLError when malformed. */
function paramsFromBody(body: unknown): GraphqlParams {
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    throw new GraphQLError("POST body must be a JSON object.")
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: body was verified as a non-null, non-array object immediately above.
  const b = body as Record<string, unknown>
  if (typeof b.query !== "string" || b.query.length === 0) {
    throw new GraphQLError("A `query` string is required.")
  }
  const operationName = typeof b.operationName === "string" ? b.operationName : null
  return { query: b.query, operationName, variables: parseVariables(b.variables) }
}

/** Read the same shape from a GET query string. */
function paramsFromQuery(query: Record<string, unknown>): GraphqlParams {
  const q = query.query
  if (typeof q !== "string" || q.length === 0)
    throw new GraphQLError("A `query` parameter is required.")
  const operationName = typeof query.operationName === "string" ? query.operationName : null
  return { query: q, operationName, variables: parseVariables(query.variables) }
}

/** Parse, validate, and execute one already-extracted GraphQL request. */
async function run<Context, Env>(
  params: GraphqlParams,
  request: Request,
  opts: GraphqlHttpOptions<Context, Env>,
  isGet: boolean,
  legacy: boolean,
  cors: Record<string, string>,
  limits: GraphqlLimits,
  executionTimeoutMs: number,
): Promise<Response> {
  const requestLimit = requestLimitError(params.query, params.variables, limits)
  if (requestLimit !== undefined) {
    return requestError(
      requestLimit,
      413,
      legacy,
      cors,
      [new GraphQLError(requestLimit)],
      opts.formatError,
    )
  }
  let document: DocumentNode
  try {
    document = parse(new Source(params.query, "GraphQL request"))
  } catch (err) {
    const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err))
    return requestError("", 400, legacy, cors, [gqlErr], opts.formatError)
  }

  // Every limit runs before validate(): its overlap rule is quadratic, so a small document within the
  // byte limit can hold the event loop for seconds.
  const documentLimit =
    documentLimitError(documentMetrics(document), limits) ?? overlapLimitError(document, limits)
  if (documentLimit !== undefined) {
    return requestError(
      documentLimit,
      400,
      legacy,
      cors,
      [new GraphQLError(documentLimit)],
      opts.formatError,
    )
  }

  const validationErrors = validateDocument(opts.schema, document, opts.introspection)
  if (validationErrors.length > 0) {
    return requestError("", 400, legacy, cors, validationErrors, opts.formatError)
  }

  // GET is idempotent and cacheable, so per the GraphQL-over-HTTP spec it may run queries only.
  const operationAst = getOperationAST(document, params.operationName ?? undefined)
  if (isGet && operationAst != null && operationAst.operation !== "query") {
    return requestError(
      "Only query operations may run over GET.",
      405,
      legacy,
      { ...cors, allow: "POST" },
      [new GraphQLError("Only query operations are allowed over GET.")],
      opts.formatError,
    )
  }

  const contextInput: GraphqlContextInput<Env> =
    opts.nifra !== undefined ? { request, nifra: opts.nifra } : { request }
  let contextValue: Context
  try {
    contextValue = await buildContext(opts.context, contextInput)
  } catch (err) {
    const gqlErr =
      err instanceof GraphQLError ? err : new GraphQLError("Failed to build request context.")
    return graphqlResponse(
      { errors: [safeFormattedError(gqlErr, "execution", opts.formatError)] },
      500,
      legacy,
      cors,
    )
  }

  let result: ExecutionResult
  try {
    result = await withExecutionTimeout(
      (abortSignal) =>
        execute({
          schema: opts.schema,
          document,
          rootValue: opts.rootValue,
          contextValue,
          variableValues: params.variables ?? undefined,
          operationName: params.operationName ?? undefined,
          abortSignal,
        }),
      request.signal,
      executionTimeoutMs,
    )
  } catch (err) {
    const gqlErr =
      err instanceof GraphQLError
        ? err
        : err instanceof ExecutionTimeoutError
          ? new GraphQLError("Execution timed out.")
          : new GraphQLError("Execution failed.")
    return graphqlResponse(
      { errors: [safeFormattedError(gqlErr, "execution", opts.formatError)] },
      err instanceof ExecutionTimeoutError ? 504 : 500,
      legacy,
      cors,
    )
  }

  // Field/execution errors are a normal 200 result with both `data` and `errors`.
  return graphqlResponse(
    result.errors === undefined
      ? result
      : {
          ...result,
          errors: result.errors.map((error) =>
            safeFormattedError(error, "execution", opts.formatError),
          ),
        },
    200,
    legacy,
    cors,
  )
}

class ExecutionTimeoutError extends Error {
  constructor() {
    super("GraphQL execution timed out")
    this.name = "ExecutionTimeoutError"
  }
}

/** Run `start` under a deadline. A timeout rejects and aborts the signal resolvers were given. */
async function withExecutionTimeout<T>(
  start: (abortSignal: AbortSignal) => T | Promise<T>,
  outer: AbortSignal,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController()
  const work = start(AbortSignal.any([outer, controller.signal]))
  if (!(work instanceof Promise) || timeoutMs === 0) return work
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<T>((_, reject) => {
    timer = setTimeout(() => {
      const error = new ExecutionTimeoutError()
      // Rejected first: the abort can reject the work, and the race must settle on the timeout.
      reject(error)
      controller.abort(error)
    }, timeoutMs)
  })
  try {
    return await Promise.race([work, timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
}

/**
 * Handle one GraphQL HTTP request. Never throws - a malformed request becomes a GraphQL error envelope.
 * Mount it directly (`app.all('/graphql', (c) => respondGraphql(c.req, { schema }))`) or via
 * {@link mountGraphql}, which also wires the nifra context in.
 */
export async function respondGraphql<Context = unknown, Env = unknown>(
  request: Request,
  options: GraphqlHttpOptions<Context, Env>,
): Promise<Response> {
  const maxBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  assertByteLimit(maxBytes)
  const limits: GraphqlLimits = graphqlLimits(options)
  const executionTimeoutMs = options.executionTimeoutMs ?? 10_000
  assertExecutionTimeout(executionTimeoutMs)
  const legacy = options.legacyJsonResponse === true

  const cors = corsFor(request, options.allowedOrigins)
  if (cors === null) return new Response(null, { status: 403 })

  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })

  if (options.authorize !== undefined) {
    let ok: boolean
    try {
      ok = await options.authorize(request)
    } catch (err) {
      if (err instanceof Response) return err
      console.error("[nifra/graphql] authorize threw", err)
      // Empty `extensions` stop graphql-js copying the cause's own into the response.
      // Not `String(err)`: a thrown value need not convert, and this path must not throw.
      const failure = new GraphQLError("Internal server error.", {
        originalError:
          err instanceof Error
            ? err
            : new Error("authorize threw a non-Error value", { cause: err }),
        extensions: {},
      })
      return requestError("", 500, legacy, cors, [failure], options.formatError)
    }
    if (!ok) {
      return requestError(
        "Unauthorized.",
        401,
        legacy,
        cors,
        [new GraphQLError("Unauthorized.")],
        options.formatError,
      )
    }
  }

  if (request.method === "GET") {
    let params: GraphqlParams
    try {
      params = paramsFromQuery(queryObjectOf(searchOf(request.url)))
    } catch (err) {
      const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err))
      return requestError("", 400, legacy, cors, [gqlErr], options.formatError)
    }
    return run(params, request, options, true, legacy, cors, limits, executionTimeoutMs)
  }

  if (request.method !== "POST") {
    return requestError(
      "Method not allowed.",
      405,
      legacy,
      { ...cors, allow: "GET, POST" },
      [new GraphQLError("Only GET and POST are supported.")],
      options.formatError,
    )
  }

  // Checked before the body is read: urlencoded, multipart and text/plain are what a browser sends
  // cross-site without a preflight, so accepting one would let a form run a mutation with cookies.
  if (!isJsonMediaType(request.headers.get("content-type"))) {
    return requestError(
      "Unsupported media type.",
      415,
      legacy,
      cors,
      [new GraphQLError("A POST body must be sent as application/json.")],
      options.formatError,
    )
  }

  // Read the JSON body through core's single bounded + proto-guarded framing lane.
  return readBodyFramed<Response>(
    request,
    maxBytes,
    options.protoPoisoning ?? "reject",
    async (parsed) => {
      let params: GraphqlParams
      try {
        params = paramsFromBody(parsed)
      } catch (err) {
        const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err))
        return requestError("", 400, legacy, cors, [gqlErr], options.formatError)
      }
      return run(params, request, options, false, legacy, cors, limits, executionTimeoutMs)
    },
    (response: Response | ResponseResult) => {
      // readBodyFramed's own rejections (413 too-large, 415, proto-guard) - render + attach CORS.
      const res = render(response)
      for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
      return res
    },
    (err: unknown) => {
      // A body that failed to read (bad JSON / proto-guard) is a request error, not a crash.
      if (err instanceof Response) return err
      return requestError(
        "Invalid request body.",
        400,
        legacy,
        cors,
        [new GraphQLError("Request body could not be read as JSON.")],
        options.formatError,
      )
    },
  ).catch(() => plainErrorResponse(cors))
}

/** Last-resort framing fallback so the handler contract ("never throws") holds even on an edge-kit change. */
function plainErrorResponse(cors: Record<string, string>): Response {
  const res = render(plainError(400, "bad_request"))
  for (const [k, v] of Object.entries(cors)) res.headers.set(k, v)
  return res
}
