import type { AssuranceEvidence } from "../../internal/route-assurance.ts"
import type { RouteMethod } from "../../router/router.ts"
import type { RouteSchema } from "../context.ts"
import type { MaybePromise } from "../request-types.ts"

/**
 * MCP tool safety hints, surfaced in `tools/list`, that tell an agent how risky a `.tool()` call is - so it
 * can decide whether to auto-invoke or confirm first. All optional; an omitted hint means "unknown". Mirrors
 * the MCP spec's tool `annotations`.
 */
export interface ToolAnnotations {
  /** Human-readable display title for the tool, distinct from the machine `name`. */
  readonly title?: string
  /** The tool does not modify its environment (a pure read). */
  readonly readOnlyHint?: boolean
  /** The tool may perform destructive updates - only meaningful when `readOnlyHint` is not `true`. */
  readonly destructiveHint?: boolean
  /** Repeated calls with the same arguments have no additional effect beyond the first. */
  readonly idempotentHint?: boolean
  /** The tool interacts with external entities (an "open world" beyond this server). */
  readonly openWorldHint?: boolean
}

/**
 * A registered route's public descriptor - method, path, and input schemas. The
 * router trie discards the original patterns, so this flat list is what lets tools
 * (e.g. `toOpenAPI`) enumerate routes after registration.
 */
export interface RouteDescriptor {
  readonly method: RouteMethod
  readonly path: string
  readonly schema: RouteSchema | undefined
  /** Runtime response-contract mode captured when this route was registered. */
  readonly responseContract?: "warn" | "enforce"
  /** Effective enforcement evidence, populated only during reflection/introspection. */
  readonly assurance?: readonly AssuranceEvidence[]
  /** Normalized declared effect tokens, populated only when the route declares any. */
  readonly capabilities?: readonly string[]
  /** Set when the route is a declared dynamic route family (`schema.family`). */
  readonly family?: boolean
  readonly tool?: {
    readonly name: string
    readonly description: string
    readonly annotations?: ToolAnnotations
  }
}

/** A message in an MCP prompt's rendered output (see {@link Server.prompt}). */
export interface PromptMessage {
  readonly role: "user" | "assistant"
  readonly content: { readonly type: "text"; readonly text: string }
}

/** One declared argument of an MCP prompt, surfaced in `prompts/list`. */
export interface PromptArgument {
  readonly name: string
  readonly description?: string
  readonly required?: boolean
}

/** An app-declared MCP resource - read-only data an agent can fetch through `nifra mcp`. */
export interface McpResourceDescriptor {
  readonly uri: string
  readonly name: string
  readonly description?: string
  readonly mimeType?: string
  readonly read: () => MaybePromise<string | { readonly text: string; readonly mimeType?: string }>
}

/** An app-declared MCP prompt - a reusable prompt template an agent can fetch through `nifra mcp`. */
export interface McpPromptDescriptor {
  readonly name: string
  readonly description: string
  readonly arguments?: readonly PromptArgument[]
  readonly handler: (args: Record<string, string>) => MaybePromise<readonly PromptMessage[]>
}
