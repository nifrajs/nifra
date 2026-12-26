# @nifrajs/web-react

## 5.22.0

### Patch Changes

- Updated dependencies [7e172fe]
- Updated dependencies [036ec64]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [fc9b702]
- Updated dependencies [a5e4d38]
- Updated dependencies [cdeea12]
  - @nifrajs/web@5.22.0
  - @nifrajs/core@5.22.0

## 5.21.0

### Patch Changes

- Updated dependencies [e422a47]
- Updated dependencies [11c0754]
- Updated dependencies [bc1f9fd]
- Updated dependencies [f3069ac]
- Updated dependencies [98526da]
- Updated dependencies [eeb9e00]
- Updated dependencies [11c0754]
- Updated dependencies [532f1e1]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
  - @nifrajs/core@5.21.0
  - @nifrajs/web@5.21.0

## 5.20.0

### Patch Changes

- 797851b: Clear non-test/non-benchmark anti-slop findings across 17 packages and eliminate within-package clones in agent and agent-protocol (no public API behavior changes).
- Updated dependencies [31a8d06]
- Updated dependencies [c4eab72]
- Updated dependencies [48997d1]
- Updated dependencies [725b079]
- Updated dependencies [c4eab72]
- Updated dependencies [4a149f1]
- Updated dependencies [eb626b2]
  - @nifrajs/web@5.20.0
  - @nifrajs/core@5.20.0

## 5.19.0

### Patch Changes

- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.
- Updated dependencies [15e8c22]
- Updated dependencies [34342fd]
- Updated dependencies [a6a912a]
- Updated dependencies [14f6b4a]
  - @nifrajs/core@5.19.0
  - @nifrajs/web@5.19.0

## 5.18.1

### Patch Changes

- Updated dependencies [6566eb8]
  - @nifrajs/core@5.18.1
  - @nifrajs/web@5.18.1

## 5.18.0

### Patch Changes

- 1d693f4: Reduce request and rendering overhead across runtimes. Let the built-in rate limiter charge its in-memory store synchronously while retaining the public store's Promise interface. Reuse the loaded React server renderer for synchronous rendering of warm pages. Reduce response-framing allocations and connection-wide scans in the experimental Node engine.
- Updated dependencies [f1e842e]
- Updated dependencies [36e5760]
- Updated dependencies [a10ce62]
- Updated dependencies [b54a11d]
- Updated dependencies [0bb38ba]
- Updated dependencies [0bba010]
- Updated dependencies [0bba010]
- Updated dependencies [833fc80]
- Updated dependencies [24fef16]
- Updated dependencies [233d58a]
- Updated dependencies [c87a1db]
- Updated dependencies [b7c4eca]
- Updated dependencies [800b3f7]
- Updated dependencies [702ce70]
- Updated dependencies [0d6ac7f]
- Updated dependencies [1d693f4]
  - @nifrajs/core@5.18.0
  - @nifrajs/web@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [a6d0e89]
  - @nifrajs/core@5.17.0
  - @nifrajs/web@5.17.0

## 5.16.0

### Minor Changes

- 7bde145: `href()` and `rawHref()` no longer throw on a value that comes from data. A param that is missing, empty, `.`, `..` or an unpaired surrogate, a `hash` with an unpaired surrogate, a `search` key reserved for route-slot state, a slot target that was itself refused, and a `rawHref` path that is not same-origin now log a `console.error` that names the route and the param, never the value, and return an inert `Href`. The default log remembers the last 64 distinct messages and writes each once, so a page of rows with the same bad param is one line; past 64 it starts over. `onHrefRefused(report)` takes over: it hears every refusal, in place of the log, so an app can send them to its error tracker.
  
  `Link`, `NavLink`, `Navigate`, `setSearchParams`, `navigate()` in every adapter, and a click, modified click or middle click on a plain `<a>` holding the inert value all do nothing, so one bad row costs its own link and not the render. Before hydration, or without scripts, a plain anchor holding it resolves to a path no route serves. `redirect()` throws a clear error for it, since there is nowhere to send the visitor, unless you pass `{ fallback: href({ to: "/" }) }`: an action that has already written should, so a bad value costs the destination and not a 500 after the write. A route that is not in the route table stays a compile error. Code that caught the `TypeError` from `href()` or `rawHref()` should check `isInertHref(result)` from `@nifrajs/web` instead.
