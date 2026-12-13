/**
 * The transport core shared by every HTTP host of an MCP server - the dev/docs MCP in `@nifrajs/cli`
 * (`nifra docs-mcp`), the site's edge worker, and a nifra app mounting `POST /mcp` via
 * {@link ./server.ts}. {@link respondMcpHttp} is a plain Web `fetch` handler: POST a JSON-RPC body →
 * JSON-RPC response (or an SSE stream when the client accepts `text/event-stream`); GET is a health page
 * or a cancellable SSE stream; OPTIONS is the CORS preflight. It never throws - a bad body becomes a
 * JSON-RPC parse error. Pass the tools (and optional {@link McpServerFeatures} for resources / prompts /
 * the MCP Apps `ui://` widgets) so each host supplies its own corpus/source behind one core.
 */

import {
  assertTransportByteLimit,
  MAX_TRANSPORT_BYTES,
  parseTransportContentLength,
  readBoundedTransportBytes,
} from "@nifrajs/agent-protocol"
import {
  handleRpc,
  isJsonRpcRequest,
  type JsonRpcNotification,
  type JsonRpcRequest,
  type JsonRpcResponse,
  MCP_ERROR,
  type McpProtocolState,
  type McpServerFeatures,
  type McpTool,
  modernVersionOf,
  rpcError,
} from "./protocol.ts"

// Headers on every response. `access-control-allow-headers` lists the request headers a browser MCP client
// (claude.ai, ChatGPT) actually sends: `mcp-protocol-version` (required per POST since 2025-06-18),
// `mcp-method`/`mcp-name` (the 2026-07-28 request-metadata mirror), `authorization` (OAuth-protected hosts),
// plus `accept`/`last-event-id`. Omit any and the CORS preflight fails, so the connector never loads.
const CORS_BASE: Record<string, string> = {
  "access-control-allow-methods": "POST, GET, OPTIONS",
  "access-control-allow-headers":
    "content-type, authorization, mcp-protocol-version, mcp-session-id, mcp-method, mcp-name, accept, last-event-id",
  "access-control-expose-headers": "mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400",
}

/**
 * Same host, and an Origin scheme equal to or stronger than the request URL's: an `https:` page may reach
 * an `http:` URL (a TLS-terminating proxy in front of the server), never the reverse. Mirrors core's
 * `isSameOriginRequest`; inlined because `@nifrajs/core` is an optional peer of this transport.
 */
function isSameOrigin(origin: string, request: Request): boolean {
  try {
    const from = new URL(origin)
    const own = new URL(request.url)
    if (from.host !== own.host) return false
    if (from.protocol === "https:") return own.protocol === "https:" || own.protocol === "http:"
    if (from.protocol === "http:") return own.protocol === "http:"
    return false
  } catch {
    return false
  }
}

interface HostAuthority {
  readonly hostname: string
  readonly port?: string
}

