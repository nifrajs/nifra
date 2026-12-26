# @nifrajs/devtools

## 5.22.0

### Patch Changes

- @nifrajs/otel@5.22.0

## 5.21.0

### Patch Changes

- @nifrajs/otel@5.21.0

## 5.20.0

### Patch Changes

- 7cfaa40: Clear non-test/non-benchmark anti-slop findings across 27 packages (internal type-narrowing, property-assignment, and boundary-safety-comment cleanup; no public API behavior changes).
- Updated dependencies [797851b]
  - @nifrajs/otel@5.20.0

## 5.19.0

### Patch Changes

- @nifrajs/otel@5.19.0

## 5.18.1

### Patch Changes

- @nifrajs/otel@5.18.1

## 5.18.0

### Patch Changes

- Updated dependencies [833fc80]
  - @nifrajs/otel@5.18.0

## 5.17.0

### Patch Changes

- @nifrajs/otel@5.17.0

## 5.16.0

### Patch Changes

- Updated dependencies [50718d5]
- Updated dependencies [77d1821]
  - @nifrajs/otel@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/otel@5.15.1

## 5.15.0

### Patch Changes

- @nifrajs/otel@5.15.0

## 5.14.0

### Patch Changes

- @nifrajs/otel@5.14.0

## 5.13.0

### Patch Changes

- @nifrajs/otel@5.13.0

## 5.12.1

### Patch Changes

- @nifrajs/otel@5.12.1

## 5.12.0

### Patch Changes

- @nifrajs/otel@5.12.0

## 5.11.0

### Patch Changes

- @nifrajs/otel@5.11.0

## 5.10.0

### Patch Changes

- @nifrajs/otel@5.10.0

## 5.9.0

### Patch Changes

- @nifrajs/otel@5.9.0

## 5.8.0

### Patch Changes

- @nifrajs/otel@5.8.0

## 5.7.0

### Patch Changes

- Updated dependencies [b141cf4]
  - @nifrajs/otel@5.7.0

## 5.6.0

### Minor Changes

- b7fb47f: A kept page that a partially prerendered document filled stops its holes while it is hidden: a hole still loading is cancelled on the server, and a hole reload on its way is dropped. When the page comes back, its restore names the hole hosts in the data request, so each hole refills in place with `aria-busy="true"` until the fill lands, also on a route with `keepAlive: { revalidate: false }`. A `keepAlive` route's shared shell renders the page inside the same slot wrappers as the app's other documents, so it hydrates; an interactive hole on a kept React page keeps its own root, and its state, while `<Activity>` hides the page, its effects pause with the page, and its root goes when the page is dropped. `renderFragment` gets `hydrates` for the HTML a hole's own root hydrates, which the React adapter renders inside an `<Activity>`.
  
  In an app with both `keepAlive` routes and live refresh, a live reload keeps the owners whose keys did not change, as it does without `keepAlive`. A kept page is not watched while it is hidden; when it comes back, what changed meanwhile reloads, and while the page runs its own reload, live refresh waits for that load's grant instead of loading the page a second time.
  
  In development, a keep-alive app lists its kept pages on `window.__nifraKeepAlive` (`KEPT_PAGES_GLOBAL`, `KeptPageInfo` from `@nifrajs/web/keep-alive`): instance, path, route, hidden time and element count. Adapters report each slot's elements with `noteKeptView`. The `@nifrajs/devtools` overlay shows the list under its request log. Production builds drop it.

### Patch Changes

- @nifrajs/otel@5.6.0

## 5.5.1

### Patch Changes

- @nifrajs/otel@5.5.1

## 5.5.0

### Patch Changes

- @nifrajs/otel@5.5.0

## 5.4.0

### Patch Changes

- @nifrajs/otel@5.4.0

## 5.3.0

### Patch Changes

- Updated dependencies [7ab9692]
- Updated dependencies [3553267]
  - @nifrajs/otel@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/otel@5.2.1

## 5.2.0

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- Updated dependencies [9498cf8]
  - @nifrajs/otel@5.2.0

## 5.1.0

### Patch Changes

- abb4354: The package now ships the MIT `LICENSE` text, as every other @nifrajs package already did.
- @nifrajs/otel@5.1.0

## 5.0.0

### Patch Changes

