/**
 * Shared-memory batch ABI constants and native addon interfaces matching
 * `native/nifra-engine2/crates/nifra-http2/src/abi.rs` and `nifra-napi2/src/server.rs`.
 */
import type { X509Certificate } from "node:crypto"
import type { Duplex } from "node:stream"
import type { serveStatic } from "@nifrajs/node"
import type { NodeServeOutcome, NodeStopOptions } from "@nifrajs/node/transport"
import type { WsUpgradeOutcome } from "./ws.ts"

export const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] as const

export const METHOD_MASK = 0x7
export const FLAG_HAS_BODY = 1 << 3
export const FLAG_IS_WS_UPGRADE = 1 << 4
export const FLAG_HOST_VALID = 1 << 5
export const FLAG_OVER_MAX_BODY = 1 << 6
export const FLAG_LARGE_BODY = 1 << 7
export const FLAG_CT_JSON = 1 << 8
export const FLAG_IS_ASCII_BODY = 1 << 9
export const FLAG_STREAM_BODY = 1 << 10
export const FLAG_CHUNKED = 1 << 11
export const FLAG_HAS_CT = 1 << 12
export const FLAG_HAS_HOST = 1 << 13
export const FLAG_IS_H2 = 1 << 14

export const JSON_CONTENT_TYPE = Response.json(0).headers.get("content-type") ?? "application/json"
export const TEXT_CONTENT_TYPE = "text/plain; charset=utf-8"
export const BAD_REQUEST_BODY = "Bad Request"
export const PAYLOAD_TOO_LARGE_BODY = '{"ok":false,"error":"payload_too_large"}'
export const INTERNAL_ERROR_BODY = '{"ok":false,"error":"internal_error"}'
export const INTERNAL_ERROR_BUF = Buffer.from(INTERNAL_ERROR_BODY)

export type HeaderRecord = Readonly<Record<string, string | readonly string[]>>

export interface SharedBuffers {
  readonly inMeta: Uint32Array
  readonly inData: Buffer
  readonly outMeta: Uint32Array
  readonly outData: Buffer
  readonly inSlotU32s: number
  readonly outSlotU32s: number
}

export interface CompressionOptions {
  readonly enabled?: boolean
  readonly brotli?: boolean
  readonly zstd?: boolean
  readonly gzip?: boolean
  readonly deflate?: boolean
  readonly minBytes?: number
}

export interface WsDeflateOptions {
  readonly enabled?: boolean
  readonly serverNoContextTakeover?: boolean
  readonly clientNoContextTakeover?: boolean
  readonly serverMaxWindowBits?: number
  readonly clientMaxWindowBits?: number
  readonly sharedCompressor?: boolean
  readonly threshold?: number
  readonly maxDecompressedSize?: number
  readonly level?: number
}

export interface Http2Options {
  readonly maxConcurrentStreams?: number
  readonly initialWindowSize?: number
  readonly connectionWindowSize?: number
  readonly maxFrameSize?: number
  readonly maxHeaderListSize?: number
  readonly headerTableSize?: number
  readonly maxSendBuffer?: number
  readonly pingIntervalMs?: number
  readonly pingTimeoutMs?: number
  readonly keepAliveIntervalMs?: number
  readonly keepAliveTimeoutMs?: number
}

export interface ProbeResult {
  readonly ok: boolean
  readonly version: string
  readonly platform: string
  readonly arch: string
  readonly transport: string
  readonly reason?: string
  readonly capabilities: Readonly<Record<string, boolean>>
}

export interface PeerCertificateInfo {
  readonly subject: string
  readonly issuer: string
  readonly subjectAltName: string | undefined
  readonly validFrom: string
  readonly validTo: string
  readonly serialNumber: string
  readonly fingerprint: string
  readonly fingerprint256: string
  readonly fingerprint512: string
  readonly raw: Buffer
  readonly x509: X509Certificate
  readonly issuerCertificate?: PeerCertificateInfo
}

export interface TlsSniEntry {
  readonly serverName: string
  readonly cert?: string | ArrayBuffer | Uint8Array
  readonly key?: string | ArrayBuffer | Uint8Array
  readonly cert_file_name?: string
  readonly key_file_name?: string
  readonly passphrase?: string
}

export interface TlsOptions {
  readonly cert?: string | ArrayBuffer | Uint8Array
  readonly key?: string | ArrayBuffer | Uint8Array
  readonly cert_file_name?: string
  readonly key_file_name?: string
  readonly passphrase?: string
  readonly ca?: string | ArrayBuffer | Uint8Array | readonly (string | ArrayBuffer | Uint8Array)[]
  readonly ca_file_name?: string
  readonly crl?: string | ArrayBuffer | Uint8Array | readonly (string | ArrayBuffer | Uint8Array)[]
  readonly crl_file_name?: string
  readonly requestCert?: boolean
  readonly rejectUnauthorized?: boolean
  readonly minVersion?: "TLSv1.2" | "TLSv1.3"
  readonly maxVersion?: "TLSv1.2" | "TLSv1.3"
  readonly ciphers?: string
  readonly ciphersuites?: string
  readonly ecdhCurve?: string
  readonly ticketKeys?: string | ArrayBuffer | Uint8Array
  readonly serverNames?: readonly TlsSniEntry[]
}

