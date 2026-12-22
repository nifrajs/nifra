/** What middleware written for any nifra server may assume: core's `server()` and edge's `full`. */
import type { WebMiddleware } from "./web-hooks.ts"

/** The part of a route's context every server provides. */
export interface PortableContext {
  readonly req: Request
  readonly params: Record<string, string>
}

/** A hook bundle whose hooks read no more than {@link PortableContext}. */
export type PortableMiddleware = WebMiddleware<PortableContext>

declare const PORTABLE: unique symbol

/**
 * Marks a plugin that only uses the hooks every server has, so edge's `use()` accepts one that is
 * otherwise typed against core's server. Type-only: nothing carries it at run time.
 */
export interface PortablePlugin {
  readonly [PORTABLE]: true
}
