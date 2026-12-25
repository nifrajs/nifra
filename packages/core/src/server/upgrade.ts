import { createRequestBudget, createUnboundedRequestBudget } from "@nifrajs/kit/budget"
import { decodeRouteParams } from "@nifrajs/kit/pattern"
import { EMPTY_PARAMS } from "@nifrajs/kit/router/router"
import { jsonError, urlPartsOf } from "@nifrajs/kit/server/http"
import {
  EMPTY_RESPONSE_CONTROLS,
  getNeverAbortSignal,
  headerOf,
  type ResponseResult,
} from "@nifrajs/kit/server/runtime-core"
import { authenticateMount, executeRouteProgram } from "../internal/route-program.ts"
import type { Platform } from "./context.ts"
import { thenMaybe } from "./hook-lifecycle.ts"
import { trustedPlatform } from "./hot-runner.ts"
import type { FetchMount } from "./mount-types.ts"
import { requestTarget, withResolvedTarget } from "./native.ts"
import { webResponseOf } from "./registration.ts"
import { RequestContext } from "./request-context.ts"
import type { CtxSet, MaybePromise, OnRequestResult } from "./request-types.ts"
import { onRequestFailure, withTimeout } from "./route-lanes.ts"
import type { RunnerHost } from "./runner-host.ts"
import {
  type EnvOf,
  stripMountPrefix,
  underMountPrefix,
  WS_PASS,
  wsSameOrigin,
} from "./runtime-config.ts"
import type { WebSocketUpgradeOutcome } from "./websocket.ts"

/**
 * Resolve a WebSocket upgrade - the seam every serving adapter uses. Returns `pass` (not a WS
 * upgrade for a registered route → handle as normal HTTP), `reject` (a WS route matched but
 * `upgrade()` rejected, or the path was malformed → return `response`), or `upgrade` (perform the
 * runtime upgrade, then dispatch the native socket's events to `handler`, seeding `ws.data` with
 * `data`). Runs the route's `upgrade(c)` guard in a real request context. Synchronous unless
 * `upgrade()` is async; a throw rejects with a flat 500 (no detail leaked).
 */
