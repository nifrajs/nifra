import { type ErrorLogDetail, emitRequestErrorLog } from "@nifrajs/kit/server/bare-error-lane"
import { plainError } from "@nifrajs/kit/server/http"
import {
  answerNotFound,
  type NotFoundHandler,
  type NotFoundLane,
  notFoundInput,
} from "@nifrajs/kit/server/not-found-answer"
import type { ResponseResult } from "@nifrajs/kit/server/runtime-core"
import type { Platform } from "./context.ts"
import type { Logger } from "./logger.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import type { IdentityPlugin } from "./runtime-config.ts"
import { INSTALL_NOT_FOUND } from "./runtime-config.ts"

export type { NotFoundHandler, NotFoundInput } from "@nifrajs/kit/server/not-found-answer"

/** The kernel state the lane reads. Fixed at construction, so reading it per miss is three loads. */
interface NotFoundHost {
  readonly requestTimeoutMs: number
  readonly logger: Logger
  readonly errorLogDetail: ErrorLogDetail
}

/** The install seam a server exposes so the `notFound()` plugin can hand it the lane. */
interface NotFoundInstallable {
  [INSTALL_NOT_FOUND](lane: NotFoundLane): void
  readonly notFoundLane?: NotFoundLane
  readonly routePrefix: string
}

/**
 * Answer requests no route matched with a handler of your own: `app.use(notFound(handler))`.
 *
 * ```ts
 * import { notFound } from "@nifrajs/core/not-found"
 *
 * const app = server().use(
 *   notFound(({ pathname }) => Response.json({ ok: false, error: "no_such_route", pathname })),
 * )
 * ```
 *
 * The answer is a `404` whatever `2xx` status the handler gives it; see the module notes for the
 * full rules. The server's `requestTimeoutMs` bounds an async handler and aborts `input.signal`.
 *
 * A server takes one handler, and it belongs to the server that listens: applying `notFound()` a
 * second time throws, and so does applying it inside a `group()` (a miss has no prefix to scope it
 * to). A server composed into another with `merge()` does not carry its handler along.
 */
export function notFound<Env = unknown>(handler: NotFoundHandler<Env>): IdentityPlugin {
  if (typeof handler !== "function") throw new TypeError("notFound() needs a handler function")
  const lane: NotFoundLane = <T>(
    host: unknown,
    source: RequestSource,
    pathname: string,
    platform: Platform<unknown> | undefined,
    wrap: (response: Response | ResponseResult) => T,
    onTimeout: () => T,
  ): MaybePromise<T> => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The Server passes its own timeout and logging state to the miss lane.
    const { requestTimeoutMs, logger, errorLogDetail } = host as NotFoundHost
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The handler and platform share the environment of the installing server.
    const env = platform as Platform<Env> | undefined
    const failed = (error: unknown): T => {
      // A logger that throws must not decide the answer: the fault is still the plain `500`.
      try {
        emitRequestErrorLog(logger, errorLogDetail, error, { req: source })
      } catch {}
      return wrap(plainError(500, "internal_error"))
    }
    if (requestTimeoutMs === 0) {
      return answerNotFound(handler, notFoundInput(source, pathname, env), wrap, failed)
    }
    const controller = new AbortController()
    const answer = answerNotFound(
      handler,
      notFoundInput(source, pathname, env, controller.signal),
      wrap,
      failed,
    )
    if (!(answer instanceof Promise)) return answer
    // The same bound a matched route gets: abort the signal, answer the timeout, discard the late
    // result. Both arms are attached, so a handler that settles after the deadline is still observed.
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        controller.abort()
        resolve(onTimeout())
      }, requestTimeoutMs)
      answer.then(
        (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        (error) => {
          clearTimeout(timer)
          reject(error)
        },
      )
    })
  }
  const apply = <S extends object>(app: S): S => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The plugin receives a Server with this internal Symbol.for installer.
    const host = app as S & NotFoundInstallable
    if (host.notFoundLane !== undefined) {
      throw new TypeError("notFound() is already applied to this server")
    }
    if (host.routePrefix !== "") {
      throw new TypeError(
        "notFound() inside a group answers nothing - apply it to the parent server",
      )
    }
    host[INSTALL_NOT_FOUND](lane)
    return app
  }
  return apply
}
