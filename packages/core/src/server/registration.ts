import { UNLIMITED_BODY_BYTES } from "@nifrajs/kit/server/body"
import { jsonError, pathnameOf } from "@nifrajs/kit/server/http"
import { toResponse } from "@nifrajs/kit/server/respond"
import { EMPTY_RESPONSE_CONTROLS, type ResponseResult } from "@nifrajs/kit/server/runtime-core"
import { tagRouteSite } from "../internal/hook-origins.ts"
import { type CatalogRoute, RouteCatalog } from "../internal/route-catalog.ts"
import { compileRouteOptions } from "../internal/route-compiler.ts"
import {
  compileRouteExecutionPlan,
  type InternalHandler,
  type RouteEntry,
} from "../internal/route-execution.ts"
import { compileRouteProgram } from "../internal/route-program.ts"
import { guardsBodylessForm } from "./body-lane.ts"
import type { RouteSchema } from "./context.ts"
import {
  staticResponseDefinition,
  withAnswerSteps,
  withTextSlots,
} from "./declarative-routes-core.ts"
import { captureCallerSite, hookAuditRuntime } from "./hook-lifecycle.ts"
import {
  buildFusedBodyRunner,
  buildFusedBodyWeb,
  buildFusedLifecycleRunner,
  buildFusedLifecycleWeb,
  buildFusedQueryWeb,
  buildFusedWeb,
  type FusedHooks,
  isContextlessNoArgArrow,
  NO_ERROR_HOOKS,
} from "./hot-runner.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { RouteDescriptor } from "./server-types.ts"

export const webResponseOf = (result: Response | ResponseResult): Response =>
  result instanceof Response ? result : toResponse(result, EMPTY_RESPONSE_CONTROLS)
export type HookScope = (req: { readonly method: string; readonly url: string }) => boolean
export const underPrefix = (prefix: string): HookScope => {
  const nested = `${prefix}/`
  return (req) => {
    const path = pathnameOf(req.url)
    return path === prefix || path.startsWith(nested)
  }
}
export const servedBy = (routes: readonly CatalogRoute[]): HookScope => {
  const scope = new RouteCatalog()
  scope.addBatch(routes)
  return (req) => {
    const match = scope.find(req.method, pathnameOf(req.url))
    return match.found || (req.method === "OPTIONS" && match.reason === "method-not-allowed")
  }
}
export type AdoptedHook = ((first: never, second: never) => unknown) | undefined
export const scopeHooks = <H extends AdoptedHook>(
  hooks: readonly H[],
  inScope: HookScope | undefined,
  reqAt: 0 | 1,
  passFirst?: true,
): readonly H[] =>
  inScope === undefined
    ? hooks
    : hooks.map((hook) => {
        if (hook === undefined) return hook
        const scoped = (first: never, second: never) =>
          inScope(reqAt === 0 ? first : second) ? hook(first, second) : passFirst && first
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Each scoped hook forwards its original argument pair and uses its lane's identity result outside the scope.
        return scoped as H
      })
