/**
 * The session manager - `createSessions<Data>()` returns get/commit/destroy/regenerate bound to a
 * signing secret + cookie config. Two modes:
 *   • **store mode** (a {@link SessionStore} is given): a random session id rides a signed cookie; the
 *     data lives in the store. Big/sensitive data, server-side revocation.
 *   • **cookie mode** (no store): the data itself is signed into the cookie (stateless, edge-friendly,
 *     ≤4 KB). No server state.
 * The cookie value is **always HMAC-signed** (tamper-evident; verified constant-time) and the session
 * cookie is always `HttpOnly`. Reads **fail closed** - a tampered/missing/expired cookie yields a fresh
 * anonymous session, never an error.
 */
import {
  type CookieOptions,
  hasDuplicateCookie,
  parseCookies,
  signValue,
  unsignValue,
} from "@nifrajs/core/cookies"
import {
  isSessionMarker,
  REVOKED_SUFFIX,
  ROTATED_SUFFIX,
  rotateExisting,
  type SessionRecord,
  type SessionStore,
  sessionFamily,
} from "./store.ts"

/** The cookie + response surface the manager needs - a structural subset of nifra's `Context`, so any
 * `c` satisfies it and it's testable with a stub. */
export interface SessionContext {
  readonly cookies: Readonly<Record<string, string>>
  /** Optional raw request, used to reject ambiguous duplicate session cookies. */
  readonly request?: Request
  readonly set: {
    cookie(name: string, value: string, options?: CookieOptions): void
    deleteCookie(name: string, options?: { readonly path?: string; readonly domain?: string }): void
  }
}

/** A typed session handle. Every key is optional - a fresh session is empty. */
export interface Session<Data extends Record<string, unknown> = Record<string, unknown>> {
  get<K extends keyof Data>(key: K): Data[K] | undefined
  set<K extends keyof Data>(key: K, value: Data[K]): void
  unset(key: keyof Data): void
  has(key: keyof Data): boolean
  /** Wipe all data (the session id is kept). To end the session entirely, call `manager.destroy`. */
  clear(): void
  /** A snapshot of the current data. */
  readonly data: Readonly<Partial<Data>>
  readonly isEmpty: boolean
}

/** Cookie attributes a session may tune. `httpOnly` is **not** offered - a session cookie is always
 * HttpOnly; `maxAge`/`expires` are derived from the session's lifetime. */
export type SessionCookieOptions = Pick<CookieOptions, "secure" | "sameSite" | "path" | "domain">

export interface SessionOptions<Data extends Record<string, unknown> = Record<string, unknown>> {
  /** Signing secret (≥ 32 bytes), or a rotation list: the **first** secret signs new cookies and
   * any listed secret verifies, so rotating without invalidating live sessions is: prepend the new
   * secret, drop the old one after `maxAge` has elapsed. A bare secret swap (no list) invalidates
   * all existing sessions. */
  readonly secret: string | readonly string[]
  /** Strongly consistent backend for **store mode**; omit for **cookie mode** (stateless).
   * Declared eventually consistent stores (including KVSessionStore) are refused. */
  readonly store?: SessionStore
  /** Cookie name. Default `nifra_session`. */
  readonly cookieName?: string
  /** Session lifetime in **seconds**. Default 7 days. */
  readonly maxAge?: number
  /** Slide the expiry forward on every commit (default `true`); `false` = fixed absolute expiry. */
  readonly rolling?: boolean
  /** Extra cookie attributes (the session cookie is always HttpOnly; `Secure`/`SameSite=Lax`/`Path=/`
   * default via `c.set.cookie`). Pass `{ secure: false }` for local http dev. */
  readonly cookie?: SessionCookieOptions
  /** Clock (ms) - injected for testability; production passes `() => Date.now()` (the default). */
  readonly now?: () => number
  /**
   * Also accept a session cookie signed by `@nifrajs/auth` before 5.0, whose signature does not cover
   * the cookie name, so upgrading from 4.x signs no one out. Off by default: while it is on, any
   * value the app signs with this secret through `@nifrajs/core`'s `signValue` (a signed preference
   * cookie, say) and that parses as a session reads as one. Turn it on for one `maxAge` after the
   * upgrade, then remove it; each such session is re-signed in the current form on its next commit.
   */
  readonly acceptLegacyCookies?: boolean
  /**
   * The data keys that say who the visitor is: a user id, and any key that changes what a page may
   * show, such as an organization or a role. The session cookie carries a tag that changes only when
   * one of them does, so `@nifrajs/web` keep-alive keeps the pages it holds across a commit that
   * writes other data, a cart say. In store mode, changes to these keys also rotate an existing
   * session ID. Without configured keys, every data change updates the tag and ID rotation is
   * explicit via `regenerate()`. Leaving out a key that decides what a page shows lets the next
   * visitor of a browser see the pages kept for the previous one.
   */
  readonly identity?: readonly (keyof Data & string)[]
}

