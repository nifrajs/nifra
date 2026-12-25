/**
 * Lean server entry for the common Nifra runtime.
 *
 * Use `@nifrajs/core/server` or the equivalent lean package root when building an HTTP app.
 * Optional systems such as
 * causality, invariants, manifests, reflection, and capability tooling live at
 * their dedicated subpaths. Keeping this entry curated is intentional: do not
 * export an opt-in module here unless the Server implementation already loads it.
 */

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
} from "@nifrajs/kit/auth"
export { FrameworkError, RouteConfigError, type RouteConfigErrorCode } from "@nifrajs/kit/errors"
export { FRAMEWORK_NAME, type FrameworkName } from "@nifrajs/kit/internal/brand"
export { isSameOriginForm, isSameOriginRequest } from "@nifrajs/kit/internal/same-origin"
export { routeTemplateOf } from "@nifrajs/kit/route-template"
export {
  METHODS,
  type Method,
  type RouteMethod,
  Router,
  type RouterMatch,
} from "@nifrajs/kit/router/router"
export {
  isSameOriginPath,
  pathnameOf,
  type UrlParts,
  urlPartsOf,
  varyOn,
} from "@nifrajs/kit/server/http"
export {
  carryRequestLocals,
  type RequestLocal,
  requestLocal,
  sharedResponseCacheBypass,
} from "@nifrajs/kit/server/request-local"
export { writableResponse } from "@nifrajs/kit/server/respond"
export {
  type PlainRender,
  type ResponseResult,
  type StatusResponse,
  status,
} from "@nifrajs/kit/server/runtime-core"
export type {
  InferInput,
  InferOutput,
  StandardIssue,
  StandardResult,
  StandardSchemaV1,
  StandardTypes,
  ValidationOutcome,
} from "@nifrajs/kit/standard"
export {
  ROUTE_PATTERN_OVERLAP_MAX_STATES,
  RoutePatternOverlapLimitError,
  routePatternOverlap,
} from "./router/overlap.ts"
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
export { echoParam, staticResponse } from "./server/declarative-routes-core.ts"
export {
  type DurableObjectNamespaceLike,
  type ExecutionContext,
  type ScheduledController,
  type ScheduledHandler,
  toFetchHandler,
} from "./server/edge.ts"
export { replacedRequestOf } from "./server/hook-lifecycle.ts"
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
export type {
  JoinRoutePath,
  PrefixRegistry,
  Registry,
  ResponseMapFor,
  RouteInfo,
  RouteInfoFor,
} from "./server/registry.ts"
export { beforeHandler } from "./server/route-lanes.ts"
export {
  type AdmissionController,
  type AdmissionDecision,
  type AnyServer,
  type ContextPlugin,
  type DeclaredMountRoute,
  type DefinePluginResult,
  defineContextPlugin,
  defineIdentityPlugin,
  definePlugin,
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
export type {
  NifraWebSocket,
  StandardWebSocket,
  TopicAdapter,
  WebSocketContext,
  WebSocketData,
  WebSocketHandler,
  WebSocketUpgradeOutcome,
} from "./server/websocket.ts"
