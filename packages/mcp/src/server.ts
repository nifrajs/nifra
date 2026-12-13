/**
 * `createMcpServer` - assemble a mountable MCP server for a nifra app, with MCP Apps (`ui://`) widgets.
 *
 * Pass tools (ideally from {@link ./tool.ts | defineMcpTool}) and widgets (from {@link ./widget.ts |
 * defineMcpWidget}); the widgets' resources are registered and the `io.modelcontextprotocol/ui` capability
 * is advertised automatically. Mount it in a nifra backend by handing the raw request to {@link McpServer.fetch}:
 *
 * ```ts
 * import { method } from "@nifrajs/core/methods"
 *
 * const mcp = createMcpServer({ name: "orders", version: "1.0.0", tools, widgets })
 * export const backend = server().use(
 *   method(["GET", "POST", "OPTIONS"], "/mcp", (c) => mcp.fetch(c.req)),
 * )
 * ```
 *
 * Route `OPTIONS` too: a cross-origin browser client sends a CORS preflight before its first POST, and
 * the server's own `allowAnyOrigin` / `allowedOrigins` policy answers it. Without that route the
 * preflight gets a 405 and the browser never sends the POST.
 *
 * {@link McpServer.handle} dispatches a single JSON-RPC message directly (for headless verification / tests).
 *
 * SECURITY: this has NO built-in authentication - once mounted, every tool is callable by anyone who can
 * reach the route. Browser access is same-origin by default; set `allowAnyOrigin: true` only for a
 * secret-free public server. Same-origin does not stop DNS rebinding: a server on localhost or a
 * private network should also set `allowedHosts`. If any tool mutates state or returns private data, gate the route yourself
 * (check an `Authorization` header / session in the nifra handler before calling `mcp.fetch`).
 */

import { type McpHttpOptions, respondMcpHttp } from "./http.ts"
import {
  handleRpc,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpPrompt,
  type McpProtocolState,
  type McpResource,
  type McpServerFeatures,
  type McpTool,
  UI_MIME,
} from "./protocol.ts"
import type { McpWidget } from "./widget.ts"

export interface CreateMcpServerOptions {
  readonly name: string
  readonly version: string
  readonly tools?: readonly McpTool[]
  /** MCP Apps widgets - their resources are registered and the UI capability is advertised. */
  readonly widgets?: readonly McpWidget[]
  /** Extra (non-widget) resources to expose. */
  readonly resources?: readonly McpResource[]
  readonly prompts?: readonly McpPrompt[]
  /** GET health-page text. */
  readonly health?: string
  /** Max JSON-RPC body size in bytes (default 1 MB). */
  readonly maxBodyBytes?: number
  /** Max serialized JSON-RPC response or SSE frame size (default 1 MB). */
  readonly maxResponseBytes?: number
  /** Max bytes an SSE stream queues for a client that is not reading (default 4 MiB). */
  readonly maxPendingBytes?: number
  /** Natural-language guidance for LLMs, surfaced in the modern `server/discover` result (2026-07-28). */
  readonly instructions?: string
  /** Explicitly allow browser clients from any origin. Omit for the secure same-origin default. */
  readonly allowAnyOrigin?: boolean
  /** Origin allowlist for the DNS-rebinding guard. Set it to permit exact cross-origin clients. */
  readonly allowedOrigins?: readonly string[]
  /** Host allowlist; set it for a server on localhost or a private network. See {@link McpHttpOptions}. */
  readonly allowedHosts?: readonly string[]
  /** Shared state for one authenticated MCP session; prefer `resolveState` for multi-session hosts. */
  readonly state?: McpProtocolState
  /** Resolve a session-scoped request registry after per-message authorization. */
  readonly resolveState?: McpHttpOptions["resolveState"]
  /**
   * Per-message authorization, applied after the message parses and before any tool runs. Return
   * `false` to answer 403 with a JSON-RPC `unauthorized` error (`MCP_ERROR.UNAUTHORIZED`) and no result.
   *
   * This is the seam for "this caller may list tools but may not call the write ones" - the HTTP
   * layer above only sees one opaque POST, so a route guard cannot make that distinction.
   * `fetch(request, { authorizeMessage })` overrides it per request when the decision depends on
   * something the surrounding handler resolved (a session, a tenant). With it set, a GET for the
   * server-message stream is answered `405`, since that stream has no message to authorize.
   */
  readonly authorizeMessage?: (
    message: JsonRpcRequest,
    request: Request,
  ) => boolean | Promise<boolean>
}

