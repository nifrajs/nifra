import { type ResponseResult, status } from "@nifrajs/kit/server/runtime-core"

/** The body a guard sends when the app did not declare its own. */
const UNAUTHORIZED = { ok: false, error: "unauthorized" } as const

/** Override the default response to a missing session. */
export interface UnauthenticatedResponse {
  /** An error status, 400-599. Default `401`. */
  readonly status?: number
  /** The body; present but `undefined` sends none. Default `{ ok: false, error: "unauthorized" }`. */
  readonly body?: unknown
  /** Response headers, such as a `www-authenticate` challenge. */
  readonly headers?: Readonly<Record<string, string>>
}
/** Validate an error status and reject conflicting redirect settings at registration. */
export function assertUnauthenticated(
  options: { readonly redirectTo?: string; readonly unauthenticated?: UnauthenticatedResponse },
  owner: string,
): void {
  const custom = options.unauthenticated
  if (custom === undefined) return
  if (options.redirectTo !== undefined) {
    throw new Error(`[nifra/${owner}] a guard takes redirectTo or unauthenticated, not both`)
  }
  const code = custom.status
  if (code !== undefined && (!Number.isInteger(code) || code < 400 || code > 599)) {
    throw new RangeError(
      `[nifra/${owner}] guard unauthenticated.status must be an integer 400-599 (got ${String(code)})`,
    )
  }
}
/** An explicit undefined body suppresses the default error payload. */
export function unauthenticatedResult(custom: UnauthenticatedResponse | undefined): ResponseResult {
  if (custom === undefined) return status(401, UNAUTHORIZED)
  const body = "body" in custom ? custom.body : UNAUTHORIZED
  return custom.headers === undefined
    ? status(custom.status ?? 401, body)
    : status(custom.status ?? 401, body, { headers: custom.headers })
}