export interface SessionManager<Data extends Record<string, unknown> = Record<string, unknown>> {
  /** Load the session from the request cookie (verified + un-expired), or a fresh anonymous one. */
  get(c: SessionContext): Promise<Session<Data>>
  /** Read-only load from a raw `Request` - for `@nifrajs/web` loaders (which can read the request but not
   * write cookies). Identical verify/expiry to {@link get}; commit/destroy in a route or action. */
  read(request: Request): Promise<Session<Data>>
  /** Persist the session: write the store (store mode) + the signed cookie. */
  commit(c: SessionContext, session: Session<Data>): Promise<void>
  /** End the session: drop the store record (store mode) + clear the cookie. In store mode the id is
   * also marked revoked, so a request that loaded the session earlier cannot write it back. The
   * `session` passed in is emptied and detached: committing it later in the same request starts a
   * new session holding only what was set since. A session object not passed in stays bound to the
   * ended id, and committing it writes nothing. */
  destroy(c: SessionContext, session?: Session<Data>): Promise<void>
  /** Rotate the session id on the next commit (call on privilege change - login - to defend against
   * session fixation). Data is preserved; the old store record is dropped. */
  regenerate(session: Session<Data>): void
}

const DAY_SECONDS = 86_400
// 256-bit floor, matching @nifrajs/core's signed-cookie/webhook guard. Sessions sign via core's
// signValue (which enforces the same bar); this early check gives an auth-specific message before
// delegating. Measured in UTF-8 bytes, not characters.
const MIN_SECRET_BYTES = 32
const SECRET_ENCODER = new TextEncoder()

const encodeBase64Url = (bytes: Uint8Array): string => {
  let bin = ""
  for (const b of bytes) bin += String.fromCharCode(b)
  return btoa(bin)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/={1,2}$/, "")
}

/** A 256-bit random session id (base64url). High-entropy + unguessable - the cookie also signs it. */
const randomId = (): string => encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)))

// A store-mode cookie carries `<id>*<tag>`, and the tag changes with what says who the visitor is, so
// a response that changes who is signed in under a kept id still changes the cookie. `*` is outside the
// id alphabet; a cookie without a tag was written before tags existed. A cookie-mode payload carries
// the same tag once `identity` is set.
const DATA_TAG = /^([^*]+)\*([A-Za-z0-9_-]{12})$/
const TAG = /^[A-Za-z0-9_-]{12}$/
const randomTag = (): string => encodeBase64Url(crypto.getRandomValues(new Uint8Array(9)))

// A value JSON cannot hold compares as changed, so its session takes a new tag.
const snapshot = (data: unknown): string | undefined => {
  try {
    return JSON.stringify(data)
  } catch {
    return undefined
  }
}

// A revoked id keeps a marker under its own key. A request that loaded the session before logout and
// commits after it rewrites the record, and a blind `set` cannot be made conditional on every store,
// but it cannot overwrite a key it never writes. `.` is outside the base64url id alphabet.
const revokedKey = (id: string): string => `${id}${REVOKED_SUFFIX}`

function revocationKeys(id: string): string[] {
  const family = sessionFamily(id)
  const keys = [revokedKey(id), `${id}${ROTATED_SUFFIX}`]
  if (family !== id) keys.push(revokedKey(family))
  return keys
}