export const GROUP_PREFIX = /^(?:\/(?!\.\.?(?:\/|$))[\w.~!$&'()+,;=@-]+)+$/
export const GROUP_CHAIN = [
  "derives",
  "authStages",
  "beforeHandleHooks",
  "afterHandleHooks",
  "onErrorHooks",
  "aroundHooks",
  "activeAssurance",
  // Inherited so a group route computes `authenticated` (idempotency principal scoping) exactly as a
  // parent route would; only the evidence the group adds is folded at adoption.
  "globalAssurance",
  "capabilityInterceptors",
  "capabilityObservers",
] as const
export const SERVER_RUNTIMES = [
  "responseContractRuntime",
  "idempotencyRuntime",
  "effectLedgerRuntime",
  "mcpRuntime",
  "nodeOutcomeRuntime",
  "sseRuntime",
  "wsRuntime",
] as const
export const IDENTITY_RESPONSE = (response: Response | ResponseResult): Response =>
  webResponseOf(response)
export const RESPONSE_TIMEOUT = (): Response => jsonError(503, "request_timeout")

/** A fused renderer closes over runtime services to keep its seven-argument JSC fast path. Merging
 * rebinds that closure once to the executing server; generic plans already receive the runtime. */
export function bindFusedRuntime<Ctx>(state: RunnerHost<Ctx>, route: CatalogRoute): CatalogRoute {
  const { entry } = route
  if (entry.execution.fusedWeb === undefined) return route
  // Rebuild with the SAME builder that produced the closure - rebinding a query-fused route as
  // bare would silently drop its validation.
  const lane = entry.execution.fusedLane
  // Type-erase the lane so each `===` branch sees the full union, not the narrowed remainder.
  const laneName: string | undefined = lane
  const lifecycle =
    laneName === "hooks" ||
    laneName === "inputs" ||
    (laneName === "query" && entry.schema?.params !== undefined)
  const hooks: FusedHooks | undefined = lifecycle
    ? {
        handler: entry.handler,
        derives: entry.derives,
        befores: entry.beforeHandle,
        afters: entry.afterHandle,
        errors: entry.onError,
        decorations: entry.hasDecorations ? entry.decorations : undefined,
      }
    : undefined
  const fusedBody =
    laneName === "body"
      ? buildFusedBodyRunner(
          state,
          entry.handler,
          entry.schema!.body!,
          entry.schema?.params,
          entry.hasDecorations ? entry.decorations : undefined,
          entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
        )
      : hooks !== undefined
        ? buildFusedLifecycleRunner(
            state,
            hooks,
            entry.schema,
            entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : undefined
  const fusedWeb =
    laneName === "body"
      ? buildFusedBodyWeb(state, fusedBody!)
      : laneName === "query"
        ? buildFusedQueryWeb(
            state,
            entry.handler,
            entry.hasDecorations ? entry.decorations : undefined,
            entry.schema?.query,
            entry.schema?.params,
            entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : hooks !== undefined
          ? buildFusedLifecycleWeb(
              state,
              hooks,
              fusedBody!,
              entry.schema,
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
          : buildFusedWeb(
              state,
              entry.handler,
              entry.hasDecorations ? entry.decorations : undefined,
              isContextlessNoArgArrow(entry.handler),
              entry.bodyLimit ?? UNLIMITED_BODY_BYTES,
            )
  return {
    ...route,
    entry: {
      ...entry,
      execution: Object.freeze({ ...entry.execution, fusedWeb, fusedBody }),
    },
  }
}

export function prepareRoute<Ctx>(
  state: RunnerHost<Ctx>,
  method: string,
  path: string,
  schema: RouteSchema | undefined,
  handler: (context: never) => unknown,
): CatalogRoute {
  const staticResponse = staticResponseDefinition(handler)
  // A handler carrying this marker checks the Origin itself (web page actions), so the default stays out.
  const ownsFormOrigin = Reflect.get(handler, Symbol.for("nifra.route.ownsFormOrigin")) === true
  schema = withTextSlots(schema)
  // Route provenance for the CLI's capability walk, which sets NIFRA_ROUTE_SITES while it loads the
  // app: the module that registered the route, read where a static scan cannot see the path.
  if (
    hookAuditRuntime &&
    process.env.NODE_ENV !== "production" &&
    process.env.NIFRA_ROUTE_SITES === "1"
  ) {
    const site = captureCallerSite()
    if (site !== undefined) tagRouteSite(state, `${method.toUpperCase()} ${path}`, site)
  }
  const compiled = compileRouteOptions(
    {
      maxBodyBytes: state.maxBodyBytes,
      activeAssurance: state.activeAssurance,
      globalAssurance: state.globalAssurance,
      decorations: state.decorations,
      onCapabilityUse: state.onCapabilityUse,
      capabilityInterceptors: state.capabilityInterceptors,
      capabilityObservers: state.capabilityObservers,
      effectLedgerRuntime: state.effectLedgerRuntime,
      idempotencyRuntime: state.idempotencyRuntime,
      responseContractRuntime: state.responseContractRuntime,
      derives: state.derives,
      authStages: state.authStages,
      beforeHandleHooks: state.beforeHandleHooks,
      afterHandleHooks: state.afterHandleHooks,
      onErrorHooks: state.onErrorHooks,
      aroundHooks: state.aroundHooks,
      defaultOnValidationError: state.defaultOnValidationError,
    },
    method,
    path,
    schema,
    handler,
  )
  const {
    pattern,
    bodyLimit,
    capabilities,
    routeDecorations,
    hasDecorations,
    idempotent,
    ledgered,
    responseContract,
    lanes,
    routeAssurance,
  } = compiled
  // A schema that writes its answer its own way (`t.bytes()`) wraps every stage that can answer.
  const stages = withAnswerSteps(schema, method, path, {
    handler,
    beforeHandle: state.beforeHandleHooks,
    afterHandle: state.afterHandleHooks,
    onError: state.onErrorHooks,
  })
  handler = stages.handler
  const { beforeHandle, afterHandle, onError } = stages
  if (idempotent !== undefined && state.idempotencyRuntime !== undefined) {
    handler = state.idempotencyRuntime.wrapHandler(handler)
  }
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Compilation pairs this erased handler with its own schema and hook chain.
  const invoke = handler as InternalHandler
  const { bare, fusedQuery, fusedBody } = lanes
  // Composite-input routes and hook-only routes share the lifecycle builders; simple shapes use
  // their narrower runners.
  const fusedLifecycle =
    lanes.fusedLane === "hooks" ||
    lanes.fusedLane === "inputs" ||
    (lanes.fusedLane === "query" && schema?.params !== undefined)
  // The fused chains keep the arrays they are built from, and `beforeHandle()` inserts into the live
  // ones ahead of `beforeHandler()` guards, so the entry and the fused chains share one snapshot of
  // this route's.
  const derivesSnapshot = [...state.derives]
  const beforesSnapshot = [...beforeHandle]
  const aftersSnapshot = [...afterHandle]
  const onErrorSnapshot = onError.length === 0 ? NO_ERROR_HOOKS : [...onError]
  const fusedHooks: FusedHooks | undefined = fusedLifecycle
    ? {
        handler: invoke,
        derives: derivesSnapshot,
        befores: beforesSnapshot,
        afters: aftersSnapshot,
        errors: onErrorSnapshot,
        decorations: hasDecorations ? routeDecorations : undefined,
      }
    : undefined
  // The Node-direct dispatcher (`!webFast`) prefers these runners over the generic program. Only the
  // body-only runner also feeds the Web wrapper; the lifecycle lanes build their own Web closure.
  const fusedBodyRunner = fusedBody
    ? buildFusedBodyRunner(
        state,
        invoke,
        schema!.body!,
        schema?.params,
        hasDecorations ? routeDecorations : undefined,
        bodyLimit ?? UNLIMITED_BODY_BYTES,
      )
    : fusedHooks !== undefined
      ? buildFusedLifecycleRunner(state, fusedHooks, schema, bodyLimit ?? UNLIMITED_BODY_BYTES)
      : undefined
  const fusedWeb =
    bare && state.aroundHooks.length === 0
      ? buildFusedWeb(
          state,
          invoke,
          hasDecorations ? routeDecorations : undefined,
          isContextlessNoArgArrow(handler),
          bodyLimit ?? UNLIMITED_BODY_BYTES,
        )
      : fusedQuery
        ? buildFusedQueryWeb(
            state,
            invoke,
            hasDecorations ? routeDecorations : undefined,
            schema?.query,
            schema?.params,
            bodyLimit ?? UNLIMITED_BODY_BYTES,
          )
        : fusedBody
          ? buildFusedBodyWeb(state, fusedBodyRunner!)
          : fusedHooks !== undefined
            ? buildFusedLifecycleWeb(
                state,
                fusedHooks,
                fusedBodyRunner!,
                schema,
                bodyLimit ?? UNLIMITED_BODY_BYTES,
              )
            : undefined
  const program = compileRouteProgram({
    schema,
    handler: invoke,
    derives: state.derives,
    authStages: compiled.authStages,
    beforeHandle,
    afterHandle,
    onError,
    decorations: routeDecorations,
    hasDecorations,
    bodySchema: schema?.body,
    bodyLimit,
    responseContract,
  })
  const contextless =
    lanes.bare && state.aroundHooks.length === 0 && isContextlessNoArgArrow(handler)
  const execution = compileRouteExecutionPlan({
    lane: lanes.lane,
    contextless,
    hasAround: state.aroundHooks.length > 0,
    hasLedger: ledgered !== undefined,
    fusedWeb,
    fusedBody: fusedBodyRunner,
    fusedLane: lanes.fusedLane,
  })
  const registeredEntry: RouteEntry = {
    handler: invoke,
    staticResponse,
    schema,
    bodyLimit,
    idempotent,
    ledgered,
    responseContract,
    derives: derivesSnapshot,
    authStages: [...compiled.authStages],
    decorations: routeDecorations,
    hasDecorations,
    beforeHandle: beforesSnapshot,
    afterHandle: aftersSnapshot,
    onError: onErrorSnapshot,
    lifecycleHookLane: lanes.lifecycleHookLane,
    formOriginGuard: !ownsFormOrigin && guardsBodylessForm(method, schema?.body !== undefined),
    around: [...state.aroundHooks],
    execution,
    program,
  }
  const descriptor: RouteDescriptor = {
    method,
    path,
    schema,
    ...(responseContract && { responseContract: responseContract.runtime.mode }),
    ...(capabilities.length > 0 && { capabilities }),
    ...(schema?.family === true && { family: true }),
  }
  return {
    method,
    path,
    pattern,
    entry: registeredEntry,
    descriptor,
    assurance: routeAssurance,
  }
}
