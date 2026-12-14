import { markAuthenticatedRequest } from "../../server/auth.ts"
import { pathnameOf } from "../../server/http.ts"
import type { Logger } from "../../server/logger.ts"
import { queryObjectOf } from "../../server/query.ts"
import type { MaybePromise, RawContext, RequestSource } from "../../server/request-types.ts"
import { toResponse } from "../../server/respond.ts"
import {
  CONTEXT_SEARCH,
  EMPTY_RESPONSE_CONTROLS,
  isResponseResult,
  type ResponseResult,
  status,
} from "../../server/runtime-core.ts"
import type { RawAuthStage } from "../route-execution.ts"

function authHeadersOf(source: RequestSource): import("../../server/auth.ts").AuthHeaders {
  return Object.freeze({
    get: (name: string) => source.headers.get(name),
    has: (name: string) => source.headers.has(name),
    forEach: (callback: (value: string, name: string) => void) => {
      source.headers.forEach(callback)
    },
  })
}

/** A fresh parse of `search`, frozen with its arrays, so a stage never holds what validation reads. */
function frozenQueryOf(search: string): Readonly<Record<string, string | readonly string[]>> {
  const query = queryObjectOf(search)
  for (const key in query) {
    const value = query[key]
    if (Array.isArray(value)) Object.freeze(value)
  }
  return Object.freeze(query)
}

export function authenticationInputOf(
  source: RequestSource,
  ctx: RawContext,
): import("../../server/auth.ts").AuthenticationInput<unknown> {
  let query: Readonly<Record<string, string | readonly string[]>> | undefined
  // Accessors, so a stage that reads neither the query nor the request costs nothing for them; the
  // search is the context's own, the one `c.query` and its validation parse.
  return Object.freeze({
    method: source.method,
    pathname: pathnameOf(source.url),
    headers: authHeadersOf(source),
    params: Object.freeze({ ...ctx.params }),
    get search() {
      return ctx[CONTEXT_SEARCH]
    },
    get query() {
      query ??= frozenQueryOf(ctx[CONTEXT_SEARCH])
      return query
    },
    get request() {
      return ctx.req
    },
    env: ctx.env,
    clientIp: ctx.clientIp,
    signal: ctx.signal,
  })
}

/**
 * Run the `authenticate()` stages a mount was registered after, in order, against the request the
 * mount would receive: `undefined` once each one authenticated, else the response that refuses it. A
 * stage that throws or decides nothing valid answers 503, and its cause goes to `logger`, as a route
 * error no hook answers does.
 */
export function authenticateMount(
  stages: readonly RawAuthStage[],
  request: Request,
  platform: { readonly env?: unknown; readonly clientIp?: string | undefined } | undefined,
  logger: Logger,
): MaybePromise<Response | undefined> {
  let query: Readonly<Record<string, string | readonly string[]>> | undefined
  const search = (() => {
    const at = request.url.indexOf("?")
    return at === -1 ? "" : request.url.slice(at)
  })()
  const input = Object.freeze({
    method: request.method,
    pathname: pathnameOf(request.url),
    headers: authHeadersOf(request),
    params: Object.freeze({}),
    search,
    get query() {
      query ??= frozenQueryOf(search)
      return query
    },
    request,
    env: platform?.env,
    clientIp: platform?.clientIp,
    signal: request.signal,
  })
  const unavailable = (error: unknown): Response => {
    logger.error("authenticate() stage failed before a mount", {
      method: request.method,
      path: input.pathname,
      error: error instanceof Error ? error.message : String(error),
    })
    return toResponse(defaultAuthenticationResponse("unavailable"), EMPTY_RESPONSE_CONTROLS)
  }
  const decide = (
    index: number,
    result: import("../../server/auth.ts").AuthenticationResult<unknown>,
  ): MaybePromise<Response | undefined> => {
    if (!isAuthenticationDecision(result)) {
      const id = stages[index]?.id
      return unavailable(new TypeError(`authenticate() stage "${id}" returned an invalid decision`))
    }
    if (result.kind === "rejected") {
      const refusal = result.response ?? defaultAuthenticationResponse(result.reason)
      return refusal instanceof Response ? refusal : toResponse(refusal, EMPTY_RESPONSE_CONTROLS)
    }
    markAuthenticatedRequest(request)
    return run(index + 1)
  }
  const run = (index: number): MaybePromise<Response | undefined> => {
    const stage = stages[index]
    if (stage === undefined) return undefined
    let outcome: MaybePromise<import("../../server/auth.ts").AuthenticationResult<unknown>>
    try {
      outcome = stage.run(input)
    } catch (error) {
      return unavailable(error)
    }
    return outcome instanceof Promise
      ? outcome.then((settled) => decide(index, settled), unavailable)
      : decide(index, outcome)
  }
  return run(0)
}

export function defaultAuthenticationResponse(
  reason: import("../../server/auth.ts").AuthenticationFailureReason | undefined,
): ResponseResult {
  if (reason === "forbidden") return status(403, { ok: false, error: "forbidden" })
  if (reason === "unavailable") return status(503, { ok: false, error: "auth_unavailable" })
  return status(401, { ok: false, error: "unauthorized" })
}

/** Whether a stage returned a decision it may: a rejection with a known reason and a response, if
 * any, that answers; or a principal. */
export function isAuthenticationDecision(
  result: import("../../server/auth.ts").AuthenticationResult<unknown>,
): boolean {
  return (
    result !== null &&
    typeof result === "object" &&
    (result.kind === "rejected"
      ? validAuthenticationFailureReason(result.reason) &&
        (result.response === undefined ||
          result.response instanceof Response ||
          isResponseResult(result.response))
      : result.kind === "authenticated" &&
        result.principal !== null &&
        result.principal !== undefined)
  )
}

function validAuthenticationFailureReason(
  value: unknown,
): value is import("../../server/auth.ts").AuthenticationFailureReason | undefined {
  return (
    value === undefined ||
    value === "unauthenticated" ||
    value === "forbidden" ||
    value === "unavailable"
  )
}
