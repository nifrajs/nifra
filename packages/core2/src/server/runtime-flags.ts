import type { Platform } from "./context.ts"
import type { MaybePromise, OnRequestResult } from "./request-types.ts"
import type { HandlerResult } from "./runtime-core.ts"
import type { ResponseFinalization } from "./server-types.ts"
export const BUN_NATIVE_REQUEST_SAFE = Symbol.for("@nifrajs/core/bun-native-request-safe")
export const TRUSTED_ORIGINS = Symbol.for("nifra.trustedOrigins")
export type EmptyContext = NonNullable<unknown>
export type EnvOf<Ctx> = Ctx extends { readonly env: infer E } ? E : unknown
export type ContextlessHandler = () => MaybePromise<HandlerResult>
export const functionToString = Function.prototype.toString
export const CONTEXTLESS_ARROW = /^(?:async\s*)?\(\s*\)\s*(?::[\s\S]*?)?=>/
export type ErasedHandler = (ctx: never) => MaybePromise<HandlerResult>
export type RawOnRequest = (req: Request, platform?: Platform) => MaybePromise<OnRequestResult>
export type RawOnResponse = (response: Response, req: Request) => MaybePromise<Response>
export type RawOnResponseFinalized = (
  outcome: ResponseFinalization,
  req: Request,
) => MaybePromise<void>
