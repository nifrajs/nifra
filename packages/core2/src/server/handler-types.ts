import type {
  HandlerResult,
  ResponseResult,
  StatusResponse,
} from "@nifrajs/kit/server/runtime-core"
import type { InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { Context, RouteSchema } from "./context.ts"
import type { MaybePromise } from "./request-types.ts"
import type { EmptyContext } from "./runtime-config.ts"
export type ResponseOf<S extends RouteSchema> = S extends {
  response: infer R extends StandardSchemaV1
}
  ? InferOutput<R> | Response | ResponseResult
  : HandlerResult
export type StatusResponseOf<T> = T extends StatusResponse<number, unknown> ? T : never
export type ContextExtensionPart<T> = T extends object ? T : EmptyContext
export type ContextExtensionOf<T> = [Exclude<Awaited<T>, Response | ResponseResult>] extends [never]
  ? EmptyContext
  : ContextExtensionPart<Exclude<Awaited<T>, Response | ResponseResult>>
export type HookOutputOf<T> = unknown extends Awaited<T> ? never : Exclude<Awaited<T>, void>
export type ReturnOfHookField<M, K extends PropertyKey> = M extends {
  readonly [P in K]?: infer F
}
  ? F extends (...args: never[]) => infer R
    ? HookOutputOf<R>
    : never
  : never
export type MiddlewareOutputOf<M> =
  | ReturnOfHookField<M, "beforeHandle">
  | ReturnOfHookField<M, "afterHandle">
  | ReturnOfHookField<M, "onError">
  | ReturnOfHookField<M, "around">
export type Handler<
  Path extends string,
  S extends RouteSchema = RouteSchema,
  Ctx = EmptyContext,
> = (ctx: Context<Path, S> & Ctx) => MaybePromise<ResponseOf<S>>
