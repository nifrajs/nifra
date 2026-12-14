import { tagRouteSite } from "../internal/hook-origins.ts"
import type { CatalogRoute } from "../internal/route-catalog.ts"
import { compileRouteOptions } from "../internal/route-compiler.ts"
import type { InternalHandler, RouteEntry } from "../internal/route-execution.ts"
import { compileRouteExecutionPlan } from "../internal/route-execution.ts"
import { compileRouteProgram } from "../internal/route-program.ts"
import { withAnswerSteps } from "./answer-step.ts"
import { UNLIMITED_BODY_BYTES } from "./body.ts"
import { guardsBodylessForm } from "./body-lane.ts"
import type { RouteSchema } from "./context.ts"
import { buildFusedBodyRunner, buildFusedBodyWeb } from "./fused-body.ts"
import { buildFusedQueryWeb } from "./fused-query.ts"
import { type FusedHooks, isContextlessNoArgArrow, NO_ERROR_HOOKS } from "./fused-validation.ts"
import { buildFusedWeb } from "./fused-web.ts"
import { captureCallerSite, hookAuditRuntime } from "./hook-audit.ts"
import { buildFusedLifecycleRunner } from "./node-lifecycle.ts"
import type { RunnerHost } from "./runner-host.ts"
import type { RouteDescriptor } from "./server-types.ts"
import { staticResponseDefinition } from "./static-response.ts"
import { withTextSlots } from "./text-slots.ts"
import { buildFusedLifecycleWeb } from "./web-lifecycle.ts"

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
