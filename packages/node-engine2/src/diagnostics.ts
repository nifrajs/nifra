/**
 * Zero-overhead `node:diagnostics_channel` HTTP server request/response hooks.
 */
import diagnosticsChannel from "node:diagnostics_channel"
import type { EngineServer } from "./abi.ts"
import type { Engine2Source } from "./source.ts"

const reqStart = diagnosticsChannel.channel("http.server.request.start")
const resFinish = diagnosticsChannel.channel("http.server.response.finish")

export interface HttpDiagnosticsHandle {
  finish(statusCode: number): void
}

export function hasHttpDiagnosticsSubscribers(): boolean {
  return reqStart.hasSubscribers || resFinish.hasSubscribers
}

export function beginHttpDiagnostics(
  source: Engine2Source,
  server: EngineServer,
): HttpDiagnosticsHandle {
  let cachedHeaders: Record<string, string> | undefined
  const readHeaders = (): Record<string, string> => {
    cachedHeaders ??= Object.fromEntries(source.headers.entries())
    return cachedHeaders
  }
  // Snapshot headers immediately while native pending request is still alive.
  readHeaders()
  const request = {
    method: source.method,
    url: `${source.pathname}${source.search}`,
    get headers() {
      return readHeaders()
    },
  }
  const response = { statusCode: 200 }
  if (reqStart.hasSubscribers) {
    reqStart.publish({ request, response, server })
  }
  let finished = false
  return {
    finish(statusCode: number): void {
      if (finished) return
      finished = true
      response.statusCode = statusCode
      if (resFinish.hasSubscribers) {
        resFinish.publish({ request, response, server })
      }
    },
  }
}
