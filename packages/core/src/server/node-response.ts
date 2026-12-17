import {
  hasLowercaseHeaderKeysMark,
  headerKeysAllLowercase,
  markLowercaseHeaderKeys,
} from "@nifrajs/kit/server/header-case"
import { applyOnResponseAndFinalize } from "@nifrajs/kit/web-hooks"
import type { NodeServeOutcome } from "./node-outcome.ts"
import type {
  NodeOutcomeRuntime,
  NodeRequestContext,
  NodeResponseContext,
} from "./node-outcome-hook.ts"
import { takeNodeResponseRequest, takeResponseRequest } from "./node-request.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import type { RunnerHost } from "./runner-host.ts"

/** Run generic Web response middleware while retaining direct writes for untouched buffered bodies. */
export function finishNodeWebResponse<Ctx>(
  state: RunnerHost<Ctx>,
  outcome: NodeServeOutcome,
  source: RequestSource,
  runtime: NodeOutcomeRuntime,
): MaybePromise<NodeServeOutcome> {
  const req = takeResponseRequest(state, source)
  const response = runtime.toResponse(outcome)
  const transformed = applyOnResponseAndFinalize(state, response, req)
  return transformed instanceof Promise
    ? transformed.then(runtime.fromResponse)
    : runtime.fromResponse(transformed)
}

/** True only when every transforming Web response hook has a header-only Node equivalent. */
export function canUseNodeResponseHooks<Ctx>(state: RunnerHost<Ctx>): boolean {
  return state.onResponseHooks.length > 0 && state.nodeResponseHooksComplete
}

/** Apply paired native hooks to data outcomes; preserve the complete Web hook pipeline for Response outcomes. */
export function finishNodeResponse<Ctx>(
  state: RunnerHost<Ctx>,
  outcome: NodeServeOutcome,
  source: RequestSource,
  runtime: NodeOutcomeRuntime,
): MaybePromise<NodeServeOutcome> {
  if (outcome.kind === "response") {
    const req = takeResponseRequest(state, source)
    const transformed = applyOnResponseAndFinalize(state, outcome.response, req)
    return transformed instanceof Promise
      ? transformed.then(runtime.fromResponse)
      : runtime.fromResponse(transformed)
  }

  let headers: Record<string, string | readonly string[]> | undefined = outcome.headers
  // ONE pass over the names, here, before any twin runs. The same question is asked three times per
  // request downstream - the Content-Type lookup just below, the header view's alias index, and the
  // `@nifrajs/node` writer's normalization gate - and each used to walk the record itself. An app
  // declaring static headers has already had it answered by the fold in `resolveNode`, for free, so
  // the pass runs only for the records nothing looked at yet.
  const lowercaseKeys =
    headers === undefined || hasLowercaseHeaderKeysMark(headers) || headerKeysAllLowercase(headers)
  if (outcome.kind === "json" && outcome.body !== null) {
    // The json render adds its Content-Type at WRITE time, so a body hook checking content types
    // would see nothing. Materialize the writer's own value into the hook-visible record - same
    // string the writer would emit, so the wire is unchanged.
    const hasType =
      headers !== undefined &&
      (lowercaseKeys
        ? headers["content-type"] !== undefined
        : Object.keys(headers).some((key) => key.toLowerCase() === "content-type"))
    if (!hasType) {
      const defaultContentType = runtime.jsonContentType ?? "application/json;charset=utf-8"
      if (headers === undefined) {
        headers = { "content-type": defaultContentType }
      } else {
        // The record belongs to this outcome. Add the implicit JSON type in place so the native
        // header walk does not clone every c.set.headers record before it can run. A hook that
        // replaces or deletes the type still takes the existing withNodeResponseHeaders path;
        // the writer's final defaulting behavior remains unchanged.
        headers["content-type"] = defaultContentType
      }
    }
  }
  // Publish the proof for the view and the direct writer - but only for an app whose every twin
  // normalizes case. A raw `onNodeResponse` twin writes the record straight, past the view, so a
  // mark set before it ran could be made to lie, and a lying mark would ship a mixed-case name that
  // `Headers` lowercases on every other runtime. Those apps keep the per-reader scans.
  if (lowercaseKeys && headers !== undefined && !state.hasRawNodeResponseHook) {
    markLowercaseHeaderKeys(headers)
  }
  const context: NodeResponseContext = {
    status: outcome.status,
    headers,
    headersAreLowercase: !state.hasRawNodeResponseHook && lowercaseKeys,
    cookies: outcome.kind === "json" ? outcome.cookies : undefined,
    body: outcome.body,
  }
  const applied = applyNodeResponseHooks(state, context, takeNodeResponseRequest(state, source))
  if (applied instanceof Promise) {
    return applied.then(() => withNodeResponseHeaders(outcome, context))
  }
  return withNodeResponseHeaders(outcome, context)
}

export function withNodeResponseHeaders(
  outcome: Exclude<NodeServeOutcome, { kind: "response" }>,
  context: NodeResponseContext,
): NodeServeOutcome {
  const outcomeCookies = outcome.kind === "json" ? outcome.cookies : undefined
  const bodyChanged = context.body !== outcome.body
  const statusChanged = context.status !== outcome.status
  if (
    context.headers === outcome.headers &&
    context.cookies === outcomeCookies &&
    !bodyChanged &&
    !statusChanged
  ) {
    return outcome
  }
  let headers = context.headers
  if (bodyChanged && headers !== undefined) {
    // A replaced body invalidates any explicitly carried length; the writers re-derive framing
    // from the final bytes.
    const stale = Object.keys(headers).find((key) => key.toLowerCase() === "content-length")
    if (stale !== undefined) {
      headers = { ...headers }
      delete headers[stale]
    }
  }
  if (outcome.kind === "json") {
    if (bodyChanged && context.body !== null && typeof context.body !== "string") {
      // A binary replacement can't ride the json render - switch to the buffered-body render,
      // folding queued cookies into explicit set-cookie lines so nothing is dropped.
      const record: Record<string, string | readonly string[]> = Object.create(null)
      if (headers !== undefined) Object.assign(record, headers)
      if (context.cookies !== undefined && context.cookies.length > 0) {
        record["set-cookie"] = [...context.cookies]
      }
      return { kind: "body", status: context.status, headers: record, body: context.body }
    }
    return {
      ...outcome,
      status: context.status,
      headers,
      cookies: context.cookies,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Binary replacements took the buffered branch above, leaving JSON text or null.
      body: bodyChanged ? (context.body as string | null) : outcome.body,
    }
  }
  return {
    ...outcome,
    status: context.status,
    headers,
    body: bodyChanged ? (context.body ?? new Uint8Array(0)) : outcome.body,
  }
}

/** Synchronous until a native response hook actually returns a Promise. */
export function applyNodeResponseHooks<Ctx>(
  state: RunnerHost<Ctx>,
  response: NodeResponseContext,
  req: NodeRequestContext,
): MaybePromise<void> {
  for (let i = 0; i < state.onNodeResponseHooks.length; i++) {
    const hook = state.onNodeResponseHooks[i]!
    const result = hook(response, req)
    if (result instanceof Promise)
      return result.then(() => continueNodeResponseHooks(state, i + 1, response, req))
  }
}

export async function continueNodeResponseHooks<Ctx>(
  state: RunnerHost<Ctx>,
  start: number,
  response: NodeResponseContext,
  req: NodeRequestContext,
): Promise<void> {
  for (let i = start; i < state.onNodeResponseHooks.length; i++) {
    const hook = state.onNodeResponseHooks[i]!
    await hook(response, req)
  }
}
