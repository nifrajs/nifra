/** Fallback to `@nifrajs/node` when the native Rust engine binary is unavailable. */
import { readFileSync } from "node:fs"
import { serve as serveNode } from "@nifrajs/node"
import type { EngineServer, FetchHandler, ServeOptions } from "./options.ts"
import { pemBundleToString, pemToString, toTicketBuffer } from "./tls.ts"

export async function serveWithNodeFallback(
  app: FetchHandler,
  options: ServeOptions,
): Promise<EngineServer> {
  if (options.path !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine: Unix domain socket `path` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.engine?.listenerFd !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine: `engine.listenerFd` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.maxBodySize !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine: `maxBodySize` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.oversizeWindow !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine: `oversizeWindow` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.wsMaxMessageSize !== undefined || options.engine?.wsMaxMessageSize !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine: `wsMaxMessageSize` is not supported by `@nifrajs/node` fallback",
    )
  }
  const tlsOpt = options.tls
  const certVal =
    tlsOpt === undefined
      ? undefined
      : (pemToString(tlsOpt.cert) ??
        (tlsOpt.cert_file_name !== undefined ? readFileSync(tlsOpt.cert_file_name) : undefined))
  const keyVal =
    tlsOpt === undefined
      ? undefined
      : (pemToString(tlsOpt.key) ??
        (tlsOpt.key_file_name !== undefined ? readFileSync(tlsOpt.key_file_name) : undefined))
  const caVal =
    tlsOpt === undefined
      ? undefined
      : (pemBundleToString(tlsOpt.ca) ??
        (tlsOpt.ca_file_name !== undefined ? readFileSync(tlsOpt.ca_file_name) : undefined))
  const crlVal =
    tlsOpt === undefined
      ? undefined
      : (pemBundleToString(tlsOpt.crl) ??
        (tlsOpt.crl_file_name !== undefined ? readFileSync(tlsOpt.crl_file_name) : undefined))
  type NodeServeOpts = Parameters<typeof serveNode>[1]
  type NodeTlsOpts = NonNullable<NodeServeOpts["tls"]>
  let tlsInput: NodeTlsOpts | undefined
  if (tlsOpt !== undefined) {
    const tlsMut: { -readonly [K in keyof NodeTlsOpts]: NodeTlsOpts[K] } = {}
    if (certVal !== undefined) tlsMut.cert = certVal
    if (keyVal !== undefined) tlsMut.key = keyVal
    if (tlsOpt.passphrase !== undefined) tlsMut.passphrase = tlsOpt.passphrase
    if (caVal !== undefined) tlsMut.ca = caVal
    if (crlVal !== undefined) tlsMut.crl = crlVal
    if (tlsOpt.requestCert !== undefined) tlsMut.requestCert = tlsOpt.requestCert
    if (tlsOpt.rejectUnauthorized !== undefined) {
      tlsMut.rejectUnauthorized = tlsOpt.rejectUnauthorized
    }
    if (tlsOpt.minVersion !== undefined) tlsMut.minVersion = tlsOpt.minVersion
    if (tlsOpt.maxVersion !== undefined) tlsMut.maxVersion = tlsOpt.maxVersion
    if (tlsOpt.ciphers !== undefined) tlsMut.ciphers = tlsOpt.ciphers
    if (tlsOpt.ecdhCurve !== undefined) tlsMut.ecdhCurve = tlsOpt.ecdhCurve
    if (tlsOpt.ticketKeys !== undefined) tlsMut.ticketKeys = toTicketBuffer(tlsOpt.ticketKeys)
    tlsInput = tlsMut
  }
  const unsupported = (op: string): never => {
    throw new Error(
      `@nifrajs/node-engine: \`${op}()\` is not supported while running on \`@nifrajs/node\` fallback`,
    )
  }
  const nodeOpts: { -readonly [K in keyof NodeServeOpts]: NodeServeOpts[K] } = {
    port: options.port ?? 0,
  }
  if (options.hostname !== undefined) nodeOpts.hostname = options.hostname
  if (options.protocol !== undefined) nodeOpts.protocol = options.protocol
  if (tlsInput !== undefined) nodeOpts.tls = tlsInput
  if (options.static !== undefined) nodeOpts.static = options.static
  if (options.fastResponse !== undefined) nodeOpts.fastResponse = options.fastResponse
  if (options.allowedHosts !== undefined) nodeOpts.allowedHosts = options.allowedHosts
  if (options.canonicalHost !== undefined) nodeOpts.canonicalHost = options.canonicalHost
  if (options.normalizeTarget !== undefined) nodeOpts.normalizeTarget = options.normalizeTarget
  if (options.gracefulSignals !== undefined) nodeOpts.gracefulSignals = options.gracefulSignals
  const nodeServer = await serveNode(app, nodeOpts)
  return {
    port: nodeServer.port,
    stop: (stopOpts) => nodeServer.stop(stopOpts),
    reloadTls: () => unsupported("reloadTls"),
    addServerName: () => unsupported("addServerName"),
    removeServerName: () => unsupported("removeServerName"),
    [Symbol.asyncDispose]: () => nodeServer[Symbol.asyncDispose](),
  }
}
