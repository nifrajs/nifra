import type {
  InternalHandler,
  RawAfterHandle,
  RawBeforeHandle,
  RawDerive,
  RawErrorHandler,
} from "../internal/route-execution.ts"
import type { StandardResult, StandardSchemaV1 } from "../schema/standard.ts"
import type { RouteSchema } from "./context.ts"
import { declaredHeaderNames, declaredHeaders, headerObjectOf } from "./headers.ts"
import { queryObjectOf } from "./query.ts"
import type { CtxSet, MaybePromise, RawContext, RequestSource } from "./request-types.ts"
import {
  CONTEXT_SEARCH,
  CONTEXT_SET,
  EMPTY_RESPONSE_CONTROLS,
  type ResponseResult,
} from "./runtime-core.ts"
import { CONTEXTLESS_ARROW, functionToString } from "./runtime-flags.ts"
import { plainValidationError } from "./validation.ts"
export function responseSet(ctx: RawContext): CtxSet {
  return ctx[CONTEXT_SET]() ?? EMPTY_RESPONSE_CONTROLS
}
export type Finalize<T> = (result: unknown, set: CtxSet, ctx: RawContext) => T
export type Wrap<T> = (response: Response | ResponseResult) => T
export interface FusedHooks {
  readonly handler: InternalHandler
  readonly derives: readonly RawDerive[]
  readonly befores: readonly RawBeforeHandle[]
  readonly afters: readonly RawAfterHandle[]
  readonly errors: readonly RawErrorHandler[]
  readonly decorations: Record<PropertyKey, unknown> | undefined
}
export interface FusedValidationStage {
  readonly schema: StandardSchemaV1
  readonly kind: "headers" | "cookies" | "params" | "query"
  readonly headerNames?: readonly string[] | undefined
}
export type FusedValidationFields = {
  headers: unknown
  cookies: unknown
  params: unknown
  query: unknown
}
export function compileFusedValidationStages(
  schema: RouteSchema | undefined,
): readonly FusedValidationStage[] {
  if (schema === undefined) return []
  const stages: FusedValidationStage[] = []
  if (schema.headers !== undefined) {
    stages.push({
      schema: schema.headers,
      kind: "headers",
      headerNames: declaredHeaderNames(schema.headers),
    })
  }
  if (schema.cookies !== undefined) {
    stages.push({ schema: schema.cookies, kind: "cookies" })
  }
  if (schema.params !== undefined) {
    stages.push({ schema: schema.params, kind: "params" })
  }
  if (schema.query !== undefined) {
    stages.push({ schema: schema.query, kind: "query" })
  }
  return stages
}
export function runFusedValidationStages<T>(
  stages: readonly FusedValidationStage[],
  source: RequestSource,
  ctx: RawContext,
  wrapResponse: Wrap<T>,
  onError: (error: unknown) => MaybePromise<T>,
  next: () => MaybePromise<T>,
  startIndex = 0,
): MaybePromise<T> {
  if (stages.length === 0) return next()
  const validationContext: FusedValidationFields = ctx
  for (let index = startIndex; index < stages.length; index++) {
    const stage = stages[index]!
    let validation: StandardResult<unknown> | Promise<StandardResult<unknown>>
    try {
      const input =
        stage.kind === "headers"
          ? stage.headerNames === undefined
            ? headerObjectOf(source.headers)
            : declaredHeaders(source.headers, stage.headerNames)
          : stage.kind === "cookies"
            ? ctx.cookies
            : stage.kind === "params"
              ? ctx.params
              : queryObjectOf(ctx[CONTEXT_SEARCH])
      validation = stage.schema["~standard"].validate(input)
    } catch (error) {
      return onError(error)
    }
    if (validation instanceof Promise) {
      return validation.then((result) => {
        if (result.issues !== undefined) return wrapResponse(plainValidationError(result.issues))
        try {
          validationContext[stage.kind] = result.value
        } catch (error) {
          return onError(error)
        }
        return runFusedValidationStages(stages, source, ctx, wrapResponse, onError, next, index + 1)
      }, onError)
    }
    if (validation.issues !== undefined)
      return wrapResponse(plainValidationError(validation.issues))
    try {
      validationContext[stage.kind] = validation.value
    } catch (error) {
      return onError(error)
    }
  }
  return next()
}
export type FusedWebStart = (
  ctx: RawContext,
  route: FusedHooks,
  index: number,
) => MaybePromise<Response>
export type FusedNodeStart = <T>(
  ctx: RawContext,
  route: FusedHooks,
  finalize: Finalize<T>,
  wrapResponse: Wrap<T>,
  index: number,
) => MaybePromise<T>
export const NO_ERROR_HOOKS: readonly RawErrorHandler[] = []
export const WEB_STAGES = new WeakMap<object, Map<number, FusedWebStart>>()
export const NODE_STAGES = new WeakMap<object, Map<number, FusedNodeStart>>()
export type HookCount = 0 | 1 | 2
export const hookCount = (hooks: readonly object[]): HookCount =>
  hooks.length === 0 ? 0 : hooks.length === 1 ? 1 : 2
export function sharedStages<T>(
  cache: WeakMap<object, Map<number, T>>,
  owner: object,
  route: FusedHooks,
  build: (derives: HookCount, befores: HookCount, afters: HookCount) => T,
): T {
  const derives = hookCount(route.derives)
  const befores = hookCount(route.befores)
  const afters = hookCount(route.afters)
  const key = derives * 9 + befores * 3 + afters
  let chains = cache.get(owner)
  if (chains === undefined) {
    chains = new Map()
    cache.set(owner, chains)
  }
  let stages = chains.get(key)
  if (stages === undefined) {
    stages = build(derives, befores, afters)
    chains.set(key, stages)
  }
  return stages
}
export function isContextlessNoArgArrow(handler: (context: never) => unknown): boolean {
  if (handler.length !== 0) return false
  try {
    return CONTEXTLESS_ARROW.test(functionToString.call(handler))
  } catch {
    return false
  }
}
