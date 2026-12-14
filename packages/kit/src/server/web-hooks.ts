import type {
  NodeRequestHook,
  NodeResponseBodyHook,
  NodeResponseHook,
  RenderBodyHook,
  ResponseBodyHook,
  ResponseHeadersHook,
} from "../response-observer.ts"
import type { MaybePromise, Platform } from "../types.ts"
import {
  handedBackResponse,
  type ResponseBodyOwner,
  renderedFor,
  writableResponse,
} from "./respond.ts"
import type { ResponseResult } from "./runtime-core.ts"

/** Marks an `onRequest` middleware as safe to skip on Bun's native route table. */
export const BUN_NATIVE_REQUEST_SAFE = Symbol.for("@nifrajs/core/bun-native-request-safe")

/** Read by `use()`: origins a middleware trusts, merged into the server's `formOrigins`. */
export const TRUSTED_ORIGINS = Symbol.for("nifra.trustedOrigins")

/** Allowed return values of an `onRequest` hook. */
export type OnRequestResult = Response | ResponseResult | Request | undefined

/** The terminal response-pipeline outcome observed after every transforming `onResponse` hook. */
export interface ResponseFinalization {
  /** The final response, or the last response available when a transformation failed. */
  readonly response: Response
  /** A response-hook failure. Terminal observers run fail-open before the error is rethrown. */
  readonly error?: unknown
}

export type RawOnRequest = (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
export type RawOnResponse = (response: Response, req: Request) => MaybePromise<Response>
export type RawOnResponseFinalized = (
  outcome: ResponseFinalization,
  req: Request,
) => MaybePromise<void>

/**
 * A portable bundle of lifecycle hooks applied together via `.use()`.
 * Parameterized over `Ctx` so both `core2` (`Context`) and `edge2` (`EdgeContext`) share one shape.
 */
export interface WebMiddleware<Ctx = unknown> {
  readonly name?: string
  readonly onRequest?: (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
  readonly onNodeRequest?: NodeRequestHook
  readonly around?: <T>(context: Ctx, next: () => MaybePromise<T>) => MaybePromise<T>
  readonly beforeHandle?: (context: Ctx) => MaybePromise<unknown>
  readonly afterHandle?: (result: unknown, context: Ctx) => MaybePromise<unknown>
  readonly onResponse?: (response: Response, req: Request) => MaybePromise<Response>
  readonly onNodeResponse?: NodeResponseHook
  readonly responseHeaders?: Readonly<Record<string, string>>
  readonly onResponseHeaders?: ResponseHeadersHook
  readonly onNodeResponseHeaders?: NodeResponseHook
  readonly onResponseBody?: ResponseBodyHook
  readonly onNodeResponseBody?: NodeResponseBodyHook
  readonly renderBody?: RenderBodyHook
  readonly onResponseRaw?: (response: Response, req: Request) => MaybePromise<Response>
  readonly onResponseFinalized?: (outcome: ResponseFinalization, req: Request) => MaybePromise<void>
  readonly onError?: (error: unknown, context: Ctx) => MaybePromise<unknown>
}

/** Narrow structural host required by the shared Web response-hook pipeline. */
export interface WebResponseHookHost {
  readonly onResponseHooks: readonly RawOnResponse[]
  readonly onResponseFinalizedHooks: readonly RawOnResponseFinalized[]
  readonly responseBodyTag: ResponseBodyOwner | undefined
  readonly renderBodyAnchor: RawOnResponse | undefined
}

/**
 * Thread the response through each global `onResponse` hook. Stays SYNCHRONOUS until a hook
 * actually returns a Promise.
 */
export function applyOnResponse(
  state: WebResponseHookHost,
  response: Response,
  req: Request,
): MaybePromise<Response> {
  const hooks = state.onResponseHooks
  const first =
    state.renderBodyAnchor !== undefined && renderedFor(response, state.responseBodyTag) ? 1 : 0
  let current = writableResponse(response, req)
  for (let i = first; i < hooks.length; i++) {
    const next = hooks[i]!(current, req)
    if (next instanceof Promise) {
      const handed = current
      return next.then((settled) => continueOnResponse(state, settled, i + 1, req, handed))
    }
    current = next === current ? next : handedBackResponse(next, req)
  }
  return current
}

export function applyOnResponseAndFinalize(
  state: WebResponseHookHost,
  response: Response,
  req: Request,
): MaybePromise<Response> {
  try {
    const transformed = applyOnResponse(state, response, req)
    return transformed instanceof Promise
      ? transformed.then(
          (settled) => completeResponseFinalization(state, { response: settled }, req),
          (error) => failResponseFinalization(state, response, error, req),
        )
      : completeResponseFinalization(state, { response: transformed }, req)
  } catch (error) {
    return failResponseFinalization(state, response, error, req)
  }
}

export function completeResponseFinalization(
  state: WebResponseHookHost,
  outcome: ResponseFinalization,
  req: Request,
): MaybePromise<Response> {
  const notified = notifyResponseFinalized(state, outcome, req)
  return notified instanceof Promise ? notified.then(() => outcome.response) : outcome.response
}

export function failResponseFinalization(
  state: WebResponseHookHost,
  response: Response,
  error: unknown,
  req: Request,
): Promise<never> {
  const notified = notifyResponseFinalized(state, { response, error }, req)
  if (notified instanceof Promise) {
    return notified.then(() => {
      throw error
    })
  }
  return Promise.reject(error)
}

/** Notify terminal observers in order while isolating both sync and async failures. */
export function notifyResponseFinalized(
  state: WebResponseHookHost,
  outcome: ResponseFinalization,
  req: Request,
): MaybePromise<void> {
  let pending: Promise<void> | undefined
  for (const hook of state.onResponseFinalizedHooks) {
    if (pending !== undefined) {
      pending = pending.then(async () => {
        try {
          await hook(outcome, req)
        } catch {
          // Terminal observation must never change request behavior.
        }
      })
      continue
    }
    try {
      const result = hook(outcome, req)
      if (result instanceof Promise) pending = result.catch(() => {})
    } catch {
      // Terminal observation must never change request behavior.
    }
  }
  return pending
}

/** Async tail of `applyOnResponse`: runs the remaining hooks once one has gone async. */
export async function continueOnResponse(
  state: WebResponseHookHost,
  response: Response,
  nextIndex: number,
  req: Request,
  handed: Response,
): Promise<Response> {
  let current = response === handed ? response : handedBackResponse(response, req)
  for (let i = nextIndex; i < state.onResponseHooks.length; i++) {
    const next = state.onResponseHooks[i]!(current, req)
    const settled = next instanceof Promise ? await next : next
    current = settled === current ? settled : handedBackResponse(settled, req)
  }
  return current
}
