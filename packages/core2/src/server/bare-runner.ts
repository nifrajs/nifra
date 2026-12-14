import type { RequestBudget } from "../budget.ts"
import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import { RequestContext } from "./request-context.ts"
import type { RequestSource } from "./request-types.ts"
import { internalErrorResponse, logRequestError } from "./response-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { isResponseResult } from "./runtime-core.ts"

export function contextlessBareError<Ctx, T>(
  state: RunnerHost<Ctx>,
  err: unknown,
  source: RequestSource,
  params: Record<string, string>,
  search: string | undefined,
  signal: AbortSignal,
  budget: RequestBudget,
  platform: Platform | undefined,
  wrapResponse: Wrap<T>,
): T {
  if (err instanceof Response) return wrapResponse(err)
  // Handed over as the plain data it is: `wrapResponse` renders it on the JSON lane (no `Response`
  // built on Node). There is no context here by construction, so there is no `c.set` to merge.
  if (isResponseResult(err)) return wrapResponse(err)
  const ctx = new RequestContext(
    source,
    params,
    search,
    signal,
    budget,
    platform,
    state.maxBodyBytes,
    state.protoPoisoning,
  )
  logRequestError(state, err, ctx)
  return internalErrorResponse(wrapResponse)
}
