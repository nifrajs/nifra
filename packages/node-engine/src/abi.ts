/** Shared ABI constants, bitflags, limits, and native addon interfaces for `nifra-napi`. */
import type { WsUpgradeOutcome } from "./generated/ws-types.ts"
import type { ProbeResult } from "./options.ts"

export const INSTALL_NATIVE_PUBLISH = Symbol.for("@nifrajs/core/install-native-publish")

export type WsUpgrade = Extract<WsUpgradeOutcome, { readonly kind: "upgrade" }>

export const JSON_CONTENT_TYPE = Response.json(0).headers.get("content-type") ?? "application/json"
export const INTERNAL_ERROR_BODY = '{"ok":false,"error":"internal_error"}'
export const INTERNAL_ERROR_BUF = Buffer.from(INTERNAL_ERROR_BODY)

export const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] as const

// Bitflags matching `native/nifra-engine/crates/nifra-http/src/lib.rs` (`abi` module).
export const METHOD_MASK = 0x0f
export const FLAG_HAS_BODY = 1 << 4
export const FLAG_IS_ASCII_BODY = 1 << 5
export const FLAG_IS_WS_UPGRADE = 1 << 6
export const FLAG_IS_H2 = 1 << 7
export const FLAG_HOST_VALID = 1 << 8
export const FLAG_OVER_MAX_BODY = 1 << 9
export const FLAG_LARGE_BODY = 1 << 10
export const FLAG_CT_JSON = 1 << 11
export const FLAG_CHUNKED = 1 << 12
export const FLAG_HAS_CT = 1 << 13
export const FLAG_STREAM_BODY = 1 << 14
export const FLAG_HAS_HOST = 1 << 15
export const FLAG_HAS_QUERY = 1 << 16
export const FLAG_NO_METHOD_OVERRIDE = 1 << 17

export const DEFAULT_DRAIN_MS = 10_000
export const DRAIN_POLL_MS = 10
export const MAX_NATIVE_LENGTH = 0xffff_ffff
export const MAX_CONTENT_LENGTH = Number.MAX_SAFE_INTEGER
export const STREAM_BODY_HIGH_WATER = 256 * 1024
export const STREAM_BODY_LOW_WATER = 128 * 1024
export const DEFAULT_MAX_BODY_SIZE = 1_048_576
export const MAX_BUFFERED_RESPONSE_BYTES = 2 * 1024 * 1024
export const STREAM_CHUNK_BYTES = 256 * 1024
export const CHUNK_FRAMING_HEADROOM = 64
export const DEFAULT_OVERSIZE_WINDOW = 1_048_576
export const PAYLOAD_TOO_LARGE_BODY = '{"ok":false,"error":"payload_too_large"}'
export const PAYLOAD_TOO_LARGE_BUF = Buffer.from(PAYLOAD_TOO_LARGE_BODY)
export const WEBSOCKET_REFUSAL = '{"ok":false,"error":"websocket_unsupported"}'
export const BAD_REQUEST_BODY = "Bad Request"
export const NO_BODY = new ArrayBuffer(0)
export const WS_OPEN = 1
export const WS_CLOSING = 2
export const WS_CLOSED = 3

