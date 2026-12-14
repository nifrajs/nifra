import type { ResponseResult } from "@nifrajs/kit/server/runtime-core"
import type { NodeServeOutcome } from "./node-response.ts"
import type { CtxSet } from "./request-types.ts"

export {
  type NodeRequestContext,
  type NodeRequestHook,
  type NodeResponseBodyHook,
  type NodeResponseContext,
  type NodeResponseHook,
  type RenderBodyHook,
  type RenderHeadersView,
  type ResponseBodyHook,
  type ResponseBodyReplacement,
  type ResponseHeadersHook,
  type ResponseHeadersView,
  recordHeadersView,
} from "@nifrajs/kit/response-observer"

export interface NodeOutcomeRuntime {
  toOutcome(result: unknown, set: CtxSet): NodeServeOutcome
  /** Materialize a buffered outcome for a Web response hook without losing its direct-write marker. */
  toResponse(outcome: NodeServeOutcome): Response
  fromResponse(response: Response | ResponseResult): NodeServeOutcome
  timeout(): NodeServeOutcome
  /** The `Content-Type` this runtime's json render writes implicitly. The native hook walk
   * materializes it into the hook-visible header record so a body hook's content-type checks see
   * what will actually ship (the writer's own value - the wire is unchanged). */
  readonly jsonContentType?: string
}
