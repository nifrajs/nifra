import {
  hasLowercaseHeaderKeysMark,
  headerKeysAllLowercase,
  markLowercaseHeaderKeys,
} from "@nifrajs/kit/server/header-case"
import { jsonText } from "@nifrajs/kit/server/json-response"
import {
  applySetToResponse,
  applyStaticResponseHeaders,
  markTaggedResponse,
  normalizeBodylessResponse,
  RESPONSE_OWNED_HEADERS,
  rememberRenderedResponse,
  responseBodyUsed,
  SENT_BODY,
  taggedResponseBody,
} from "@nifrajs/kit/server/respond"
import {
  EMPTY_RESPONSE_CONTROLS,
  type HandlerResult,
  isResponseResult,
  type PlainRender,
  plainRenderHeaders,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import {
  mergeStaticHeaderRecord,
  type StaticResponseHeaders,
  staticHeaderRecordCopy,
} from "@nifrajs/kit/server/static-headers"
import { applyOnResponseAndFinalize } from "@nifrajs/kit/web-hooks"
import type {
  NodeOutcomeRuntime,
  NodeRequestContext,
  NodeResponseContext,
} from "./node-outcome-hook.ts"
import { takeNodeResponseRequest, takeResponseRequest } from "./node-request.ts"
import type { CtxSet, MaybePromise, RequestSource } from "./request-types.ts"
import type { RunnerHost } from "./runner-host.ts"

function isBodylessStatus(status: number): boolean {
  return status === 204 || status === 205 || status === 304
}

/**
 * What {@link Server.resolveNode} returns: either a plain-data render the `@nifrajs/node` adapter writes
 * to the socket directly (`kind: "json"` - status + headers + cookies + a pre-stringified body, **no**
 * undici `Response` built or drained), a marked buffered response body (`kind: "body"` - e.g.
 * @nifrajs/web's non-deferred SSR HTML), or a `Response` (`kind: "response"`) for everything else
 * (redirects, 404/405/errors, unmarked or streaming bodies). Internal to the nifra<->node bridge.
 */
export type NodeServeOutcome =
  | { readonly kind: "response"; readonly response: Response }
  | {
      readonly kind: "json"
      readonly status: number
      /** Header record after native hooks; repeated values are retained as arrays. */
      readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
      /** Queued `Set-Cookie` lines, or `undefined`; the adapter emits one header line each. */
      readonly cookies: readonly string[] | undefined
      /** The JSON body already stringified, or `null` for an empty (204) response. */
      readonly body: string | null
    }
  | {
      readonly kind: "body"
      readonly status: number
      readonly headers: Readonly<Record<string, string | readonly string[]>> | undefined
      readonly body: string | Uint8Array
    }

/**
 * `finalize` for the node-direct path - mirror of `toResponse` that skips the `Response` build:
 * a plain value becomes pre-stringified JSON primitives (the adapter `JSON.stringify`s once, here, not
 * via `Response.json` + a body drain); a handler-returned `Response` is wrapped as-is, with queued
 * cookies appended exactly as `toResponse` does (so the set-cookie-then-`redirect()` pattern still
 * works on Node).
 */
export function toNodeOutcome(result: HandlerResult, set: CtxSet): NodeServeOutcome {
  if (isResponseResult(result)) {
    const plain = result.plain
    if (plain !== undefined) return plainNodeOutcome(plain, set)
    const body = result.toNodeBody?.()
    if (body !== undefined) {
      return {
        kind: "body",
        status: body.status,
        headers: applySetToNodeHeaders(body.headers, body.status, set),
        body: isBodylessStatus(body.status) ? new Uint8Array(0) : body.body,
      }
    }
    return nodeOutcomeFromResponse(
      applySetToResponse(normalizeBodylessResponse(result.toResponse()), set),
    )
  }
  if (result instanceof Response) {
    if (responseBodyUsed(result)) return plainNodeOutcome(SENT_BODY.plain!, EMPTY_RESPONSE_CONTROLS)
    return nodeOutcomeFromResponse(applySetToResponse(normalizeBodylessResponse(result), set))
  }
  const status = set.status ?? (result === undefined ? 204 : 200)
  const body = result === undefined || isBodylessStatus(status) ? null : jsonText(result)
  return {
    kind: "json",
    status,
    headers: set._headers,
    cookies: set._cookies,
    body,
  }
}

/**
 * A `status(...)` (or any other {@link PlainRender} carrier) on the node lane: the same `kind: "json"`
 * outcome a handler's plain return produces, so an early exit is written to the socket by the same
 * direct writer, with a `content-length`, and never builds a `Response`.
 */
export function plainNodeOutcome(plain: PlainRender, set: CtxSet): NodeServeOutcome {
  return {
    kind: "json",
    status: plain.status,
    headers: plainRenderHeaders(plain.headers, set._headers),
    cookies: set._cookies,
    body: plain.body === undefined || isBodylessStatus(plain.status) ? null : jsonText(plain.body),
  }
}

/**
 * Materialize a buffered node outcome only when a Web `onResponse` hook needs to see a real
 * `Response`. The marker lets an in-place hook (`response.headers.set(...); return response`) go back
 * to the direct socket writer without draining the body through a Web stream. A hook that replaces,
 * consumes, or otherwise changes the response naturally loses the marker and stays on the portable
 * response path.
 */
export function nodeOutcomeToResponse(outcome: NodeServeOutcome): Response {
  if (outcome.kind === "response") return outcome.response
  // A prebuilt `Headers` on purpose: undici's Response constructor takes a fast clone path for a
  // `Headers` instance, which measured cheaper than handing it a pairs list to fill (pairs pay a
  // webidl sequence conversion per entry).
  const headers = new Headers()
  if (outcome.headers !== undefined) {
    for (const [name, value] of Object.entries(outcome.headers)) {
      if (typeof value !== "string") {
        for (const item of value) headers.append(name, item)
      } else {
        headers.set(name, value)
      }
    }
  }
  if (outcome.kind === "json") {
    if (outcome.cookies !== undefined) {
      for (const cookie of outcome.cookies) headers.append("set-cookie", cookie)
    }
    if (outcome.body !== null && headers.get("content-type") === null) {
      headers.set("content-type", "application/json;charset=utf-8")
    }
  }
  if (isBodylessStatus(outcome.status)) headers.delete("content-length")
  const body = isBodylessStatus(outcome.status) ? null : outcome.body
  // `Uint8Array<ArrayBufferLike>` vs the lib's body-init generic - runtime-accepted everywhere,
  // only the type narrows wrong under the DOM-free lib set (same idiom as the Headers cast in
  // transport-codec.ts).
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Response accepts the buffered byte view even with the DOM-free body types.
  const response = new Response(body as ConstructorParameters<typeof Response>[0], {
    status: outcome.status,
    headers,
  })
  if (body !== null) markTaggedResponse(response, body)
  return rememberRenderedResponse(response, body !== null)
}

/**
 * Fold declared static headers into a resolved outcome, ONCE, before any native response hook runs -
 * so a header or body twin sees the declared values through its view exactly as it would see values
 * a hook had written, and so the no-hook direct-writer path (which never calls the finish step) still
 * ships them.
 *
 * The record handed over is always a fresh copy: the Node writers mutate the outcome's record in
 * place (content-type, content-length, cookies), and the static record is shared by every request.
 * Its names are already lowercase, so the writer's all-lowercase fast path still holds.
 *
 * `markLowercase` publishes that fast path as a proof on the record instead of leaving each reader to
 * re-derive it. This stage can answer it for free - the static names were lowercased at registration
 * and the merge lowercases every own name anyway - and it runs BEFORE the response hooks, so it
 * covers the hookless lane too, which never reaches the native walk that would otherwise mark. The
 * caller passes `false` for an app carrying a raw `onNodeResponse` twin: that twin writes the record
 * directly, past the case-normalizing view, after this point.
 */
export function withStaticNodeHeaders(
  outcome: NodeServeOutcome,
  statics: StaticResponseHeaders,
  markLowercase = false,
): NodeServeOutcome {
  if (outcome.kind === "response") {
    return { kind: "response", response: applyStaticResponseHeaders(outcome.response, statics) }
  }
  const own = outcome.headers
  const headers =
    own === undefined
      ? staticHeaderRecordCopy(statics, markLowercase)
      : mergeStaticHeaderRecord(statics.record, own, markLowercase)
  return { ...outcome, headers }
}

/**
 * The node lane's `wrapResponse`: what an early exit built OUTSIDE the handler's finalizer renders as
 * - an `onRequest` hook's `Response`, a mount's, and every framework error render.
 *
 * A plain-data carrier ({@link plainError}, `status(...)`) takes the same `kind: "json"` lane a
 * handler's plain return takes: no `Response` built, and none drained. `EMPTY_RESPONSE_CONTROLS`
 * rather than the request's `c.set` on purpose - these renders happen where no context exists (before
 * routing, or after it was abandoned), which is exactly why they are wrapped rather than finalized.
 */
export function nodeOutcomeFromResponse(result: Response | ResponseResult): NodeServeOutcome {
  if (!(result instanceof Response)) {
    const plain = result.plain
    if (plain !== undefined) return plainNodeOutcome(plain, EMPTY_RESPONSE_CONTROLS)
    return nodeOutcomeFromResponse(result.toResponse())
  }
  const response = normalizeBodylessResponse(result)
  const body = nodeResponseBody(response)
  return body === undefined
    ? { kind: "response", response }
    : { kind: "body", status: response.status, headers: responseHeadersForNode(response), body }
}

function nodeResponseBody(response: Response): string | Uint8Array | undefined {
  if (response.bodyUsed) return undefined
  return taggedResponseBody(response)
}

function emptyHeaders(): Record<string, string | readonly string[]> {
  return Object.create(null)
}

function responseHeadersForNode(
  response: Response,
): Readonly<Record<string, string | readonly string[]>> | undefined {
  let headers: Record<string, string | readonly string[]> | undefined
  response.headers.forEach((value, key) => {
    headers ??= emptyHeaders()
    headers[key] = value
  })
  const setCookies = response.headers.getSetCookie?.()
  if (setCookies !== undefined && setCookies.length > 0) {
    headers ??= emptyHeaders()
    headers["set-cookie"] = setCookies
  }
  return headers
}

/** {@link applySetToResponse} for a body the node lane writes from a header record. */
function applySetToNodeHeaders(
  headers: Readonly<Record<string, string | readonly string[]>> | undefined,
  status: number,
  set: CtxSet,
): Readonly<Record<string, string | readonly string[]>> | undefined {
  const ambient = status >= 200 ? set._headers : undefined
  const cookies = set._cookies
  const copy = (): Record<string, string | readonly string[]> =>
    Object.assign(emptyHeaders(), headers)
  let out: Record<string, string | readonly string[]> | undefined
  if (ambient !== undefined) {
    let own: Set<string> | undefined
    for (const name in ambient) {
      const lower = name.toLowerCase()
      if (RESPONSE_OWNED_HEADERS.has(lower)) continue
      own ??= new Set(
        headers === undefined ? [] : Object.keys(headers).map((key) => key.toLowerCase()),
      )
      if (own.has(lower)) continue
      own.add(lower)
      out ??= copy()
      out[name] = ambient[name]!
    }
  }
  if (cookies === undefined || cookies.length === 0) return out ?? headers
  out ??= copy()
  const existing = out["set-cookie"]
  const setCookies =
    existing === undefined ? [] : typeof existing === "string" ? [existing] : [...existing]
  out["set-cookie"] = [...setCookies, ...cookies]
  return out
}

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
