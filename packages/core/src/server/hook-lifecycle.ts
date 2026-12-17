import {
  type AssuranceDeclaration,
  assuranceEvidenceFor,
  NIFRA_ASSURANCE_IDS,
} from "@nifrajs/kit/assurance"
import { FrameworkError } from "@nifrajs/kit/errors"
import { plainError } from "@nifrajs/kit/server/http"
import { claimHandedOver } from "@nifrajs/kit/server/respond"
import { type ResponseResult, requestOf } from "@nifrajs/kit/server/runtime-core"
import { tagAdoption, tagMergeAuthGap, tagScoped } from "../internal/hook-origins.ts"
import type { CatalogRoute } from "../internal/route-catalog.ts"
import type { RawAuthStage } from "../internal/route-execution.ts"
import type { FetchMount } from "./mount-types.ts"
import type { MaybePromise, RequestSource } from "./request-types.ts"
import { withTimeout } from "./route-lanes.ts"
import type { RunnerHost } from "./runner-host.ts"
import { type EnvOf, underMountPrefix } from "./runtime-config.ts"
import type { AdmissionDecision } from "./server-types.ts"

/** Each request an `onRequest` hook returned in place of the one it was handed, mapped to that one. */
const REPLACED = new WeakMap<Request, Request>()

export function recordRequestReplacement(replacement: Request, replaced: Request): void {
  // A hook can return an earlier request. Keep that request's existing ancestry.
  for (let ancestor: Request | undefined = replaced; ancestor; ancestor = REPLACED.get(ancestor)) {
    if (ancestor === replacement) return
  }
  REPLACED.set(replacement, replaced)
}

/**
 * The request an `onRequest` hook returned this one in place of, or `undefined` for the request the
 * exchange began with. Response hooks receive the request the route ran with, so a middleware that
 * keyed state on the request its `onRequest` saw walks back from there to find it.
 */
export function replacedRequestOf(request: Request): Request | undefined {
  return REPLACED.get(request)
}

export const REQUEST_HOOK_TIMEOUT = Symbol("nifra.requestHookTimeout")
export interface HookDeadline {
  /** The app that set it: a request can pass through several. */
  readonly owner: object
  readonly at: number
  readonly controller: AbortController
}
export function hookDeadlineExpired(deadline: HookDeadline | undefined): boolean {
  if (deadline === undefined || Date.now() < deadline.at) return false
  deadline.controller.abort()
  return true
}
export const HOOK_EXPIRY = Symbol()
export type HookRequest = Request & {
  [HOOK_EXPIRY]?: {
    readonly deadline: HookDeadline
    /** Deadlines of the apps that forwarded this request here. */
    readonly outer: readonly HookDeadline[] | undefined
    signal?: AbortSignal
  }
}
export function readHookSignal(this: HookRequest): AbortSignal {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only `attachHookSignal` installs this getter, after setting the state.
  const state = this[HOOK_EXPIRY] as NonNullable<HookRequest[typeof HOOK_EXPIRY]>
  if (state.signal !== undefined) return state.signal
  const signals = [
    // The prototype's getter, so a request served twice does not chain its earlier deadline.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: every Request class declares `signal` on its prototype.
    Reflect.get(Object.getPrototypeOf(this), "signal", this) as AbortSignal,
    state.deadline.controller.signal,
  ]
  if (state.outer !== undefined)
    for (const outer of state.outer) signals.push(outer.controller.signal)
  state.signal = AbortSignal.any(signals)
  return state.signal
}
export function attachHookSignal(request: HookRequest, deadline: HookDeadline): void {
  const previous = request[HOOK_EXPIRY]
  // Another app's live deadline still applies. An expired one, or this app's own, is from an
  // exchange that is over.
  const outer =
    previous &&
    [...(previous.outer ?? []), previous.deadline].filter(
      (other) => other.owner !== deadline.owner && !other.controller.signal.aborted,
    )
  request[HOOK_EXPIRY] = { deadline, outer }
  Object.defineProperty(request, "signal", { configurable: true, get: readHookSignal })
}
export function replaceHookRequest(
  replacement: Request,
  seen: Request,
  original: Request,
  initial: RequestSource,
  deadline: HookDeadline | undefined,
  responseRequests: WeakMap<Request, Request>,
): RequestSource {
  // Restoring the original reuses the source that already owns its body.
  let current = initial
  if (replacement !== original && replacement !== requestOf(initial)) {
    recordRequestReplacement(replacement, seen)
    if (deadline !== undefined) attachHookSignal(replacement, deadline)
    current = replacement
  }
  const next = requestOf(current)
  if (next === original) responseRequests.delete(original)
  else responseRequests.set(original, next)
  return current
}
export function earlyAnswer<T>(
  answer: Response | ResponseResult,
  wrapResponse: (response: Response | ResponseResult) => T,
): T {
  return answer instanceof Response && !claimHandedOver(answer)
    ? wrapResponse(plainError(500, "internal_error"))
    : wrapResponse(answer)
}

