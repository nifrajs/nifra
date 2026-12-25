import type { AssuranceDeclaration } from "@nifrajs/kit/assurance"
import type { DeadlineAdmissionOptions } from "@nifrajs/kit/budget"
import type { Router } from "@nifrajs/kit/router/router"
import type { ClientIpTrust } from "@nifrajs/kit/server/client-ip"
import type { NotFoundLane } from "@nifrajs/kit/server/not-found-answer"
import type { ResponseBodyOwner } from "@nifrajs/kit/server/respond"
import type { ResponseResult } from "@nifrajs/kit/server/runtime-core"
import type { StaticResponseHeaders } from "@nifrajs/kit/server/static-headers"
import type { EffectLifecycleObserver } from "../effect-lifecycle.ts"
import type {
  CapabilityUseEvent,
  RegisteredCapabilityInterceptor,
} from "../internal/capability-runtime.ts"
import type { RouteCatalog } from "../internal/route-catalog.ts"
import type {
  RawAfterHandle,
  RawAround,
  RawAuthStage,
  RawBeforeHandle,
  RawDerive,
  RawErrorHandler,
  RouteEntry,
} from "../internal/route-execution.ts"
import type { FormOrigins } from "./body-lane.ts"
import type { RouteSchema } from "./context.ts"
import type { NifraFeatureVersion } from "./feature-version.ts"
import type { IdempotencyRuntime } from "./idempotency-lane/types.ts"
import type { EffectLedgerRuntime } from "./ledger-types.ts"
import type { Logger } from "./logger.ts"
import type { FetchMount, WsEntry } from "./mount-types.ts"
import type { NodeRequestContext, NodeRequestHook, NodeResponseHook } from "./node-outcome-hook.ts"
import type { CtxSet, RawContext } from "./request-types.ts"
import type { ResponseContractRuntime } from "./response-contract-lane/types.ts"
import type {
  EnvOf,
  RawOnRequest,
  RawOnResponse,
  RawOnResponseFinalized,
} from "./runtime-config.ts"
import type { AdmissionController } from "./server-types.ts"
import type { TopicAdapter } from "./websocket.ts"
import type { WsRuntime } from "./ws-hook.ts"

/** Convert a route result and optional request context to the serving adapter’s response. */
export type RouteFinalize<T> = (result: unknown, set: CtxSet, ctx?: RawContext) => T

/** Services used by the compiled route handlers. */
export interface RunnerHost<Ctx> {
  readonly __nifraCoreVersion: NifraFeatureVersion
  readonly catalog: RouteCatalog
  readonly wsRouter: Router<WsEntry>
  readonly wsRoutes: {
    readonly path: string
    readonly capabilities: readonly string[] | undefined
    readonly assurance: readonly AssuranceDeclaration[]
    readonly chain: RouteEntry
  }[]
  readonly topics: TopicAdapter | undefined
  readonly nativePublish:
    | ((topic: string, data: string | ArrayBufferView | ArrayBuffer) => void)
    | undefined
  readonly maxBodyBytes: number
  readonly protoPoisoning: "reject" | "strip" | "ignore"
  readonly maxJsonDepth: number
  readonly rejectMethodOverride: boolean
  readonly formOrigins: FormOrigins | undefined
  readonly validateHost: boolean
  readonly normalizeTarget: boolean
  readonly wsMaxPayloadBytes: number
  readonly requestTimeoutMs: number
  readonly wsUpgradeTimeoutMs: number
  readonly responseContractRuntime: ResponseContractRuntime | undefined
  readonly clientIpTrust: ClientIpTrust | undefined
  readonly acceptInboundDeadlines: boolean
  readonly deadlineAdmissionOptions: DeadlineAdmissionOptions
  readonly fetchMounts: FetchMount<EnvOf<Ctx>>[]
  readonly preRouteMountCount: number
  readonly capacityGate: AdmissionController | undefined
  readonly onCapabilityUse: ((event: CapabilityUseEvent) => void) | undefined
  readonly capabilityInterceptors: RegisteredCapabilityInterceptor[]
  readonly capabilityObservers: EffectLifecycleObserver[]
  readonly effectLedgerRuntime: EffectLedgerRuntime | undefined
  readonly idempotencyRuntime: IdempotencyRuntime | undefined
  readonly notFoundLane: NotFoundLane | undefined
  readonly wsRuntime: WsRuntime | undefined
  readonly logger: Logger
  readonly errorLogDetail: "full" | "message" | "none"
  readonly defaultOnValidationError?: RouteSchema["onValidationError"]
  readonly derives: readonly RawDerive[]
  readonly authStages: readonly RawAuthStage[]
  readonly decorations: Record<string, unknown>
  readonly beforeHandleHooks: readonly RawBeforeHandle[]
  readonly afterHandleHooks: readonly RawAfterHandle[]
  readonly onErrorHooks: readonly RawErrorHandler[]
  readonly aroundHooks: readonly RawAround[]
  readonly onRequestHooks: readonly RawOnRequest[]
  readonly onNodeRequestHooks: ReadonlyArray<NodeRequestHook | undefined>
  readonly nodeRequestHooksComplete: boolean
  readonly bunNativeRequestHooksSafe: boolean
  readonly onResponseHooks: readonly RawOnResponse[]
  readonly onNodeResponseHooks: ReadonlyArray<NodeResponseHook | undefined>
  readonly nodeResponseHooksComplete: boolean
  readonly bunNativeResponseHeadersOnly: boolean
  readonly hasRawNodeResponseHook: boolean
  readonly onResponseFinalizedHooks: readonly RawOnResponseFinalized[]
  readonly staticResponseHeaders: StaticResponseHeaders | undefined
  readonly wrapWebResponse: (response: Response | ResponseResult) => Response
  readonly webResponseTimeout: () => Response
  readonly responseBodyTag: ResponseBodyOwner | undefined
  readonly renderBodyAnchor: RawOnResponse | undefined
  readonly finalizeResponse: RouteFinalize<Response>
  readonly responseRequests: WeakMap<Request, Request>
  wsHookedPasses: WeakMap<object, Request> | undefined
  readonly responseSources: WeakMap<object, Request>
  readonly nodeContexts: WeakMap<object, NodeRequestContext>
  readonly activeAssurance: AssuranceDeclaration[]
  readonly globalAssurance: AssuranceDeclaration[]
  mountsTakeUpgrades(): boolean
}
