/**
 * `@nifrajs/web/service-worker` - generate a service worker from a build manifest.
 *
 * A service worker is the one piece of an app that outlives a deploy, keeps serving after you have
 * stopped, and can hand one user a response produced for another. So the generated worker is
 * deliberately narrow, and every rule below exists because the permissive version of it is a bug:
 *
 *   - **Only content-hashed assets are precached.** A hashed URL names its bytes, so serving it from
 *     cache forever is correct by construction. Anything unhashed is left to the network.
 *   - **Documents are never cached.** Only navigations that FAIL are answered, and only with the
 *     offline page you nominate. A cached HTML document is how a service worker serves one signed-in
 *     user the page rendered for another; there is no per-user story here worth that risk.
 *   - **GET, same-origin, `ok`, and not `no-store`.** Anything else goes straight to the network.
 *   - **The cache name carries the build id.** A deploy that changed the assets gets a new cache, and
 *     activation deletes every older one, so a stale worker cannot pin an old build indefinitely.
 *     Only caches named `<cacheName>:<buildId>` are the worker's: the origin's other caches - another
 *     app's, or data the page stored itself - are never read, written or deleted.
 *   - **Only this build's precached URLs are answered.** Every other request, an API call included,
 *     goes to the network untouched.
 *
 * It is opt-in and generated at build time; an app that does not call this ships nothing.
 */

/** The parts of a `BuildManifest` a worker needs. Structural, so a caller can pass extra fields. */
export interface ServiceWorkerManifest {
  readonly entry: string
  readonly assets: readonly string[]
  readonly css?: readonly string[]
}

export interface ServiceWorkerOptions {
  /**
   * Distinguishes this build's cache from the last one. Use something that changes exactly when the
   * assets do - a content hash, a commit sha, a release version.
   */
  readonly buildId: string
  /**
   * URL of a page to serve when a navigation fails and the network is unreachable. It must be a
   * static, user-independent document (a prerendered `/offline`), because every visitor gets the same
   * bytes. Install fails rather than store it, or any precached URL, when the response is an error, a
   * redirect, or marked `private` or `no-store`. Omit it and failed navigations simply fail, which is
   * the honest default.
   */
  readonly offlineUrl?: string
  /**
   * Cache name prefix, and the namespace activation cleans: every cache named `<cacheName>:<id>` other
   * than this build's is deleted. Give each worker sharing an origin its own. Default `nifra`.
   */
  readonly cacheName?: string
  /** Extra same-origin URLs to precache. Only pass immutable ones. */
  readonly additionalPrecache?: readonly string[]
}

const SW_URL = /^\/[\w\-./@%]*$/

/** A precache URL has to be same-origin, rooted, and free of anything that could break out of a list. */
import { jsStringLiteral } from "./internal/js-string.ts"

function assertPrecachable(url: string, label: string): void {
  if (typeof url !== "string" || url === "") {
    throw new Error(`[nifra/service-worker] ${label} must be a non-empty string`)
  }
  if (!url.startsWith("/") || url.startsWith("//")) {
    throw new Error(
      `[nifra/service-worker] ${label} must be a root-relative same-origin path, got ${JSON.stringify(url)}`,
    )
  }
  if (!SW_URL.test(url)) {
    throw new Error(
      `[nifra/service-worker] ${label} contains characters that are not valid in an asset path: ${JSON.stringify(url)}`,
    )
  }
}

/**
 * Generate the service worker source for a build.
 *
 * Write the result to a file served from the ORIGIN ROOT (`/sw.js`): a worker's default scope is its
 * own directory, so one served from `/assets/` could never control the pages it exists for.
 */
