/**
 * `@nifrajs/node` fallback path used only when `options.fallback === true` and
 * the native `nifra-napi2` addon is unavailable.
 */
import { serve as serveNode } from "@nifrajs/node"
import type { EngineServer, FetchHandler, ServeOptions } from "./abi.ts"

export async function serveWithNodeFallback(
  app: FetchHandler,
  options: ServeOptions,
): Promise<EngineServer> {
  if (options.maxBodySize !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `maxBodySize` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.wsMaxMessageSize !== undefined || options.engine?.wsMaxMessageSize !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `wsMaxMessageSize` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.oversizeWindow !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `oversizeWindow` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.onConnect !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `onConnect` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.http2 === true || (typeof options.http2 === "object" && options.http2 !== null)) {
    throw new TypeError(
      "@nifrajs/node-engine2: `http2` is not supported by `@nifrajs/node` fallback",
    )
  }
  // An options object enables the feature unless it says `enabled: false`, as the native engine does.
  const enabledByDefault = (v: unknown): boolean =>
    v === true || (typeof v === "object" && v !== null && !("enabled" in v && v.enabled === false))
  if (enabledByDefault(options.compression)) {
    throw new TypeError(
      "@nifrajs/node-engine2: `compression` is not supported by `@nifrajs/node` fallback",
    )
  }
  // The top-level setting overrides the engine one, so `wsDeflate: false` wins over `engine.wsDeflate`.
  if (enabledByDefault(options.wsDeflate ?? options.engine?.wsDeflate)) {
    throw new TypeError(
      "@nifrajs/node-engine2: `wsDeflate` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.path !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `path` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.engine?.listenerFd !== undefined) {
    throw new TypeError(
      "@nifrajs/node-engine2: `engine.listenerFd` is not supported by `@nifrajs/node` fallback",
    )
  }
  if (options.tls !== undefined) {
    throw new TypeError("@nifrajs/node-engine2: `tls` is not supported by `@nifrajs/node` fallback")
  }
  type NodeServeOpts = Parameters<typeof serveNode>[1]
  const nodeOpts: { -readonly [K in keyof NodeServeOpts]: NodeServeOpts[K] } = {
    port: options.port ?? 0,
  }
  if (options.hostname !== undefined) nodeOpts.hostname = options.hostname
  if (options.protocol !== undefined) nodeOpts.protocol = options.protocol
  if (options.static !== undefined) nodeOpts.static = options.static
  if (options.fastResponse !== undefined) nodeOpts.fastResponse = options.fastResponse
  if (options.allowedHosts !== undefined) nodeOpts.allowedHosts = options.allowedHosts
  if (options.canonicalHost !== undefined) nodeOpts.canonicalHost = options.canonicalHost
  if (options.normalizeTarget !== undefined) nodeOpts.normalizeTarget = options.normalizeTarget
  if (options.gracefulSignals !== undefined) nodeOpts.gracefulSignals = options.gracefulSignals

  const nodeServer = await serveNode(app, nodeOpts)
  const noTls = (): never => {
    throw new Error(
      "@nifrajs/node-engine2: TLS runtime controls are not supported in Node fallback",
    )
  }
  return {
    port: nodeServer.port,
    stop: (stopOpts) => nodeServer.stop(stopOpts),
    reloadTls: noTls,
    addServerName: noTls,
    removeServerName: noTls,
    [Symbol.asyncDispose]: () => nodeServer[Symbol.asyncDispose](),
  }
}