export interface NativeTlsSniEntry {
  readonly serverName: string
  readonly certPem: Buffer
  readonly keyPem: Buffer
}

export interface NativeTlsOptions {
  readonly certPem: Buffer
  readonly keyPem: Buffer
  readonly caPem?: Buffer
  readonly crlPem?: Buffer
  readonly requestCert?: boolean
  readonly rejectUnauthorized?: boolean
  readonly minVersion?: string
  readonly maxVersion?: string
  readonly ciphers?: string
  readonly ciphersuites?: string
  readonly ecdhCurve?: string
  readonly ticketKeys?: Buffer
  readonly sni?: NativeTlsSniEntry[]
}

export interface Engine2NativeOptions {
  readonly backlog?: number
  readonly maxConnections?: number
  readonly maxUriSize?: number
  readonly maxHeaderBytes?: number
  readonly maxHeaders?: number
  readonly maxBodySize?: number
  readonly oversizeWindow?: number
  readonly http2?: boolean
  readonly http2Options?: Http2Options
  readonly reusePort?: boolean
  readonly idleTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly headersTimeoutMs?: number
  readonly responseTimeoutMs?: number
  readonly responseBackpressureLimit?: number
  readonly maxPendingBytes?: number
  readonly writeHighWaterMark?: number
  readonly wsMaxMessageSize?: number
  readonly wsMaxBackpressure?: number
  readonly wsCloseOnBackpressureLimit?: boolean
  readonly wsMaxLifetimeMs?: number
  readonly wsDeflate?: WsDeflateOptions
  readonly streamRequestBodies?: boolean
  readonly unixPath?: string
  readonly listenerFd?: number
  readonly compression?: CompressionOptions
  readonly tls?: NativeTlsOptions
}

export interface Engine2NativeServer {
  readonly port: number
  sharedBuffers(): SharedBuffers
  setStreamCallbacks(
    onWritable?: ((reqId: number) => void) | null,
    onAborted?: ((reqId: number) => void) | null,
  ): void
  setReqBodyCallback(
    onReqBody?: ((reqId: number, chunk: Buffer, isLast: boolean) => void) | null,
  ): void
  pauseRequestBody(reqId: number): boolean
  resumeRequestBody(reqId: number): boolean
  setWsCallbacks(
    onMessage?: ((wsId: number, isBinary: boolean, payload: Buffer) => void) | null,
    onClose?: ((wsId: number, code: number, reason: string) => void) | null,
    onDrain?: ((wsId: number) => void) | null,
  ): void
  wsUpgrade(
    reqId: number,
    protocol?: string | null,
    flatHeaders?: string[] | null,
    deflate?: WsDeflateOptions | null,
  ): number | null
  wsSend(wsId: number, isBinary: boolean, payload: Buffer): boolean
  wsSendText?(wsId: number, payload: string): boolean
  wsSendBatch?(wsId: number, isBinary: boolean, payloads: Buffer[]): number
  wsCorkBegin(wsId: number): boolean
  wsCorkEnd(wsId: number): boolean
  wsGetBufferedAmount(wsId: number): number
  wsSubscribe(wsId: number, topic: string): boolean
  wsUnsubscribe(wsId: number, topic: string): boolean
  wsPublish(topic: string, isBinary: boolean, payload: Buffer, excludeId?: number | null): number
  wsPublishText?(topic: string, payload: string, excludeId?: number | null): number
  wsGetRemoteAddress?(wsId: number): string | null
  wsGetPeerCertificates?(wsId: number): Buffer[] | null
  wsClose(wsId: number, code?: number | null, reason?: string | null): boolean
  setTunnelCallbacks(
    onData?: ((connId: number, chunk: Buffer) => void) | null,
    onClose?: ((connId: number) => void) | null,
    onDrain?: ((connId: number) => void) | null,
    onEof?: ((connId: number) => void) | null,
  ): void
  tunnelPauseRead(connId: number): boolean
  tunnelResumeRead(connId: number): boolean
  tunnelTakeHead(reqId: number): Buffer | null
  tunnelAccept(reqId: number, sendEstablished: boolean): number | null
  tunnelWrite(connId: number, data: Buffer): number
  tunnelClose(connId: number, graceful?: boolean | null): boolean
  registerTemplate(status: number, headers: string[]): number
  setStaticRoute(path: string, status: number, flatHeaders: string[], body: Buffer): void
  setStaticPostRoute(path: string, status: number, flatHeaders: string[], body: Buffer): void
  setParamRoute(prefix: string, suffix: string, status: number, flatHeaders: string[]): void
  flushResponses(count: number): void
  respondPrepared(reqId: number, templateId: number, body: Buffer): boolean
  respondBlock(reqId: number, status: number, block: string, body: Buffer): boolean
  writeHead(
    reqId: number,
    status: number,
    flatHeaders?: string[] | null,
    contentLength?: number | null,
  ): number
  write(reqId: number, chunk: Buffer): boolean
  end(reqId: number, chunk?: Buffer | null): boolean
  abortStream(reqId: number): void
  writeInformational(reqId: number, status: number, flatHeaders?: string[] | null): boolean
  getHeader(reqId: number, name: string): string | null
  getHeaders(reqId: number): string
  getBody(reqId: number): Buffer<ArrayBuffer> | null
  getTrailers(reqId: number): string[]
  setResponseTrailers(reqId: number, flatTrailers: string[]): boolean
  getMethod(reqId: number): string | null
  getPeerCerts(reqId: number): Buffer[] | null
  getRemoteAddress?(reqId: number): string | null
  reloadTls(tls: NativeTlsOptions): void
  addServerName(entry: NativeTlsSniEntry): void
  removeServerName(serverName: string): boolean
  stopListening(): void
  hasUnsentOutput(): boolean
  close(): void
}