export const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
export const BAD_VALUE = /[^\t\x20-\x7e\x80-\xff]/
export const URL_DELIMITER = /[/\\?#@]/

export type HeaderRecord = Readonly<Record<string, string | readonly string[]>>

export interface RustBatchBuffers {
  readonly inMeta: Uint32Array
  readonly inData: Buffer
  readonly outMeta: Uint32Array
  readonly outData: Buffer
  readonly inSlotU32s: number
  readonly outSlotU32s: number
}

export interface RustTlsSniEntry {
  readonly serverName: string
  readonly cert: string | undefined
  readonly key: string | undefined
  readonly certFileName: string | undefined
  readonly keyFileName: string | undefined
}

export interface RustTlsOptions {
  readonly cert: string | undefined
  readonly key: string | undefined
  readonly certFileName: string | undefined
  readonly keyFileName: string | undefined
  readonly ca: string | undefined
  readonly caFileName: string | undefined
  readonly crl: string | undefined
  readonly crlFileName: string | undefined
  readonly requestCert: boolean | undefined
  readonly rejectUnauthorized: boolean | undefined
  readonly minVersion: string | undefined
  readonly maxVersion: string | undefined
  readonly ciphers: string | undefined
  readonly ciphersuites: string | undefined
  readonly ecdhCurve: string | undefined
  readonly serverNames: readonly RustTlsSniEntry[] | undefined
  readonly ticketKeys: Buffer | undefined
}

export interface RustCompressionOptions {
  readonly enabled?: boolean
  readonly zstd?: boolean
  readonly brotli?: boolean
  readonly gzip?: boolean
  readonly deflate?: boolean
  readonly minBytes?: number
}

export interface RustWsDeflateOptions {
  enabled?: boolean
  serverNoContextTakeover?: boolean
  clientNoContextTakeover?: boolean
  serverMaxWindowBits?: number
  clientMaxWindowBits?: number
  threshold?: number
  maxDecompressedSize?: number
  level?: number
  sharedCompressor?: boolean
}

export interface RustUvServer {
  readonly port: number
  setStreamCallbacks(
    onWritable?: ((reqId: number) => void) | null,
    onAborted?: ((reqId: number) => void) | null,
  ): void
  setReqBodyCallback(
    onReqBody?: ((reqId: number, chunk: Buffer | null, isLast: boolean) => void) | null,
  ): void
  pauseRequestBody(reqId: number): boolean
  resumeRequestBody(reqId: number): boolean
  setWsCallbacks(
    onOpen?: ((socketId: number) => void) | null,
    onMessage?: ((socketId: number, data: string | ArrayBuffer) => void) | null,
    onClose?: ((socketId: number, code: number, reason: string) => void) | null,
    onDrain?: ((socketId: number) => void) | null,
  ): void
  upgradeToWebSocket(reqId: number, deflateOverride?: RustWsDeflateOptions | null): number
  wsSend(socketId: number, payload: Buffer, isBinary: boolean): boolean
  wsSendText(socketId: number, text: string): boolean
  wsClose(socketId: number, code: number, reason?: string | null): boolean
  wsGetHeaders(socketId: number): string[]
  wsGetQuery(socketId: number): string
  wsGetRemoteAddress(socketId: number): string | null
  wsGetPeerCertificates(socketId: number): Buffer[]
  wsGetBufferedAmount(socketId: number): number
  wsCorkBegin(socketId: number): boolean
  wsCorkEnd(socketId: number): boolean
  wsSubscribe(socketId: number, topic: string): boolean
  wsUnsubscribe(socketId: number, topic: string): boolean
  wsPublish(
    topic: string,
    payload: Buffer,
    isBinary: boolean,
    excludeSocketId?: number | null,
  ): number
  wsPublishText(topic: string, text: string, excludeSocketId?: number | null): number
  getBatchBuffers(): RustBatchBuffers
  getMethod(reqId: number): string | null
  getHeader(reqId: number, name: string): string | null
  /** `name\nvalue\nname\nvalue...`, names lowercase; empty for none. */
  getHeaders(reqId: number): string
  getTrailers(reqId: number): string[]
  setResponseTrailers(reqId: number, flatTrailers: string[]): boolean
  writeInformational(reqId: number, status: number, flatHeaders?: string[] | null): boolean
  getBody(reqId: number): Buffer<ArrayBuffer> | null
  getRemoteAddress(reqId: number): string | null
  getPeerCertificates(reqId: number): Buffer[]
  setConnectCallbacks(
    onData?: ((tunnelId: number, chunk: Buffer) => void) | null,
    onEnd?: ((tunnelId: number) => void) | null,
    onDrain?: ((tunnelId: number) => void) | null,
  ): void
  takeConnectHead(reqId: number): Buffer
  acceptConnect(
    reqId: number,
    status?: number | null,
    flatHeaders?: string[] | null,
  ): { readonly tunnelId: number; readonly head: Buffer; readonly peerEnded: boolean } | null
  tunnelWrite(tunnelId: number, chunk: Buffer): number
  tunnelEnd(tunnelId: number): boolean
  tunnelDestroy(tunnelId: number): boolean
  tunnelPause(tunnelId: number): boolean
  tunnelResume(tunnelId: number): boolean
  setStaticRoute(path: string, status: number, flatHeaders: string[], body: Buffer): void
  setStaticPostRoute(path: string, status: number, flatHeaders: string[], body: Buffer): void
  setParamRoute(prefix: string, suffix: string, status: number, flatHeaders: string[]): void
  prepareResponse(status: number, flatHeaders: string[]): number
  flushResponses(count: number): void
  respondPrepared(reqId: number, templateId: number, body: Buffer): boolean
  respond(
    reqId: number,
    status: number,
    flatHeaders?: string[] | null,
    body?: Buffer | null,
  ): boolean
  writeHead(
    reqId: number,
    status: number,
    flatHeaders?: string[] | null,
    contentLength?: number | null,
  ): boolean
  write(reqId: number, chunk: Buffer): boolean
  end(reqId: number, chunk?: Buffer | null): boolean
  abortStream(reqId: number): boolean
  reloadTls(tls: RustTlsOptions): void
  addServerName(entry: RustTlsSniEntry): void
  removeServerName(serverName: string): boolean
  hasUnsentOutput(): boolean
  stopListening(): void
  close(): void
}

export interface RustAddon {
  probe(): ProbeResult
  bindSharedListener?(
    host?: string | null,
    port?: number,
    backlog?: number | null,
  ): { readonly fd: number; readonly port: number }
  dupListenerFd?(fd: number): number
  createUvServer(
    host: string,
    port: number,
    onBatch: (count: number) => void,
    options?: {
      readonly maxBodySize?: number
      readonly oversizeWindow?: number
      readonly maxHeaderBytes?: number | undefined
      readonly maxHeaders?: number | undefined
      readonly maxUriSize?: number | undefined
      readonly maxPendingBytes?: number | undefined
      readonly idleTimeoutMs?: number | undefined
      readonly responseTimeoutMs?: number | undefined
      readonly responseBackpressureLimit?: number | undefined
      readonly backlog?: number | undefined
      readonly maxConnections?: number | undefined
      readonly requestTimeoutMs?: number | undefined
      readonly headersTimeoutMs?: number | undefined
      readonly wsMaxMessageSize?: number | undefined
      readonly wsMaxLifetimeMs?: number | undefined
      readonly wsMaxBackpressure?: number | undefined
      readonly wsCloseOnBackpressureLimit?: boolean | undefined
      readonly streamRequestBodies?: boolean | undefined
      readonly compression?: RustCompressionOptions | undefined
      readonly unixPath?: string | undefined
      readonly listenerFd?: number | undefined
      readonly wsDeflate?: RustWsDeflateOptions | undefined
      readonly http2?: boolean | undefined
      readonly http2MaxConcurrentStreams?: number | undefined
      readonly http2InitialWindowSize?: number | undefined
      readonly http2ConnectionWindowSize?: number | undefined
      readonly http2MaxFrameSize?: number | undefined
      readonly http2HeaderTableSize?: number | undefined
      readonly http2MaxSendBuffer?: number | undefined
      readonly http2PingIntervalMs?: number | undefined
      readonly http2PingTimeoutMs?: number | undefined
      readonly reusePort?: boolean | undefined
      readonly tls?: RustTlsOptions | undefined
    },
  ): RustUvServer
}
