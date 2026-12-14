import { FrameworkError } from "../errors.ts"
import type { StandardSchemaV1 } from "../schema/standard.ts"
import type { McpRuntime } from "./mcp-hook.ts"
import type { SseRuntime } from "./sse-hook.ts"
import type { WebSocketUpgradeOutcome } from "./websocket.ts"
import type { WsRuntime } from "./ws-hook.ts"
export const WS_PASS: WebSocketUpgradeOutcome = { kind: "pass" }
export const DEFAULT_WS_UPGRADE_TIMEOUT_MS = 10_000
export function requireWsRuntime(runtime: WsRuntime | undefined): WsRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "WS_RUNTIME_MISSING",
      "app.ws() needs the WebSocket runtime, which ships as an opt-in plugin so no-WebSocket apps stay lean. Add `.use(websocket())` from `@nifrajs/core/ws` before declaring WS routes.",
    )
  }
  return runtime
}
export type SseMethodOf<S> = S extends { readonly body: StandardSchemaV1 } ? "POST" : "GET"
export function requireSseRuntime(runtime: SseRuntime | undefined): SseRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "SSE_RUNTIME_MISSING",
      "app.sse() needs the streaming runtime, which ships as a subpath so non-SSE apps stay lean. Add `.use(streaming())` (from `@nifrajs/core/sse`) at your server setup.",
    )
  }
  return runtime
}
export function requireMcpRuntime(runtime: McpRuntime | undefined): McpRuntime {
  if (runtime === undefined) {
    throw new FrameworkError(
      "MCP_RUNTIME_MISSING",
      "MCP declarations ship as an opt-in runtime so ordinary HTTP apps stay lean. Add `.use(mcp())` (from `@nifrajs/core/mcp`) at your server setup.",
    )
  }
  return runtime
}
