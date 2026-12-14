import type { FusedHooks, FusedWebStart } from "./fused-validation.ts"
import type { MaybePromise, RawContext } from "./request-types.ts"
import { fusedWebRouteFail, respondHooks } from "./route-errors.ts"
import type { RunnerHost } from "./runner-host.ts"
import { isResponseResult } from "./runtime-core.ts"

// Cache by the phases present. Synchronous loops stay on one stack even for long chains.
export function fusedWebStages<Ctx>(
  state: RunnerHost<Ctx>,
  hasDerives: boolean,
  hasBefores: boolean,
  hasAfters: boolean,
): FusedWebStart {
  type Stage = (ctx: RawContext, route: FusedHooks, index: number) => MaybePromise<Response>
  type AfterStage = (
    result: unknown,
    ctx: RawContext,
    route: FusedHooks,
    index: number,
  ) => MaybePromise<Response>
  let runAfter: AfterStage
  if (!hasAfters) {
    runAfter = (result, ctx, route) =>
      respondHooks(state, result, ctx, route, state.onResponseHooks.length === 0)
  } else {
    runAfter = (result, ctx, route, index) => {
      const lastAfter = route.afters.length - 1
      for (;;) {
        let transformed: unknown
        try {
          transformed = route.afters[index]!(result, ctx)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (transformed instanceof Promise) {
          return transformed.then(
            (value) =>
              index < lastAfter
                ? runAfter(value, ctx, route, index + 1)
                : respondHooks(state, value, ctx, route, state.onResponseHooks.length === 0),
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (index === lastAfter) {
          return respondHooks(state, transformed, ctx, route, state.onResponseHooks.length === 0)
        }
        result = transformed
        index++
      }
    }
  }
  const runHandler: Stage = (ctx, route) => {
    let result: unknown
    try {
      result = route.handler(ctx)
    } catch (err) {
      return fusedWebRouteFail(state, err, ctx, route)
    }
    if (result instanceof Promise) {
      return result.then(
        (value) => runAfter(value, ctx, route, 0),
        (err) => fusedWebRouteFail(state, err, ctx, route),
      )
    }
    return runAfter(result, ctx, route, 0)
  }
  let runBefore: Stage
  if (!hasBefores) {
    runBefore = runHandler
  } else {
    runBefore = (ctx, route, index) => {
      const lastBefore = route.befores.length - 1
      for (;;) {
        let early: unknown
        try {
          early = route.befores[index]!(ctx)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (early instanceof Promise) {
          return early.then(
            (settled) => {
              if (settled !== undefined) return respondHooks(state, settled, ctx, route)
              return index < lastBefore
                ? runBefore(ctx, route, index + 1)
                : runHandler(ctx, route, 0)
            },
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (early !== undefined) return respondHooks(state, early, ctx, route)
        if (index === lastBefore) return runHandler(ctx, route, 0)
        index++
      }
    }
  }
  let runDerive: Stage
  if (!hasDerives) {
    runDerive = runBefore
  } else {
    runDerive = (ctx, route, index) => {
      const lastDerive = route.derives.length - 1
      for (;;) {
        let derived: unknown
        try {
          derived = route.derives[index]!(ctx)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (derived instanceof Promise) {
          return derived.then(
            (settled) => {
              if (isResponseResult(settled) || settled instanceof Response) {
                return respondHooks(state, settled, ctx, route)
              }
              try {
                Object.assign(ctx, settled)
              } catch (err) {
                return fusedWebRouteFail(state, err, ctx, route)
              }
              return index < lastDerive
                ? runDerive(ctx, route, index + 1)
                : runBefore(ctx, route, 0)
            },
            (err) => fusedWebRouteFail(state, err, ctx, route),
          )
        }
        if (isResponseResult(derived) || derived instanceof Response) {
          return respondHooks(state, derived, ctx, route)
        }
        try {
          Object.assign(ctx, derived)
        } catch (err) {
          return fusedWebRouteFail(state, err, ctx, route)
        }
        if (index === lastDerive) return runBefore(ctx, route, 0)
        index++
      }
    }
  }
  return runDerive
}
