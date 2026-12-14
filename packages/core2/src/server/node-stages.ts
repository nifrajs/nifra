import {
  type Finalize,
  type FusedHooks,
  type FusedNodeStart,
  responseSet,
  type Wrap,
} from "./fused-validation.ts"
import type { MaybePromise, RawContext } from "./request-types.ts"
import { fusedFail } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { isResponseResult } from "./runtime-core.ts"

/**
 * The Node-direct twin of `fusedWebStages`: the same chain, finalizing through the caller's
 * own `finalize`, shared by every route with the same hook shape. A terminal `finalize` throw (an
 * unstringifiable handler return on the Node lane) is caught as `finishLifecycleContract` catches it.
 */
export function fusedNodeStages<Ctx>(
  state: RunnerHost<Ctx>,
  hasDerives: boolean,
  hasBefores: boolean,
  hasAfters: boolean,
): FusedNodeStart {
  const finishResult = <T>(
    result: unknown,
    ctx: RawContext,
    route: FusedHooks,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
  ): MaybePromise<T> => {
    try {
      return finalize(result, responseSet(ctx), ctx)
    } catch (err) {
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
  }

  // The stages read the route's hooks, as in the Web builder: a shape creates only the stages it uses,
  // each stage returns the transport-specific outcome type.
  type Stage = <T>(
    ctx: RawContext,
    route: FusedHooks,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
    index: number,
  ) => MaybePromise<T>
  type AfterStage = <T>(
    result: unknown,
    ctx: RawContext,
    route: FusedHooks,
    finalize: Finalize<T>,
    wrapResponse: Wrap<T>,
    index: number,
  ) => MaybePromise<T>

  let runAfter: AfterStage
  if (!hasAfters) {
    runAfter = (result, ctx, route, finalize, wrapResponse) =>
      finishResult(result, ctx, route, finalize, wrapResponse)
  } else {
    runAfter = (result, ctx, route, finalize, wrapResponse, index) => {
      const lastAfter = route.afters.length - 1
      for (;;) {
        let transformed: unknown
        try {
          transformed = route.afters[index]!(result, ctx)
        } catch (err) {
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) =>
              index < lastAfter
                ? runAfter(value, ctx, route, finalize, wrapResponse, index + 1)
                : finishResult(value, ctx, route, finalize, wrapResponse),
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          )
        }
        if (index === lastAfter)
          return finishResult(transformed, ctx, route, finalize, wrapResponse)
        result = transformed
        index++
      }
    }
  }

  const runHandler: Stage = (ctx, route, finalize, wrapResponse) => {
    let result: unknown
    try {
      result = route.handler(ctx)
    } catch (err) {
      return fusedFail(state, err, ctx, route, finalize, wrapResponse)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx, route, finalize, wrapResponse, 0),
        (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
      )
    }
    return runAfter(result, ctx, route, finalize, wrapResponse, 0)
  }

  let runBefore: Stage
  if (!hasBefores) {
    runBefore = runHandler
  } else {
    runBefore = (ctx, route, finalize, wrapResponse, index) => {
      const lastBefore = route.befores.length - 1
      for (;;) {
        let early: unknown
        try {
          early = route.befores[index]!(ctx)
        } catch (err) {
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (early instanceof Promise) {
          return early.then(
            (settled) => {
              if (settled !== undefined)
                return finishResult(settled, ctx, route, finalize, wrapResponse)
              return index < lastBefore
                ? runBefore(ctx, route, finalize, wrapResponse, index + 1)
                : runHandler(ctx, route, finalize, wrapResponse, 0)
            },
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          )
        }
        if (early !== undefined) return finishResult(early, ctx, route, finalize, wrapResponse)
        if (index === lastBefore) return runHandler(ctx, route, finalize, wrapResponse, 0)
        index++
      }
    }
  }

  let runDerive: Stage
  if (!hasDerives) {
    runDerive = runBefore
  } else {
    runDerive = (ctx, route, finalize, wrapResponse, index) => {
      const lastDerive = route.derives.length - 1
      for (;;) {
        let derived: unknown
        try {
          derived = route.derives[index]!(ctx)
        } catch (err) {
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (derived instanceof Promise) {
          return derived.then(
            (settled) => {
              if (isResponseResult(settled) || settled instanceof Response) {
                return finishResult(settled, ctx, route, finalize, wrapResponse)
              }
              try {
                Object.assign(ctx, settled)
              } catch (err) {
                return fusedFail(state, err, ctx, route, finalize, wrapResponse)
              }
              return index < lastDerive
                ? runDerive(ctx, route, finalize, wrapResponse, index + 1)
                : runBefore(ctx, route, finalize, wrapResponse, 0)
            },
            (err) => fusedFail(state, err, ctx, route, finalize, wrapResponse),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return finishResult(derived, ctx, route, finalize, wrapResponse)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return fusedFail(state, err, ctx, route, finalize, wrapResponse)
        }
        if (index === lastDerive) return runBefore(ctx, route, finalize, wrapResponse, 0)
        index++
      }
    }
  }
  return runDerive
}
