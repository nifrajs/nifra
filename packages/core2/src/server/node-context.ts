import type { NodeRequestContext } from "./node-outcome-hook.ts"
import type { RequestSource } from "./request-types.ts"
import type { RunnerHost } from "./runner-host.ts"
import { requestOf } from "./runtime-core.ts"

export function takeResponseRequest<Ctx>(state: RunnerHost<Ctx>, source: RequestSource): Request {
  const tracked = state.responseSources.get(source)
  if (tracked !== undefined) {
    state.responseSources.delete(source)
    const rewritten = state.responseRequests.get(tracked)
    if (rewritten !== undefined) {
      state.responseRequests.delete(tracked)
      return rewritten
    }
    return tracked
  }
  const request = requestOf(source)
  const rewritten = state.responseRequests.get(request)
  if (rewritten === undefined) return request
  state.responseRequests.delete(request)
  return rewritten
}

/**
 * The NodeRequestContext for a source, MEMOIZED per source so the request twins and the response
 * twins receive the exact same object within one request - that identity is the documented
 * contract stateful twins key their WeakMaps on. An adapter source (which already speaks the
 * interface) is returned as-is; a plain `Request` source (a direct `resolveNode` caller) gets one
 * cached wrapper.
 */
export function nodeRequestContextOf<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
): NodeRequestContext {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Only the direct Node request source implements the lazy header accessor.
  if (source.header !== undefined) return source as NodeRequestContext
  let context = state.nodeContexts.get(source)
  if (context === undefined) {
    const request = requestOf(source)
    context = {
      method: request.method,
      url: request.url,
      header: (name) => request.headers.get(name),
    }
    state.nodeContexts.set(source, context)
  }
  return context
}

/** Preserve the request visible to generic onRequest hooks for paired native response hooks. */
export function takeNodeResponseRequest<Ctx>(
  state: RunnerHost<Ctx>,
  source: RequestSource,
): NodeRequestContext {
  const tracked = state.responseSources.get(source)
  if (tracked !== undefined) {
    state.responseSources.delete(source)
    const rewritten = state.responseRequests.get(tracked)
    if (rewritten !== undefined) {
      state.responseRequests.delete(tracked)
      return {
        method: rewritten.method,
        url: rewritten.url,
        header: (name) => rewritten.headers.get(name),
      }
    }
    return {
      method: tracked.method,
      url: tracked.url,
      header: (name) => tracked.headers.get(name),
    }
  }
  return nodeRequestContextOf(state, source)
}
