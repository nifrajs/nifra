import type { CtxSet, Logger, RawContext } from "../types.ts"
import { clientBodyErrorCode } from "./body.ts"
import { pathnameOf, plainError } from "./http.ts"
import { isResponseResult, type ResponseResult } from "./runtime-core.ts"

/** How much of a thrown error's own text reaches the log sink. Mirrors `Server`'s option. */
export type ErrorLogDetail = "full" | "message" | "none"

/** Resolve the app's request error log policy, falling back safely when env access is denied. */
export function resolveErrorLogDetail(detail?: ErrorLogDetail): ErrorLogDetail {
  if (detail !== undefined) return detail
  try {
    return typeof process !== "undefined" && process.env.NODE_ENV !== "production" ? "full" : "none"
  } catch {
    // Deno can deny process.env reads independently of network access.
    return "none"
  }
}

/** Render thrown responses as control flow and log unexpected faults before returning a flat error. */
export function renderBareError<T, Context extends RawContext>(
  err: unknown,
  ctx: Context,
  finalize: (result: unknown, set: CtxSet, ctx: Context) => T,
  responseSet: (ctx: Context) => CtxSet,
  logError: (err: unknown, ctx: Context) => void,
  wrapResponse: (response: ResponseResult) => T,
): T {
  try {
    if (err instanceof Response || isResponseResult(err))
      return finalize(err, responseSet(ctx), ctx)
  } catch (renderErr) {
    // A thrown answer that cannot be recognized or rendered (a throwing `toJSON` or `toResponse`
    // getter) is a fault, not control flow.
    logError(renderErr, ctx)
    return wrapResponse(plainError(500, "internal_error"))
  }
  const clientCode = clientBodyErrorCode(err)
  if (clientCode !== undefined) return wrapResponse(plainError(400, clientCode))
  logError(err, ctx)
  return wrapResponse(plainError(500, "internal_error"))
}

/** A thrown value's text, or a fixed placeholder when it cannot be converted (a null-prototype object). */
function detailOf(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err)
  } catch {
    return "[unprintable]"
  }
}

/** Log an unhandled fault with only the detail allowed by the application. */
export function emitRequestErrorLog(
  logger: Logger,
  detail: ErrorLogDetail,
  err: unknown,
  ctx: { readonly req: { readonly method: string; readonly url: string } } | undefined,
  message = "unhandled request error",
): void {
  const fields: Record<string, unknown> = {}
  if (ctx !== undefined) {
    fields.method = ctx.req.method
    fields.path = pathnameOf(ctx.req.url)
  }
  fields.name = detail !== "none" && err instanceof Error ? err.name : "Error"
  // The logger reserves "message" for its first argument.
  if (detail !== "none") fields.detail = detailOf(err)
  if (detail === "full" && err instanceof Error) fields.stack = err.stack
  logger.error(message, fields)
}