async function readStore(store: SessionStore, keys: readonly string[]) {
  if (store.getMany === undefined) return Promise.all(keys.map((key) => store.get(key)))
  const records = await store.getMany(keys)
  if (records.length !== keys.length)
    throw new TypeError("SessionStore.getMany returned the wrong number of records")
  return records
}

async function rotatedSessionExists(store: SessionStore, id: string): Promise<boolean> {
  const familyRevocation = revokedKey(sessionFamily(id))
  if (store.getMany === undefined) {
    return (await store.get(id)) !== undefined && (await store.get(familyRevocation)) === undefined
  }
  const [record, marker] = await readStore(store, [id, familyRevocation])
  return record !== undefined && marker === undefined
}

// A superseded cookie is still the user's own while the rotating response is on its way to the
// browser. Past that it is a copy someone else kept (a planted pre-login cookie), and it must not end
// the session that replaced it.
const ROTATION_GRACE_MS = 60_000

interface Payload {
  data: Record<string, unknown>
  expiresAt: number
  tag?: string | undefined
}

/** Validate a cookie-mode payload at the trust boundary - malformed JSON / shape → `null` (no session). */
const parsePayload = (json: string): Payload | null => {
  let value: unknown
  try {
    value = JSON.parse(json)
  } catch {
    return null
  }
  if (typeof value !== "object" || value === null) return null
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: value was checked as a non-null object immediately above.
  const obj = value as Record<string, unknown>
  if (typeof obj.expiresAt !== "number" || !Number.isFinite(obj.expiresAt)) return null
  if (typeof obj.data !== "object" || obj.data === null) return null
  return {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: obj.data was checked as a non-null object immediately above.
    data: obj.data as Record<string, unknown>,
    expiresAt: obj.expiresAt,
    tag: typeof obj.tag === "string" && TAG.test(obj.tag) ? obj.tag : undefined,
  }
}