- 7775c2b: Detach AG-UI viewers on initial or later output overflow, cancel unlogged work, and preserve logged run results for replay. Parse fragmented agent SSE frames with linear scanning and UTF-8 accounting. Bound each DevTools connection's pending bytes and close stalled readers, replaying only the recent history that fits.
- 2f09afb: `tracing()` now reports a matched request's route template as `url.path` (for example `/users/:id`), so an email, an id or a token in a path segment no longer reaches the trace backend. Pass `rawUrlPath: true` to report the raw path as before. Requests that match no route still report their raw path. DevTools installs its own tracing with `rawUrlPath: true`, so its local request log is unchanged.
- Updated dependencies [a0a02f4]
- Updated dependencies [0aed425]
- Updated dependencies [eaf030b]
- Updated dependencies [7de0397]
- Updated dependencies [4199ff3]
- Updated dependencies [90d9ee6]
- Updated dependencies [364a234]
- Updated dependencies [c06cba5]
- Updated dependencies [f4d3852]
- Updated dependencies [4a82ae0]
- Updated dependencies [0ff867a]
- Updated dependencies [e7391bf]
- Updated dependencies [0b80a59]
- Updated dependencies [c64db12]
- Updated dependencies [3753104]
- Updated dependencies [4b3b1fa]
- Updated dependencies [3562557]
- Updated dependencies [53087f3]
- Updated dependencies [2def6c7]
- Updated dependencies [b5b5bc3]
- Updated dependencies [22e1777]
- Updated dependencies [3a483cd]
- Updated dependencies [35f52c7]
- Updated dependencies [343cb81]
- Updated dependencies [d91fd44]
- Updated dependencies [b13e071]
- Updated dependencies [077657f]
- Updated dependencies [a5963cb]
- Updated dependencies [05aac0e]
- Updated dependencies [1a6616f]
- Updated dependencies [7775c2b]
- Updated dependencies [846e2f6]
- Updated dependencies [aadd9fc]
- Updated dependencies [ea16748]
- Updated dependencies [fc0284a]
- Updated dependencies [5b22f4d]
- Updated dependencies [1b94593]
- Updated dependencies [9f58295]
- Updated dependencies [9de83f4]
- Updated dependencies [fc1a30e]
- Updated dependencies [2f09afb]
- Updated dependencies [b9608ac]
- Updated dependencies [7a165de]
- Updated dependencies [4064f36]
- Updated dependencies [48aad8c]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [b80ce77]
- Updated dependencies [9b1acc9]
- Updated dependencies [740109f]
- Updated dependencies [e0a25fe]
- Updated dependencies [3630b6e]
- Updated dependencies [1290c6d]
- Updated dependencies [d0a7d58]
  - @nifrajs/core@5.0.0
  - @nifrajs/otel@5.0.0

## 4.0.2

### Patch Changes

- @nifrajs/otel@4.0.2

## 4.0.1

### Patch Changes

- @nifrajs/otel@4.0.1

## 4.0.0

### Patch Changes

- aeb2756: The DevTools stream and `/state` snapshot require a loopback URL host (`localhost`, `127.0.0.1`, `[::1]` or `*.localhost`) as well as a loopback socket peer, as `allowRemote` documents. A request from this machine naming another host is refused unless `allowRemote` is set.
- be24b74: fix(devtools): construct on runtimes without `process`

  `devtools()` reads `NODE_ENV` through `globalThis.process`, so it constructs (disabled by default) on
  Cloudflare Workers without `nodejs_compat`.

- Updated dependencies [dde125b]
- Updated dependencies [72b62fa]
- Updated dependencies [aa44e93]
- Updated dependencies [4a3ee60]
- Updated dependencies [aad6297]
- Updated dependencies [dad0d41]
- Updated dependencies [538adc2]
- Updated dependencies [f47edd1]
- Updated dependencies [df9530a]
- Updated dependencies [3e6973f]
- Updated dependencies [25e8edf]
- Updated dependencies [2b5e5fc]
- Updated dependencies [3b090de]
- Updated dependencies [da7d792]
- Updated dependencies [612a296]
- Updated dependencies [fb14dfa]
- Updated dependencies [8ae97f6]
- Updated dependencies [4af6f39]
- Updated dependencies [ca8b50d]
- Updated dependencies [b00a889]
- Updated dependencies [b53d64f]
- Updated dependencies [66fd712]
- Updated dependencies [9c3d524]
- Updated dependencies [738e7a1]
- Updated dependencies [4801cac]
- Updated dependencies [1b2d53a]
- Updated dependencies [25fe13d]
- Updated dependencies [0852290]
- Updated dependencies [0589dbe]
- Updated dependencies [2e2d8c0]
- Updated dependencies [856f5ce]
- Updated dependencies [18aa5aa]
- Updated dependencies [cfd86b3]
- Updated dependencies [8ff96c9]
- Updated dependencies [4c46199]
- Updated dependencies [eef4932]
- Updated dependencies [6de8686]
- Updated dependencies [d7892ea]
- Updated dependencies [4936309]
- Updated dependencies [ff5a779]
- Updated dependencies [bbdc5a1]
- Updated dependencies [10bc446]
- Updated dependencies [e8270d9]
- Updated dependencies [ff4a062]
- Updated dependencies [43ba944]
- Updated dependencies [46c741a]
- Updated dependencies [7bfa25e]
- Updated dependencies [4936309]
- Updated dependencies [6e257a6]
- Updated dependencies [4a03d30]
- Updated dependencies [8e30090]
- Updated dependencies [28f3aaf]
- Updated dependencies [ac703a1]
- Updated dependencies [e1b89c0]
- Updated dependencies [1afbe9f]
- Updated dependencies [50e68d9]
- Updated dependencies [b8af5cf]
- Updated dependencies [6d87951]
- Updated dependencies [76b7aa8]
- Updated dependencies [6d20355]
- Updated dependencies [6907cbe]
- Updated dependencies [b64c3ee]
- Updated dependencies [bda9637]
- Updated dependencies [81c720e]
- Updated dependencies [ed60b23]
- Updated dependencies [a158b74]
- Updated dependencies [ff25d68]
  - @nifrajs/core@4.0.0
  - @nifrajs/otel@4.0.0