export function generateServiceWorker(
  manifest: ServiceWorkerManifest,
  options: ServiceWorkerOptions,
): string {
  if (typeof options.buildId !== "string" || options.buildId.trim() === "") {
    throw new Error("[nifra/service-worker] buildId is required and must be non-empty")
  }
  if (/[^\w.-]/.test(options.buildId)) {
    throw new Error(
      `[nifra/service-worker] buildId must be word characters, dots or hyphens, got ${JSON.stringify(options.buildId)}`,
    )
  }
  const prefix = options.cacheName ?? "nifra"
  if (/[^\w.-]/.test(prefix)) {
    throw new Error(`[nifra/service-worker] cacheName must be word characters, dots or hyphens`)
  }

  const precache = [
    manifest.entry,
    ...manifest.assets,
    ...(manifest.css ?? []),
    ...(options.additionalPrecache ?? []),
  ]
  for (const url of precache) assertPrecachable(url, "precache url")
  const offline = options.offlineUrl
  if (offline !== undefined) assertPrecachable(offline, "offlineUrl")

  // De-duped and sorted so an unchanged build produces an unchanged worker - a byte-identical file
  // means the browser does not treat it as an update.
  const urls = [...new Set(offline === undefined ? precache : [...precache, offline])].sort()

  return `// Generated by @nifrajs/web/service-worker. Do not edit.
const OWNED = ${JSON.stringify(`${prefix}:`)}
const CACHE = OWNED + ${JSON.stringify(options.buildId)}
const PRECACHE = ${JSON.stringify(urls)}
const OWN_URLS = new Set(PRECACHE.map((path) => new URL(path, self.location.origin).href))
const OWN = { cacheName: CACHE }
const OFFLINE = ${offline === undefined ? "null" : JSON.stringify(offline)}

// Whether every visitor may be served these bytes from this cache. CacheStorage itself ignores
// Cache-Control, and a redirect can land one visitor's page under a shared URL.
const shareable = (response) =>
  response.ok &&
  response.type === "basic" &&
  !response.redirected &&
  !(response.headers.get("cache-control") ?? "")
    .split(",")
    .some((directive) => /^\\s*(?:no-store|private)\\s*(?:=|$)/i.test(directive))

self.addEventListener("install", (event) => {
  // Every response is checked before any is stored, so a refused one leaves this build's cache
  // empty and the install failed, as addAll would on an error status. Take over as soon as the new
  // assets are stored; the activate handler drops the old cache, so waiting would only serve stale
  // bytes for longer.
  event.waitUntil(
    Promise.all(
      PRECACHE.map((url) =>
        fetch(url).then((response) => {
          if (shareable(response)) return response
          throw new TypeError("[nifra/web] not precached, the response is not shareable: " + url)
        }),
      ),
    )
      .then((responses) =>
        caches.open(CACHE).then((c) => Promise.all(responses.map((r, i) => c.put(PRECACHE[i], r)))),
      )
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      // Neither the prefix nor a build id can hold a colon, so the first one ends the namespace.
      .then((keys) => keys.filter((k) => k !== CACHE && k.startsWith(OWNED)))
      .then((old) => Promise.all(old.map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener("fetch", (event) => {
  const request = event.request
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // Navigations: network only, with the offline document as a last resort. A cached HTML response is
  // how one user gets served the page rendered for another, so nothing is stored here.
  if (request.mode === "navigate") {
    if (OFFLINE === null) return
    event.respondWith(
      fetch(request).catch(() => caches.match(OFFLINE, OWN).then((r) => r ?? Response.error())),
    )
    return
  }

  // Assets: cache first, because every precached URL is content-hashed and therefore immutable. Only
  // this build's URLs are answered, and only from this build's cache: every other request, an API
  // call included, goes to the network, and another cache on the origin is never read.
  if (!OWN_URLS.has(url.href)) return
  event.respondWith(
    caches.match(request, OWN).then((hit) => {
      if (hit !== undefined) return hit
      return fetch(request).then((response) => {
        if (shareable(response)) {
          const copy = response.clone()
          void caches.open(CACHE).then((c) => c.put(request, copy))
        }
        return response
      })
    }),
  )
})
`
}

/**
 * The registration snippet, for a `<script>` in your document shell.
 *
 * Registration is deliberately deferred to `load`: a worker installing during first paint competes
 * with the page it is meant to speed up.
 */
export function serviceWorkerRegistration(scriptUrl = "/sw.js"): string {
  assertPrecachable(scriptUrl, "scriptUrl")
  return `if("serviceWorker"in navigator){addEventListener("load",function(){navigator.serviceWorker.register(${jsStringLiteral(scriptUrl)}).catch(function(){})})}`
}