export function createSessions<Data extends Record<string, unknown> = Record<string, unknown>>(
  options: SessionOptions<Data>,
): SessionManager<Data> {
  const { secret, store } = options
  // A cached marker miss can authenticate or recreate a session after logout, even with fixed expiry.
  if (store?.consistency !== undefined && store.consistency !== "strong") {
    throw new Error(
      "[nifra/auth] sessions require a strongly consistent store for logout and rotation; " +
        "eventually consistent stores such as KVSessionStore are not supported. " +
        "Use a strongly consistent shared SessionStore instead.",
    )
  }
  const secretList = typeof secret === "string" ? [secret] : secret
  if (secretList.length === 0) {
    throw new Error("[nifra/auth] session secret list cannot be empty")
  }
  for (const s of secretList) {
    if (SECRET_ENCODER.encode(s).length < MIN_SECRET_BYTES) {
      throw new Error(
        `[nifra/auth] session secret must be at least ${MIN_SECRET_BYTES} bytes (256-bit). Generate one with: openssl rand -base64 32`,
      )
    }
  }
  const cookieName = options.cookieName ?? "nifra_session"
  const maxAge = options.maxAge ?? 7 * DAY_SECONDS
  if (!Number.isSafeInteger(maxAge) || maxAge < 0) {
    throw new RangeError("[nifra/auth] session maxAge must be a finite non-negative safe integer")
  }
  const rolling = options.rolling ?? true
  const now = options.now ?? (() => Date.now())
  const acceptLegacy = options.acceptLegacyCookies === true
  // Annotated (not just `?? {}`) so `cookieOpts.path`/`.domain` stay typed - `?? {}` alone widens the
  // type to include the empty-object literal, which the package's build tsconfig rejects on access.
  const cookieOpts: SessionCookieOptions = options.cookie ?? {}
  const identity = options.identity
  if (identity?.length === 0) {
    throw new Error(
      "[nifra/auth] session identity must name at least one data key; with none, a sign-in would not change the session cookie's tag",
    )
  }
  // What says who the visitor is: the keys `identity` names, or all of the data.
  const identityOf = (data: Readonly<Record<string, unknown>> | undefined): unknown => {
    if (identity === undefined || data === undefined) return data
    const entries: [string, unknown][] = []
    for (const key of identity) if (Object.hasOwn(data, key)) entries.push([key, data[key]])
    return Object.fromEntries(entries)
  }

  interface State {
    id: string | undefined
    readonly data: Map<keyof Data, Data[keyof Data]>
    expiresAt: number | undefined
    regenerate: boolean
    // The cookie's tag, and what said who the visitor is when it was given: store mode always, cookie
    // mode once `identity` is set.
    tag: string | undefined
    visitor: string | undefined
  }
  // Per-manager so the WeakMap is typed to this `Data` (no `any`); a session can only be committed by
  // the manager that created it.
  const states = new WeakMap<Session<Data>, State>()

  const make = (init: {
    id?: string
    data?: Record<string, unknown>
    expiresAt?: number
    tag?: string | undefined
  }): Session<Data> => {
    const state: State = {
      id: init.id,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the Map erases per-key value types; the public generic signatures restore them at the edge.
      data: new Map(Object.entries(init.data ?? {}) as [keyof Data, Data[keyof Data]][]),
      expiresAt: init.expiresAt,
      regenerate: false,
      tag: init.tag,
      // Taken now: a store may hand back the object it holds, and a value read from it can be changed
      // in place before the commit.
      visitor:
        store === undefined && identity === undefined ? undefined : snapshot(identityOf(init.data)),
    }
    const session: Session<Data> = {
      get: <K extends keyof Data>(key: K) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: state.data entries for key K are only written through Session<Data>.set or deserialized session state.
        state.data.get(key) as Data[K] | undefined,
      set: (key, value) => {
        state.data.set(key, value)
      },
      unset: (key) => {
        state.data.delete(key)
      },
      has: (key) => state.data.has(key),
      clear: () => {
        state.data.clear()
      },
      get data() {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: state.data holds [keyof Data, Data[keyof Data]] pairs, so Object.fromEntries yields Partial<Data>.
        return Object.fromEntries(state.data) as Partial<Data>
      },
      get isEmpty() {
        return state.data.size === 0
      },
    }
    states.set(session, state)
    return session
  }

  const stateOf = (session: Session<Data>, op: string): State => {
    const state = states.get(session)
    if (state === undefined) {
      throw new Error(`[nifra/auth] ${op}: session was not created by this manager`)
    }
    return state
  }

  // The cookie name is signed with the value, so when two managers share a secret one's cookie does
  // not verify as the other's. On the wire the cookie keeps its `value.signature` shape.
  const bound = `${cookieName}\n`
  const sign = async (value: string): Promise<string> =>
    (await signValue(`${bound}${value}`, secret)).slice(bound.length)
  const unsign = async (raw: string): Promise<string | null> => {
    const named = await unsignValue(`${bound}${raw}`, secret)
    if (named !== null) return named.slice(bound.length)
    if (!acceptLegacy) return null
    // Signed before names were bound; re-signed bound on its next commit.
    const legacy = await unsignValue(raw, secret)
    return legacy === null || legacy.includes("\n") ? null : legacy
  }

  const loadFromRaw = async (raw: string | undefined): Promise<Session<Data>> => {
    if (raw === undefined || raw === "") return make({})
    const unsigned = await unsign(raw)
    if (unsigned === null) return make({}) // tampered / wrong secret → fail closed (anonymous)

    if (store !== undefined) {
      const tagged = DATA_TAG.exec(unsigned)
      const id = tagged?.[1] ?? unsigned
      // Only reachable with a value the app signed itself (legacy mode): never read a marker as a session.
      if (isSessionMarker(id)) return make({})
      const [record, revoked, rotated, familyRevoked] = await readStore(store, [
        id,
        ...revocationKeys(id),
      ])
      if (record === undefined) return make({})
      if (revoked !== undefined || rotated !== undefined || familyRevoked !== undefined) {
        await store.delete(id) // a commit that raced the logout wrote it back
        return make({})
      }
      if (record.expiresAt <= now()) {
        await store.delete(id) // expired - evict + treat as no session
        return make({})
      }
      return make({ id, data: record.data, expiresAt: record.expiresAt, tag: tagged?.[2] })
    }

    const payload = parsePayload(unsigned)
    if (payload === null || payload.expiresAt <= now()) return make({})
    // At most a fresh session's life: a legacy cookie, or any other value signed with this secret,
    // must not name its own expiry, which a non-rolling commit would keep.
    const expiresAt = Math.min(payload.expiresAt, now() + maxAge * 1000)
    return make({ data: payload.data, expiresAt, tag: payload.tag })
  }

  const sessionCookie = (c: SessionContext): string | undefined =>
    c.request !== undefined && hasDuplicateCookie(c.request.headers.get("cookie"), cookieName)
      ? undefined
      : c.cookies[cookieName]

  const get = (c: SessionContext): Promise<Session<Data>> => loadFromRaw(sessionCookie(c))

  // Read-only load from a raw Request - for @nifrajs/web loaders, which have the request but can't write
  // cookies (commit/destroy belong in a route/action with the full Context). Same verify + expiry.
  const read = (request: Request): Promise<Session<Data>> =>
    hasDuplicateCookie(request.headers.get("cookie"), cookieName)
      ? loadFromRaw(undefined)
      : loadFromRaw(parseCookies(request.headers.get("cookie"))[cookieName])

  const writeCookie = (c: SessionContext, value: string, expiresAt: number): void => {
    const maxAgeSeconds = Math.max(0, Math.floor((expiresAt - now()) / 1000))
    c.set.cookie(cookieName, value, { ...cookieOpts, maxAge: maxAgeSeconds })
  }

  // Marker first: a racing commit's write either precedes the delete below or follows the marker.
  const revoke = async (id: string): Promise<void> => {
    if (store === undefined) return
    await store.set(revokedKey(sessionFamily(id)), { data: {}, expiresAt: now() + maxAge * 1000 })
    await store.delete(id)
  }

  const commit = async (c: SessionContext, session: Session<Data>): Promise<void> => {
    const state = stateOf(session, "commit")
    const previousExpiry = state.expiresAt
    // Capture before store reads so a later logout's marker outlives this renewal.
    const committedAt = now()
    // The loaded expiry still fences a request after its revocation marker has been collected.
    if (previousExpiry !== undefined && previousExpiry <= committedAt) return
    // Rolling → slide the expiry; absolute → keep the original (set on the first commit).
    const expiresAt =
      rolling || previousExpiry === undefined ? committedAt + maxAge * 1000 : previousExpiry
    const data: Record<string, unknown> = Object.fromEntries(state.data)

    if (store !== undefined) {
      if (state.id !== undefined) {
        // A loaded session commits only while its record exists and no logout has marked it. The
        // record covers a marker already evicted; the marker covers a logout between its two writes.
        const [current, revoked, rotated, familyRevoked] = await readStore(store, [
          state.id,
          ...revocationKeys(state.id),
        ])
        // Check again after the reads: a delayed store operation can outlive both session and marker.
        if (
          current === undefined ||
          revoked !== undefined ||
          rotated !== undefined ||
          familyRevoked !== undefined ||
          (previousExpiry !== undefined && previousExpiry <= now())
        )
          return
      }
      const record = { data, expiresAt } satisfies SessionRecord
      const visitor = snapshot(identityOf(data))
      const identityChanged =
        identity !== undefined && (visitor === undefined || visitor !== state.visitor)
      const previousId = state.regenerate || identityChanged ? state.id : undefined
      const loaded = state.id !== undefined && previousId === undefined
      if (previousId !== undefined) {
        const nextId = `${sessionFamily(previousId)}~${randomId()}`
        const rotated = await rotateExisting(store, previousId, nextId, record, {
          data: { rotatedAt: committedAt },
          expiresAt: committedAt + maxAge * 1000,
        })
        if (!rotated) return
        if (previousExpiry !== undefined && previousExpiry <= now()) {
          await revoke(nextId)
          return
        }
        state.id = nextId
      } else {
        state.id ??= randomId()
        // A store with `replace` makes the renewal conditional, so a logout landing after the checks
        // above wins outright; any other store relies on keeping the marker until it expires.
        if (!loaded || store.replace === undefined) {
          await store.set(state.id, record)
          // The renewed record may have expired while the write was in flight, and a logout in that
          // gap found nothing to mark, so the write would revive what it ended.
          if (loaded && previousExpiry !== undefined && previousExpiry <= now()) {
            await store.delete(state.id)
            return
          }
        } else if (!(await store.replace(state.id, record))) return
      }
      state.regenerate = false
      // Checked after the write: a revocation that lands before it is seen here, one that lands after
      // it deletes the record itself. Either way the cookie is left alone - the browser may hold a
      // newer session by now, and this response must not replace or clear it.
      if (
        loaded &&
        (await readStore(store, revocationKeys(state.id))).some((marker) => marker !== undefined)
      ) {
        await store.delete(state.id)
        return
      }
      const tag = tagFor(state, visitor)
      const signed = await sign(tag === undefined ? state.id : `${state.id}*${tag}`)
      if (previousId !== undefined && !(await rotatedSessionExists(store, state.id))) {
        await store.delete(state.id)
        return
      }
      state.expiresAt = expiresAt
      state.tag = tag
      state.visitor = visitor
      writeCookie(c, signed, expiresAt)
      return
    }
    // Cookie mode: the (signed) payload IS the cookie. serializeCookie enforces the 4 KB cap. With
    // `identity` set it carries a tag, which the keep-alive hook compares in place of the data;
    // JSON.stringify leaves an undefined tag out.
    let visitor: string | undefined
    let tag: string | undefined
    if (identity !== undefined) {
      visitor = snapshot(identityOf(data))
      tag = (state.regenerate ? undefined : tagFor(state, visitor)) ?? randomTag()
    }
    const signed = await sign(JSON.stringify({ data, expiresAt, tag } satisfies Payload))
    state.expiresAt = expiresAt
    state.regenerate = false
    state.tag = tag
    state.visitor = visitor
    writeCookie(c, signed, expiresAt)
  }

  // The tag a commit writes: the one the session holds while what says who the visitor is stays the
  // same, so a cookie written before tags existed keeps its form until then.
  const tagFor = (state: State, visitor: string | undefined): string | undefined =>
    visitor !== undefined && visitor === state.visitor ? state.tag : randomTag()

  // Whether logging out with this id may end its whole family: the live generation always may, a
  // rotated-away one only within the grace window, and an id with neither record nor marker never.
  const speaksForFamily = async (activeStore: SessionStore, id: string): Promise<boolean> => {
    const [record, rotated] = await Promise.all([
      activeStore.get(id),
      activeStore.get(`${id}${ROTATED_SUFFIX}`),
    ])
    if (rotated === undefined) return record !== undefined
    const stamped = rotated.data.rotatedAt
    // Markers written before the stamp existed carry the rotation time only through their expiry.
    const rotatedAt = typeof stamped === "number" ? stamped : rotated.expiresAt - maxAge * 1000
    return now() - rotatedAt < ROTATION_GRACE_MS
  }

  const destroy = async (c: SessionContext, session?: Session<Data>): Promise<void> => {
    const state = session === undefined ? undefined : states.get(session)
    if (store !== undefined) {
      if (session !== undefined) {
        const id = state?.id
        if (id !== undefined && !isSessionMarker(id)) await revoke(id)
      } else {
        // Revoke the record addressed by the signed request cookie even when the caller did not
        // first load a Session object. The signature check prevents deleting attacker-chosen IDs.
        const raw = sessionCookie(c)
        const unsigned = raw === undefined ? null : await unsign(raw)
        const id = unsigned === null ? null : (DATA_TAG.exec(unsigned)?.[1] ?? unsigned)
        if (id !== null && !isSessionMarker(id)) {
          if (await speaksForFamily(store, id)) await revoke(id)
          else await store.delete(id)
        }
      }
    }
    // A later commit of this object must neither write the ended data back (cookie mode) nor vanish
    // against the revocation marker (store mode).
    if (state !== undefined) {
      state.id = undefined
      state.expiresAt = undefined
      state.regenerate = false
      state.data.clear()
    }
    const deleteOpts: { path: string; domain?: string } = {
      path: cookieOpts.path ?? "/",
    }
    if (cookieOpts.domain !== undefined) deleteOpts.domain = cookieOpts.domain
    c.set.deleteCookie(cookieName, deleteOpts)
  }

  const regenerate = (session: Session<Data>): void => {
    stateOf(session, "regenerate").regenerate = true
  }

  return { get, read, commit, destroy, regenerate }
}