export interface Engine2Addon {
  engine2Version(): string
  probe(): ProbeResult
  bindSharedListener(
    host?: string | null,
    port?: number | null,
    backlog?: number | null,
  ): { readonly fd: number; readonly port: number }
  dupListenerFd(fd: number): number
  createEngine2Server(
    host: string,
    port: number,
    onBatch: (count: number) => void,
    options?: Engine2NativeOptions,
  ): Engine2NativeServer
}

export interface FetchHandler {
  fetch(request: Request, source?: unknown): Response | Promise<Response>
  resolveNodeSource?(
    source: unknown,
    raw: unknown,
    runtime: unknown,
  ): NodeServeOutcome | Promise<NodeServeOutcome>
  resolveWebSocketUpgrade?: (
    request: Request,
    platform?: { readonly clientIp?: string },
  ) => WsUpgradeOutcome | Promise<WsUpgradeOutcome>
}

export interface Engine2Tuning {
  readonly backlog?: number
  readonly maxConnections?: number
  readonly maxUriSize?: number
  readonly maxHeaderBytes?: number
  readonly maxHeadSize?: number
  readonly maxHeaders?: number
  readonly reusePort?: boolean
  readonly idleTimeoutMs?: number
  readonly requestTimeoutMs?: number
  readonly headersTimeoutMs?: number
  readonly responseTimeoutMs?: number
  readonly responseBackpressureLimit?: number
  readonly maxPendingBytes?: number
  readonly writeHighWaterMark?: number
  readonly eagerRequestSignal?: boolean
  readonly wsMaxMessageSize?: number
  readonly wsMaxBackpressure?: number
  readonly wsCloseOnBackpressureLimit?: boolean
  readonly wsMaxLifetimeMs?: number
  readonly wsDeflate?: boolean | WsDeflateOptions
  readonly streamRequestBodies?: boolean
  readonly listenerFd?: number
}

export type ConnectHandler = (
  request: Request,
  socket: Duplex,
  head: Buffer,
) => undefined | Response | Promise<undefined | Response>

export interface ServeOptions {
  readonly port?: number
  readonly path?: string
  readonly onConnect?: ConnectHandler
  readonly hostname?: string
  readonly protocol?: "http" | "https"
  readonly tls?: TlsOptions
  readonly fastResponse?: boolean
  readonly maxBodySize?: number
  readonly oversizeWindow?: number
  readonly validateHost?: boolean
  readonly allowedHosts?: readonly string[]
  readonly canonicalHost?: string
  readonly normalizeTarget?: boolean
  readonly http2?: boolean | Http2Options
  readonly fallback?: boolean
  readonly gracefulSignals?: boolean | NodeStopOptions
  readonly static?:
    | ReturnType<typeof serveStatic>
    | ((req: Request) => Response | undefined | Promise<Response | undefined>)
  readonly compression?: boolean | CompressionOptions
  readonly wsDeflate?: boolean | WsDeflateOptions
  readonly wsMaxMessageSize?: number
  readonly engine?: Engine2Tuning
}

export interface EngineServer {
  readonly port: number
  readonly path?: string
  stop(options?: NodeStopOptions): Promise<void>
  reloadTls(tls?: TlsOptions): void
  addServerName(entry: TlsSniEntry): void
  removeServerName(serverName: string): boolean
  [Symbol.asyncDispose](): Promise<void>
}