export function runWebSocketRequestHooks<Ctx>(
  state: RunnerHost<Ctx>,
  req: Request,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<Request | Response> {
  let current = req
  for (let i = 0; i < state.onRequestHooks.length; i++) {
    const hook = state.onRequestHooks[i]
    if (hook === undefined) return current
    const outcome = hook(current, platform)
    if (outcome instanceof Promise) {
      return outcome.then((first) =>
        continueWebSocketRequestHooks(state, first, i + 1, current, platform),
      )
    }
    if (outcome instanceof Request) {
      current = outcome
      continue
    }
    if (outcome !== undefined) return webResponseOf(outcome)
  }
  return current
}

export async function continueWebSocketRequestHooks<Ctx>(
  state: RunnerHost<Ctx>,
  first: OnRequestResult,
  start: number,
  current: Request,
  platform?: Platform<EnvOf<Ctx>>,
): Promise<Request | Response> {
  let next = current
  let outcome = first
  for (let i = start; ; i++) {
    if (outcome instanceof Request) next = outcome
    else if (outcome !== undefined) return webResponseOf(outcome)
    if (i >= state.onRequestHooks.length) return next
    const hook = state.onRequestHooks[i]
    if (hook === undefined) return next
    outcome = await hook(next, platform)
  }
}

export function resolveWebSocketUpgrade<Ctx>(
  state: RunnerHost<Ctx>,
  req: Request,
  platform?: Platform<EnvOf<Ctx>>,
): MaybePromise<WebSocketUpgradeOutcome> {
  // Before any header is read, and then through `headerOf`: Deno builds a request's whole header
  // list when `headers` is read, which costs every plain request of an app with sockets measurably.
  if (state.wsRoutes.length === 0 && !state.mountsTakeUpgrades()) return WS_PASS
  if (headerOf(req, "upgrade")?.toLowerCase() !== "websocket") return WS_PASS
  // A WebSocket handshake is a GET (RFC 6455 section 4.1). Any other method with an Upgrade header
  // is an ordinary request: its HTTP route answers it, and normal routing refuses an unknown token.
  if (req.method !== "GET") return WS_PASS
  // The adapter answers a pass by handing this same object to `fetch`.
  const received = req
  // The handshake routes the path `fetch` would: Host checked, dot segments resolved (see `fetch`).
  const target = requestTarget(req, state.validateHost, state.normalizeTarget)
  if (target === true) {
    return { kind: "reject", response: state.wrapWebResponse(jsonError(400, "invalid_host")) }
  }
  if (target !== false) {
    // A GET carrying a body cannot be rebuilt; `fetch` routes it as the ordinary request it is.
    const rebuilt = withResolvedTarget(req, target)
    if (rebuilt === undefined) return WS_PASS
    req = rebuilt
  }
  // The handshake's caller is the one `fetch` derives: hooks and `upgrade()` see the trusted IP.
  platform = trustedPlatform(state, req, platform)

  const timeoutMs =
    state.wsUpgradeTimeoutMs === 0
      ? 0
      : state.requestTimeoutMs > 0
        ? Math.min(state.wsUpgradeTimeoutMs, state.requestTimeoutMs)
        : state.wsUpgradeTimeoutMs
  const controller = timeoutMs > 0 ? new AbortController() : undefined
  const signal = controller?.signal ?? getNeverAbortSignal()
  const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined
  // A refusal carries the static response headers an HTTP answer would; a guard's already does.
  const refuse = (response: Response): WebSocketUpgradeOutcome => ({
    kind: "reject",
    response: state.wrapWebResponse(response),
  })
  const onTimeout = (): WebSocketUpgradeOutcome => refuse(jsonError(503, "request_timeout"))
  const bounded = <T>(work: Promise<T>, onDone: () => T): Promise<T> =>
    controller === undefined
      ? work
      : withTimeout(work, controller, onDone, Math.max(0, deadline! - Date.now()))

  const resolveMatched = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
    const url = urlPartsOf(request.url)
    const match = state.wsRouter.find("GET", url.pathname)
    if (!match.found) return WS_PASS // upgrade header, no WS route here → normal routing decides
    // Inspect only captured values for escapes. Scanning the full pathname repeated work the router
    // already did and made every plain dynamic route pay for unrelated static path bytes.
    const params = match.params === EMPTY_PARAMS ? match.params : decodeRouteParams(match.params)
    if (params === null) return refuse(jsonError(400, "malformed_path"))
    const { handler, chain } = match.payload
    // Non-null: a socket route ⇒ ws() ran ⇒ `.use(websocket())` installed the runtime + adapter.
    const pubsub = state.topics!
    const runtime = state.wsRuntime!
    // CSWSH guard, before any per-connection work or the user's upgrade(): reject a disallowed
    // Origin with 403. Browsers don't CORS-protect WS handshakes but do send cookies, so this
    // blocks cross-site authenticated sockets when the route opts in via `allowedOrigins`.
    const origin = request.headers.get("origin")
    if (handler.allowedOrigins !== undefined) {
      const allowed =
        typeof handler.allowedOrigins === "function"
          ? handler.allowedOrigins(origin)
          : origin !== null && handler.allowedOrigins.includes(origin)
      if (!allowed) return refuse(jsonError(403, "forbidden_origin"))
    } else if (origin !== null && !wsSameOrigin(origin, request)) {
      // Secure default (no explicit `allowedOrigins`): reject a CROSS-ORIGIN browser handshake - the
      // CSWSH case, since browsers send cookies on WS handshakes and don't apply CORS. Non-browser
      // clients send no `Origin` and pass; same-origin browsers pass. Set `allowedOrigins` to permit
      // specific cross-origin clients (or `() => true` for a genuinely public socket).
      return refuse(jsonError(403, "forbidden_origin"))
    }
    const budget =
      controller === undefined
        ? createUnboundedRequestBudget(signal)
        : createRequestBudget({ deadline: deadline!, signal })
    const ctx = new RequestContext(
      request,
      params,
      url.search,
      signal,
      budget,
      platform,
      state.maxBodyBytes,
      state.protoPoisoning,
      state.maxJsonDepth,
    )
    // Rendered as the same chain on an HTTP `GET` renders its early results.
    const finalize = (result: unknown, set: CtxSet): WebSocketUpgradeOutcome => {
      const accepted = runtime.accepted(result)
      return accepted === undefined
        ? { kind: "reject", response: state.finalizeResponse(result, set) }
        : {
            kind: "upgrade",
            handler,
            data: accepted.data,
            pubsub,
            attach: runtime.attach,
            maxPayloadBytes: state.wsMaxPayloadBytes,
            sender: runtime.sender,
          }
    }
    const wrap = (response: Response | ResponseResult): WebSocketUpgradeOutcome =>
      finalize(response, EMPTY_RESPONSE_CONTROLS)
    let outcome: MaybePromise<WebSocketUpgradeOutcome>
    try {
      outcome = executeRouteProgram(state, chain, chain.program, request, ctx, finalize, wrap)
    } catch {
      return refuse(jsonError(500, "internal_error"))
    }
    if (!(outcome instanceof Promise)) return outcome
    const pending = outcome.then(undefined, () => refuse(jsonError(500, "internal_error")))
    return bounded(pending, onTimeout)
  }

  const resolveMounted = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
    // Native pub/sub was chosen because no mounted app took upgrades when `listen()` ran. One that
    // gains a WebSocket route later stays out: its sockets would share this server's Bun topics.
    if (state.nativePublish !== undefined) return WS_PASS
    const pathname = urlPartsOf(request.url).pathname
    const dispatch = (start: number): MaybePromise<WebSocketUpgradeOutcome> => {
      let selected: FetchMount<EnvOf<Ctx>> | undefined
      let selectedIndex = start
      for (let i = start; i < state.fetchMounts.length; i++) {
        const candidate = state.fetchMounts[i]!
        if (
          candidate.resolveWebSocketUpgrade !== undefined &&
          underMountPrefix(pathname, candidate.path)
        ) {
          selected = candidate
          selectedIndex = i
          break
        }
      }
      if (selected === undefined) return WS_PASS
      const mount = selected
      const upgrade = (): MaybePromise<WebSocketUpgradeOutcome> => {
        let childRequest = request
        if (mount.stripPrefix) {
          childRequest = stripMountPrefix(request, mount.path)
          mount.wsPassed ??= new WeakMap()
          mount.wsPassed.set(request, childRequest)
        }
        try {
          return mount.resolveWebSocketUpgrade!(childRequest, platform)
        } catch {
          return refuse(jsonError(500, "internal_error"))
        }
      }
      const settle = (outcome: WebSocketUpgradeOutcome): MaybePromise<WebSocketUpgradeOutcome> =>
        outcome.kind === "pass" ||
        (outcome.kind === "reject" && outcome.response.status === 404 && selected!.fallbackOn404)
          ? dispatch(selectedIndex + 1)
          : outcome.kind === "reject"
            ? refuse(outcome.response)
            : outcome
      const run = (): MaybePromise<WebSocketUpgradeOutcome> => {
        const child = upgrade()
        return child instanceof Promise ? child.then(settle) : settle(child)
      }
      // Only a child's miss may fall through, never an authentication refusal.
      return mount.authStages.length === 0
        ? run()
        : thenMaybe(
            authenticateMount(mount.authStages, request, platform, state.logger),
            (refusal) => (refusal === undefined ? run() : refuse(refusal)),
          )
    }
    return dispatch(0)
  }

  const resolveRoutes = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
    const local = resolveMatched(request)
    if (local instanceof Promise) {
      return local.then((outcome) => (outcome.kind === "pass" ? resolveMounted(request) : outcome))
    }
    return local.kind === "pass" ? resolveMounted(request) : local
  }

  const resolveWithDeadline = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
    const outcome = resolveRoutes(request)
    return outcome instanceof Promise ? bounded(outcome, onTimeout) : outcome
  }

  if (state.onRequestHooks.length === 0) return resolveWithDeadline(req)
  // On a pass the adapter hands `received` to `fetch`, which then routes these results. An upgrade
  // or a rejection never reaches `fetch`, so the entry dies with the request.
  const resolveHooked = (request: Request): MaybePromise<WebSocketUpgradeOutcome> => {
    state.wsHookedPasses ??= new WeakMap()
    state.wsHookedPasses.set(received, request)
    return resolveWithDeadline(request)
  }
  // The same boundary as an HTTP request's hooks; the answer is already wrapped, so it is not refused.
  const failed = (err: unknown): MaybePromise<WebSocketUpgradeOutcome> => {
    const answer = onRequestFailure(
      state,
      err,
      req,
      platform,
      state.finalizeResponse,
      state.wrapWebResponse,
    )
    return answer instanceof Promise
      ? answer.then((response) => ({ kind: "reject", response }))
      : { kind: "reject", response: answer }
  }
  let hooked: MaybePromise<Request | Response>
  try {
    hooked = runWebSocketRequestHooks(state, req, platform)
  } catch (err) {
    return failed(err)
  }
  if (!(hooked instanceof Promise)) {
    return hooked instanceof Response ? refuse(hooked) : resolveHooked(hooked)
  }
  const pending = hooked.then(
    (result) => (result instanceof Response ? refuse(result) : resolveHooked(result)),
    failed,
  )
  return bounded(pending, onTimeout)
}