## 3.5.0

### Patch Changes

- @nifrajs/otel@3.5.0

## 3.4.0

### Patch Changes

- @nifrajs/otel@3.4.0

## 3.3.0

### Patch Changes

- @nifrajs/otel@3.3.0

## 3.2.0

### Patch Changes

- @nifrajs/otel@3.2.0

## 3.1.0

### Patch Changes

- @nifrajs/otel@3.1.0

## 3.0.0

### Patch Changes

- Updated dependencies [f3d2a35]
- Updated dependencies [6e43c15]
- Updated dependencies [f0fd370]
- Updated dependencies [86a555b]
- Updated dependencies [8c5f4cf]
- Updated dependencies [f0fd370]
- Updated dependencies [381bbf3]
- Updated dependencies [36801ae]
- Updated dependencies [9acadba]
- Updated dependencies [99fc683]
- Updated dependencies [73d894d]
  - @nifrajs/core@3.0.0
  - @nifrajs/otel@3.0.0

## 2.14.1

### Patch Changes

- @nifrajs/otel@2.14.1

## 2.14.0

### Patch Changes

- @nifrajs/otel@2.14.0

## 2.13.0

### Patch Changes

- @nifrajs/otel@2.13.0

## 2.12.1

### Patch Changes

- @nifrajs/otel@2.12.1

## 2.12.0

### Minor Changes

- 9a9346e: `app.use(plugin)` keeps the caller's server type. A plugin built with `definePlugin` whose input
  server type is not pinned used to widen the app to `Server<any, any>`, so every route declared
  before _and_ after the `use` lost its types and the typed client silently degraded to `any`. That
  case is now a compile error at the `use` call site, naming the definer to switch to; the plugin is
  unchanged at runtime.

  Pick the definer that matches what the plugin does: `defineContextPlugin<D>` when it adds context
  via `derive`/`decorate` (the registry threads through and `D` is added to every downstream handler
  context), `defineRouterPlugin` when it mounts routes/hooks and adds no context (mount as a side
  effect, return the app). `definePlugin` still works when its input type is pinned - annotate the
  parameter (`(app: typeof api) => ...`) or pass explicit type arguments.

  Every first-party plugin now threads: `jwt`, `tokenAuth`, `basicAuth`, `durableCommand`, `etag`,
  `compression`, `problemDetails`, `prettyJson`, `methodOverride`, `trailingSlash`, `cacheControl`,
  `devtools`, and `metrics` return an `IdentityPlugin`; `timing`, `language`, and `tracing` return a
  `ContextPlugin` of what they add (`{ timing }`, `{ language, languageMatch }`, and
  `{ trace, observation, causality }` respectively), so `c.timing` / `c.language` / `c.trace` are
  typed without a manual annotation. `combine(...)` is typed as an identity bundle and
  `namedCombine(name, ...)` is its deduped, named form.

  A type-level test asserts the threading for each definer shape, so a regression fails `typecheck`
  rather than surfacing as `any` in a downstream app.

### Patch Changes

- 0a91064: The loopback access gate reads the serving adapter's socket peer instead of the request URL's host.
  An adapter that reports a peer address decides the gate from that address alone (`127.0.0.0/8`,
  `::1`, and the IPv4-mapped `::ffff:127.x.x.x` form, with brackets and any zone suffix normalized
  away), so the inbound `Host` header no longer influences whether a caller counts as local. Runtimes
  with no socket peer, such as edge workers, keep the URL-host check.

  `allowRemote`, the origin check, and the optional `authorize` hook are unchanged.

