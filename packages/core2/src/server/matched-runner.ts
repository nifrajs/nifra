import { admitDeadline, createRequestBudget, NIFRA_DEADLINE_HEADER } from "../budget.ts"
import type { RouteEntry } from "../internal/route-execution.ts"
import { contextlessBareError } from "./bare-runner.ts"
import { markTransportCap } from "./body.ts"
import { crossSiteFormRefused } from "./body-lane.ts"
import type { Platform } from "./context.ts"
import type { Wrap } from "./fused-validation.ts"
import type { HookDeadline } from "./hook-deadline.ts"
import { plainError } from "./http.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { withTimeout } from "./response-errors.ts"
import type { RouteFinalize, RunnerHost } from "./runner-host.ts"
import { getNeverAbortSignal, getUnboundedRequestBudget, headerOf } from "./runtime-core.ts"

/** Run a route that has already been matched by the runtime or Nifra's portable router. */
export function runMatched<Ctx, T>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
  platform: Platform | undefined,
  entry: RouteEntry,
  params: Record<string, string>,
  search: string | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  hookDeadline?: HookDeadline,
): MaybePromise<T> {
  if (entry.formOriginGuard && crossSiteFormRefused(source, state.formOrigins)) {
    return wrapResponse(plainError(403, "forbidden_origin"))
  }
  // The route's transport byte cap: one property write here; the capped shadowing of direct
  // `c.req` body readers happens lazily at `c.req` access (`applyTransportCap`), so a route that
  // never direct-reads pays nothing. Framework readers bypass the shadow (`rawBodySourceOf`) and
  // keep their own caps, so `c.boundedBody(explicit)` still overrides upward.
  // `bodyLimit: "unlimited"` (undefined here) skips the cap entirely.
  // A schema route consumes and validates the body through `readBodyInput` before any derive or
  // handler can reach `c.req`; that lane already enforces `entry.bodyLimit`. Installing the full
  // direct-reader cap on `c.req` here would allocate bound readers, closures, and a stream wrapper
  // for a body that is already consumed. Keep the lazy transport cap for raw-body routes, where a
  // user read is the only framework-owned body boundary, and for the auth-first lane, whose
  // derive and beforeHandle hooks reach `c.req` before the body is read.
  if (
    entry.bodyLimit !== undefined &&
    (entry.schema?.body === undefined || entry.program.authBeforeValidation)
  ) {
    const method = source.method
    if (method !== "GET" && method !== "HEAD") markTransportCap(source, entry.bodyLimit)
  }
  // An idempotency route meets its dedupe gate inside the program, so the gate runs after
  // authentication and under the request deadline. Its lanes render a `Response`, which the gate
  // stores. Non-idempotent routes skip straight to the lanes - no added cost.
  // The runtime is always present when a route resolved idempotency (enforced at registration).
  if (entry.idempotent !== undefined && state.idempotencyRuntime !== undefined) {
    return state.idempotencyRuntime
      .run(source, platform, (prepared) =>
        runMatchedLanes(
          state,
          entry,
          prepared,
          platform,
          params,
          search,
          state.finalizeResponse,
          state.wrapWebResponse,
          state.webResponseTimeout,
          false,
          hookDeadline,
        ),
      )
      .then(wrapResponse)
  }
  return runMatchedLanes(
    state,
    entry,
    source,
    platform,
    params,
    search,
    finalize,
    wrapResponse,
    onTimeout,
    webFast,
    hookDeadline,
  )
}

/** Supply request-specific deadline state to the route's precompiled execution plan. */
export function runMatchedLanes<Ctx, T>(
  state: RunnerHost<Ctx>,
  entry: RouteEntry,
  source: RequestSource,
  platform: Platform | undefined,
  params: Record<string, string>,
  search: string | undefined,
  finalize: RouteFinalize<T>,
  wrapResponse: Wrap<T>,
  onTimeout: () => T,
  webFast: boolean,
  hookDeadline?: HookDeadline,
): MaybePromise<T> {
  // Translate the absolute wire deadline once, clamp it to local policy, then use the resulting
  // duration for both c.signal and c.budget. A client can only shorten work, never extend it.
  // Most requests have neither a local timeout nor a propagated deadline. Detect that case with
  // one header lookup and skip policy validation, wall-clock sampling, and admission objects. A
  // present wire deadline still goes through the full fail-closed parser/clamp below.
  const sampledAt = hookDeadline === undefined ? 0 : Date.now()
  const localTimeoutMs =
    hookDeadline === undefined ? state.requestTimeoutMs : hookDeadline.at - sampledAt
  if (hookDeadline !== undefined && localTimeoutMs <= 0) {
    hookDeadline.controller.abort()
    return onTimeout()
  }
  const admission = !state.acceptInboundDeadlines
    ? localTimeoutMs === 0
      ? undefined
      : {
          ok: true as const,
          inherited: false,
          timeoutMs: localTimeoutMs,
          deadline: Math.floor(hookDeadline?.at ?? Date.now() + localTimeoutMs),
        }
    : localTimeoutMs === 0 && headerOf(source, NIFRA_DEADLINE_HEADER) === null
      ? undefined
      : admitDeadline(
          source.headers,
          hookDeadline === undefined
            ? state.deadlineAdmissionOptions
            : { ...state.deadlineAdmissionOptions, localTimeoutMs, wallNow: () => sampledAt },
        )
  if (admission !== undefined && !admission.ok) {
    return wrapResponse(plainError(admission.status, admission.reason))
  }
  const effectiveTimeoutMs = admission?.timeoutMs ?? 0

  // Only allocate a controller for a finite budget; the historical no-timeout path remains
  // allocation-light and exposes an unbounded budget that is never propagated on the wire.
  let controller: AbortController | undefined
  let signal = getNeverAbortSignal()
  if (effectiveTimeoutMs > 0) {
    controller = hookDeadline?.controller ?? new AbortController()
    signal = controller.signal
  }
  const budget =
    controller === undefined
      ? getUnboundedRequestBudget()
      : createRequestBudget({ deadline: admission!.deadline!, signal })
  const plan = entry.execution
  const nativeContext = controller === undefined
  let outcome: MaybePromise<T>
  try {
    outcome =
      webFast && plan.fusedWeb !== undefined
        ? // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: The web dispatcher fixes T to Response before selecting this lane.
          (plan.fusedWeb(
            source,
            params,
            search,
            signal,
            budget,
            platform,
            nativeContext,
          ) as MaybePromise<T>)
        : !webFast && plan.fusedBody !== undefined
          ? plan.fusedBody(
              source,
              params,
              search,
              signal,
              budget,
              platform,
              nativeContext,
              finalize,
              wrapResponse,
            )
          : plan.run(
              state,
              entry,
              source,
              params,
              search,
              signal,
              budget,
              platform,
              nativeContext,
              finalize,
              wrapResponse,
            )
  } catch (err) {
    // A lane's synchronous render throw (a BigInt, a header value with a line break): the lanes
    // guard only their async continuations, since a `try` around a fused render slows it.
    return contextlessBareError(
      state,
      err,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      wrapResponse,
    )
  }
  // The request timeout only bounds work that is actually pending - a synchronous (bare) result is
  // already complete and can't time out, so it's returned as-is (no 503 race, no promise).
  if (controller !== undefined && outcome instanceof Promise) {
    const timedOut =
      admission?.inherited === true
        ? () => wrapResponse(plainError(504, "deadline_exceeded"))
        : onTimeout
    return withTimeout(outcome, controller, timedOut, Math.max(0, Math.ceil(budget.remaining())))
  }
  return outcome
}
