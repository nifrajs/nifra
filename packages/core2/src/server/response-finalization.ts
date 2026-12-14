import type { MaybePromise } from "./request-types.ts"
import { handedBackResponse, renderedFor, writableResponse } from "./respond.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { ResponseFinalization } from "./server-types.ts"

/**
 * Thread the response through each global `onResponse` hook. Stays SYNCHRONOUS until a hook
 * actually returns a Promise - an `async` version forced a promise + microtask on EVERY response
 * of any app with an onResponse hook (cors/securityHeaders/etag/timing all use onResponse), the
 * same ~13%/req tax the onRequest walk was de-async'd to avoid. The first async hook hands the
 * rest to `continueOnResponse`.
 */
export function applyOnResponse<Ctx>(
  state: RunnerHost<Ctx>,
  response: Response,
  req: Request,
): MaybePromise<Response> {
  const hooks = state.onResponseHooks
  // Hooks write onto the response they are handed (cookies, CORS, request ids), so every response
  // entering the chain - and any other one a hook hands back - is first made this request's own.
  // The render-time body hook, the first of them, has already run on a response it built.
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

export function applyOnResponseAndFinalize<Ctx>(
  state: RunnerHost<Ctx>,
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

export function completeResponseFinalization<Ctx>(
  state: RunnerHost<Ctx>,
  outcome: ResponseFinalization,
  req: Request,
): MaybePromise<Response> {
  const notified = notifyResponseFinalized(state, outcome, req)
  return notified instanceof Promise ? notified.then(() => outcome.response) : outcome.response
}

export function failResponseFinalization<Ctx>(
  state: RunnerHost<Ctx>,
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
  // A hook failure must surface as a REJECTION even when every prior step ran synchronously:
  // `fetch()` may now resolve without a promise, but its failure contract stays promise-shaped -
  // a synchronous throw here would escape `Promise.resolve(app.fetch(...))` bridges and
  // `.then()`-style callers entirely instead of reaching their rejection handling.
  return Promise.reject(error)
}

/** Notify terminal observers in order while isolating both sync and async failures. */
export function notifyResponseFinalized<Ctx>(
  state: RunnerHost<Ctx>,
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
export async function continueOnResponse<Ctx>(
  state: RunnerHost<Ctx>,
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
