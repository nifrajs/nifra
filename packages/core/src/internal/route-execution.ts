import type {
  ContextRouteRunner,
  FusedBodyRunner,
  FusedWebRunner,
  RouteEntry,
  RouteExecutionPlan,
  RouteExecutionRunner,
} from "./route-program/definition.ts"

export type {
  ContextRouteRunner,
  FusedBodyRunner,
  FusedWebRunner,
  InternalHandler,
  RawAfterHandle,
  RawAround,
  RawAuthStage,
  RawBeforeHandle,
  RawDerive,
  RawErrorHandler,
  RouteEntry,
  RouteExecutionPlan,
  RouteExecutionRunner,
} from "./route-program/definition.ts"

import type { RequestBudget } from "@nifrajs/kit/budget"
import { UNLIMITED_BODY_BYTES } from "@nifrajs/kit/server/body"
import type { ProtoPoisoning } from "@nifrajs/kit/server/proto-guard"
import type { ResponseResult } from "@nifrajs/kit/server/runtime-core"
import type { RequestLedger } from "../ledger.ts"
import type { Platform } from "../server/context.ts"
import type { EffectLedgerRuntime } from "../server/ledger-types.ts"
import { RequestContext } from "../server/request-context.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "../server/request-types.ts"

interface RouteExecutionRuntime {
  runContextlessBare<T>(
    entry: RouteEntry,
    source: RequestSource,
    params: Record<string, string>,
    search: string | undefined,
    signal: AbortSignal,
    budget: RequestBudget,
    platform: Platform | undefined,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  runBare<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  runBodyOnly<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  runQueryOnly<T>(
    entry: RouteEntry,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  runProgram<T>(
    entry: RouteEntry,
    source: RequestSource,
    ctx: RawContext,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  runWithAround<T>(
    entry: RouteEntry,
    ctx: RawContext,
    run: () => MaybePromise<T>,
    finalize: (result: unknown, set: CtxSet) => T,
    wrapResponse: (response: Response | ResponseResult) => T,
  ): MaybePromise<T>
  readonly maxBodyBytes: number
  readonly maxJsonDepth: number
  readonly requestTimeoutMs: number
  readonly protoPoisoning: ProtoPoisoning
  readonly effectLedgerRuntime: EffectLedgerRuntime | undefined
  readonly logger: {
    error(message: string, fields: { method: string; path: string; name: string }): void
  }
}

export type RouteExecutionLane = "bare" | "body" | "query" | "lifecycle"
export type LifecycleExecutionLane = "hooks" | "query" | "body" | "body-query" | undefined

/** Compile the one immutable route decision at registration time. The request path only invokes the
 * selected closure; it never repeats this eligibility ladder. The closures reach the kernel's private
 * runners through the {@link RouteExecutionRuntime} mirror - a compile-time cast, not a dispatch
 * object, so the emitted request path is a direct method call on the server. */
export function compileRouteExecutionPlan(options: {
  readonly lane: RouteExecutionLane
  readonly contextless: boolean
  readonly hasAround: boolean
  readonly hasLedger: boolean
  readonly fusedWeb: FusedWebRunner | undefined
  readonly fusedBody: FusedBodyRunner | undefined
  readonly fusedLane: "bare" | "body" | "query" | "inputs" | "hooks" | undefined
}): RouteExecutionPlan {
  const { lane, contextless, hasAround, hasLedger, fusedWeb, fusedBody, fusedLane } = options

  if (contextless) {
    const run: RouteExecutionRunner = (
      runtime,
      entry,
      source,
      params,
      search,
      signal,
      budget,
      platform,
      _nativeContext,
      finalize,
      wrapResponse,
    ) =>
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
      (runtime as typeof runtime & RouteExecutionRuntime).runContextlessBare(
        entry,
        source,
        params,
        search,
        signal,
        budget,
        platform,
        finalize,
        wrapResponse,
      )
    return Object.freeze({ run, fusedWeb, fusedBody, fusedLane })
  }

  let inner: ContextRouteRunner
  switch (lane) {
    case "bare":
      inner = (runtime, entry, _source, ctx, finalize, wrapResponse) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
        (runtime as typeof runtime & RouteExecutionRuntime).runBare(
          entry,
          ctx,
          finalize,
          wrapResponse,
        )
      break
    case "body":
      inner = (runtime, entry, source, ctx, finalize, wrapResponse) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
        (runtime as typeof runtime & RouteExecutionRuntime).runBodyOnly(
          entry,
          source,
          ctx,
          finalize,
          wrapResponse,
        )
      break
    case "query":
      inner = (runtime, entry, _source, ctx, finalize, wrapResponse) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
        (runtime as typeof runtime & RouteExecutionRuntime).runQueryOnly(
          entry,
          ctx,
          finalize,
          wrapResponse,
        )
      break
    default:
      inner = (runtime, entry, source, ctx, finalize, wrapResponse) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
        (runtime as typeof runtime & RouteExecutionRuntime).runProgram(
          entry,
          source,
          ctx,
          finalize,
          wrapResponse,
        )
  }

  const execute: ContextRouteRunner = hasAround
    ? (runtime, entry, source, ctx, finalize, wrapResponse) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
        (runtime as typeof runtime & RouteExecutionRuntime).runWithAround(
          entry,
          ctx,
          () => inner(runtime, entry, source, ctx, finalize, wrapResponse),
          finalize,
          wrapResponse,
        )
    : inner

  const run: RouteExecutionRunner = (
    runtime,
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
  ) => {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the registering Server runs this plan and supplies its private runners.
    const server = runtime as typeof runtime & RouteExecutionRuntime
    const maxBodyBytes = entry.bodyLimit ?? UNLIMITED_BODY_BYTES
    const ctx = nativeContext
      ? RequestContext.native(
          source,
          params,
          search,
          maxBodyBytes,
          platform,
          server.protoPoisoning,
          server.maxJsonDepth,
          server.requestTimeoutMs > 0 ? server.requestTimeoutMs : undefined,
        )
      : new RequestContext(
          source,
          params,
          search,
          signal,
          budget,
          platform,
          maxBodyBytes,
          server.protoPoisoning,
          server.maxJsonDepth,
        )
    // `c.json` writes by the route's contract, if it has one, so the reply and its check share one walk.
    // Only then: one more own property moves a context that holds a body out of its inline slots.
    if (entry.responseContract !== undefined) ctx.jsonContract = entry.responseContract
    let ledger: RequestLedger | undefined
    // The runtime is always present when a route resolved a ledger (enforced at registration).
    const ledgerRuntime = server.effectLedgerRuntime
    if (hasLedger && ledgerRuntime !== undefined) {
      const resolved = entry.ledgered!
      ledger = ledgerRuntime.create(resolved)
      ledgerRuntime.attach(ctx, ledger)
    }
    let outcome = execute(runtime, entry, source, ctx, finalize, wrapResponse)
    if (ledger !== undefined && ledgerRuntime !== undefined) {
      const active = ledger
      const resolved = entry.ledgered!
      outcome = (outcome instanceof Promise ? outcome : Promise.resolve(outcome)).then((value) =>
        ledgerRuntime.settle(active, resolved, value, (fields) =>
          server.logger.error("effect ledger sink failed", fields),
        ),
      )
    }
    return outcome
  }
  return Object.freeze({ run, fusedWeb, fusedBody, fusedLane })
}
