import type {
  HandlerResult,
  ResponseResult,
  STATUS_RESPONSE_TYPE,
  StatusBrand,
} from "@nifrajs/kit/server/runtime-core"
import type { InferOutput, StandardSchemaV1 } from "@nifrajs/kit/standard"
import type { Context, RouteSchema } from "./context.ts"
import type { ExplicitResponses } from "./registry.ts"
import type { MaybePromise } from "./request-types.ts"
import type { EmptyContext } from "./runtime-config.ts"

/** A value with no status brand: a plain body, or a reply whose status types cannot see. */
type Unbranded = { readonly [STATUS_RESPONSE_TYPE]?: never }

/** A branded reply whose body, at each declared status, matches that status's schema. */
type MatchingReply<S extends RouteSchema> = {
  readonly [STATUS_RESPONSE_TYPE]: {
    // Never rejects anything: it is the contextual type that keeps a literal such as
    // `{ code: "not_found" }` passed to `c.json` from widening to `string`.
    readonly body?:
      | ExplicitResponses<S>[keyof ExplicitResponses<S>]
      | NonNullable<unknown>
      | null
      | undefined
    // `object` keeps a reply at an undeclared status from failing the all-optional weak-type check.
    readonly byCode: object & {
      readonly [K in keyof ExplicitResponses<S>]?: readonly [ExplicitResponses<S>[K]]
    }
  }
}

type Replies<S extends RouteSchema> = (Response | ResponseResult) & (Unbranded | MatchingReply<S>)

// biome-ignore lint/suspicious/noConfusingVoidType: a handler with no `return` infers `void`, which must stay accepted.
type PlainBody = string | number | boolean | bigint | symbol | null | undefined | void

/** What a handler may return: the declared `response` body, and replies that agree with `errors`. */
export type ResponseOf<S extends RouteSchema> = S extends {
  response: infer R extends StandardSchemaV1
}
  ? InferOutput<R> | Replies<S>
  : S extends { errors: Record<number, StandardSchemaV1> }
    ? PlainBody | (object & Unbranded & { readonly then?: never }) | Replies<S>
    : HandlerResult
export type StatusResponseOf<T> = T extends StatusBrand<number, unknown> ? T : never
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