- 4f432c2: Route hooks and links are typed from the route table. `useSearch(from)` on every adapter and `useParams(from)` (new on Preact, Solid, Svelte and Vue) take the route's pattern as an argument: `useSearch("/reports")`, `useParams("/users/:id")`. A pattern the table does not hold is a compile error, and an empty table (before `nifra types` has run) accepts any string with the loose types. The earlier forms are removed: `useSearch<typeof schema>()`, `useParams<{ id: string }>()` and the bare `useSearch()` / `useParams()`. `Route.ComponentProps` carries `search`, typed by the route's `searchSchema`, and the route table types the `searchSchema` of `.svelte` and `.vue` routes (visible to svelte-check and vue-tsc; a Vue page reads it with `useSearch`). `href()` takes the schema's input, so a field the schema defaults may be left out, and a route without params types `props.params` with no keys. `@nifrajs/web` exports `RouteFrom`, `ParamsOfFrom`, `SearchOfFrom`, `RouteTablePattern`, `RouteParamsOf`, `RouteSearchOf`, `RouteSearchInOf` and `SearchInputOf`.
  
  `nifra check` adds NF-C059 (a hook that names another page's route) and NF-C060 (a cast to `Href`), and warns that the route table is outside the program when a file imports `useSearch` or `useParams`. `create-nifra` scaffolds `nifra.check.json` with NF-C057, NF-C059 and NF-C060 as errors, and the starter's route types match the generator.
  
  `nifra upgrade 5.16.0 --write` rewrites the call shapes this release and the typed query keys and `formFor` retire, through three source rewrites on the syntax tree: `route-hooks` writes a page file's own route into `useSearch` and `useParams`, `query-keys` wraps the key of `getQueryData` and `setQueryData` in `queryKey(...)`, and `form-for` moves the path and method of `formFor<App, "/path">()` to `formFor<App>()("/path")`. A hook in a layout, a shared component or a `.svelte` or `.vue` file, and a `formFor` whose path is a type alias, are listed by line.
- 4f432c2: Server functions, forms and the query cache no longer take a type on the caller's word. `serverFn` types its result as the `output` schema's output and requires what the function returns to fit the schema's input, so a field the schema drops is not in the type the browser gets; a function that returns data without an `output` schema, which the runtime already refused, is a compile error. A direct server call still returns what the function returned, and a redirect or an error `Response` may be returned with or without a schema. `formFor<typeof backend>()(path, method?)` replaces `formFor<App, Path>()`: the path is inferred from the argument, the method must be one the route declares (a route with no POST handler needs its method named), and the handle carries the route's own `action` and `method`. A path with params takes them, `formFor<typeof backend>()("/users/:id", { id })`, and `action` is the URL they fill. `queryKey<T>(key)` types a query key with its data: `getQueryData` and `setQueryData` take only such a key, and a `useQuery` / `createQuery` given one must have a fetcher of that type. A plain key still takes the type of its fetcher, with or without the data type named, and `queryKey<Todo[]>(["todos"])` stays an array.

### Patch Changes

- Updated dependencies [50718d5]
- Updated dependencies [50718d5]
- Updated dependencies [7bde145]
- Updated dependencies [50718d5]
- Updated dependencies [4f432c2]
- Updated dependencies [b73f77d]
- Updated dependencies [0d6faf6]
- Updated dependencies [2096f4c]
- Updated dependencies [77d1821]
- Updated dependencies [4f432c2]
  - @nifrajs/core@5.16.0
  - @nifrajs/web@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/core@5.15.1
  - @nifrajs/web@5.15.1

## 5.15.0

### Patch Changes

- Updated dependencies [d3d7b35]
- Updated dependencies [a04a073]
- Updated dependencies [e24956f]
- Updated dependencies [5dfb947]
- Updated dependencies [1d956e6]
- Updated dependencies [09882db]
  - @nifrajs/core@5.15.0
  - @nifrajs/web@5.15.0

## 5.14.0

### Minor Changes

- 342d572: The certified server-component tuple moves to Vite 8.3.8 and `@vitejs/plugin-rsc` 0.5.39 (was 8.3.4 and 0.5.35), with Vue 3.5.45 / plugin-vue 6.0.11, Svelte 5.57.3, Solid 1.9.19 / vite-plugin-solid 2.11.16 and preact-render-to-string 6.8.3 / preset-vite 2.10.6 in the consumer matrix. The pipeline's guard accepts only the certified Vite, and the `@vitejs/plugin-rsc` peer is exact: an app using server components must pin `vite@8.3.8` and `@vitejs/plugin-rsc@0.5.39` together. Apps that do not opt in to server components are unaffected.

### Patch Changes

- Updated dependencies [ec5ac0d]
- Updated dependencies [342d572]
- Updated dependencies [b87c76c]
- Updated dependencies [ae57f24]
- Updated dependencies [f4ffe21]
- Updated dependencies [a1f020e]
  - @nifrajs/web@5.14.0
  - @nifrajs/core@5.14.0

## 5.13.0

### Patch Changes

- Updated dependencies [591f74e]
- Updated dependencies [b427443]
- Updated dependencies [3b39e39]
- Updated dependencies [16023e9]
- Updated dependencies [9c47fad]
- Updated dependencies [d75437b]
- Updated dependencies [9c8a464]
- Updated dependencies [72fe9ce]
- Updated dependencies [8bba4fa]
- Updated dependencies [820a05a]
- Updated dependencies [497449f]
  - @nifrajs/core@5.13.0
  - @nifrajs/web@5.13.0

## 5.12.1

### Patch Changes

- Updated dependencies [eae0213]
  - @nifrajs/core@5.12.1
  - @nifrajs/web@5.12.1

## 5.12.0

### Patch Changes

- Updated dependencies [d274304]
- Updated dependencies [3a42e07]
- Updated dependencies [91cc290]
- Updated dependencies [28bdd6c]
- Updated dependencies [878bb89]
- Updated dependencies [c4bd5b2]
  - @nifrajs/core@5.12.0
  - @nifrajs/web@5.12.0

## 5.11.0

### Minor Changes

- 3c8024d: Add independently addressable route slots with typed targets, server allowlists, and framework bindings.
- bc40a1d: React server-component owner refreshes for one selected component without descendants can progressively commit ready Suspense content through a bounded Flight stream. Other adapters, multi-component selections, and refreshes with descendants use the buffered response path. Owner routes may explicitly opt into ISR when their complete output is request-independent and anonymous; Nifra disables shared storage when route, layout, middleware, component authorization/loading, or app hooks registered through `createWebApp({ use })` read request headers. Uninspectable request replacements fail closed. The `requestIndependent` declaration remains the application's assertion for dependencies Nifra cannot observe, such as database, environment, global, or external-service state, and hooks attached after app creation. Cache entries are isolated by deployment, build, adapter, route, and canonical URL, while responses sent to clients remain `private, no-store`. Pass the same app to `revalidateEndpoint({ app, store, secret })` to purge an owner route by path.

### Patch Changes

- Updated dependencies [3c8024d]
- Updated dependencies [d76f9d7]
- Updated dependencies [9a0f0a0]
- Updated dependencies [bc40a1d]
- Updated dependencies [97a55bf]
- Updated dependencies [abf5a0b]
  - @nifrajs/web@5.11.0
  - @nifrajs/core@5.11.0

## 5.10.0

### Minor Changes

- 611a3be: Expose mutation and infinite-query bindings across the framework adapters, with request-scoped query-client providers and SSR cache hydration. Mutation functions and callbacks receive a cooperative abort signal, and identity changes cancel pending work across tabs. `dehydrate` can filter regular and infinite query values before they are serialized to the browser.
- d2066e0: Add opt-in local `?image` metadata imports and content-hashed build-time responsive variants using the existing injectable image backends. Emit images with client, SSR and static builds, and infer imported dimensions in all five UI adapters. String image URLs retain their existing dimension requirements.
  
  Add explicit static translated-path mappings to i18n routing, with reciprocal URL/SEO helpers, availability-aware redirects and static-path enumeration. These mappings do not implicitly create filesystem route aliases.
  
  Add `vercelRuntime: "node"` for ordinary SSR Vercel builds through both bundlers, using a shared streaming Node request bridge. Vercel Edge remains the default.
- 824a75e: Partial prerendering is no longer experimental. `createWebApp` takes it as `ppr`, where it was `experimental.ppr`, and the `experimental` option is gone: passing it throws a `TypeError` that names `ppr`, and the startup errors name `ppr.origin`, `ppr.deployment` and `ppr.store`. `nifra upgrade` moves `experimental: { ppr }` to `ppr` in a `createWebApp` options literal and lists any other `experimental` shape it finds there by line (options spread in, or built in another file, are yours to check). `nifra scaffold` is stable.
- 1faf86c: `href({ to, params, search, hash })` builds an in-app URL from a route pattern and returns an `Href`; `rawHref(path)` returns one for a same-origin path built elsewhere (a CMS link, `/llms.txt`). `to` is a key of the generated `RouteTable`, so a misspelt route, a missing, misspelt or extra param, and a `search` that breaks the route's schema are compile errors. A route without a `searchSchema` takes any `search`. Each param is encoded as one path segment, so a value such as `a/b` or `//evil.com` cannot change where the URL goes; a param that is missing, empty, `.`, `..` or an unpaired surrogate throws a `TypeError` naming it and the pattern. `rawHref` throws a `TypeError` unless `isSameOriginPath` accepts the path. Both are exported by `@nifrajs/web` and by the `/router` entry of every adapter.
  
  `navigate` takes an `Href` or a history delta. A string, a template literal and the `{ to, search }` object form are compile errors, and a value forged past the types is still held to the same-origin check the browser navigate makes. `<Navigate to>` and the `useSearchParams` setter in `@nifrajs/web-react` pass their path through `rawHref`, so an off-origin `to` throws instead of doing nothing. `isSameOriginPath` is exported from `@nifrajs/core/pattern` as well as `@nifrajs/core/server`.
  
  Upgrade: `navigate("/users/7")` becomes `navigate(href({ to: "/users/:id", params: { id: "7" } }))`, `navigate({ to, search, replace: true })` becomes `navigate(href({ to, search }), { replace: true })`, and a path built elsewhere is `navigate(rawHref(path))`. `resolveNavigate`, `NavigateTargetInput` and `NavigateSearchOf` are removed from `@nifrajs/web`.
- 950996b: `redirect()` takes an `Href` (from `href()` or `rawHref()`), and any other string needs `{ external: true }`, so `redirect("/login")`, a template literal and a string variable are compile errors. React's `Link`, `NavLink` and `Navigate` take `to: Href`. `Link` and `NavLink` render the anchor without an `href` (and log a `console.error`) when `to` is not a same-origin path, instead of writing it into the anchor's `href`; a link to another site is a plain `<a href>`.
  
  Upgrade: `redirect("/login")` becomes `redirect(href({ to: "/login" }))`, `<Link to="/pricing">` becomes `<Link to={href({ to: "/pricing" })}>`, and a path built elsewhere is `rawHref(path)` in either. `redirect(url, { external: true })` is unchanged.

### Patch Changes

- 548bade: A destination that is not a same-origin path costs only its own link: `Link` and `NavLink` render the anchor without an `href`, `Navigate` and `setSearchParams` do not navigate, and each logs a `console.error` instead of throwing. `rawHref` still throws a `TypeError`.
- Updated dependencies [535c4e5]
- Updated dependencies [87e7fd9]
- Updated dependencies [611a3be]
- Updated dependencies [7f32bb2]
- Updated dependencies [0aa10d0]
- Updated dependencies [ab69ee6]
- Updated dependencies [548bade]
- Updated dependencies [d2066e0]
- Updated dependencies [7e292dd]
- Updated dependencies [a6af4c9]
- Updated dependencies [e465ed5]
- Updated dependencies [683c3d6]
- Updated dependencies [824a75e]
- Updated dependencies [d2066e0]
- Updated dependencies [5845e1c]
- Updated dependencies [5d1be78]
- Updated dependencies [1faf86c]
- Updated dependencies [950996b]
  - @nifrajs/web@5.10.0
  - @nifrajs/core@5.10.0

## 5.9.0

### Patch Changes

- 2ffa7c1: The React, Preact, Solid, Svelte and Vue `useServerFn` bindings take their function through one shared helper in `@nifrajs/web/internal/client-server-fn`.
  
  The React, Svelte and Vue client and keep-alive mounts read a hydration verification runner's hooks through one reader in `@nifrajs/web/internal/hydration-assurance`. Recoverable errors and warnings reach the runner as before.
- 100a0aa: The React and Preact `ServerComponent` outlets mount, adopt and tear down their instance through one lifecycle in `@nifrajs/web/internal/component-outlet`, and behave alike. An outlet whose host holds no `<nifra-component>` reports `component_contract` through `onError` rather than returning silently in React or throwing in Preact. A mount, adoption or teardown failure reaches both the controller a page passes and the outlet's own `onError`. A React outlet adopts new component state only when that state changes, not when its `onError` does.
- 71dea89: Every binding's `useNavigate` returns one navigate from `@nifrajs/web/internal/navigate-runtime`, the same function on every call. The React, Preact, Solid and Vue `Hole` components read their boundary state through the `HoleState` type in `@nifrajs/web/internal/hole-runtime`.
- a0fe5bf: The keep-alive mounts of the React, Preact, Svelte, Solid and Vue adapters take their framework-free half from `@nifrajs/web/internal/keep-alive-mount`. This covers the slot tree of each router state, the parking each committed tree goes to, render props made once per state, and the slots under each layout. Each adapter still renders the slots its own way. Kept pages behave as before.
- 159ae97: The React, Preact and Vue client mounts and the Svelte keep-alive mount build a route's props with one builder from `@nifrajs/web`. The props a page receives are unchanged.
- Updated dependencies [2ffa7c1]
- Updated dependencies [100a0aa]
- Updated dependencies [71dea89]
- Updated dependencies [9c20e05]
- Updated dependencies [9942748]
- Updated dependencies [8cdb138]
- Updated dependencies [be1c677]
- Updated dependencies [f399e06]
- Updated dependencies [93e7078]
- Updated dependencies [2c2f58b]
- Updated dependencies [123409c]
- Updated dependencies [7ee17d0]
- Updated dependencies [68d9f31]
- Updated dependencies [fa7d102]
- Updated dependencies [ddeb735]
- Updated dependencies [a3fb195]
- Updated dependencies [47a864f]
- Updated dependencies [9942748]
- Updated dependencies [ffcf41a]
- Updated dependencies [7a15327]
- Updated dependencies [866c8ec]
- Updated dependencies [bc42fd2]
- Updated dependencies [a29d1cc]
- Updated dependencies [9942748]
- Updated dependencies [77b98ea]
- Updated dependencies [a3caf9b]
- Updated dependencies [a0fe5bf]
- Updated dependencies [7ba5c9b]
- Updated dependencies [0445564]
- Updated dependencies [180bf9d]
- Updated dependencies [ff9bc11]
- Updated dependencies [8094874]
- Updated dependencies [a7b89ee]
- Updated dependencies [34b780e]
- Updated dependencies [111c3be]
- Updated dependencies [5bd225e]
- Updated dependencies [d6e6617]
- Updated dependencies [5bc60b7]
- Updated dependencies [159ae97]
- Updated dependencies [6ba9740]
- Updated dependencies [5f4416a]
- Updated dependencies [bc05ec5]
- Updated dependencies [d3c050e]
- Updated dependencies [c4ed3e9]
- Updated dependencies [9942748]
- Updated dependencies [5bc60b7]
- Updated dependencies [3299474]
- Updated dependencies [543d00a]
- Updated dependencies [020eb7b]
- Updated dependencies [9942748]
- Updated dependencies [9785cd4]
  - @nifrajs/web@5.9.0
  - @nifrajs/core@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [8720338]
  - @nifrajs/core@5.8.0
  - @nifrajs/web@5.8.0

## 5.7.0

### Minor Changes

- 86a62c0: `@nifrajs/image` and `@nifrajs/i18n` are optional peers of every UI adapter rather than
  dependencies, so an app installs them only when it imports the adapter's `/image` or `/i18n` entry.
  An app that imports either entry adds the matching package beside the adapter; one that already
  imports it directly, as the image and i18n guides show, needs nothing more.
- 02bfd9b: `<AuthSessionProvider>` and `useAuthSession()` move from `@nifrajs/web-react/auth` to
  `@nifrajs/authjs/react`, so the React adapter no longer depends on Auth.js in any form and Auth.js
  carries its own framework bindings. `react` is an optional peer of `@nifrajs/authjs`; only the
  `/react` entry imports it. `nifra upgrade` rewrites the import.

### Patch Changes

- 0bdbffb: `@nifrajs/web-react` no longer depends on `@nifrajs/schema`. Its one use was the props schema of the
  nested server-component host, which is now a closed Standard Schema written out by hand, so a React
  app no longer installs `@nifrajs/schema` and TypeBox unless it uses them.
- Updated dependencies [0a29798]
- Updated dependencies [b141cf4]
- Updated dependencies [a97b081]
- Updated dependencies [0a29798]
- Updated dependencies [0a29798]
- Updated dependencies [25f97c2]
- Updated dependencies [22df027]
- Updated dependencies [b3d8ac9]
- Updated dependencies [b141cf4]
- Updated dependencies [25f97c2]
- Updated dependencies [67d82f1]
- Updated dependencies [e7479fe]
- Updated dependencies [d083ad2]
- Updated dependencies [25f97c2]
- Updated dependencies [b141cf4]
- Updated dependencies [b795cd9]
- Updated dependencies [a57b75c]
- Updated dependencies [911204f]
- Updated dependencies [911204f]
- Updated dependencies [0e59830]
- Updated dependencies [911204f]
  - @nifrajs/web@5.7.0
  - @nifrajs/core@5.7.0

## 5.6.0

### Minor Changes

- 5ce69b2: Experimental and unstable: partial prerendering, from the new `@nifrajs/web/ppr` subpath. With `createWebApp({ experimental: { ppr: partialPrerendering({ shellChecks }) } })`, a route whose backend half exports `shellLoader` streams a shell shared by every visitor, then each `dynamic` boundary as it settles. An app that does not import the subpath ships none of its server code.
  
  - **Shells.** The shell loader (typed with `defineShellLoader`) receives params, locale, declared `variations`, the configured `origin` and the in-process `api`, never the request. A shell is shared only for a route that passed `compileShells` for this deployment, which bundles the page's and its layouts' whole modules, `meta`, `handle` and `searchSchema` included, with `shellLoader`, and refuses one reaching a request-scoped module, including `getContext()` or `tryGetContext()` from `@nifrajs/middleware/context-storage`; it takes the server build's `plugins`, such as `svelteBunPlugin("ssr")`. Any other route renders whole. `checkShellCanaries(app, paths)` requests each path with unique cookie, `Authorization`, header and query values and reports each one that reaches the shared shell, which catches visitor data an app keeps in module state.
  - **Caching.** A shell older than the route's `revalidate` is served while one rebuild runs behind it; a failing rebuild keeps the old shell for up to ten times `revalidate` (at most a day); a shell loader's `notFound()` is remembered for 60 seconds, during which the route starts no hole; a route already building four shells renders further misses whole. A shell loader still running at `maxHoleTimeoutMs` fails the requests waiting on it and keeps nothing, and its build counts against the route's four until the loader ends. While the store has room every key builds its shell on its first request; once it is full, a key's shell is built on its second request (`shellAfterRequests`, default 2) and the first streams the page whole, each hole as it settles, so a path requested once cannot evict a popular shell; `checkShellCanaries` requests a path until a shell answers. `shellVariations`, closed sets of query values, each select their own shell. `pprShells(app)` drops shells and shared hole frames by tag, as a `createInvalidator` data cache, keeping no build of either that was running when the purge landed, and reports admission and unsent-byte counters. A `revalidateTags` function on the route or a shared hole gets the shell's URL: the configured origin, the path and the declared variations, never the visitor's Host or other query. A page cache such as `withISR` never stores a partially prerendered route's response, whichever way it rendered, since its holes are one visitor's.
  - **Holes.** A route has 1 to 32 holes, each with a `boundaryLoaders` entry, named with 1-32 lowercase letters, digits and single hyphens, starting with a letter and not ending with a hyphen; a hole's `timeout` is 1 to 30000 ms. A hole that returns or throws a redirect or a status renders its error state, since the shell's status and headers are already sent. Hole HTML is checked on the server and inserted without running scripts, every script in the document is allowed by hash, and a navigation that loads another page cancels the holes still loading, while a search change the browser handles alone leaves them filling. Every hole loader runs under its own deadline and a per-process admission limit that stops admitting a boundary whose loaders keep running after their abort; a prefetch starts no hole. A client that stops reading gets its later holes as errors once its unsent bytes pass a per-response budget, and the slowest readers are cut off when the process's pass its own. Every limit is a default in `PPR_DEFAULTS`, overridable per app.
  - **Routes.** `partialPrerendering({ origin })` gives `shellLoader` and the shell's `meta` the deployment's public origin, never a visitor's Host. A layout above a partially prerendered page may have a loader only as a `gate`, which runs to redirect or refuse and whose data reaches no response. In development, a shell with fewer than 200 characters of text warns, since Safari does not paint such a page until its last hole arrives, and so does a hole whose fallback renders empty.
  - **Shared holes.** A boundary with `mode: "shared"` is the same for every visitor: its loader gets the shell's context, never the request, and its frame is built once per route, params, locale and variations, kept on its own `revalidate` and `revalidateTags`, and sent right after the shell. A visitor who arrives while it builds waits up to the hole's timeout, then gets the error slot. A failed build is never kept. `compileShells` checks a shared loader with the shell and refuses one that reaches a request-scoped module; a shared hole it did not check loads for every visitor. `Route.BoundaryLoaders` types a shared loader with the shell's context and requires `revalidate`.
  - **Many processes.** `partialPrerendering({ store, storeSecret })` puts a `CacheStore` such as `KVCacheStore` behind each process's own shells and shared hole frames, so a process that has not built one reads it from the store. Every entry is signed over its key, deployment and contents, and one that fails the check is a miss. A route whose `revalidateTags` the store cannot drop keeps its entries in the process. A process reads a shell or shared frame it holds from the store again once `sharedRecheckMs` (default 1000) passes, so a purge on one process reaches the others, and a store read slower than `holeTimeoutMs` is a miss. Shells are kept apart by client build, by each route's checked shell code and by an optional `deployment` name, so a server-only change never serves an older shell.
  - **Runtimes.** Partially prerendered pages stream on Bun, Node, Deno and Cloudflare Workers. A shell builds outside any visitor's async context, including an app created inside its first request. On Workers the shell store defaults to 8 MB, the cancel beacon is off, a stale shell's rebuild runs under `waitUntil`, and the shell check refuses shell code that imports `cloudflare:workers`, which reads the Worker's env with no request.
  - **Reloading.** When a page reloads after an action or a live refresh, its holes reload in place: each hole gets its new server HTML, an interactive hole's root keeps its state and gets new props, a hole that fails shows the error slot, and no fallback shows on the way. A hole loader names the live keys it reads with `ctx.live(...keys)`, a shared hole's with the keys kept in its entry; a write to one of them reloads that hole, and a live load leaves each hole whose keys did not change as it is.
  - **Server components in holes.** A `dynamic` hole can show a server component: `serverHole(Component)`, from the new `@nifrajs/web/server-components/hole` subpath, is its `render`; its loader returns the component's input, and the component authorizes, loads and renders for each visitor under the hole's timeout and admission. `createServerComponents({ holes })` lists the components each route's holes may show; a route that shows one the list leaves out fails, and a route either owns server components or shows them in holes. Such a hole is not interactive, and its component cannot set a cookie or a header. In the browser, `holeComponents(client)` from `@nifrajs/web/server-components/client` mounts the islands inside it: after a client navigation the hole mounts from its fill, a blocking render carries its HTML and its islands hydrate over it, and a reload replaces its HTML and mounts its islands afresh. It is built with the coordinated compiler, and the browser gets the component's HTML and islands, never its view.
  - **Adapters.** `Hole` from `@nifrajs/web-react/ppr`, and `Hole` from `@nifrajs/web-svelte/hole` with `ui(Component, props)` from `@nifrajs/web-svelte/ppr`, place a hole, hydrate an interactive one as its own root and reload it in place. Both adapters render a hole's HTML with `renderFragment`; a React hole may show an image, responsive or not, since the preload hints React writes ahead of it are left out.
- c403814: `@nifrajs/web/islands` now carries the reactive island runtime: `signal`, `computed`, `effect`, `batch` and `untrack` with auto-tracking, plus:
  
  - `bindIsland(setup)` - an enhancer driven by markup. `state(key, fallback)` seeds a signal from the island's props, the returned handlers back `data-bind-on`, and the six `data-bind-*` attributes bind text, visibility, classes, attributes, values and events by name. `onDispose(fn)` runs on unmount, also when registered later from a handler, and at once when registered after the island unmounted. `ctx.props` is `undefined` when the props attribute is absent or malformed. A setup or binding that throws stops everything the island started; on unmount a cleanup that throws is logged and the others still run.
  - `bindList(source, container, { key, create, update })` - keyed list rendering. A surviving item keeps its node, and a reorder moves only the nodes outside the longest run already in order: swapping two rows of 1,000 moves two nodes.
  - `resource(source, fetcher)` - an async value keyed by a getter, with a `pending`/`ready`/`error` state. A newer key aborts the older request and only the newest result lands; `refetch()` and `dispose()` are on the returned reader; once disposed, `refetch()` does nothing.
  - `islandProps(value)` - the JSON for an island's props attribute. Emit it through an escaping renderer inside quotes: `data-island-props="${...}"`.
  
  Every effect, list binding and resource an enhancer creates belongs to its island and stops when `mountIslands`' disposer runs. An effect's run, the first included, finishes before the effects its writes trigger run, itself among them.
  
  Island hosts are any element with `data-island="<id>"`; props, strategy and media move to `data-island-props`, `data-island-strategy` and `data-island-media`. `<nifra-island data-id>` markers are no longer mounted. Hosts inside `data-island-ignore` are skipped, and a host already mounted is not mounted twice. `mountIslands` accepts enhancers with different props types in one map.
  
  The `@nifrajs/web-react` `<Island>` marker renders the new attributes, and `nifra scaffold` emits them.
  
  `@nifrajs/web/nano` and the `@nifrajs/islets` package are removed; `@nifrajs/web/islands` replaces both. `nifra upgrade` moves the imports and the dependency, and its notes map each removed name to its replacement. A signal is read by calling it, `computed` tracks what it reads, and an island's effects, lists and resources stop when it unmounts, so no disposer needs collecting.
- c387fb9: A route can keep its page mounted across navigations: `export const keepAlive = true` (or `{ revalidate: false }`) in a React or Svelte route. Back and forward to a kept page show it at once with its state, scroll and focus as the visitor left them, then revalidate its data in the background unless `revalidate` is `false` (a route's `clientLoader` then runs again over the server data the page was built from). At most three pages are kept per tab, each for up to ten minutes hidden (`keepAlive: { maxAge }` changes that). Kept pages are dropped when the visitor signs in or out (an identity epoch cookie the server sets, shared across tabs, which expires with the session cookie and is renewed with a rolling one), and the page on screen as that happens is not kept; also on a hot update and when the document enters the browser's own back/forward cache. Pages are wrapped at the layouts they do not share with the routes they navigate to, so a shared layout keeps one instance. `usePageVisibility()` from `@nifrajs/web-react/router` and `onPageHide` / `onPageShow` from `@nifrajs/web-svelte/router` let a kept page pause its own work while hidden.
  
  `createWebApp({ keepAlive: { identityCookies, ignoreCookies } })` names the cookies that carry who the visitor is, beyond the defaults for nifra, Better Auth and Auth.js sessions; `rotateIdentityEpoch(c)` drops kept pages from a handler that changes identity another way. In development, a changed HttpOnly cookie that is neither an identity cookie nor ignored is reported once, and so is a stylesheet rule that selects a kept page as a direct child of its layout (the wrapper sits between them). `nifra doctor` names the kept routes of an app that uses an auth package.
  
  An app with no `keepAlive` route ships the same client code as before.
- 4f40009: `useQuery` (and Solid's `createQuery`) take the query cache's options as a third argument: `staleTime`, and `live` to refetch on the live keys a page's loaders grant. React's `useQuery` now hands its options to the client whole.

### Patch Changes

- f1d794e: `keepAlive` routes work with the Preact, Solid and Vue adapters as well as React and Svelte. Each of the three ships `usePageVisibility()`, `onPageHide` and `onPageShow` from its `/router` subpath; Vue keeps pages with its own `<KeepAlive>` and renders no wrapper elements. `@nifrajs/web-svelte/router` gains `usePageVisibility()`, and a `useBlocker` in a hidden Svelte page blocks nothing.
  
  A page left with a route open in a modal is kept with it, and back to that entry opens the modal again. Islands in a kept page can pause with `onPageHide(el, fn)` and `onPageShow(el, fn)` from `@nifrajs/web/islands`. Server components in a kept page stay mounted while it is hidden: `bindComponentRouter` parks them on the page events, and outlets pass their host to `controller.unmount(instance, host)` so a parked page and the page on screen can hold the same instance. A parked component waits for its page, taken back when the page is shown and released when it is dropped; `controller.isParked(instance, host)` tells an outlet whose framework cleans up a hidden page's effects, as React's `<Activity>` does, to leave it parked. In Vue, a layout inside a kept branch reads the branch's visibility, and a page dropped inside a hidden branch unmounts. In Preact, as in React, props a layout adds with `cloneElement` reach a kept page.
  
  The `nifra:pagehide` event fires as the router hides a page, while the page is still in the document and before the router's subscribers see the state that hides it.
- b7fb47f: A kept page that a partially prerendered document filled stops its holes while it is hidden: a hole still loading is cancelled on the server, and a hole reload on its way is dropped. When the page comes back, its restore names the hole hosts in the data request, so each hole refills in place with `aria-busy="true"` until the fill lands, also on a route with `keepAlive: { revalidate: false }`. A `keepAlive` route's shared shell renders the page inside the same slot wrappers as the app's other documents, so it hydrates; an interactive hole on a kept React page keeps its own root, and its state, while `<Activity>` hides the page, its effects pause with the page, and its root goes when the page is dropped. `renderFragment` gets `hydrates` for the HTML a hole's own root hydrates, which the React adapter renders inside an `<Activity>`.
  
  In an app with both `keepAlive` routes and live refresh, a live reload keeps the owners whose keys did not change, as it does without `keepAlive`. A kept page is not watched while it is hidden; when it comes back, what changed meanwhile reloads, and while the page runs its own reload, live refresh waits for that load's grant instead of loading the page a second time.
  
  In development, a keep-alive app lists its kept pages on `window.__nifraKeepAlive` (`KEPT_PAGES_GLOBAL`, `KeptPageInfo` from `@nifrajs/web/keep-alive`): instance, path, route, hidden time and element count. Adapters report each slot's elements with `noteKeptView`. The `@nifrajs/devtools` overlay shows the list under its request log. Production builds drop it.
- af398dc: A kept page's two wrappers, `[data-nifra-entry]` and `[data-nifra-page]`, are `<slot>` elements, which browsers lay out as `display: contents`. They carry no inline style, so under a `style-src` without `'unsafe-inline'` they take no box from the first paint and the console reports nothing, and a wrapper inside a `<p>` stays inside it.
- 9ebcb1f: Every `nifra mcp` project tool carries MCP tool annotations, so a host can tell the tools that only read the project from the ones that write files or run project code and ask before those. A tool that writes only under a flag, such as `nifra_review` with `fix` and `write`, is marked as a writer. A tool that imports the project's config or backend runs its top-level code, so `nifra_routes`, `nifra_context`, `nifra_openapi`, `nifra_diff`, `nifra_prove` and the `nifra_db_*` tools are marked as running project code. Each tool's input fields that had no description now have one. The `nifra --help` line for `nifra docs-mcp` names all six tools that server offers.
  
  `entry.html` from `@nifrajs/content` is documented as unsanitized Markdown output: render it with `trustHtml(entry.html)` for content you wrote, or run it through `sanitizeHtml(entry.html, yourSanitizer)` when contributors or a CMS write it. The `<Content>` examples in the React, Preact and Solid adapters show the `trustHtml` call.
- 328003a: While an intercept boundary shows a route over the page, the route props describe the page underneath: `path`, the typed `search`, and so `useLocation`, `useSearch` and `useMatches`, come from the page's own path. Before, they read the modal's URL, so the page lost its query string and `useMatches` sliced the modal's URL against the page's route chain.
- fb1cc25: Keep client-loader reloads safe for cyclic, deeply nested and symbol-bearing data. Limit the initial row-ID index to the sharing sample so replaced lists avoid allocating a full old-row map, and benchmark lightweight rotating-ID payloads.
  
  Preserve layout-injected child props in React and Preact and page caching and leave transitions in Vue while retaining unchanged-data render skipping.
  
  Vue keeps patching an unchanged layout chain in place after a layout re-renders on its own between router renders.
  
  Recognize Svelte's unshadowed `$state.raw()` rune without weakening SQL checks for shadowed or imported database bindings.
- 18c3d73: A reload of a path on screen keeps the identity of the parts of its data that it did not change. This covers an action's revalidation, `invalidate()`, the paths an action names with `revalidate()`, a live refresh, a fetcher loading its path again, and a target an intercept boundary holds. Plain objects and arrays compare by content, Dates by time, and array elements with an `id` pair by it, so a prepend or a reorder keeps every unchanged row, and each earlier element is kept for at most one new one; an array whose first 32 elements keep nothing is taken whole, later unchanged elements included. A plain JSON response with the same text as the one the page was read from reuses the page's data without parsing it; a response with deferred parts is always parsed. An unchanged reload publishes only its `pending` flag.
  
  A page exports `shareData = false` to get fresh data on every reload. `FetchRouteData` takes an optional seventh argument, `read` (a `DataText`), after `purpose` and `hosts`, that a custom transport may ignore; the same-text skip then does not apply, while sharing still does.
  
  The adapters' client mounts take advantage of it. React and Preact render each layout and the page memoized on its own props, with a layout's children read through context, so an unchanged reload re-renders neither a layout nor a memoized row. Vue passes each layout the next level as a stable slot. Svelte and Solid derive `data` and the layouts' data with an identity check, so an effect on them runs again only when a reload changed them; Solid's `<For>` then keeps every unchanged row and its DOM state. Svelte pages receive `data` as the router published it rather than as a deep reactive proxy of it. React, Preact and Vue keep `search` as the same object while the query is the same.
- Updated dependencies [676a1f0]
- Updated dependencies [f1a424d]
- Updated dependencies [a0ae2e6]
- Updated dependencies [0743b66]
- Updated dependencies [671a952]
- Updated dependencies [0ec3f30]
- Updated dependencies [caa1ef8]
- Updated dependencies [7c5fc94]
- Updated dependencies [13f6b38]
- Updated dependencies [d76bc3f]
- Updated dependencies [d76bc3f]
- Updated dependencies [4bc7d8d]
- Updated dependencies [b73319d]
- Updated dependencies [aa567fa]
- Updated dependencies [6b90278]
- Updated dependencies [5ce69b2]
- Updated dependencies [d43bc92]
- Updated dependencies [7810dc5]
- Updated dependencies [6126cb1]
- Updated dependencies [ef2d101]
- Updated dependencies [dec48fc]
- Updated dependencies [c403814]
- Updated dependencies [db0bacd]
- Updated dependencies [6582724]
- Updated dependencies [f48b257]
- Updated dependencies [0222181]
- Updated dependencies [f1d794e]
- Updated dependencies [b7fb47f]
- Updated dependencies [c387fb9]
- Updated dependencies [8db6a2c]
- Updated dependencies [4b196d2]
- Updated dependencies [1b4b448]
- Updated dependencies [f39ee8c]
- Updated dependencies [4f40009]
- Updated dependencies [05608b9]
- Updated dependencies [baa926f]
- Updated dependencies [2eabd83]
- Updated dependencies [328003a]
- Updated dependencies [a6010f9]
- Updated dependencies [87f475d]
- Updated dependencies [3e1e275]
- Updated dependencies [c4cf782]
- Updated dependencies [9efc061]
- Updated dependencies [9889273]
- Updated dependencies [fb1cc25]
- Updated dependencies [23d0644]
- Updated dependencies [15c9d60]
- Updated dependencies [78e64e2]
- Updated dependencies [f25a8d2]
- Updated dependencies [778e430]
- Updated dependencies [18c3d73]
- Updated dependencies [7ec0f81]
- Updated dependencies [2538b70]
- Updated dependencies [48f78f0]
- Updated dependencies [baaac3d]
- Updated dependencies [740a781]
- Updated dependencies [2c213b2]
- Updated dependencies [db9f041]
- Updated dependencies [033ed0f]
- Updated dependencies [1704919]
- Updated dependencies [375711b]
- Updated dependencies [bb35ad0]
- Updated dependencies [c7d233d]
- Updated dependencies [feff82f]
- Updated dependencies [a540dad]
  - @nifrajs/core@5.6.0
  - @nifrajs/web@5.6.0
  - @nifrajs/schema@5.6.0
  - @nifrajs/authjs@5.6.0
  - @nifrajs/i18n@5.6.0
  - @nifrajs/image@5.6.0

## 5.5.1

### Patch Changes

- Updated dependencies [a0b1ab4]
  - @nifrajs/core@5.5.1
  - @nifrajs/authjs@5.5.1
  - @nifrajs/i18n@5.5.1
  - @nifrajs/schema@5.5.1
  - @nifrajs/web@5.5.1
  - @nifrajs/image@5.5.1

## 5.5.0

### Patch Changes

- b8595b1: The React server-component pipeline is certified on React, React DOM and `react-server-dom-webpack` 19.3.1. The plugin's version guard and `nifra check` now expect 19.3.1, and `@nifrajs/web-react` peers on `react-server-dom-webpack` 19.3.1; an app on 19.2.8 upgrades all three together.
- Updated dependencies [9e6a0a5]
- Updated dependencies [c3ba1cb]
- Updated dependencies [df7ef2e]
- Updated dependencies [b8595b1]
- Updated dependencies [c37575c]
- Updated dependencies [6cc9e11]
- Updated dependencies [9e6a0a5]
- Updated dependencies [28dd544]
- Updated dependencies [662afb0]
- Updated dependencies [662afb0]
- Updated dependencies [9fd49ec]
- Updated dependencies [61113d8]
- Updated dependencies [506a387]
- Updated dependencies [9e6a0a5]
- Updated dependencies [389e1b6]
- Updated dependencies [662afb0]
- Updated dependencies [a11fe77]
- Updated dependencies [fa5b67c]
  - @nifrajs/web@5.5.0
  - @nifrajs/core@5.5.0
  - @nifrajs/authjs@5.5.0
  - @nifrajs/i18n@5.5.0
  - @nifrajs/schema@5.5.0
  - @nifrajs/image@5.5.0

## 5.4.0

### Patch Changes

- Updated dependencies [e7d43ca]
- Updated dependencies [5183c00]
- Updated dependencies [01b97ec]
- Updated dependencies [e589893]
- Updated dependencies [ff66db6]
- Updated dependencies [02ac072]
- Updated dependencies [529f8d2]
  - @nifrajs/web@5.4.0
  - @nifrajs/core@5.4.0
  - @nifrajs/authjs@5.4.0
  - @nifrajs/i18n@5.4.0
  - @nifrajs/schema@5.4.0
  - @nifrajs/image@5.4.0

## 5.3.0

### Patch Changes

- 605c246: A React page that suspends without `defer()` (`use(promise)` or `lazy` inside `<Suspense>`) now renders its resolved content on the server. The buffered fast path rendered it with React's string renderer, which cannot wait, so the document kept the fallback for good (with `hydrate: false` or JavaScript off, the content never appeared), and a component suspending with no boundary above it failed the render. `RenderAdapter.renderToString` may now return `undefined` for a render that suspended; the React adapter does so, and the page is streamed instead, with a CSP nonce when the policy needs one.
- Updated dependencies [7ab9692]
- Updated dependencies [7ab9692]
- Updated dependencies [0e1d03f]
- Updated dependencies [808bac8]
- Updated dependencies [605c246]
- Updated dependencies [271917a]
- Updated dependencies [d4bae56]
- Updated dependencies [007060d]
- Updated dependencies [69dfb60]
- Updated dependencies [190ab39]
- Updated dependencies [605c246]
- Updated dependencies [13224fe]
- Updated dependencies [00c266e]
- Updated dependencies [7cf8df3]
  - @nifrajs/authjs@5.3.0
  - @nifrajs/core@5.3.0
  - @nifrajs/i18n@5.3.0
  - @nifrajs/image@5.3.0
  - @nifrajs/schema@5.3.0
  - @nifrajs/web@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/authjs@5.2.1
  - @nifrajs/core@5.2.1
  - @nifrajs/i18n@5.2.1
  - @nifrajs/image@5.2.1
  - @nifrajs/schema@5.2.1
  - @nifrajs/web@5.2.1

## 5.2.0

### Minor Changes

- 1d20d1f: An app registers its locale routing once: `export const i18n = urls` (the router `defineI18nRouting()` returns) from `backend/framework.ts`, which `nifra dev`, `nifra build` and the generated server entry pass to `createWebApp({ i18n })`. Every document then takes `<html lang dir>` from the registry's `documentMeta(localeOf(path))` unless the route's meta sets `lang`, on a hard load and after each client navigation, and carries `Content-Language`. Each adapter's new `useLocale()` returns the page's locale key, and `<I18nProvider>` formats in the page's locale when no `locale` is passed, with no loader handing either over. A route under a `[lang]` or `[[lang]]` directory runs `matchSegment()` before any middleware: an unserved locale, or a page missing from it, is a 404 through the app's `_404`, and a non-canonical prefix such as `/en/x` with an unprefixed default is a 308 to `/x`.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- Updated dependencies [9498cf8]
- Updated dependencies [1f3ff32]
- Updated dependencies [4bb8e52]
- Updated dependencies [cdff19d]
- Updated dependencies [5edd0ba]
- Updated dependencies [000b4cb]
- Updated dependencies [c5455fb]
- Updated dependencies [6082ba5]
- Updated dependencies [fd58beb]
- Updated dependencies [ea25a61]
- Updated dependencies [ed13e36]
- Updated dependencies [281a48e]
- Updated dependencies [281a48e]
- Updated dependencies [1d20d1f]
- Updated dependencies [1d20d1f]
- Updated dependencies [746ada9]
- Updated dependencies [1d20d1f]
- Updated dependencies [b9e7c6b]
  - @nifrajs/authjs@5.2.0
  - @nifrajs/core@5.2.0
  - @nifrajs/i18n@5.2.0
  - @nifrajs/image@5.2.0
  - @nifrajs/schema@5.2.0
  - @nifrajs/web@5.2.0

## 5.1.0

### Patch Changes

- c693d89: `<Island strategy={{ media }}>` now renders `data-strategy="media"` and `data-media`, which the islands runtime reads. React dropped the object-valued attribute, so the runtime saw no strategy and ran the enhancer on load, ignoring the media query.
- Updated dependencies [78b2a04]
- Updated dependencies [638efe5]
- Updated dependencies [2a0a5d3]
- Updated dependencies [5372e3a]
- Updated dependencies [b276c67]
- Updated dependencies [29d6649]
- Updated dependencies [2a0a5d3]
- Updated dependencies [72e1b4b]
- Updated dependencies [7bb8a67]
- Updated dependencies [513ec28]
  - @nifrajs/web@5.1.0
  - @nifrajs/core@5.1.0
  - @nifrajs/authjs@5.1.0
  - @nifrajs/i18n@5.1.0
  - @nifrajs/schema@5.1.0
  - @nifrajs/image@5.1.0

## 5.0.0

### Minor Changes

- fc0284a: Add opt-in server components across React, Vue, Svelte, Solid and Preact. Closed schemas project public props, owner GET admission and read capabilities govern every refresh, and private responses bypass shared caches. React uses native Flight; Vue, Svelte, Solid and Preact preserve native island state and owned ranges.

  Add coordinated Vite builds and development generations, guarded component references, generated Bun/Node/Deno/Workers/Pages/Vercel outputs, typed outlets, router and server-function refresh integration, and release certification for browsers, packaged consumers, resource limits and performance. Existing applications retain their default rendering pipeline.

  Reuse registered Web middleware continuations across requests while retaining request-local state.

### Patch Changes

- 5975163: The React server-components pipeline is certified on React, React DOM and `react-server-dom-webpack` 19.2.8, which fixes GHSA-wx67-qw84-cm4g (a denial of service in server-function decoding) present in 19.2.7. The pipeline requires the three at exactly 19.2.8; upgrade them together.
- 7775c2b: Dispose island event listeners and release mounted hosts so the same DOM can safely remount.

  Ignore stale session reads after sign-out, unmount, or replacement of the auth client or loader seed.
  A new auth client object keeps the session already shown, and a completed sign-out stays signed out.

  Allow concurrent web assurance evidence reads while rejecting recursive mount cycles. Read mounted
  in-process backend evidence for generated application guidance, preserving mount prefixes and
  keeping loader-only backends out of the published route list. Generate callable paths for reserved
  typed-client segments and keep declared DELETE bodies in call options.

- Updated dependencies [7169820]
- Updated dependencies [22e3df7]
- Updated dependencies [a0a02f4]
- Updated dependencies [0aed425]
- Updated dependencies [eaf030b]
- Updated dependencies [7de0397]
- Updated dependencies [674c658]
- Updated dependencies [de27557]
- Updated dependencies [2173644]
- Updated dependencies [4d894b0]
- Updated dependencies [61901cd]
- Updated dependencies [5e366e2]
- Updated dependencies [2938a0d]
- Updated dependencies [dc8439c]
- Updated dependencies [b19cb37]
- Updated dependencies [4330e40]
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
- Updated dependencies [412a9ee]
- Updated dependencies [65883e5]
- Updated dependencies [0e20529]
- Updated dependencies [d91fd44]
- Updated dependencies [f7e36ec]
- Updated dependencies [262e46d]
- Updated dependencies [b13e071]
- Updated dependencies [944623d]
- Updated dependencies [6d9869d]
- Updated dependencies [077657f]
- Updated dependencies [7a169c9]
- Updated dependencies [b9cc68c]
- Updated dependencies [de2cc1d]
- Updated dependencies [a5963cb]
- Updated dependencies [05aac0e]
- Updated dependencies [1a6616f]
- Updated dependencies [ecd738e]
- Updated dependencies [7775c2b]
- Updated dependencies [05587e0]
- Updated dependencies [c75818d]
- Updated dependencies [3db36b3]
- Updated dependencies [7775c2b]
- Updated dependencies [09c47c5]
- Updated dependencies [326caee]
- Updated dependencies [f8e0ed5]
- Updated dependencies [a588c18]
- Updated dependencies [1cdcfe5]
- Updated dependencies [e195fe8]
- Updated dependencies [846e2f6]
- Updated dependencies [55f4fdb]
- Updated dependencies [7775c2b]
- Updated dependencies [d3e79c4]
- Updated dependencies [d922f65]
- Updated dependencies [aadd9fc]
- Updated dependencies [ea16748]
- Updated dependencies [a1eda0a]
- Updated dependencies [fc0284a]
- Updated dependencies [5b22f4d]
- Updated dependencies [1b94593]
- Updated dependencies [9f58295]
- Updated dependencies [62d73a7]
- Updated dependencies [2f7299a]
- Updated dependencies [29e62a0]
- Updated dependencies [c613e7d]
- Updated dependencies [5975163]
- Updated dependencies [b9608ac]
- Updated dependencies [7a165de]
- Updated dependencies [4064f36]
- Updated dependencies [d8f11a5]
- Updated dependencies [e9e02cf]
- Updated dependencies [b70b18a]
- Updated dependencies [6f42b38]
- Updated dependencies [870227d]
- Updated dependencies [48aad8c]
- Updated dependencies [c669308]
- Updated dependencies [2fbb4f0]
- Updated dependencies [1d66252]
- Updated dependencies [a6a6834]
- Updated dependencies [166a6ff]
- Updated dependencies [79be5af]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [bf6eeb0]
- Updated dependencies [5a3c27a]
- Updated dependencies [15a3a66]
- Updated dependencies [b80ce77]
- Updated dependencies [9b971fc]
- Updated dependencies [2577fc7]
- Updated dependencies [9b1acc9]
- Updated dependencies [391ab3c]
- Updated dependencies [3bf7d6b]
- Updated dependencies [7775c2b]
- Updated dependencies [ab1935b]
- Updated dependencies [740109f]
- Updated dependencies [e0a25fe]
- Updated dependencies [3630b6e]
- Updated dependencies [1290c6d]
- Updated dependencies [d0a7d58]
  - @nifrajs/web@5.0.0
  - @nifrajs/core@5.0.0
  - @nifrajs/authjs@5.0.0
  - @nifrajs/i18n@5.0.0
  - @nifrajs/image@5.0.0
  - @nifrajs/schema@5.0.0

## 4.0.2

### Patch Changes

- Updated dependencies [fcd6a5b]
  - @nifrajs/web@4.0.2
  - @nifrajs/authjs@4.0.2
  - @nifrajs/core@4.0.2
  - @nifrajs/i18n@4.0.2
  - @nifrajs/image@4.0.2

## 4.0.1

### Patch Changes

- Updated dependencies [bbb2b27]
- Updated dependencies [2957acd]
- Updated dependencies [4bd292a]
- Updated dependencies [55e813b]
  - @nifrajs/web@4.0.1
  - @nifrajs/authjs@4.0.1
  - @nifrajs/core@4.0.1
  - @nifrajs/i18n@4.0.1
  - @nifrajs/image@4.0.1

## 4.0.0

### Minor Changes

- af7648c: feat(authjs): official Auth.js integration (backend + client + React bindings)

  New `@nifrajs/authjs` package driving `@auth/core` itself - never a reimplementation of
  the security-critical work:

  - `authjs(config, options?)` mounts `/api/auth/*` (GET + POST) as a type-identity plugin:
    sign-in, OAuth callbacks, session, sign-out, CSRF. Secrets resolve per request
    (explicit → platform binding → `process.env`) and fail loud when missing; `authUrl`
    covers proxy deployments.
  - `getSession(req, config)` (`Session | null`, handlers + loaders) and
    `requireAuthUser(req, config)` (401/redirect guard) mirror the `@nifrajs/better-auth`
    shapes.
  - `@nifrajs/authjs/client` - framework-agnostic `createAuthClient()` (session, sign-in,
    sign-out over the mounted endpoints).
  - `@nifrajs/web-react/auth` - `<AuthSessionProvider>` + `useAuthSession()` (other adapters
    wrap the agnostic client the same way `web-react/i18n` wraps `@nifrajs/i18n`).

- f70f99b: feat(i18n): selectordinal, fallback catalogs, typed nested catalogs and the locale cookie

  The formatter supports `selectordinal` (`{n, selectordinal, one {#st} two {#nd} few {#rd} other {#th}}`).
  Inside a `plural` or `selectordinal` case, `#` is now the number in the locale's own format
  (`1,000 items`, `1.000 Artikel`) instead of its plain digits - the output changes for counts of 1,000
  and more and for fractions.

  `createFormatter(locale, messages, options)` takes `fallback` catalogs, tried in order for a key the
  catalog lacks (`locales.chain()` gives the order); `onMissing(key, locale)`, called once per key when
  no catalog has it; and `timeZone` and `numberingSystem` defaults for `d()`, `n()` and `#`. An invalid
  locale, time zone or numbering system throws at creation. Formatters are cached per catalog and
  options, with bounded caches, so per-request values cannot grow memory.

  Catalogs may nest: values are messages, lists or blocks, read with dotted keys (`t("home.title")`); a
  flat key that contains a dot is found first, so flat catalogs work unchanged. `get(key)` returns a list
  or block whole. Lookups read own properties only, and an argument named like an `Object.prototype`
  member renders empty unless passed. Declaring `interface Register { messages: typeof en }` on
  `@nifrajs/i18n` types every `t()` and `get()` key, and other locales' catalogs (`Translation`,
  `PartialMessages`) against that shape.

  `localeCookie(name, locale, { maxAge })` returns the `document.cookie` string for a language switcher,
  byte-identical to the `Set-Cookie` `localeDetector({ persist: true })` writes.

  Every adapter's `<I18nProvider>` takes `fallback`, `onMissing`, `timeZone` and `numberingSystem`, and
  its `messages` prop is checked against the registered catalog type.

- 49f106f: feat(i18n): rich text from catalog messages without HTML

  `rich(formatter, key, tags, vars)` from the new `@nifrajs/i18n/rich` entry formats a message like
  `t()` and turns its `<name>…</name>` and `<name/>` tags into calls to `tags[name]`, returning the
  message as text and whatever the handlers returned. Tags are bare names (no attributes); a tag
  without an own handler keeps its content as text, an unclosed or stray marker stays literal, and
  interpolated values and `#` are never read for tags. `renderRich(renderer, ...)` is the same for a
  UI framework.

  React, Preact, Solid and Vue export `rich(t, key, tags, vars)` from `/i18n`, returning one node
  (each handler receives its tag's content as one node, and `<br/>` renders a `<br>` unless `br` is
  given). Svelte exports `<Rich key tags vars>`, which takes one snippet per tag, and `rich()` for the
  parts array. `t()` is unchanged.

- 7e1e1c3: feat(web): `data-nifra-prefetch` picks when a link warms its route: `intent`, `viewport`, `render` or `none`.

  ```html
  <nav data-nifra-prefetch="viewport">
    <a href="/docs/routing">Routing</a>
    <a href="/reports/annual" data-nifra-prefetch="none">Annual report</a>
  </nav>
  ```

  The attribute goes on a link or on any element around it; the nearest one wins. `intent` (the
  default, as before) warms the route's code and loader data on hover or keyboard focus, `viewport`
  once the link scrolls into view, `render` as soon as a page shows it, and `none` never. An unknown
  value is `intent`. `viewport` and `render` links are found when the page loads and whenever the
  router settles (a navigation, a submit); a link the page adds in between warms on intent until
  then. It works under every adapter, and React's `<Link>` and `<NavLink>` take a `prefetch` prop
  that renders it.

  Prefetched data is now used by a click within 30 seconds of arriving; after that the click loads
  the route again. The page already on screen is no longer prefetched. `PrefetchMode` is exported
  from `@nifrajs/web`.

- 0f6babe: feat(web): a route can export a `handle`, and `useMatches()` reports the rendered chain on every adapter.

  ```tsx
  // routes/orgs/[org]/_layout.tsx
  import { useMatches } from "@nifrajs/web-react/router";

  export const handle = { crumb: "Organization" };

  export default function OrgLayout({
    children,
  }: {
    children: React.ReactNode;
  }) {
    const crumbs = useMatches().flatMap(
      (m) => (m.handle as { crumb?: string } | undefined)?.crumb ?? []
    );
    // ...
  }
  ```

  `useMatches()` lists the layouts being rendered, outermost first, then the page, each as
  `{ id, pathname, params, data, handle }`: the route file without its extension, the part of the URL
  it covers (never the query), the params it declares, its loader data (`null` without a loader), and
  its `handle` export. The server render and the browser report the same list, so a breadcrumb trail
  hydrates with no mismatch. `handle` is read from the module on each side and never serialized.

  While a `_loading` page is up it takes the page's place; a nested `_404` reports the layouts it
  renders inside; an `_error` page the server renders reports an empty list. The hook ships from each
  adapter's `/router` entry: an array on React and Preact, a `Ref` on Vue, an accessor on Solid and
  Svelte. An app that never calls it does not bundle it.

  The Preact, Solid, Vue and Svelte client mounts now pass `params` and `path` to the rendered chain,
  as the server render already did. `UIMatch` and `MatchChain` are exported from `@nifrajs/web`.

### Patch Changes

- 65f2d4b: `createAuthClient().signIn()` works with Auth.js v5, which refuses a `GET` to `/signin/:provider`. It now fetches a CSRF token, submits the sign-in as a `POST`, and navigates to the provider page Auth.js answers with (any `http(s)` address; anything else lands on `/`). `signIn()` therefore returns a `Promise<void>`, and so does `useAuthSession().signIn`. `signInUrl()` is deprecated: it names a URL Auth.js v5 only accepts as a CSRF-carrying `POST`.
- ee19d29: fix(web-react, web-preact, web-vue, web-solid, web-svelte): a layout keeps its loader data in the
  browser. The mounted router rendered every layout with `data: null` - on the first paint, where the
  server had rendered the layout with its data and the client render no longer matched it, and after
  each client navigation. It now hands each layout the data the router holds for it. On Solid a layout
  also follows a same-route update, so new layout data after a revalidation or a param change arrives
  without the layout remounting.
- 3442e1c: feat(web): `export const ssr = false` keeps a page's component off the server. The route is still
  matched, its layouts still render, its gates and loader still run and the data is still embedded;
  the server puts the page's `HydrateFallback` export in the page slot - or nothing - and the browser
  hydrates that before it renders the component with the data it already has. A client navigation to
  the page renders the component directly. `HydrateFallback` receives the component's props. The
  module is still imported on the server for its loader and options, so an import that needs a
  browser at load time belongs inside the component. `ssr = false` together with `hydrate = false`
  is refused when the page is rendered: nothing would render it. On Solid the layouts mount again
  when the component takes over from the fallback, as they do on any Solid route change.

  `assertRenderAdapterConformance` now also renders a chain whose leaf is a function returning
  `null` and requires the layouts around an empty page slot (check `"empty leaf"`). An adapter that
  cannot render such a leaf fails conformance.

  fix(web-react): the mounted router hydrates against the state it was mounted with. A router that
  changed before React reached the component - a client loader that answered first - no longer
  hydrates a tree the server markup never had; React renders the newer state right after.

- 000c1a0: `<AuthSessionProvider>` follows its `initialSession` prop after mount: a new seed, such as a loader re-run on navigation, replaces the provider's session and status as a remount would. Re-rendering with the same seed keeps a session changed since, for example by `signOut()`.
- 1a9e804: `useAuthSession().signOut()` leaves the `<AuthSessionProvider>` subtree unauthenticated once the server has ended the session, including with `redirect: false`, where the page stays and used to go on showing the signed-out user's session. A sign-out the server refuses keeps the session.
- e70d33c: fix(web-react): a render that hits two copies of React says so. When a component's hooks come from a
  different React than the one `react-dom/server` renders with (often a linked package's own
  `node_modules`), SSR failed with the engine's raw null-dispatcher `TypeError`. It now fails with
  `[nifra/web-react] a component called a React hook with no dispatcher`, naming the duplicate and the
  fix, with the original error kept as `cause`.
- 64e7a42: fix(web): pages that `defer()` keep working under a nonce Content-Security-Policy.
  React, Solid and Preact stream inline scripts to reveal a Suspense boundary that resolves after the
  shell, and none of them carried the document's nonce, so a nonce CSP blocked them and the boundary
  stayed on its fallback. `RenderAdapter.renderToStream` now receives `{ nonce }` as an optional third
  argument (`RenderStreamOptions`), and every adapter that streams scripts applies it: React and Solid
  through their own `nonce` option, Preact on the one island-runtime script it streams. A script the
  app renders itself never inherits the nonce. Vue, Svelte and the vanilla adapter stream no scripts.
- Updated dependencies [65f2d4b]
- Updated dependencies [d8c2a35]
- Updated dependencies [af7648c]
- Updated dependencies [dde125b]
- Updated dependencies [22e2af8]
- Updated dependencies [72b62fa]
- Updated dependencies [aa44e93]
- Updated dependencies [4a3ee60]
- Updated dependencies [963694f]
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
- Updated dependencies [86e2d0f]
- Updated dependencies [a0cfffa]
- Updated dependencies [d7892ea]
- Updated dependencies [93e5e7f]
- Updated dependencies [214d674]
- Updated dependencies [4936309]
- Updated dependencies [ff5a779]
- Updated dependencies [772249a]
- Updated dependencies [f70f99b]
- Updated dependencies [49f106f]
- Updated dependencies [4936309]
- Updated dependencies [def0172]
- Updated dependencies [fc2f019]
- Updated dependencies [a734fba]
- Updated dependencies [0e9b167]
- Updated dependencies [bbdc5a1]
- Updated dependencies [10bc446]
- Updated dependencies [e8270d9]
- Updated dependencies [d942c33]
- Updated dependencies [ef28ef9]
- Updated dependencies [ff4a062]
- Updated dependencies [43ba944]
- Updated dependencies [46c741a]
- Updated dependencies [7bfa25e]
- Updated dependencies [216fe27]
- Updated dependencies [4936309]
- Updated dependencies [6e257a6]
- Updated dependencies [4a03d30]
- Updated dependencies [8e30090]
- Updated dependencies [28f3aaf]
- Updated dependencies [6d20355]
- Updated dependencies [08250bf]
- Updated dependencies [6907cbe]
- Updated dependencies [4b8d8de]
- Updated dependencies [ba5dd1c]
- Updated dependencies [d50f73e]
- Updated dependencies [031c33d]
- Updated dependencies [8fa902c]
- Updated dependencies [085e852]
- Updated dependencies [0dac7ec]
- Updated dependencies [b64c3ee]
- Updated dependencies [dc2d4d3]
- Updated dependencies [bda9637]
- Updated dependencies [81c720e]
- Updated dependencies [ed60b23]
- Updated dependencies [0150ed4]
- Updated dependencies [ae815ab]
- Updated dependencies [ea2ee87]
- Updated dependencies [3442e1c]
- Updated dependencies [85d636b]
- Updated dependencies [6c978a1]
- Updated dependencies [bfe29b6]
- Updated dependencies [8b99424]
- Updated dependencies [87783f0]
- Updated dependencies [135aba4]
- Updated dependencies [47b0d65]
- Updated dependencies [e32268d]
- Updated dependencies [432fec3]
- Updated dependencies [0e14068]
- Updated dependencies [8f1b780]
- Updated dependencies [dcc9ff6]
- Updated dependencies [5a63dd4]
- Updated dependencies [c49882f]
- Updated dependencies [dfd19d8]
- Updated dependencies [28e091f]
- Updated dependencies [046e79d]
- Updated dependencies [6393b1e]
- Updated dependencies [a158b74]
- Updated dependencies [ee19d29]
- Updated dependencies [293d3c8]
- Updated dependencies [7e1e1c3]
- Updated dependencies [0cd5f6e]
- Updated dependencies [2245bee]
- Updated dependencies [feeec4a]
- Updated dependencies [3eb6339]
- Updated dependencies [f784c32]
- Updated dependencies [e3b2b97]
- Updated dependencies [5934b5d]
- Updated dependencies [03a3729]
- Updated dependencies [bd11269]
- Updated dependencies [579d9a9]
- Updated dependencies [3554ad8]
- Updated dependencies [64e7a42]
- Updated dependencies [ee19d29]
- Updated dependencies [d6f806f]
- Updated dependencies [38cf032]
- Updated dependencies [b94e5cb]
- Updated dependencies [0f6babe]
- Updated dependencies [00f18bf]
- Updated dependencies [a84f546]
- Updated dependencies [669b6a2]
- Updated dependencies [ff25d68]
  - @nifrajs/authjs@4.0.0
  - @nifrajs/core@4.0.0
  - @nifrajs/web@4.0.0
  - @nifrajs/i18n@4.0.0
  - @nifrajs/image@4.0.0

## 3.5.0

### Patch Changes

- Updated dependencies [6046984]
- Updated dependencies [ac27343]
- Updated dependencies [d5b7c22]
  - @nifrajs/core@3.5.0
  - @nifrajs/web@3.5.0
  - @nifrajs/image@3.5.0
  - @nifrajs/i18n@3.5.0

## 3.4.0

### Patch Changes

- 8d23613: Add the opt-in `@nifrajs/webmcp` package: typed WebMCP registration, core-backed receipts, deterministic predictive-UI reconciliation, and host-independent conformance checks. Also tighten agent execution cancellation cleanup so aborted local work cannot leak into later turns.
- Updated dependencies [8d23613]
- Updated dependencies [8d23613]
- Updated dependencies
- Updated dependencies [719d82e]
  - @nifrajs/web@3.4.0
  - @nifrajs/core@3.4.0
  - @nifrajs/i18n@3.4.0
  - @nifrajs/image@3.4.0

## 3.3.0

### Patch Changes

- @nifrajs/core@3.3.0
- @nifrajs/i18n@3.3.0
- @nifrajs/image@3.3.0
- @nifrajs/web@3.3.0

## 3.2.0

### Patch Changes

- f34a050: Record the pending source changes for these packages in their release notes so fixed-version publishing does not omit their changelog entries.
- Updated dependencies [652201a]
- Updated dependencies [3aefb12]
- Updated dependencies [8b58d1f]
- Updated dependencies [c4ed8f7]
- Updated dependencies [25305bb]
- Updated dependencies [095c320]
- Updated dependencies [7504864]
- Updated dependencies [e88c23a]
- Updated dependencies [c39712e]
- Updated dependencies [9010fd3]
- Updated dependencies [7551709]
- Updated dependencies [ea2356e]
- Updated dependencies [a816b87]
  - @nifrajs/web@3.2.0
  - @nifrajs/core@3.2.0
  - @nifrajs/image@3.2.0
  - @nifrajs/i18n@3.2.0

## 3.1.0

### Patch Changes

- 8b136ee: Framework bindings now share consistent query and fetcher idle behavior while keeping mounted-router state isolated per adapter.
- Updated dependencies [5b78473]
- Updated dependencies [1400f6c]
- Updated dependencies [8b136ee]
- Updated dependencies [a7db515]
  - @nifrajs/core@3.1.0
  - @nifrajs/i18n@3.1.0
  - @nifrajs/web@3.1.0
  - @nifrajs/image@3.1.0

## 3.0.0

### Patch Changes

- 86a555b: The roadmap contract surfaces are now shipped across the public packages: shared island triggers,
  typed content indexes and joins, client loader/action hooks, and unified static, dynamic, and
  intercepting boundary modes. WebSocket routes also support opt-in synchronous outbound validation
  through `sendSchema` + `validateSend`; invalid or asynchronous outbound frames fail closed while the
  default remains type-level only.
- Updated dependencies [f3d2a35]
- Updated dependencies [6e43c15]
- Updated dependencies [293a7fe]
- Updated dependencies [485ae60]
- Updated dependencies [627b0ba]
- Updated dependencies [f0fd370]
- Updated dependencies [004deee]
- Updated dependencies [86a555b]
- Updated dependencies [8c5f4cf]
- Updated dependencies [f0fd370]
- Updated dependencies [381bbf3]
- Updated dependencies [36801ae]
- Updated dependencies [9acadba]
- Updated dependencies [99fc683]
- Updated dependencies [73d894d]
  - @nifrajs/core@3.0.0
  - @nifrajs/web@3.0.0
  - @nifrajs/i18n@3.0.0
  - @nifrajs/image@3.0.0

## 2.14.1

### Patch Changes

- Updated dependencies [bf93902]
  - @nifrajs/core@2.14.1
  - @nifrajs/i18n@2.14.1
  - @nifrajs/web@2.14.1
  - @nifrajs/image@2.14.1

## 2.14.0

### Patch Changes

- Updated dependencies [489c6b6]
- Updated dependencies [701961a]
- Updated dependencies [62e22e2]
- Updated dependencies [62e22e2]
- Updated dependencies [62133bf]
- Updated dependencies [8dffdf4]
- Updated dependencies [489c6b6]
  - @nifrajs/web@2.14.0
  - @nifrajs/core@2.14.0
  - @nifrajs/i18n@2.14.0
  - @nifrajs/image@2.14.0

## 2.13.0

### Patch Changes

- Updated dependencies [e0b2dd6]
- Updated dependencies [7535ce1]
- Updated dependencies [1704308]
- Updated dependencies [6510fdc]
  - @nifrajs/core@2.13.0
  - @nifrajs/web@2.13.0
  - @nifrajs/i18n@2.13.0
  - @nifrajs/image@2.13.0

## 2.12.1

### Patch Changes

- Updated dependencies [fba30c7]
  - @nifrajs/core@2.12.1
  - @nifrajs/i18n@2.12.1
  - @nifrajs/web@2.12.1
  - @nifrajs/image@2.12.1

## 2.12.0

### Patch Changes

- a5d3f5b: Add stable diagnostic codes, application-supplied rule packs, fix recipes, assurance bundles, contract lock snapshots, hydration assurance hooks, replay metadata, security verification rules, and idempotency proofs.
- Updated dependencies [df100d3]
- Updated dependencies [0efacea]
- Updated dependencies [cd1732c]
- Updated dependencies [df100d3]
- Updated dependencies [9a9346e]
- Updated dependencies [b5f47c0]
- Updated dependencies [fc33c0f]
- Updated dependencies [fa51aba]
- Updated dependencies [c4e8bb0]
- Updated dependencies [11d1658]
- Updated dependencies [33ee9ff]
- Updated dependencies [ceda72d]
- Updated dependencies [2c004ca]
- Updated dependencies [5f71c23]
- Updated dependencies [3788b36]
- Updated dependencies [0863ef0]
- Updated dependencies [ae5338f]
- Updated dependencies [8847825]
- Updated dependencies [9a9346e]
- Updated dependencies [4c2123d]
- Updated dependencies [5e4e31a]
- Updated dependencies [24f1787]
- Updated dependencies [9a9346e]
- Updated dependencies [b045f9e]
- Updated dependencies [df07059]
- Updated dependencies [9a9346e]
- Updated dependencies [9a9346e]
- Updated dependencies [dbc0b79]
- Updated dependencies [bd5c624]
- Updated dependencies [a5d3f5b]
- Updated dependencies [00819c5]
- Updated dependencies [e2bdd4a]
- Updated dependencies [e2d1939]
- Updated dependencies [e83e6eb]
- Updated dependencies [64d25db]
- Updated dependencies [c55f7a3]
- Updated dependencies [f8b0097]
  - @nifrajs/core@2.12.0
  - @nifrajs/i18n@2.12.0
  - @nifrajs/web@2.12.0
  - @nifrajs/image@2.12.0

## 2.11.0

### Patch Changes

- Updated dependencies [ed5e91c]
- Updated dependencies [30f5ea3]
- Updated dependencies [c29e0d0]
  - @nifrajs/web@2.11.0
  - @nifrajs/core@2.11.0
  - @nifrajs/i18n@2.11.0
  - @nifrajs/image@2.11.0

## 2.10.0

### Patch Changes

- Updated dependencies [5263c4e]
- Updated dependencies [15bffdd]
- Updated dependencies [15bffdd]
- Updated dependencies [15bffdd]
  - @nifrajs/web@2.10.0
  - @nifrajs/core@2.10.0
  - @nifrajs/image@2.10.0
  - @nifrajs/i18n@2.10.0

## 2.9.1

### Patch Changes

- Updated dependencies [01e36fb]
  - @nifrajs/core@2.9.1
  - @nifrajs/web@2.9.1
  - @nifrajs/i18n@2.9.1
  - @nifrajs/image@2.9.1

## 2.9.0

### Patch Changes

- Updated dependencies [e05e56d]
  - @nifrajs/core@2.9.0
  - @nifrajs/web@2.9.0
  - @nifrajs/i18n@2.9.0
  - @nifrajs/image@2.9.0

## 2.8.2

### Patch Changes

- Updated dependencies [f7d68e8]
  - @nifrajs/core@2.8.2
  - @nifrajs/image@2.8.2
  - @nifrajs/web@2.8.2
  - @nifrajs/i18n@2.8.2

## 2.8.1

### Patch Changes

- Updated dependencies [78d66a4]
- Updated dependencies [93fdc89]
  - @nifrajs/core@2.8.1
  - @nifrajs/web@2.8.1
  - @nifrajs/i18n@2.8.1
  - @nifrajs/image@2.8.1

## 2.8.0

### Patch Changes

- Updated dependencies [118e4a5]
  - @nifrajs/web@2.8.0
  - @nifrajs/core@2.8.0
  - @nifrajs/i18n@2.8.0
  - @nifrajs/image@2.8.0

## 2.7.1

### Patch Changes

- 322cc2b: SSR `react-dom/server` resolution now also detects a bundled server that was built without `nifra build` (a hand-rolled `bun build --target bun` carries no bundle marker): inside any bundle the adapter uses the bundle's own inlined, deduped react-dom instead of re-importing a second copy from disk. That second copy could crash hook-using components (two React cores) or, hook-free, silently render with development React when the runtime `NODE_ENV` was unset - an SSR slowdown that looked like a runtime regression. The SSR benchmark's Bun row builds with the same bundle marker `nifra build` stamps, so it measures production React.
- Updated dependencies [52c89e0]
  - @nifrajs/core@2.7.1
  - @nifrajs/web@2.7.1
  - @nifrajs/i18n@2.7.1
  - @nifrajs/image@2.7.1

## 2.7.0

### Patch Changes

- @nifrajs/core@2.7.0
- @nifrajs/i18n@2.7.0
- @nifrajs/image@2.7.0
- @nifrajs/web@2.7.0

## 2.6.1

### Patch Changes

- Updated dependencies [5840c98]
- Updated dependencies [80419f5]
  - @nifrajs/core@2.6.1
  - @nifrajs/web@2.6.1
  - @nifrajs/i18n@2.6.1
  - @nifrajs/image@2.6.1

## 2.6.0

### Patch Changes

- Updated dependencies [e6349e5]
- Updated dependencies [08fe221]
- Updated dependencies [8383063]
  - @nifrajs/web@2.6.0
  - @nifrajs/core@2.6.0
  - @nifrajs/i18n@2.6.0
  - @nifrajs/image@2.6.0

## 2.5.0

### Patch Changes

- 02d9aa8: Routing hooks now SSR-render correctly on the dev server. In dev, the adapter is imported by Bun while route modules load through Vite's SSR runner, so the router module could be evaluated twice in one process - two context objects, and `useSearch`/`useParams`/`useLocation` read a context the render never provided. The result was hooks SSR-rendering their empty defaults (`useSearch()` gave `{}`) while the same request's loader saw the validated values; hydration then papered over it on the client, so it surfaced as "the search schema doesn't work in dev". The router context in every adapter is now a `globalThis` singleton (keyed by `Symbol.for`), so both evaluations share the one context React/Vue/Solid/Preact matches providers to readers by. The Vite dev server also mirrors its client `resolve.conditions` into `ssr.resolve.{conditions,externalConditions}`, so dev SSR resolves the same `bun`-conditioned source files Bun does instead of a package's `dist` artifact - which nothing in the dev loop rebuilds, and whose staleness previously 500'd inside framework code.
- Updated dependencies [02d9aa8]
  - @nifrajs/web@2.5.0
  - @nifrajs/core@2.5.0
  - @nifrajs/i18n@2.5.0
  - @nifrajs/image@2.5.0

## 2.4.0

### Patch Changes

- Updated dependencies [1c2bf5a]
- Updated dependencies [138bfba]
- Updated dependencies [23e6eb1]
  - @nifrajs/web@2.4.0
  - @nifrajs/core@2.4.0
  - @nifrajs/i18n@2.4.0
  - @nifrajs/image@2.4.0

## 2.3.0

### Minor Changes

- c823915: Typed, validated search params: a route declares a `searchSchema` and both its loader and its component read the parsed, validated query.

  Export a Standard Schema as `searchSchema` from a route. The loader's `ctx.search` becomes the parsed URL query validated against it (typed via `LoaderArgs<typeof app, Env, typeof searchSchema>`), and the component reads the same value with `useSearch<typeof searchSchema>()`. Invalid or hostile input fails closed to the schema's defaults (never a 500); without a `searchSchema`, both are the raw parsed query. Validation runs at match time and the value is derived identically on the server and on client navigation, so a component never parses `window.location.search` by hand and the query it renders hydrates with no mismatch.

  ```tsx
  export const searchSchema = v.object({
    page: v.optional(v.fallback(v.number(), 1), 1),
  });

  export async function loader({
    search,
    api,
  }: LoaderArgs<typeof backend, unknown, typeof searchSchema>) {
    return { rows: await api.reports.list(search).get() }; // search.page is a number
  }

  export default function Reports({ data }) {
    const { page } = useSearch<typeof searchSchema>(); // page: number, SSR-correct
    return <Pager page={page} />;
  }
  ```

  A `_layout` can declare its own `searchSchema` for keys shared across a section (`?org`, `?theme`); the route's effective search merges the layout chain's schemas with the page's, page-wins on a conflict, so both the layout and the page read their validated slice from one object.

  A route can also list `searchClientKeys` - search keys that are purely client-side UI (`?tab`, a client-side `?sort`, `?modal`). When a client navigation changes only those keys, the URL updates (so `useSearch` re-renders) without re-running the loader; any other key change revalidates as before, so data is never stale.

  `useSearch` ships on every adapter - React (a value), Preact (a value), Vue (a `Ref`), Solid (an `Accessor`), and Svelte (an accessor), each in that framework's own shape.

  `navigate` gains an object form on every adapter: `navigate({ to, search, replace })` serializes `search` onto `to` (no hand-built query strings). Run `nifra sync-routes` to generate `nifra-routes.d.ts` (each static route mapped to its schema output) and include it in your tsconfig, and `search` is typed against the target route's `searchSchema` - a wrong shape for a known route is a compile error, while an unmapped path takes a loose `search`. Regenerated from the route files, so a stale shape becomes a `tsc` error. The string-path and history-delta forms are unchanged.

  ```ts
  navigate({ to: "/reports", search: { page: 2 } }); // search typed against /reports's schema
  ```

- 62a8d03: Add `useServerFn` - a server function's pending, data and error state - to all five adapters.

  ```tsx
  const addTodo = useServerFn(fns.addTodo)
  <button disabled={addTodo.pending} onClick={() => addTodo.call({ text }).catch(() => {})}>add</button>
  ```

  Calling a server function never needed a binding: the client stub is `(input) => Promise<Output>`.
  This adds only the state a component wants around it.

  The state machine is `@nifrajs/web`'s `createServerFnStore`, shared by every adapter, so "is it
  pending" has one answer rather than five that drift. Each binding contributes just its subscription
  primitive: `useSyncExternalStore` (React, Preact), a signal (Solid), a `shallowRef` (Vue), a `readable`
  (Svelte).

  Two behaviours worth knowing:

  - **The last call wins.** A response that is no longer the newest is discarded rather than written, so
    a slow first call landing after a fast second cannot overwrite fresh data with stale.
  - **`call` still rejects.** The error is recorded for rendering AND the promise rejects, so `await`
    behaves normally. A caller that only renders from state should attach `.catch(() => {})`, as with
    `useFetcher`'s `submit`.

  `data` is kept while the next call is in flight, so a rendered list does not blank on every refetch.

- dcacfe7: Guard navigation away from unsaved work with `useBlocker`.

  Mirrors react-router's shape: pass a boolean or a `({ currentLocation, nextLocation }) => boolean`
  predicate and get back `{ state, proceed, reset }`. When a navigation is intercepted - a `<Link>` or
  anchor click, `useNavigate`, or a browser back/forward - `state` becomes `"blocked"`, so you render
  your OWN confirmation and call `proceed()` to continue or `reset()` to stay. A plain boolean can't
  express an async "are you sure?"; these two callbacks can.

  ```tsx
  import { useBlocker } from "@nifrajs/web-react/router";

  const blocker = useBlocker(form.isDirty);

  return blocker.state === "blocked" ? (
    <ConfirmDialog onConfirm={blocker.proceed} onCancel={blocker.reset} />
  ) : null;
  ```

  Back and forward are guarded too: the destination URL is restored before you are asked, so the page
  never changes underneath the prompt. It also arms the browser's native "Leave site?" prompt on tab
  close and reload. Idle on the server and before hydration, so it degrades to native navigation and
  stays hydration-safe.

### Patch Changes

- ea0a27f: A server function has one type per half, so both the server call and the hook argument are honest.

  ```ts
  export type ClientServerFn<Input, Output> = (
    input: Input
  ) => MaybePromise<Output>;
  export type ServerFnReference<Input, Output> =
    | ServerFn<Input, Output>
    | ClientServerFn<Input, Output>;
  ```

  One type could not describe both halves. `ServerFn` is the SERVER declaration and takes `(input,
context)`; the client imports a generated stub that takes one argument. Widening the single type so a
  one-argument call compiled made a direct server call type-check while handing the declaration
  `undefined` for a context its implementation requires - a runtime failure the compiler had just been
  told to allow.

  Now the two are separate and `useServerFn` accepts either through `ServerFnReference`, which is the
  one place the two halves legitimately meet. Calling a declaration from your own server code needs the
  context, and omitting it is a compile error again.

- Updated dependencies [6f5b3ad]
- Updated dependencies [85b354d]
- Updated dependencies [7293a1c]
- Updated dependencies [8514caa]
- Updated dependencies [ea0a27f]
- Updated dependencies [ea0a27f]
- Updated dependencies [45b0733]
- Updated dependencies [c42d777]
- Updated dependencies [ea0a27f]
- Updated dependencies [b271164]
- Updated dependencies [8c77d47]
- Updated dependencies [ea0a27f]
- Updated dependencies [ea0a27f]
- Updated dependencies [d190b1c]
- Updated dependencies [a4ecca9]
- Updated dependencies [de8d992]
- Updated dependencies [a92104e]
- Updated dependencies [5fe332a]
- Updated dependencies [c823915]
- Updated dependencies [d2840ac]
- Updated dependencies [62a8d03]
- Updated dependencies [dcacfe7]
- Updated dependencies [28704d7]
- Updated dependencies [ea0a27f]
- Updated dependencies [0c2de22]
  - @nifrajs/core@2.3.0
  - @nifrajs/web@2.3.0
  - @nifrajs/i18n@2.3.0
  - @nifrajs/image@2.3.0

## 2.2.0

### Minor Changes

- 1394641: Layout loaders: request data in the component that wraps every page.

  `routes/_layout.tsx` rendered, but a `loader` it exported never ran, so nothing request-derived could
  reach a layout - host, session, locale, feature flags, tenant. An app hit this and moved its host guard
  out of the component tree into the server entry, where it could not be typechecked with the rest of the
  app. That is the real cost: the gap pushed security-relevant code to the one place nifra's typed-boundary
  promise does not reach. Remix, React Router and SvelteKit all support this; nifra was alone in not.

  ```tsx
  // routes/orgs/[org]/_layout.tsx
  export const gate = true                       // optional; see below
  export async function loader({ params, req }) {
    return { org: await findOrg(params.org) }    // params is { org } - nothing deeper
  }
  export default function Layout({ data, children }) { … }
  ```

  **Scoped, not global.** A layout owns the URL prefix it wraps, so it receives only the params inside
  that prefix and its loader is skipped on a navigation that did not change them. Navigating
  `/orgs/acme/a` → `/orgs/acme/b` does not re-run the org layout's loader. Scope is derived at build time
  per `(route, layout)` pair, because one layout can own different params on different expanded patterns:
  `[[lang]]/docs/_layout` owns nothing on `/docs/:slug` and `{lang}` on `/:lang/docs/:slug`. Layouts are
  not router nodes and did not become any - the router is untouched.

  **Execution order is declared, and this matters for security.** By default a layout loader runs in
  parallel with the page's, which is right for data and wrong for a guard: a page loader running
  concurrently with a guard has already queried by the time the guard says no. `export const gate = true`
  makes a layout blocking - nothing beneath it runs until it resolves, and nothing beneath a rejected gate
  runs at all. **A layout loader without `gate: true` is not an authorization boundary.** Gates also run on
  the data-only request, so a client navigation cannot bypass one by sending the data header, and a gate is
  never skipped by the retention hint.

  A layout may throw `notFound()` / `gone()` / `redirect()`. Its errors resolve to the `_error` boundary at
  or above its OWN segment, never one below it - rendering there would wrap the boundary in the very layout
  whose loader just failed.

  Every adapter passes each layout its own data. A layout with no loader receives `null`, and an app where
  no layout has a loader emits byte-identical HTML and unchanged props.

  The data-mode response becomes a versioned envelope when a chain carries layout data. It is recognised
  by structure, and the bare pre-envelope shape is still accepted - a prerendered `_data.json` is a static
  file that outlives the deploy that wrote it.

### Patch Changes

- 1f52a12: Catch a duplicate React reaching SSR with both paths, instead of a null-dispatcher crash.

  The adapter already re-roots `react-dom/server` to the app so it shares the route components' React. That
  fixes the common case but cannot guarantee the last mile: a `react` nested under react-dom, or a
  components tree resolving `react` elsewhere, still puts two React cores in the render. Two cores is two
  hook dispatchers, and SSR throws `resolveDispatcher().useState is null` from deep inside react-dom-server

  - a message that names a React internal and nothing about the two directories that caused it, from which
    the real fix is hours of inference.

  After re-rooting, the adapter now compares the realpath of the `react` react-dom will render with against
  the `react` the components import, and if they differ throws naming both paths and the fix. `nifra doctor`
  checks what is installed; this checks what SSR actually resolved, which is the only thing that can catch a
  duplicate the two dev pipelines introduce (Bun resolves SSR, Vite the client) rather than the install - a
  Vite `resolve.dedupe` or alias fixes only the client bundle, never this path. Silent on the single-copy
  common case, and it never manufactures a failure: a `react` it cannot resolve on either side is not
  evidence of a duplicate. Runs once, under the unbundled Bun runtime only, so bundled and non-Bun outputs
  are untouched.

- Updated dependencies [39b1670]
- Updated dependencies [d428f52]
- Updated dependencies [135d0c6]
- Updated dependencies [5f460db]
- Updated dependencies [1394641]
- Updated dependencies [e713cab]
- Updated dependencies [a4645e2]
- Updated dependencies [a7d740a]
- Updated dependencies [6e996a1]
- Updated dependencies [15ad6ca]
- Updated dependencies [6aa0aac]
- Updated dependencies [1857d39]
- Updated dependencies [6ba3173]
- Updated dependencies [ca71a2e]
- Updated dependencies [0fc215b]
- Updated dependencies [2ff661f]
- Updated dependencies [a1327a4]
- Updated dependencies [2500705]
  - @nifrajs/web@2.2.0
  - @nifrajs/core@2.2.0
  - @nifrajs/i18n@2.2.0
  - @nifrajs/image@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies [bd294bb]
- Updated dependencies [d3aac63]
  - @nifrajs/core@2.1.0
  - @nifrajs/web@2.1.0
  - @nifrajs/i18n@2.1.0
  - @nifrajs/image@2.1.0

## 2.0.0

### Minor Changes

- a7d34e5: Navigation loading UI for `@nifrajs/web-react/router`, plus a per-link pending signal.

  nifra navigates imperatively - it fetches the next route's chunk and loader data while the current route stays on screen, then swaps - so a route transition is signalled by the router's `pending` flag, not a Suspense boundary.

  - `useNavigation()` returns `{ pending, state: "idle" | "loading", location }` (Remix-shaped); `location` is the `pathname + search` being navigated to while pending. `usePending()` is the boolean form.
  - `NavLink`'s render-prop `isPending` is now real: it is `true` while a navigation to that link's own target is in flight (matched like `isActive`), so a link can show its own spinner. Previously always `false`.
  - The agnostic router now publishes `pendingPath` (the navigation target) on its state while `pending`, and `compose` threads `pending`/`pendingPath` into the router context. Both are `false`/absent on the server and the initial client render, so they are hydration-safe.

### Patch Changes

- Updated dependencies [a7b1d60]
- Updated dependencies [eaac3d7]
- Updated dependencies [ade0c7a]
- Updated dependencies [82676e0]
- Updated dependencies [1522d06]
- Updated dependencies [d91a45b]
- Updated dependencies [d91a45b]
- Updated dependencies [e97a92f]
- Updated dependencies [a7b1d60]
- Updated dependencies [e8e49d1]
- Updated dependencies [a7d34e5]
- Updated dependencies [a7b1d60]
  - @nifrajs/core@2.0.0
  - @nifrajs/web@2.0.0
  - @nifrajs/i18n@2.0.0
  - @nifrajs/image@2.0.0

## 1.13.0

### Patch Changes

- Updated dependencies [aae8614]
- Updated dependencies [5b6127a]
  - @nifrajs/core@1.13.0
  - @nifrajs/web@1.13.0
  - @nifrajs/i18n@1.13.0
  - @nifrajs/image@1.13.0

## 1.12.0

### Patch Changes

- Updated dependencies [63d3845]
- Updated dependencies [246f498]
  - @nifrajs/core@1.12.0
  - @nifrajs/web@1.12.0
  - @nifrajs/i18n@1.12.0
  - @nifrajs/image@1.12.0

## 1.11.0

### Patch Changes

- Updated dependencies [2dde7e5]
- Updated dependencies [279f80c]
- Updated dependencies [5638ada]
- Updated dependencies [279f80c]
  - @nifrajs/core@1.11.0
  - @nifrajs/web@1.11.0
  - @nifrajs/i18n@1.11.0
  - @nifrajs/image@1.11.0

## 1.10.0

### Patch Changes

- Updated dependencies [92181be]
- Updated dependencies [3773f0a]
- Updated dependencies [92181be]
  - @nifrajs/core@1.10.0
  - @nifrajs/web@1.10.0
  - @nifrajs/i18n@1.10.0
  - @nifrajs/image@1.10.0

## 1.9.1

### Patch Changes

- 3eb27ae: Tidy the `@nifrajs/web-react/query` module documentation comment. Docs only - no API or behavior change.
- Updated dependencies [3eb27ae]
  - @nifrajs/web@1.9.1
  - @nifrajs/core@1.9.1
  - @nifrajs/i18n@1.9.1
  - @nifrajs/image@1.9.1

## 1.9.0

### Minor Changes

- 0e1b4cc: Add a full React Query core on `@nifrajs/web-react/query` - `useQuery` (now with `enabled`/`staleTime`),
  `useMutation`, `useInfiniteQuery`, `useQueryClient`, `QueryClientProvider`, and the SSR
  `HydrationBoundary` - a drop-in for the TanStack Query surface, backed by an expanded agnostic engine in
  `@nifrajs/web`.

  The engine (`createQueryClient`) gains imperative cache ops (`getQueryData`/`setQueryData` for optimistic
  updates, `prefetchQuery`), per-query `staleTime`, SSR `dehydrate`/`hydrate`, and paged (`infiniteQuery`)
  support; plus a standalone `createMutation` state machine (single-flight, TanStack callback order). All
  logic lives in the injected-clock, framework-free engine so it's deterministically tested; the React
  bindings are thin `useSyncExternalStore` wrappers. A hook without a `QueryClientProvider` uses a
  client-side singleton (SSR-idle); with a `HydrationBoundary`-fed provider client, queries render their
  server-seeded data during SSR with no hydration flash.

- 6b67833: Add first-class React routing bindings on the new `@nifrajs/web-react/router` subpath - `<Link>`,
  `<NavLink>`, `useNavigate`, `useParams`, `useLocation`, `useSearchParams`, and `<Navigate>` - a
  drop-in replacement for `react-router-dom`'s routing surface over nifra's own file-based router.

  The read hooks are SSR-correct: `@nifrajs/web` now threads the matched route's `params` and the
  request `path` (`pathname + search`) through the render seam (`RenderProps`), and the React adapter's
  `compose` provides them via a `RouterContext` on both the server render and the client mount - so
  `useParams`/`useLocation`/`useSearchParams` return the same value on each side with no hydration
  mismatch. Programmatic navigation flows through a new DOM-free bridge (`getBrowserNavigate` /
  `setBrowserNavigate`, populated by `installHistory`), which also gains history `replace` support, so a
  route component reaches history-aware navigation without importing the browser-only client layer.

### Patch Changes

- Updated dependencies [03cd76f]
- Updated dependencies [0e1b4cc]
- Updated dependencies [6b67833]
- Updated dependencies [03cd76f]
  - @nifrajs/core@1.9.0
  - @nifrajs/web@1.9.0
  - @nifrajs/i18n@1.9.0
  - @nifrajs/image@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [e47c4c5]
- Updated dependencies [1ffd48b]
  - @nifrajs/core@1.8.0
  - @nifrajs/web@1.8.0
  - @nifrajs/i18n@1.8.0
  - @nifrajs/image@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [bd95181]
- Updated dependencies [9f23e90]
  - @nifrajs/core@1.7.0
  - @nifrajs/web@1.7.0
  - @nifrajs/i18n@1.7.0
  - @nifrajs/image@1.7.0

## 1.6.0

### Patch Changes

- @nifrajs/core@1.6.0
- @nifrajs/i18n@1.6.0
- @nifrajs/image@1.6.0
- @nifrajs/web@1.6.0

## 1.5.0

### Patch Changes

- Updated dependencies [1ac2fde]
- Updated dependencies [bd3433f]
- Updated dependencies [70aa836]
  - @nifrajs/core@1.5.0
  - @nifrajs/web@1.5.0
  - @nifrajs/i18n@1.5.0
  - @nifrajs/image@1.5.0

## 1.4.0

### Minor Changes

- 4d25970: Add one fail-open request-observation lifecycle shared by tracing, agent telemetry, and DevTools; secured development tooling; contract-based mock responses; validator-neutral schema/route reflection; executable render and storage adapter conformance modules; optional storage pagination/signing/copy capabilities; and metadata-preserving local file storage.

### Patch Changes

- Updated dependencies [4d25970]
  - @nifrajs/core@1.4.0
  - @nifrajs/web@1.4.0
  - @nifrajs/i18n@1.4.0
  - @nifrajs/image@1.4.0

## 1.3.1

### Patch Changes

- @nifrajs/i18n@1.3.1
- @nifrajs/image@1.3.1
- @nifrajs/web@1.3.1

## 1.3.0

### Patch Changes

- Updated dependencies [4a4b1c4]
  - @nifrajs/web@1.3.0
  - @nifrajs/i18n@1.3.0
  - @nifrajs/image@1.3.0

## 1.2.2

### Patch Changes

- @nifrajs/i18n@1.2.2
- @nifrajs/image@1.2.2
- @nifrajs/web@1.2.2

## 1.2.1

### Patch Changes

- Updated dependencies [c3ebd73]
  - @nifrajs/web@1.2.1
  - @nifrajs/i18n@1.2.1
  - @nifrajs/image@1.2.1

## 1.2.0

### Patch Changes

- @nifrajs/web@1.2.0
- @nifrajs/i18n@1.2.0
- @nifrajs/image@1.2.0

## 1.1.0

### Patch Changes

- Updated dependencies [37d2383]
  - @nifrajs/web@1.1.0
  - @nifrajs/i18n@1.1.0
  - @nifrajs/image@1.1.0

## 1.0.0

### Patch Changes

- Updated dependencies [f1f0e18]
  - @nifrajs/web@1.0.0
  - @nifrajs/i18n@1.0.0
  - @nifrajs/image@1.0.0

## 1.0.0-beta.4

### Patch Changes

- @nifrajs/i18n@1.0.0-beta.4
- @nifrajs/image@1.0.0-beta.4
- @nifrajs/web@1.0.0-beta.4

## 1.0.0-beta.3

### Patch Changes

- @nifrajs/i18n@1.0.0-beta.3
- @nifrajs/image@1.0.0-beta.3
- @nifrajs/web@1.0.0-beta.3

## 0.1.0-beta.2

### Patch Changes

- Updated dependencies [5018546]
  - @nifrajs/web@0.1.0-beta.2
  - @nifrajs/i18n@0.1.0-beta.2
  - @nifrajs/image@0.1.0-beta.2
