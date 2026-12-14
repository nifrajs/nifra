/**
 * `@nifrajs/core` - Nifra's lean HTTP server API.
 *
 * Nifra 2.0 keeps the package root intentionally lean. Optional systems live at documented
 * subpaths so importing the root cannot activate unrelated runtimes.
 *
 * Every named export below is re-exported in a SINGLE hop from the module that defines it -
 * deliberately not `export * from "./server.ts"`. A root binding that travels through a chained
 * barrel can be dropped by a bundler that rewrites module loads (the single-copy plugin does
 * exactly that), which surfaces as a runtime `ReferenceError` only in bundled output. The list
 * must stay identical to `./server.ts`; `server-entry.test.ts` enforces the parity.
 */

export { FrameworkError, RouteConfigError, type RouteConfigErrorCode } from "./errors.ts"
export { FRAMEWORK_NAME, type FrameworkName } from "./internal/brand.ts"
export { isSameOriginForm, isSameOriginRequest } from "./internal/same-origin.ts"
export {
  ROUTE_PATTERN_OVERLAP_MAX_STATES,
  RoutePatternOverlapLimitError,
  routePatternOverlap,
} from "./router/overlap.ts"
export {
  METHODS,
  type Method,
  type RouteMethod,
  Router,
  type RouterMatch,
} from "./router/router.ts"
export type {
  InferInput,
  InferOutput,
  StandardIssue,
  StandardResult,
  StandardSchemaV1,
  StandardTypes,
  ValidationOutcome,
} from "./schema/standard.ts"
export {
  type AuthenticationFailure,
  type AuthenticationFailureReason,
  type AuthenticationInput,
  type AuthenticationResult,
  type AuthenticationStage,
  type AuthenticationSuccess,
  type AuthHeaders,
  type AuthMaybePromise,
  authenticated,
  isAuthenticatedRequest,
  markAuthenticatedRequest,
  rejected,
} from "./server/auth.ts"
export { beforeHandler } from "./server/before-handler.ts"
export type {
  Context,
  Params,
  Platform,
  Prettify,
  RequestPath,
  ResponseControls,
  RouteSchema,
} from "./server/context.ts"
export {
  type CookieOptions,
  type CookieSecret,
  cookieNamePrefix,
  hasDuplicateCookie,
  parseCookies,
  serializeCookie,
  signCookie,
  signValue,
  unsignCookie,
  unsignValue,
} from "./server/cookies.ts"
export { echoParam } from "./server/echo-param.ts"
export {
  type DurableObjectNamespaceLike,
  type ExecutionContext,
  type ScheduledController,
  type ScheduledHandler,
  toFetchHandler,
} from "./server/edge.ts"
export {
  isSameOriginPath,
  pathnameOf,
  type UrlParts,
  urlPartsOf,
  varyOn,
} from "./server/http.ts"
export {
  commonSecretPatterns,
  jsonLogger,
  type LogFields,
  type Logger,
  type RedactOptions,
  redactLogFields,
  silentLogger,
} from "./server/logger.ts"
export {
  type FetchApp,
  type LambdaEvent,
  type LambdaHandler,
  type LambdaResponse,
  type LambdaV1Event,
  type LambdaV2Event,
  type NetlifyEvent,
  type NetlifyHandler,
  type PlatformResponse,
  toLambdaHandler,
  toNetlifyHandler,
  toVercelHandler,
  type VercelHandler,
} from "./server/platform-adapters.ts"
export { definePlugin } from "./server/plugin.ts"
export type {
  JoinRoutePath,
  PrefixRegistry,
  Registry,
  ResponseMapFor,
  RouteInfo,
  RouteInfoFor,
} from "./server/registry.ts"
export { replacedRequestOf } from "./server/request-lineage.ts"
export {
  carryRequestLocals,
  type RequestLocal,
  requestLocal,
  sharedResponseCacheBypass,
} from "./server/request-local.ts"
export { writableResponse } from "./server/respond.ts"
export { routeTemplateOf } from "./server/route-template.ts"
export {
  type PlainRender,
  type ResponseResult,
  type StatusResponse,
  status,
} from "./server/runtime-core.ts"
export {
  type AdmissionController,
  type AdmissionDecision,
  type AnyServer,
  type ContextPlugin,
  type DeclaredMountRoute,
  type DefinePluginResult,
  defineContextPlugin,
  defineIdentityPlugin,
  defineRouterPlugin,
  type Handler,
  type IdentityPlugin,
  type ListenTlsOptions,
  type McpPromptDescriptor,
  type McpResourceDescriptor,
  type Middleware,
  type MountableApp,
  type MountFetchOptions,
  type MountOptions,
  type NifraFeatureVersion,
  type NifraPlugin,
  type NodeRequestContext,
  type NodeRequestHook,
  type NodeResponseBodyHook,
  type NodeResponseContext,
  type NodeResponseHook,
  type NodeServeOutcome,
  type OnRequestResult,
  type OpaqueMountDeclaration,
  type PluginTypeCollapsed,
  type PromptArgument,
  type PromptMessage,
  type ResponseBodyHook,
  type ResponseBodyReplacement,
  type ResponseFinalization,
  type ResponseHeadersHook,
  type ResponseHeadersView,
  type RouteDescriptor,
  type RunningServer,
  Server,
  type ServerOptions,
  server,
  type ToolAnnotations,
} from "./server/server.ts"
export type {
  SSEContext,
  SSEInit,
  SSEMessage,
  SSEStream,
  TypedSSEStream,
} from "./server/sse.ts"
export { staticResponse } from "./server/static-response.ts"
export type {
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  WebSocketContext,
  WebSocketData,
  WebSocketHandler,
  WebSocketUpgradeOutcome,
} from "./server/websocket.ts"
/**
 * Current package version. A hardcoded literal on purpose - core runs on the edge (no fs), so it can't
 * read its own package.json at runtime. `scripts/version.ts` rewrites it on every release bump and
 * `check:publish` asserts it equals `@nifrajs/core`'s package version.
 */
export { VERSION, type Version } from "./version.ts"
