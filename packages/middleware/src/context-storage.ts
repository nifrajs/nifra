import { AsyncLocalStorage } from "node:async_hooks"
import type { Context } from "@nifrajs/core/server"
import type {
  PortableMiddleware as Middleware,
  PortableContext,
} from "@nifrajs/kit/server/portable"

// Created on first use: a module with no top-level work is dropped from a bundle that imports it
// without calling it, which is how a partially prerendered shell's import check tells the two apart.
let storage: AsyncLocalStorage<PortableContext> | undefined

/**
 * Store the current nifra `Context` in `AsyncLocalStorage` for helpers that run away from the handler
 * argument, e.g. repository/logger functions called deep in the stack.
 *
 * Import from `@nifrajs/middleware/context-storage` so ordinary `@nifrajs/middleware` imports stay
 * node-compat-free on edge runtimes. The runtime must support `node:async_hooks` AsyncLocalStorage.
 */
export function contextStorage(): Middleware {
  return {
    name: "context-storage",
    around(context, next) {
      storage ??= new AsyncLocalStorage<PortableContext>()
      return storage.run(context, next)
    },
  }
}

/** Return the current request context, or throw when no context-storage wrapper is active.
 *
 * On `@nifrajs/edge`, pass `PortableContext` from `@nifrajs/middleware`: the default is core's context,
 * which has methods edge's does not.
 */
export function getContext<C extends PortableContext = Context>(): C {
  const context = tryGetContext<C>()
  if (context === undefined) {
    throw new Error(
      "contextStorage: no active context. Add app.use(contextStorage()) before the route and call getContext() during that request. A partially prerendered shell is built outside every request: read the request in a dynamic boundary's loader instead.",
    )
  }
  return context
}

/** Return the current request context, or `undefined` outside a context-storage request. */
export function tryGetContext<C extends PortableContext = Context>(): C | undefined {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: callers narrow the active request context to their derived C shape.
  return storage?.getStore() as C | undefined
}