export function requestHookDeadline<Ctx>(state: RunnerHost<Ctx>): HookDeadline | undefined {
  return state.requestTimeoutMs === 0
    ? undefined
    : { owner: state, at: Date.now() + state.requestTimeoutMs, controller: new AbortController() }
}

export function awaitRequestHook<T>(
  work: Promise<T>,
  deadline: HookDeadline | undefined,
): Promise<T | typeof REQUEST_HOOK_TIMEOUT> {
  if (deadline === undefined) return work
  return withTimeout<T | typeof REQUEST_HOOK_TIMEOUT>(
    work,
    deadline.controller,
    () => REQUEST_HOOK_TIMEOUT,
    Math.max(0, Math.ceil(deadline.at - Date.now())),
  )
}

/**
 * Run `produce` under the capacity gate: admit → run → release exactly once when the response is
 * produced (or the run throws). Only reached when `capacityGate` is set, so the off path pays
 * nothing. The slot is held for the duration of handler execution, not the streaming of the body -
 * capacity here bounds concurrent *work*, matching how in-flight is counted.
 */
export function admitGated<Ctx>(
  state: RunnerHost<Ctx>,
  req: Request,
  produce: () => MaybePromise<Response>,
): MaybePromise<Response> {
  const decision = state.capacityGate!.admit(req)
  return decision instanceof Promise
    ? decision.then((settled) => runAdmitted(settled, produce))
    : runAdmitted(decision, produce)
}

export function runAdmitted(
  decision: AdmissionDecision,
  produce: () => MaybePromise<Response>,
): MaybePromise<Response> {
  if (!decision.admitted) return decision.response // shed: ready 429, no slot held
  let released = false
  const release = (): void => {
    if (released) return
    released = true
    decision.release()
  }
  let outcome: MaybePromise<Response>
  try {
    outcome = produce()
  } catch (error) {
    release()
    throw error
  }
  // Release the slot once the response settles - on resolve OR reject - via `finally`, which passes
  // the value/rejection through unchanged. (A single settle hook, rather than separate then-arms: the
  // request pipeline resolves handler errors to a Response, so a rejection arm would be unreachable.)
  if (outcome instanceof Promise) return outcome.finally(release)
  release()
  return outcome
}

export function firstMountUnder<Ctx>(
  state: RunnerHost<Ctx>,
  pathname: string,
  beforeRoutes: boolean,
): FetchMount<EnvOf<Ctx>> | undefined {
  for (const mount of state.fetchMounts) {
    if (mount.beforeRoutes === beforeRoutes && underMountPrefix(pathname, mount.path)) return mount
  }
  return undefined
}

