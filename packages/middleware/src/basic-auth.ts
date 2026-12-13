import { NIFRA_ASSURANCE, withRouteAssurance } from "@nifrajs/core/assurance"
import { defineIdentityPlugin, type IdentityPlugin } from "@nifrajs/core/server"
import {
  decodeBase64,
  guardName,
  installAuthGuard,
  jsonError,
  type MaybePromise,
  quotedHeaderValue,
  sha256,
  timingSafeEqualBytes,
} from "./_utils.ts"

export type BasicAuthPlugin<P> = IdentityPlugin & {
  principal(request: Request): P | null
  requirePrincipal(request: Request): P
}

export interface BasicAuthStaticOptions<P = string> {
  readonly username: string
  readonly password: string
  readonly principal?: P
  readonly realm?: string
  readonly optional?: boolean
}

export interface BasicAuthVerifyOptions<P> {
  readonly verify: (username: string, password: string) => MaybePromise<P | null | undefined>
  readonly realm?: string
  readonly optional?: boolean
}

const UTF8 = new TextDecoder("utf-8", { fatal: true })

function challenge(realm: string): string {
  return `Basic realm="${quotedHeaderValue(realm)}", charset="UTF-8"`
}

function reject(realm: string): Response {
  return jsonError(401, "unauthorized", { "www-authenticate": challenge(realm) })
}

function credentials(header: string | null): { username: string; password: string } | null {
  // The auth-scheme is case-insensitive (RFC 9110 section 11.1): `basic` and `BASIC` are Basic too.
  if (header == null || header.slice(0, 6).toLowerCase() !== "basic ") return null
  const raw = decodeBase64(header.slice(6).trim())
  if (raw === null) return null
  let decoded: string
  try {
    decoded = UTF8.decode(raw)
  } catch {
    return null
  }
  const colon = decoded.indexOf(":")
  if (colon < 0) return null
  return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) }
}

async function staticVerifier<P>(
  username: string,
  password: string,
  principal: P,
): Promise<(u: string, p: string) => Promise<P | null>> {
  const [expectedUser, expectedPass] = await Promise.all([sha256(username), sha256(password)])
  return async (u, p) => {
    const [gotUser, gotPass] = await Promise.all([sha256(u), sha256(p)])
    const userOk = timingSafeEqualBytes(gotUser, expectedUser)
    const passOk = timingSafeEqualBytes(gotPass, expectedPass)
    return userOk && passOk ? principal : null
  }
}

/**
 * HTTP Basic authentication. Prefer short-lived Basic Auth for internal tools and staging gates, not
 * public user login. Static credentials are compared in constant time after SHA-256 hashing; the
 * callback form is available for external stores.
 */
export function basicAuth(options: BasicAuthStaticOptions): BasicAuthPlugin<string>
export function basicAuth<P>(options: BasicAuthStaticOptions<P>): BasicAuthPlugin<P>
export function basicAuth<P>(options: BasicAuthVerifyOptions<P>): BasicAuthPlugin<P>
export function basicAuth<P>(
  options: BasicAuthStaticOptions<P> | BasicAuthVerifyOptions<P>,
): BasicAuthPlugin<P | string> {
  const realm = options.realm ?? "api"
  const optional = options.optional === true
  const store = new WeakMap<Request, P | string>()
  const verifyPromise =
    "verify" in options
      ? Promise.resolve(options.verify)
      : staticVerifier(options.username, options.password, options.principal ?? options.username)

  const plugin = defineIdentityPlugin(guardName("basicAuth"), (app) =>
    installAuthGuard(
      app,
      "basicAuth",
      optional,
      store,
      async (header) => {
        const parsed = credentials(header("authorization"))
        return parsed === null ? null : (await verifyPromise)(parsed.username, parsed.password)
      },
      () => reject(realm),
    ),
  )
  const instrumented = optional
    ? plugin
    : withRouteAssurance(plugin, {
        id: NIFRA_ASSURANCE.AUTHENTICATED,
        source: "basicAuth",
        scope: "subsequent",
      })
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Object.assign attaches principal/requirePrincipal to the RouterPlugin returned by withRouteAssurance
  return Object.assign(instrumented, {
    principal: (request: Request): P | string | null => store.get(request) ?? null,
    requirePrincipal: (request: Request): P | string => {
      const principal = store.get(request)
      if (principal === undefined) throw reject(realm)
      return principal
    },
  }) as BasicAuthPlugin<P | string>
}