export interface McpServer {
  readonly tools: McpTool[]
  readonly features: McpServerFeatures
  readonly serverInfo: { name: string; version: string }
  /** Web `fetch` handler - mount for `POST`, `GET` and `OPTIONS` at `/mcp` (GET is a health page,
   * OPTIONS the CORS preflight). */
  fetch(
    request: Request,
    overrides?: Pick<McpHttpOptions, "authorizeMessage" | "state" | "resolveState">,
  ): Promise<Response>
  /** Dispatch one JSON-RPC message directly (no HTTP) - for headless verification and unit tests. */
  handle(message: JsonRpcRequest): Promise<JsonRpcResponse | null>
  /**
   * Release server-owned resources, when the implementation has any (for example a database worker).
   * Calling it more than once is safe. The base MCP server has nothing to release and omits this hook.
   */
  readonly close?: () => Promise<void>
}

export function createMcpServer(opts: CreateMcpServerOptions): McpServer {
  const tools = [...(opts.tools ?? [])]
  const widgets = opts.widgets ?? []
  // Widget resources first (a widget is discovered through its tool's _meta, but listing it is harmless
  // and lets a host fetch it via resources/read).
  const resources: McpResource[] = [...widgets.map((w) => w.resource), ...(opts.resources ?? [])]
  const serverInfo = { name: opts.name, version: opts.version }
  const features: {
    resources?: readonly McpResource[]
    prompts?: readonly McpPrompt[]
    ui?: { readonly mimeTypes: readonly string[] }
    instructions?: string
  } = {}
  if (resources.length > 0) features.resources = resources
  if (opts.prompts !== undefined) features.prompts = opts.prompts
  if (widgets.length > 0) features.ui = { mimeTypes: [UI_MIME] }
  if (opts.instructions !== undefined) features.instructions = opts.instructions
  return {
    tools,
    features,
    serverInfo,
    fetch: (request, overrides) => {
      const httpOpts: {
        features: McpServerFeatures
        health?: string
        maxBodyBytes?: number
        maxResponseBytes?: number
        maxPendingBytes?: number
        allowAnyOrigin?: boolean
        allowedOrigins?: readonly string[]
        allowedHosts?: readonly string[]
        state?: McpProtocolState
        resolveState?: NonNullable<McpHttpOptions["resolveState"]>
        authorizeMessage?: NonNullable<McpHttpOptions["authorizeMessage"]>
      } = { features }
      if (opts.health !== undefined) httpOpts.health = opts.health
      if (opts.maxBodyBytes !== undefined) httpOpts.maxBodyBytes = opts.maxBodyBytes
      if (opts.maxResponseBytes !== undefined) httpOpts.maxResponseBytes = opts.maxResponseBytes
      if (opts.maxPendingBytes !== undefined) httpOpts.maxPendingBytes = opts.maxPendingBytes
      if (opts.allowAnyOrigin === true) httpOpts.allowAnyOrigin = true
      if (opts.allowedOrigins !== undefined) httpOpts.allowedOrigins = opts.allowedOrigins
      if (opts.allowedHosts !== undefined) httpOpts.allowedHosts = opts.allowedHosts
      if (opts.state !== undefined) httpOpts.state = opts.state
      if (opts.resolveState !== undefined) httpOpts.resolveState = opts.resolveState
      if (opts.authorizeMessage !== undefined) httpOpts.authorizeMessage = opts.authorizeMessage
      if (overrides?.authorizeMessage !== undefined) {
        httpOpts.authorizeMessage = overrides.authorizeMessage
      }
      if (overrides?.state !== undefined) httpOpts.state = overrides.state
      if (overrides?.resolveState !== undefined) httpOpts.resolveState = overrides.resolveState
      return respondMcpHttp(request, tools, serverInfo, httpOpts)
    },
    handle: (message) => {
      const rpcOpts: { state?: McpProtocolState } = {}
      if (opts.state !== undefined) rpcOpts.state = opts.state
      return handleRpc(message, tools, serverInfo, features, rpcOpts)
    },
  }
}
