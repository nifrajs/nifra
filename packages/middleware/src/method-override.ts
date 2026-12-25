import type { Method } from "@nifrajs/kit/router"
import { METHODS } from "@nifrajs/kit/router"
import { carryRequestLocals } from "@nifrajs/kit/server/request-local"
import { defineRouterPlugin, type IdentityPlugin } from "./_plugins.ts"
import { jsonError } from "./_utils.ts"

export interface MethodOverrideOptions {
  /**
   * Header carrying the desired method. Default `"x-http-method-override"`.
   * Set `false` to disable header-based override.
   */
  readonly header?: string | false
  /**
   * Query parameter carrying the desired method. Disabled by default because query-tunneled writes are
   * easier to trigger accidentally from links/forms. Use only with CSRF protection on browser routes.
   */
  readonly query?: string | false
  /** Original request methods allowed to tunnel. Default `["POST"]`. */
  readonly methods?: readonly string[]
  /** Target methods accepted from the override source. Default `["PUT", "PATCH", "DELETE"]`. */
  readonly allowed?: readonly Method[]
}

const DEFAULT_ALLOWED = ["PUT", "PATCH", "DELETE"] as const

function normalizeMethod(value: string): Method | null {
  const method = value.trim().toUpperCase()
  return METHODS.find((candidate) => candidate === method) ?? null
}

function singleQueryValue(req: Request, name: string): string | null | false {
  const values = new URL(req.url).searchParams.getAll(name)
  if (values.length === 0) return null
  if (values.length > 1) return false
  return values[0] ?? null
}

function replacement(req: Request, method: Method): Request {
  const replaced = new Request(req, { method })
  carryRequestLocals(req, replaced)
  return replaced
}

/**
 * HTTP method override for clients that can only send `POST`. The middleware rewrites the request
 * before routing, so handlers, validation, and response hooks all see the overridden method.
 *
 * Header override is enabled by default; query override is opt-in. Form-body override is deliberately
 * not implemented because reading the body before routing would consume or buffer it for every write.
 */
export function methodOverride(options: MethodOverrideOptions = {}): IdentityPlugin {
  const header = options.header === undefined ? "x-http-method-override" : options.header
  const query = options.query ?? false
  const sourceMethods = new Set((options.methods ?? ["POST"]).map((m) => m.toUpperCase()))
  const allowed = new Set<Method>(options.allowed ?? DEFAULT_ALLOWED)

  if (header !== false && header.trim() === "") throw new Error("methodOverride: header is empty")
  if (query !== false && query.trim() === "") throw new Error("methodOverride: query is empty")

  const plugin = defineRouterPlugin("methodOverride", (app) =>
    app.onRequest((req) => {
      if (!sourceMethods.has(req.method.toUpperCase())) return undefined

      const values: string[] = []
      if (header !== false) {
        const value = req.headers.get(header)
        if (value !== null) values.push(value)
      }
      if (query !== false) {
        const value = singleQueryValue(req, query)
        if (value === false) return jsonError(400, "invalid_method_override")
        if (value !== null) values.push(value)
      }
      if (values.length === 0) return undefined
      if (values.length > 1 && new Set(values.map((v) => v.trim().toUpperCase())).size > 1) {
        return jsonError(400, "invalid_method_override")
      }

      const method = normalizeMethod(values[0] ?? "")
      if (method === null || !allowed.has(method)) {
        return jsonError(400, "invalid_method_override")
      }
      return method === req.method ? undefined : replacement(req, method)
    }),
  )
  Object.defineProperty(plugin, Symbol.for("nifra.server.allowMethodOverride"), { value: true })
  return plugin
}