/** Parse a bare `host[:port]` authority without accepting userinfo, paths, whitespace, or fragments. */
function parseHostAuthority(value: string): HostAuthority | undefined {
  if (value.length === 0 || /[\r\n\s@/?#]/.test(value)) return undefined
  let hostname: string
  let port: string | undefined
  if (value.startsWith("[")) {
    const close = value.indexOf("]")
    if (close === -1) return undefined
    const address = value.slice(1, close)
    if (address.length === 0 || !/^[0-9a-f:.%]+$/i.test(address)) return undefined
    hostname = `[${address.toLowerCase()}]`
    const rest = value.slice(close + 1)
    if (rest !== "") {
      if (!rest.startsWith(":")) return undefined
      port = rest.slice(1)
    }
  } else {
    const colon = value.indexOf(":")
    if (colon === -1) {
      hostname = value.toLowerCase()
    } else {
      if (value.indexOf(":", colon + 1) !== -1) return undefined
      hostname = value.slice(0, colon).toLowerCase()
      port = value.slice(colon + 1)
    }
    if (hostname.length === 0 || !/^[a-z0-9.-]+$/.test(hostname)) return undefined
  }
  if (port !== undefined) {
    if (!/^\d{1,5}$/.test(port)) return undefined
    const numeric = Number(port)
    if (!Number.isSafeInteger(numeric) || numeric > 65_535) return undefined
    port = String(numeric)
  }
  return port === undefined ? { hostname } : { hostname, port }
}

function defaultPort(protocol: string): string | undefined {
  if (protocol === "http:") return "80"
  if (protocol === "https:") return "443"
  return undefined
}

/**
 * The Host guard. Prefer the inbound Host header: an adapter may deliberately build `request.url`
 * with a canonical authority, but that must not hide the attacker-controlled Host this guard exists
 * to check. An allowlist entry without a port matches any port; one with a port matches the effective
 * port (so `localhost:80` matches an HTTP URL whose canonical form omits `:80`).
 */
function hostAllowed(request: Request, allowedHosts: readonly string[] | undefined): boolean {
  if (allowedHosts === undefined) return true
  const url = new URL(request.url)
  const actual = parseHostAuthority(request.headers.get("host") ?? url.host)
  if (actual === undefined) return false
  const actualPort = actual.port ?? defaultPort(url.protocol)
  for (const value of allowedHosts) {
    const candidate = parseHostAuthority(value)
    if (candidate === undefined || candidate.hostname !== actual.hostname) continue
    if (candidate.port === undefined || candidate.port === actualPort) return true
  }
  return false
}

/**
 * Resolve the CORS/Origin headers for one request against the host's `allowedOrigins` policy, or `null`
 * when the request's `Origin` is present but not allowed - the caller then answers 403, per the
 * Streamable-HTTP DNS-rebinding rule ("Servers MUST validate the `Origin` header ... respond with 403").
 * The default is same-origin. Public, secret-free servers must explicitly opt into `allowAnyOrigin`.
 */
function corsFor(
  request: Request,
  allowedOrigins: readonly string[] | undefined,
  allowAnyOrigin: boolean,
): Record<string, string> | null {
  if (allowAnyOrigin) return { ...CORS_BASE, "access-control-allow-origin": "*" }
  const origin = request.headers.get("origin")
  // No Origin: curl, server-to-server, or a same-origin browser GET. `allowedHosts` covers the last one.
  if (origin === null) return { ...CORS_BASE, vary: "Origin" }
  if (allowedOrigins?.includes(origin)) {
    return { ...CORS_BASE, "access-control-allow-origin": origin, vary: "Origin" }
  }
  if (allowedOrigins === undefined && isSameOrigin(origin, request)) {
    return { ...CORS_BASE, "access-control-allow-origin": origin, vary: "Origin" }
  }
  return null
}

const DEFAULT_MAX_BODY_BYTES = 1_000_000
const MAX_BODY_BYTES = MAX_TRANSPORT_BYTES
const DEFAULT_MAX_RESPONSE_BYTES = 1_000_000
const MAX_RESPONSE_BYTES = MAX_TRANSPORT_BYTES
const DEFAULT_MAX_PENDING_BYTES = 4 * 1024 * 1024
const TEXT_DECODER = new TextDecoder()
const TEXT_ENCODER = new TextEncoder()
const SSE_CONTENT_TYPE = "text/event-stream; charset=utf-8"
const SSE_KEEP_ALIVE_MS = 15_000
const GET_STREAM_LIFETIME_MS = 5 * 60_000

/** Invalid byte caps make `total > maxBytes` fail open (especially for `NaN`). Reject configuration
 * before any request body is read so MCP cannot silently lose its memory bound. */
function assertByteLimit(value: number): void {
  assertTransportByteLimit(value, { maximum: MAX_BODY_BYTES, label: "MCP maxBodyBytes" })
}

function assertResponseLimit(value: number): void {
  assertTransportByteLimit(value, {
    minimum: 1_024,
    maximum: MAX_RESPONSE_BYTES,
    label: "MCP maxResponseBytes",
  })
}

function assertPendingLimit(value: number): void {
  assertTransportByteLimit(value, {
    minimum: 1_024,
    maximum: MAX_TRANSPORT_BYTES,
    label: "MCP maxPendingBytes",
  })
}

export interface McpHttpOptions {
  /** Maximum JSON-RPC request body size in bytes. Default 1 MB. */
  readonly maxBodyBytes?: number
  /** Maximum serialized JSON-RPC response or SSE frame size. Default 1 MB. */
  readonly maxResponseBytes?: number
  /**
   * Maximum bytes an SSE stream queues for a client that is not reading. Past it the stream is
   * dropped and the tool call it carries is cancelled. Default 4 MiB.
   */
  readonly maxPendingBytes?: number | undefined
  /** Resources / prompts / the MCP Apps UI extension served alongside the tools. */
  readonly features?: McpServerFeatures
  /** Shown on the GET health page so each host can describe itself. */
  readonly health?: string
  /** Explicitly expose a secret-free, unauthenticated server to browser clients from any origin. */
  readonly allowAnyOrigin?: boolean
  /** Origin allowlist for the DNS-rebinding guard. When set, only exact origins are accepted. */
  readonly allowedOrigins?: readonly string[]
  /**
   * Host allowlist - the DNS-rebinding guard for a server on localhost or a private network. A rebound
   * page reaches the server under the attacker's hostname with a matching Origin, so the Origin check
   * alone cannot stop it. Entries are `host[:port]`; without a port they match any port. Every request,
   * with or without an Origin, whose Host is not listed gets 403. Example: `["localhost", "127.0.0.1"]`.
   */
  readonly allowedHosts?: readonly string[]
  /**
   * Shared request registry for one authenticated MCP session. Pass the same state to the
   * request that starts a tool call and its `notifications/cancelled` request. Do not share one
   * state across unrelated callers unless the surrounding authorization boundary makes their
   * request-id namespace exclusive.
   */
  readonly state?: McpProtocolState
  /**
   * Resolve a session-scoped request registry after authorization. This is the preferred seam for
   * multi-user HTTP hosts: bind the returned state to the authenticated caller/session and return
   * `undefined` for stateless requests. A resolver failure fails closed with a generic denial.
   */
  readonly resolveState?: (
    request: Request,
    message: JsonRpcRequest,
  ) => McpProtocolState | undefined | Promise<McpProtocolState | undefined>
  /**
   * Optional authorization, run once per request against the parsed message - after the body has been
   * read under the size cap, so it never costs a second read of the stream. Returning `false` answers
   * `403` with a JSON-RPC error (`MCP_ERROR.UNAUTHORIZED`) and the handler never sees the message.
   * A GET for the server-message stream carries no message to authorize, so with this set it is
   * answered `405` (no stream offered) instead.
   */
  readonly authorizeMessage?: (
    message: JsonRpcRequest,
    request: Request,
  ) => boolean | Promise<boolean>
}

interface EventStreamControl {
  readonly signal: AbortSignal
  readonly closed: Promise<void>
  send(message: JsonRpcNotification | JsonRpcResponse): void
  comment(value?: string): void
  close(): void
}

function acceptsEventStream(request: Request): boolean {
  return (request.headers.get("accept") ?? "").toLowerCase().includes("text/event-stream")
}

function eventStreamResponse(
  request: Request,
  headers: Record<string, string>,
  run: (stream: EventStreamControl) => void | Promise<void>,
  keepAliveMs = 0,
  maxFrameBytes = DEFAULT_MAX_RESPONSE_BYTES,
  maxPendingBytes = DEFAULT_MAX_PENDING_BYTES,
): Response {
  const abortController = new AbortController()
  let closed = false
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined
  let resolveClosed: () => void = () => {}
  const closedPromise = new Promise<void>((resolve) => {
    resolveClosed = resolve
  })
  let onRequestAbort: (() => void) | undefined
  let heartbeat: ReturnType<typeof setInterval> | undefined

  const teardown = (): void => {
    if (heartbeat !== undefined) clearInterval(heartbeat)
    if (request.signal !== undefined && onRequestAbort !== undefined) {
      request.signal.removeEventListener("abort", onRequestAbort)
    }
  }

  const finish = (closeController: boolean): void => {
    if (closed) return
    closed = true
    teardown()
    abortController.abort()
    resolveClosed()
    if (closeController) {
      try {
        controller?.close()
      } catch {
        // The consumer may have canceled the stream between the check and close.
      }
    }
  }

  const writeBytes = (bytes: Uint8Array): void => {
    if (closed) return
    // The queue only shrinks as the runtime writes to the socket, so a backlog past the cap is a
    // client that stopped reading. Erroring the body releases the queue; finishing cancels the call.
    if ((controller?.desiredSize ?? 0) < 0) {
      try {
        controller?.error(new Error("mcp_sse_client_too_slow"))
      } finally {
        finish(false)
      }
      return
    }
    try {
      controller?.enqueue(bytes)
    } catch {
      finish(false)
    }
  }

  const stream: EventStreamControl = {
    signal: abortController.signal,
    closed: closedPromise,
    send(message) {
      const id = "id" in message ? message.id : null
      let payload: string | undefined
      try {
        const serialized = JSON.stringify(message)
        if (typeof serialized === "string") payload = serialized
      } catch {
        payload = undefined
      }
      if (payload !== undefined) {
        const frameBytes = TEXT_ENCODER.encode(`data: ${payload}\n\n`)
        if (frameBytes.byteLength <= maxFrameBytes) {
          writeBytes(frameBytes)
          return
        }
      }
      writeBytes(
        TEXT_ENCODER.encode(
          `data: ${JSON.stringify(rpcError(id ?? null, -32000, "response too large"))}\n\n`,
        ),
      )
    },
    comment(value = "") {
      writeBytes(TEXT_ENCODER.encode(`: ${value.replace(/[\r\n]/g, "")}\n\n`))
    },
    close() {
      finish(true)
    },
  }

  const body = new ReadableStream<Uint8Array>(
    {
      start(nextController) {
        controller = nextController
        if (request.signal.aborted) {
          finish(true)
          return
        }
        onRequestAbort = () => finish(true)
        request.signal.addEventListener("abort", onRequestAbort, { once: true })
        if (keepAliveMs > 0) {
          heartbeat = setInterval(() => stream.comment(), keepAliveMs)
          if (
            typeof heartbeat === "object" &&
            heartbeat !== null &&
            "unref" in heartbeat &&
            typeof heartbeat.unref === "function"
          ) {
            heartbeat.unref()
          }
        }
        void (async () => run(stream))().then(
          () => stream.close(),
          (error: unknown) => {
            if (closed) return
            try {
              controller?.error(error instanceof Error ? error : new Error("mcp_sse_failed"))
            } finally {
              finish(false)
            }
          },
        )
      },
      cancel() {
        finish(false)
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: maxPendingBytes }),
  )

  return new Response(body, {
    status: 200,
    headers: {
      ...headers,
      "content-type": SSE_CONTENT_TYPE,
      "cache-control": "no-cache, no-transform",
      "x-accel-buffering": "no",
    },
  })
}

/** Validate the HTTP envelope before any method-specific access or authorization callback. */
function parseHttpMessage(value: unknown): JsonRpcRequest | undefined {
  return isJsonRpcRequest(value) ? value : undefined
}

function unauthorizedResponse(id: JsonRpcRequest["id"], headers: Record<string, string>): Response {
  return Response.json(rpcError(id ?? null, MCP_ERROR.UNAUTHORIZED, "unauthorized"), {
    status: 403,
    headers,
  })
}

async function readJsonBounded(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; value: unknown } | { ok: false; status: 400 | 413 }> {
  const declared = request.headers.get("content-length")
  if (declared !== null) {
    const length = parseTransportContentLength(declared)
    if (length === undefined) return { ok: false, status: 400 }
    if (length > maxBytes) return { ok: false, status: 413 }
  }

  const body = request.body
  if (body === null) return { ok: false, status: 400 }

  const read = await readBoundedTransportBytes(body, maxBytes)
  if (!read.ok) return { ok: false, status: read.reason === "too-large" ? 413 : 400 }
  try {
    const value: unknown = JSON.parse(TEXT_DECODER.decode(read.bytes))
    return { ok: true, value }
  } catch {
    return { ok: false, status: 400 }
  }
}

function encodeJson(value: unknown, maxBytes: number): string | undefined {
  try {
    const encoded = JSON.stringify(value)
    if (typeof encoded !== "string") return undefined
    if (TEXT_ENCODER.encode(encoded).byteLength > maxBytes) return undefined
    return encoded
  } catch {
    return undefined
  }
}

function boundedJsonResponse(
  response: JsonRpcResponse,
  maxBytes: number,
  status: number,
  headers: Record<string, string>,
): Response {
  const encoded = encodeJson(response, maxBytes)
  if (encoded !== undefined) {
    return new Response(encoded, {
      status,
      headers: { "content-type": "application/json; charset=utf-8", ...headers },
    })
  }
  return Response.json(rpcError(response.id, -32000, "response too large"), { status, headers })
}

const SENTINEL_PREFIX = "=?base64?"
const SENTINEL_SUFFIX = "?="

/** Decode the Streamable-HTTP `=?base64?...?=` header sentinel (used when a name/uri isn't header-safe).
 * A plain value passes through; a malformed sentinel is returned as-is so validation still fails closed. */
function decodeSentinel(value: string | null): string | null {
  if (value === null) return null
  if (!value.startsWith(SENTINEL_PREFIX) || !value.endsWith(SENTINEL_SUFFIX)) return value
  const encoded = value.slice(SENTINEL_PREFIX.length, value.length - SENTINEL_SUFFIX.length)
  try {
    return TEXT_DECODER.decode(Uint8Array.from(atob(encoded), (ch) => ch.charCodeAt(0)))
  } catch {
    return value
  }
}

/** Validate a modern (2026-07-28) request's mirrored headers against its body: `MCP-Protocol-Version`,
 * `Mcp-Method`, and - for name-bearing methods - `Mcp-Name` MUST match, else a `HeaderMismatch` the caller
 * returns as 400. Stops an intermediary from routing on a header while the server acts on a different body. */
function modernHeaderMismatch(
  request: Request,
  message: JsonRpcRequest,
  bodyVersion: string,
): JsonRpcResponse | null {
  const rid = message.id ?? null
  const headerVersion = request.headers.get("mcp-protocol-version")
  if (headerVersion === null || headerVersion !== bodyVersion) {
    return rpcError(
      rid,
      MCP_ERROR.HEADER_MISMATCH,
      "MCP-Protocol-Version header missing or mismatched",
    )
  }
  const method = typeof message.method === "string" ? message.method : ""
  const headerMethod = request.headers.get("mcp-method")
  if (headerMethod === null || headerMethod !== method) {
    return rpcError(rid, MCP_ERROR.HEADER_MISMATCH, "Mcp-Method header missing or mismatched")
  }
  if (method === "tools/call" || method === "resources/read" || method === "prompts/get") {
    const bodyName = method === "resources/read" ? message.params?.uri : message.params?.name
    const headerName = decodeSentinel(request.headers.get("mcp-name"))
    if (headerName === null || typeof bodyName !== "string" || headerName !== bodyName) {
      return rpcError(rid, MCP_ERROR.HEADER_MISMATCH, "Mcp-Name header missing or mismatched")
    }
  }
  return null
}

/** HTTP status for a modern request's dispatch result: 400 for version/header errors, 404 for an unknown
 * method, 200 otherwise (in-band tool errors are ordinary JSON-RPC results and stay 200). */
function modernErrorStatus(response: JsonRpcResponse): number {
  if (!("error" in response)) return 200
  const { code } = response.error
  if (code === MCP_ERROR.UNSUPPORTED_VERSION || code === MCP_ERROR.HEADER_MISMATCH) return 400
  return code === -32601 ? 404 : 200
}

/**
 * Handle one MCP request over HTTP against the given `tools`/`features`. POST a JSON-RPC body → a JSON-RPC
 * response, or an SSE stream carrying progress notifications and the final response when the client
 * accepts `text/event-stream`; GET → a health page or a keep-alive SSE stream that closes after five minutes
 * (`405` when `authorizeMessage` is set); OPTIONS → CORS preflight.
 * Never throws - a bad body becomes a JSON-RPC parse error. Dual-era: a modern (2026-07-28) POST that
 * mirrors its method/name/version into headers is validated against the body before dispatch and gets spec
 * HTTP statuses; legacy requests are served unchanged. The dispatch is the shared, transport-agnostic
 * {@link handleRpc}.
 */
export async function respondMcpHttp(
  request: Request,
  tools: McpTool[],
  serverInfo: { name: string; version: string },
  options: McpHttpOptions = {},
): Promise<Response> {
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  assertByteLimit(maxBodyBytes)
  const maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES
  assertResponseLimit(maxResponseBytes)
  const maxPendingBytes = options.maxPendingBytes ?? DEFAULT_MAX_PENDING_BYTES
  assertPendingLimit(maxPendingBytes)
  if (!hostAllowed(request, options.allowedHosts)) {
    return Response.json(rpcError(null, -32600, "host not allowed"), { status: 403 })
  }
  const cors = corsFor(request, options.allowedOrigins, options.allowAnyOrigin === true)
  if (cors === null) {
    // Origin present but not allowlisted: reject before the body is ever read (DNS-rebinding guard). No
    // `id` (no request parsed) and no CORS headers - a disallowed origin gets nothing to work with.
    return Response.json(rpcError(null, -32600, "origin not allowed"), { status: 403 })
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors })
  if (request.method === "GET") {
    if (acceptsEventStream(request)) {
      // Keep the GET side of Streamable HTTP usable for clients that open a server-message channel. This
      // transport has no durable session store, so the public seam is a cancellable keep-alive stream;
      // request-scoped progress still travels on the POST stream below.
      if (options.authorizeMessage !== undefined) {
        return new Response("method not allowed", {
          status: 405,
          headers: { allow: "POST, GET", ...cors },
        })
      }
      return eventStreamResponse(
        request,
        { allow: "POST, GET", ...cors },
        async (stream) => {
          stream.comment("connected")
          // Nothing is ever sent here, so a bounded lifetime costs a client only a reconnect.
          const lifetime = setTimeout(() => stream.close(), GET_STREAM_LIFETIME_MS)
          await stream.closed
          clearTimeout(lifetime)
        },
        SSE_KEEP_ALIVE_MS,
        maxResponseBytes,
        maxPendingBytes,
      )
    }
    return new Response(
      options.health ??
        "MCP server - POST JSON-RPC 2.0 here (methods: initialize, tools/list, tools/call).",
      { headers: { "content-type": "text/plain; charset=utf-8", ...cors } },
    )
  }
  if (request.method !== "POST") {
    return new Response("method not allowed", {
      status: 405,
      headers: { allow: "POST, GET", ...cors },
    })
  }
  const parsed = await readJsonBounded(request, maxBodyBytes)
  if (!parsed.ok) {
    if (parsed.status === 413) {
      return Response.json(rpcError(null, -32000, "payload too large"), {
        status: 413,
        headers: cors,
      })
    }
    return Response.json(rpcError(null, -32700, "parse error"), { status: 400, headers: cors })
  }
  const message = parseHttpMessage(parsed.value)
  if (message === undefined)
    return Response.json(rpcError(null, -32600, "Invalid Request"), {
      status: 400,
      headers: cors,
    })
  if (options.authorizeMessage !== undefined) {
    let authorized = false
    try {
      authorized = await options.authorizeMessage(message, request)
    } catch {
      // Authorization is an application boundary. Fail closed without reflecting verifier or
      // credential-store diagnostics to an unauthenticated caller.
      return unauthorizedResponse(message.id, cors)
    }
    if (!authorized) {
      return unauthorizedResponse(message.id, cors)
    }
  }
  let state: McpProtocolState | undefined = options.state
  if (options.resolveState !== undefined) {
    try {
      state = await options.resolveState(request, message)
    } catch {
      return unauthorizedResponse(message.id, cors)
    }
  }
  const bodyVersion = modernVersionOf(message.params)
  // Mirror the protocol version back for intermediaries (SHOULD, 2025-06-18+); absent is fine.
  const echoVersion = request.headers.get("mcp-protocol-version")
  const headers = echoVersion !== null ? { ...cors, "mcp-protocol-version": echoVersion } : cors
  if (bodyVersion !== undefined) {
    // Modern request: header/body mirror MUST agree. Reject divergence with 400 before dispatch.
    const headerError = modernHeaderMismatch(request, message, bodyVersion)
    if (headerError !== null) return Response.json(headerError, { status: 400, headers })
  }
  const dispatch = (stream?: EventStreamControl): Promise<JsonRpcResponse | null> => {
    const rpcOptions: {
      state?: McpProtocolState
      signal: AbortSignal
      sendNotification?: (notification: JsonRpcNotification) => void
    } = {
      signal: stream?.signal ?? request.signal,
    }
    if (state !== undefined) rpcOptions.state = state
    if (stream !== undefined) rpcOptions.sendNotification = stream.send
    return handleRpc(message, tools, serverInfo, options.features ?? {}, rpcOptions)
  }
  if (acceptsEventStream(request)) {
    return eventStreamResponse(
      request,
      headers,
      async (stream) => {
        const response = await dispatch(stream)
        if (response !== null) stream.send(response)
        stream.close()
      },
      0,
      maxResponseBytes,
      maxPendingBytes,
    )
  }
  const response = await dispatch()
  // A notification (no id) yields null - acknowledge with 202 Accepted and no body (Streamable-HTTP).
  if (response === null) return new Response(null, { status: 202, headers })
  // Modern requests carry spec HTTP statuses (400 version/header, 404 unknown method); legacy stays 200.
  const status = bodyVersion !== undefined ? modernErrorStatus(response) : 200
  return boundedJsonResponse(response, maxResponseBytes, status, headers)
}