export const hookAuditRuntime = typeof Reflect.get(globalThis, "Deno") === "undefined"
function frameLocation(line: string) {
  const text = line.trimEnd()
  const end = text.endsWith(")") ? text.length - 1 : text.length
  const start = Math.max(text.lastIndexOf("("), text.lastIndexOf(" ")) + 1
  const column = text.lastIndexOf(":", end - 1)
  const row = text.lastIndexOf(":", column - 1)
  if (
    row <= start ||
    !/^\d+$/.test(text.slice(row + 1, column)) ||
    !/^\d+$/.test(text.slice(column + 1, end))
  )
    return
  return { file: text.slice(start, row), location: text.slice(start, end) }
}
const internalFrames = /* @__PURE__ */ (() => {
  const file = frameLocation(new Error().stack?.split("\n")[1] ?? "")?.file
  return new Set([
    file,
    file?.replace(/hook-lifecycle([.][tj]s)$/, "server$1"),
    file?.replace(/hook-lifecycle([.][tj]s)$/, "registration$1"),
  ])
})()
export function captureCallerSite(): string | undefined {
  for (const line of new Error().stack?.split("\n").slice(1) ?? []) {
    const frame = frameLocation(line)
    if (frame && !internalFrames.has(frame.file)) return frame.location
  }
  return undefined
}
export interface HookAuditState {
  readonly policy: "warn" | "error" | "off"
  readonly hasCustomLogger: boolean
  readonly sites: {
    readonly kind: string
    /** Routes that captured the chain so far: merged routes excluded, they keep their own. -1 once a
     * mount captured it, which no route count matches. */
    routesAtPush: number
    readonly mergedAtPush: number
    readonly site: string | undefined
  }[]
  /** Registration-time plugins installed after routes they would have covered. */
  readonly lateInstalls: {
    readonly plugin: string
    readonly site: string | undefined
    readonly routes: readonly string[]
  }[]
  /** Routes adopted by `merge()`, which keep the chain of the server that declared them. */
  merged: number
  checked: boolean
}
export const hookAudit = /* @__PURE__ */ new WeakMap<object, HookAuditState>()
export let unsealedHookAudits = 0
export const PAGES_DECLARED = /* @__PURE__ */ Symbol.for("nifra.web.pagesDeclared")
export const beginHookAudit = (
  key: object,
  policy: "warn" | "error" | "off",
  hasCustomLogger: boolean,
): void => {
  unsealedHookAudits++
  hookAudit.set(key, {
    policy,
    hasCustomLogger,
    sites: [],
    lateInstalls: [],
    merged: 0,
    checked: false,
  })
}
export const recordScopedHook = (key: object, routesAtPush: number, kind: string): void => {
  // Not a dead hook when routes follow it, but every page already copied its chain without it.
  if (PAGES_DECLARED in key) {
    const site = captureCallerSite()
    throw new FrameworkError(
      "HOOK_AFTER_PAGES",
      `${kind}()${site === undefined ? "" : ` at ${site}`} was added after createWebApp declared the page routes, so no page runs it: each route keeps the order-scoped hooks that existed when it was declared. Apply it in createWebApp({ use: (app) => ... }) to cover the pages, or inside app.group(prefix, ...) to scope it to the routes declared there.`,
    )
  }
  const state = hookAudit.get(key)
  if (state === undefined || state.policy === "off") return
  state.sites.push({
    kind,
    routesAtPush: routesAtPush - state.merged,
    mergedAtPush: state.merged,
    site: captureCallerSite(),
  })
}
export const thenMaybe = <T, U>(
  value: MaybePromise<T>,
  next: (value: T) => MaybePromise<U>,
): MaybePromise<U> => (value instanceof Promise ? value.then(next) : next(value))
export const noteAuthenticatedMount = (key: object): void => {
  const state = hookAudit.get(key)
  if (state === undefined) return
  for (const site of state.sites) if (site.kind === "authenticate") site.routesAtPush = -1
}
export const noteMergedRoutes = (key: object, count: number): void => {
  const state = hookAudit.get(key)
  if (state !== undefined) state.merged += count
}
export const noteMergeAuthGap = (
  target: object,
  authStages: readonly RawAuthStage[],
  active: readonly AssuranceDeclaration[],
  routes: readonly CatalogRoute[],
  sourceGlobal: readonly AssuranceDeclaration[],
): void => {
  const parentAuth = active.filter((item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED)
  if (authStages.length === 0 && parentAuth.length === 0) return
  const authenticates = (route: CatalogRoute): boolean =>
    route.assurance.some((item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED) ||
    assuranceEvidenceFor(sourceGlobal, route.method, route.path).some(
      (item) => item.id === NIFRA_ASSURANCE_IDS.AUTHENTICATED,
    )
  if (routes.some(authenticates)) return
  const covered = routes.filter(
    (route) =>
      authStages.length > 0 ||
      assuranceEvidenceFor(parentAuth, route.method, route.path).length > 0,
  )
  if (covered.length === 0) return
  tagMergeAuthGap(target, {
    site: captureCallerSite(),
    auth: [
      ...authStages.map((stage) => `authenticate(${stage.id})`),
      ...new Set(parentAuth.map((item) => item.source)),
    ],
    routes: covered.map((route) => `${route.method} ${route.path}`),
  })
}
export const recordLateInstall = (key: object, plugin: string, routes: readonly string[]): void => {
  const state = hookAudit.get(key)
  if (state === undefined || state.policy === "off" || routes.length === 0) return
  state.lateInstalls.push({ plugin, site: captureCallerSite(), routes })
}
export const tagAdopted = (
  target: object,
  source: object,
  prefix: string | undefined,
  routes: readonly CatalogRoute[],
  pairs: readonly (readonly [readonly unknown[], readonly unknown[]])[],
): void => {
  tagAdoption(target, source, prefix)
  const scope =
    prefix !== undefined
      ? { prefix }
      : { routes: routes.map((route) => ({ method: route.method, path: route.path })) }
  for (const [originals, appended] of pairs) {
    if (originals.length > 0) tagScoped(originals, appended.slice(-originals.length), scope)
  }
}
export const sealHookAudit = (
  key: object,
  total: number,
  sockets: number,
  logger: { warn(message: string): void },
): void => {
  const state = hookAudit.get(key)
  if (state === undefined || state.checked) return
  state.checked = true
  unsealedHookAudits--
  if (state.policy === "off" || total + sockets === 0) return
  const own = total - state.merged
  const dead = state.sites.filter(
    (hook) =>
      hook.routesAtPush ===
      (hook.kind === "around" || hook.kind === "aroundCapability" || hook.kind === "afterHandle"
        ? own
        : own + sockets),
  )
  const parts: string[] = []
  if (dead.length > 0) {
    const mergedAfter = (hook: (typeof dead)[number]): boolean => state.merged > hook.mergedAtPush
    const detail = dead
      .map(
        (hook) =>
          `  ${hook.kind}()  at ${hook.site ?? "<unknown>"}${mergedAfter(hook) ? "  (only merge()d routes follow it)" : ""}`,
      )
      .join("\n")
    parts.push(
      `[nifra] ${dead.length} order-scoped hook(s) apply to no route - they were added after the ` +
        `last route was registered, and register() snapshots the chain into each route as it is ` +
        `declared:\n${detail}\nMove them before the routes they should cover. App-global hooks ` +
        `(onRequest/onResponse) are not order-scoped and can be added at any time.` +
        (dead.some(mergedAfter)
          ? " A merge()d route keeps the hooks of the server that declared it and never runs this " +
            "server's: wire the hook on the merged server, or declare those routes in a group()."
          : ""),
    )
  }
  for (const late of state.lateInstalls) {
    const shown = late.routes.slice(0, 5).join(", ")
    const more = late.routes.length > 5 ? ` and ${late.routes.length - 5} more` : ""
    parts.push(
      `[nifra] ${late.plugin}() at ${late.site ?? "<unknown>"} was installed after ` +
        `${late.routes.length} route(s) it would have covered: ${shown}${more}. It is decided per ` +
        `route at registration and merge(), so those routes run without it. Install it before the ` +
        `routes and merge() calls it should cover.`,
    )
  }
  if (parts.length === 0) return
  const message = parts.join("\n")
  if (state.policy === "error") throw new FrameworkError("UNUSED_SCOPED_HOOKS", message)
  if (state.hasCustomLogger) logger.warn(message)
  else console.warn(message)
}