- Updated dependencies [0efacea]
- Updated dependencies [9a9346e]
  - @nifrajs/otel@2.12.0

## 2.11.0

### Patch Changes

- @nifrajs/otel@2.11.0

## 2.10.0

### Patch Changes

- @nifrajs/otel@2.10.0

## 2.9.1

### Patch Changes

- @nifrajs/otel@2.9.1

## 2.9.0

### Patch Changes

- @nifrajs/otel@2.9.0

## 2.8.2

### Patch Changes

- @nifrajs/otel@2.8.2

## 2.8.1

### Patch Changes

- @nifrajs/otel@2.8.1

## 2.8.0

### Patch Changes

- @nifrajs/otel@2.8.0

## 2.7.1

### Patch Changes

- @nifrajs/otel@2.7.1

## 2.7.0

### Patch Changes

- @nifrajs/otel@2.7.0

## 2.6.1

### Patch Changes

- @nifrajs/otel@2.6.1

## 2.6.0

### Patch Changes

- @nifrajs/otel@2.6.0

## 2.5.0

### Patch Changes

- @nifrajs/otel@2.5.0

## 2.4.0

### Minor Changes

- 795357f: DevTools' request-trace buffer is now queryable, not just streamable.

  Alongside the live SSE overlay, the plugin serves a one-shot JSON snapshot at `/_nifra/devtools/state` - the recent request traces (method, path, status, duration, ISR status, response bytes), filterable by a `path` prefix and a `limit`, and guarded exactly like the stream (loopback-only unless `allowRemote`, origin-checked, optional `authorize` hook). A new `filterDevToolsEvents` export defines that query once, shared by the endpoint and its consumers.

  `nifra_inspect` (MCP) reads that snapshot for a running dev server, so an agent can SEE what its requests actually did - which route answered, the status, how long, ISR hit or miss - instead of inferring it from the response alone. It needs the app to mount the `devtools()` plugin (which auto-enables in development).

### Patch Changes

- @nifrajs/otel@2.4.0

## 2.3.0

### Patch Changes

- @nifrajs/otel@2.3.0

## 2.2.0

### Patch Changes

- @nifrajs/otel@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies [bd294bb]
  - @nifrajs/otel@2.1.0

## 2.0.0

### Patch Changes

- ade0c7a: Add a curated `@nifrajs/core/server` entry for the common HTTP runtime and dedicated subpaths for
  contracts, classification, cookies, logging, routing, Standard Schema, SEO, SSE, and webhooks. The
  package root remains backwards compatible, while new scaffolds and first-party runtime packages avoid
  eagerly parsing opt-in causality, invariant, manifest, reflection, capability, and assurance tooling.
- Updated dependencies [a7b1d60]
- Updated dependencies [eaac3d7]
- Updated dependencies [ade0c7a]
- Updated dependencies [82676e0]
- Updated dependencies [bc46cc9]
- Updated dependencies [1522d06]
- Updated dependencies [d91a45b]
- Updated dependencies [a7b1d60]
- Updated dependencies [a7b1d60]
  - @nifrajs/core@2.0.0
  - @nifrajs/otel@2.0.0

## 1.13.0

### Patch Changes

- @nifrajs/otel@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies [63d3845]
  - @nifrajs/otel@1.12.0

## 1.11.0

### Patch Changes

- @nifrajs/otel@1.11.0

## 1.10.0

### Patch Changes

- @nifrajs/otel@1.10.0

## 1.9.1

### Patch Changes

- @nifrajs/otel@1.9.1

## 1.9.0

### Patch Changes

- @nifrajs/otel@1.9.0

## 1.8.0

### Patch Changes

- @nifrajs/otel@1.8.0

## 1.7.0

### Patch Changes

- @nifrajs/otel@1.7.0

## 1.6.0

### Patch Changes

- Updated dependencies [d228ac4]
  - @nifrajs/otel@1.6.0

## 1.5.0

### Patch Changes

- Updated dependencies [bd3433f]
  - @nifrajs/otel@1.5.0

## 1.4.0

### Minor Changes

- 4d25970: Add one fail-open request-observation lifecycle shared by tracing, agent telemetry, and DevTools; secured development tooling; contract-based mock responses; validator-neutral schema/route reflection; executable render and storage adapter conformance modules; optional storage pagination/signing/copy capabilities; and metadata-preserving local file storage.

### Patch Changes

- Updated dependencies [4d25970]
  - @nifrajs/otel@1.4.0
