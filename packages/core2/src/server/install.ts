import { NODE_BRIDGE_MARKER_KEYS } from "./bridge-markers.ts"

/** Install the idempotency runtime on a server (called by the `idempotency()` plugin). */
export const INSTALL_IDEMPOTENCY: unique symbol = Symbol.for("@nifrajs/core/install-idempotency")

/** Install the effect-ledger runtime on a server (called by the `effectLedger()` plugin). */
export const INSTALL_EFFECT_LEDGER: unique symbol = Symbol.for(
  "@nifrajs/core/install-effect-ledger",
)

/** Install the MCP runtime on a server (called by the `mcp()` plugin). */
export const INSTALL_MCP: unique symbol = Symbol.for("@nifrajs/core/install-mcp")

/** Install the SSE streaming runtime on a server (called by the `sse()` plugin). */
export const INSTALL_SSE: unique symbol = Symbol.for("@nifrajs/core/install-sse")

/** Install the Node-direct renderer on a server (called by the `nodeDirect()` plugin). */
export const INSTALL_NODE_DIRECT: unique symbol = Symbol.for("@nifrajs/core/install-node-direct")

/** Log an error an adapter caught past `fetch`, through the app's own logger. */
export const REPORT_ERROR: unique symbol = Symbol.for("@nifrajs/core/report-error")

/** Install the not-found lane on a server (called by the `notFound()` plugin). */
export const INSTALL_NOT_FOUND: unique symbol = Symbol.for("@nifrajs/core/install-not-found")

/** Install the WebSocket runtime on a server (called by the `websocket()` plugin). */
export const INSTALL_WS: unique symbol = Symbol.for("@nifrajs/core/install-ws")

/** Read the installed WebSocket runtime when a server is composed into another server. */
export const GET_WS_RUNTIME: unique symbol = Symbol.for("@nifrajs/core/get-ws-runtime")

/** Install the response-contract runtime on a server (called by the `responseContract()` plugin). */
export const INSTALL_RESPONSE_CONTRACT: unique symbol = Symbol.for(
  "@nifrajs/core/install-response-contract",
)

/** Install the response-observer adapters on a server. */
export const INSTALL_RESPONSE_OBSERVER: unique symbol = Symbol.for(
  "@nifrajs/core/install-response-observer",
)

/** Resolve a native mount for an adapter that can keep the request on its own stream lane. */
export const RESOLVE_NODE_MOUNT: unique symbol = Symbol.for(
  NODE_BRIDGE_MARKER_KEYS.resolveNodeMount,
)

/** Run a server's `onStopping` or `onStop` hooks; see `Server.stop()`. */
export const SERVER_LIFECYCLE: unique symbol = Symbol.for("@nifrajs/core/server-lifecycle")

/** Marker on a mounted handler that knows how to serve a native Node request/response. */
export const NODE_NATIVE_MOUNT: unique symbol = Symbol.for("@nifrajs/core/node-native-mount")
