# @nifrajs/web-solid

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

- 7cfaa40: Clear non-test/non-benchmark anti-slop findings across 27 packages (internal type-narrowing, property-assignment, and boundary-safety-comment cleanup; no public API behavior changes).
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

- 5c77fbe: An interactive partial-prerendering hole filled after the page has finished hydrating keeps the nodes the fill brought and hydrates them in place. Solid 2's `hydrate` client-rendered over them once the page's own hydration was done, which replaced the hole's DOM.
- @nifrajs/core@5.15.1
  - @nifrajs/web@5.15.1

## 5.15.0

### Minor Changes

- 09882db: `@nifrajs/web-solid` targets Solid 2.0 (`solid-js` and `@solidjs/web` ^2.0.0) and builds with `@solidjs/compiler`, so `babel-preset-solid`, `solid-refresh` and Babel are no longer dependencies. Solid 1.x is not supported. Apps use `@solidjs/vite-plugin` ^3.0.1 for Vite, set `jsxImportSource` to `@solidjs/web`, and drop the `"solid"` resolve condition. Components that used `createResource`, `Suspense`, `ErrorBoundary`, `onMount`, `Dynamic` or `Context.Provider` move to `createMemo` under `Loading`, `Errored`, `onSettled`, `dynamic()` and the context component.
  
  `RouteSlotHooks` takes the Solid 2 `createEffect(compute, effect)` shape and no longer has `onCleanup`. Server render errors reach the client as a bare error in production, with no server path.
  
  `create-nifra` scaffolds Solid sites on Solid 2.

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

### Patch Changes

- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.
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

### Patch Changes

- 2c361be: Opening a modal route on a Solid page no longer rebuilds the page. A layout was handed the `boundaries` value rather than a getter over it, so an intercept boundary taking its target re-ran the whole chain: a typed input lost its text and every component remounted. The page now stays mounted underneath, as the other adapters keep it.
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
- 71dea89: Every binding's `useNavigate` returns one navigate from `@nifrajs/web/internal/navigate-runtime`, the same function on every call. The React, Preact, Solid and Vue `Hole` components read their boundary state through the `HoleState` type in `@nifrajs/web/internal/hole-runtime`.
- a0fe5bf: The keep-alive mounts of the React, Preact, Svelte, Solid and Vue adapters take their framework-free half from `@nifrajs/web/internal/keep-alive-mount`. This covers the slot tree of each router state, the parking each committed tree goes to, render props made once per state, and the slots under each layout. Each adapter still renders the slots its own way. Kept pages behave as before.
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

### Patch Changes

- e7479fe: A production server bundle checks NODE_ENV at build time, not on each request, in partial prerendering,
  the Vue adapter's streamed render and the Solid adapter's error serialization. On Node each such read
  went to the process environment.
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

- f1d794e: `keepAlive` routes work with the Preact, Solid and Vue adapters as well as React and Svelte. Each of the three ships `usePageVisibility()`, `onPageHide` and `onPageShow` from its `/router` subpath; Vue keeps pages with its own `<KeepAlive>` and renders no wrapper elements. `@nifrajs/web-svelte/router` gains `usePageVisibility()`, and a `useBlocker` in a hidden Svelte page blocks nothing.
  
  A page left with a route open in a modal is kept with it, and back to that entry opens the modal again. Islands in a kept page can pause with `onPageHide(el, fn)` and `onPageShow(el, fn)` from `@nifrajs/web/islands`. Server components in a kept page stay mounted while it is hidden: `bindComponentRouter` parks them on the page events, and outlets pass their host to `controller.unmount(instance, host)` so a parked page and the page on screen can hold the same instance. A parked component waits for its page, taken back when the page is shown and released when it is dropped; `controller.isParked(instance, host)` tells an outlet whose framework cleans up a hidden page's effects, as React's `<Activity>` does, to leave it parked. In Vue, a layout inside a kept branch reads the branch's visibility, and a page dropped inside a hidden branch unmounts. In Preact, as in React, props a layout adds with `cloneElement` reach a kept page.
  
  The `nifra:pagehide` event fires as the router hides a page, while the page is still in the document and before the router's subscribers see the state that hides it.
- 4f40009: `useQuery` (and Solid's `createQuery`) take the query cache's options as a third argument: `staleTime`, and `live` to refetch on the live keys a page's loaders grant. React's `useQuery` now hands its options to the client whole.
- 7eab8d8: Experimental partial prerendering on Solid: `Hole` from the new `@nifrajs/web-solid/ppr` subpath places a hole and hydrates an interactive one as its own root, which keeps its state when the page reloads the hole. A hole's `render` returns JSX and its `fallback` is a function returning JSX. The adapter renders a hole's HTML with `renderFragment` under the hole's own hydration key prefix. Solid's client renders new DOM from plain strings under no Trusted Types policy, so a Solid app cannot enforce Trusted Types.

### Patch Changes

- af398dc: A kept page's two wrappers, `[data-nifra-entry]` and `[data-nifra-page]`, are `<slot>` elements, which browsers lay out as `display: contents`. They carry no inline style, so under a `style-src` without `'unsafe-inline'` they take no box from the first paint and the console reports nothing, and a wrapper inside a `<p>` stays inside it.
- 9ebcb1f: Every `nifra mcp` project tool carries MCP tool annotations, so a host can tell the tools that only read the project from the ones that write files or run project code and ask before those. A tool that writes only under a flag, such as `nifra_review` with `fix` and `write`, is marked as a writer. A tool that imports the project's config or backend runs its top-level code, so `nifra_routes`, `nifra_context`, `nifra_openapi`, `nifra_diff`, `nifra_prove` and the `nifra_db_*` tools are marked as running project code. Each tool's input fields that had no description now have one. The `nifra --help` line for `nifra docs-mcp` names all six tools that server offers.
  
  `entry.html` from `@nifrajs/content` is documented as unsanitized Markdown output: render it with `trustHtml(entry.html)` for content you wrote, or run it through `sanitizeHtml(entry.html, yourSanitizer)` when contributors or a CMS write it. The `<Content>` examples in the React, Preact and Solid adapters show the `trustHtml` call.
- dfb59d1: The Solid and Svelte MDX plugins load `@mdx-js/mdx` and `mdsvex` through the same optional-peer
  loader as the Sass, PostCSS, StyleX and SVG plugins. A missing peer still fails with an install hint.
  A peer that is installed but throws while loading now fails with that error as the cause, where it
  was reported as not installed.
- 328003a: While an intercept boundary shows a route over the page, the route props describe the page underneath: `path`, the typed `search`, and so `useLocation`, `useSearch` and `useMatches`, come from the page's own path. Before, they read the modal's URL, so the page lost its query string and `useMatches` sliced the modal's URL against the page's route chain.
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
  - @nifrajs/i18n@5.6.0
  - @nifrajs/image@5.6.0

## 5.5.1

### Patch Changes

- Updated dependencies [a0b1ab4]
  - @nifrajs/core@5.5.1
  - @nifrajs/i18n@5.5.1
  - @nifrajs/web@5.5.1
  - @nifrajs/image@5.5.1

## 5.5.0

### Patch Changes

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
  - @nifrajs/i18n@5.5.0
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
  - @nifrajs/i18n@5.4.0
  - @nifrajs/image@5.4.0

## 5.3.0

### Patch Changes

- 90433ee: Solid server renders no longer read `process.env.NODE_ENV` on every render. The check that keeps a caught server error's text out of the hydration script now runs only when an error is serialized, with the same outcome: outside development and test, including an unset `NODE_ENV`, the browser receives "Internal Server Error". On Node, where each `process.env` read is a native call, the SSR benchmark's catalog page renders about 1.5% faster.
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
  - @nifrajs/core@5.3.0
  - @nifrajs/i18n@5.3.0
  - @nifrajs/image@5.3.0
  - @nifrajs/web@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/core@5.2.1
  - @nifrajs/i18n@5.2.1
  - @nifrajs/image@5.2.1
  - @nifrajs/web@5.2.1

## 5.2.0

### Minor Changes

- 1d20d1f: An app registers its locale routing once: `export const i18n = urls` (the router `defineI18nRouting()` returns) from `backend/framework.ts`, which `nifra dev`, `nifra build` and the generated server entry pass to `createWebApp({ i18n })`. Every document then takes `<html lang dir>` from the registry's `documentMeta(localeOf(path))` unless the route's meta sets `lang`, on a hard load and after each client navigation, and carries `Content-Language`. Each adapter's new `useLocale()` returns the page's locale key, and `<I18nProvider>` formats in the page's locale when no `locale` is passed, with no loader handing either over. A route under a `[lang]` or `[[lang]]` directory runs `matchSegment()` before any middleware: an unserved locale, or a page missing from it, is a 404 through the app's `_404`, and a non-canonical prefix such as `/en/x` with an unprefixed default is a 308 to `/x`.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- 281a48e: A production client build (Bun or Vite) moves copy tables (`@nifrajs/i18n/copy`) into one chunk per locale, so a page's JavaScript carries the copy of the locale it renders in and none of the others; the server bundle keeps every table whole. The client manifest lists the chunks as `copyChunks`, the generated server entry passes them to the new `createWebApp({ copyChunks })` option (a hand-written entry passes the manifest's), and each page hands the map to the browser and preloads the chunks it reads: its URL's locale and the one its `<html lang>` names. A client navigation loads the next URL's chunk with the route's code; the router passes the target path to `loadModule` for that. The build reads tables with the app's TypeScript (5.9 or 6) and warns and leaves them whole without one; `buildClient({ copySplit: false })` turns it off. `readSource()` and `addSourceTransform()` in `@nifrajs/web/plugins/kit` let a plugin that claims a file still compile the rewritten source; the Solid and StyleX plugins read through it.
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
  - @nifrajs/core@5.2.0
  - @nifrajs/i18n@5.2.0
  - @nifrajs/image@5.2.0
  - @nifrajs/web@5.2.0

## 5.1.0

### Patch Changes

- df50368: When a Solid `<ErrorBoundary>` catches during server rendering, or a resource fails, the page no longer ships the error's message and stack in its inline hydration script. On Bun, that also included the server file path. The browser now receives `Error("Internal Server Error")`. In development and test the error keeps its text. That inline script now also carries the document's CSP nonce on pages rendered in one pass: `RenderAdapter.renderToString` receives `{ nonce }` as `renderToStream` already did. Before, a strict CSP blocked the script and hydration did not match the server's markup.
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
  - @nifrajs/i18n@5.1.0
  - @nifrajs/image@5.1.0

## 5.0.0

### Minor Changes

- fc0284a: Add opt-in server components across React, Vue, Svelte, Solid and Preact. Closed schemas project public props, owner GET admission and read capabilities govern every refresh, and private responses bypass shared caches. React uses native Flight; Vue, Svelte, Solid and Preact preserve native island state and owned ranges.

  Add coordinated Vite builds and development generations, guarded component references, generated Bun/Node/Deno/Workers/Pages/Vercel outputs, typed outlets, router and server-function refresh integration, and release certification for browsers, packaged consumers, resource limits and performance. Existing applications retain their default rendering pipeline.

  Reuse registered Web middleware continuations across requests while retaining request-local state.

### Patch Changes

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
  - @nifrajs/i18n@5.0.0
  - @nifrajs/image@5.0.0

## 4.0.2

### Patch Changes

- Updated dependencies [fcd6a5b]
  - @nifrajs/web@4.0.2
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
  - @nifrajs/core@4.0.1
  - @nifrajs/i18n@4.0.1
  - @nifrajs/image@4.0.1

## 4.0.0

### Major Changes

- a8b33bc: The Solid and Svelte compiler plugins live on their `/plugin` subpaths, and each adapter root exports only the render adapter.

  - `solidBunPlugin` is imported from `@nifrajs/web-solid/plugin`, matching `@nifrajs/web-svelte/plugin` and `@nifrajs/web-vue/plugin`.
  - `@nifrajs/web-solid` and `@nifrajs/web-svelte` link no build-time or `node:` module, so a server or edge bundle that imports the adapter builds under edge resolve conditions (Cloudflare Workers, Vercel Edge, Deno).
  - Solid site scaffolds import the plugin from the subpath.

  Breaking: `solidBunPlugin` is no longer exported from `@nifrajs/web-solid`, nor `svelteBunPlugin` from `@nifrajs/web-svelte`. `nifra fix --code NF-C005` rewrites those imports.

### Minor Changes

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

- ee19d29: fix(web-react, web-preact, web-vue, web-solid, web-svelte): a layout keeps its loader data in the
  browser. The mounted router rendered every layout with `data: null` - on the first paint, where the
  server had rendered the layout with its data and the client render no longer matched it, and after
  each client navigation. It now hands each layout the data the router holds for it. On Solid a layout
  also follows a same-route update, so new layout data after a revalidation or a param change arrives
  without the layout remounting.
- 6393b1e: feat(web): `_loading.tsx` is what the page slot shows while a client navigation loads. A navigation
  still waiting on its data after about 120 ms swaps the page for the target route's nearest
  `_loading` - the innermost one above it whose layouts are already on screen, which are the layouts
  the two pages share; they stay mounted with their data. A `_loading` never renders outside a layout
  above it. A navigation that settles sooner goes straight to the new page, as does one with no
  eligible `_loading`; a change of search on the same path and a form submit keep the page. A newer
  navigation, a form submit, or a refresh of the page on screen takes over from a pending loading
  page, and a superseded navigation that fails later changes nothing. The
  component receives `pending` and no `data`. It is browser-only: the server never renders one, and an
  app without a `_loading` file ships no code for it. Where the browser runs view transitions, a
  navigation's transition ends on the loading page instead of holding the old page until the data
  arrives. `Manifest.loadings` lists the pages (`LoadingEntry`, each with the layouts it sits under)
  and `RouteEntry.loadingIds` the ones above each route. In a `buildClient` build every page links the
  loading pages' stylesheets.

  A file named `_loading` was an ignored underscore file before; one kept in a routes directory for
  another purpose is now a loading page.

  fix(web-solid): the mounted router renders the chain the router names while a navigation is pending,
  which is how a `_loading` page reaches the screen. A pending navigation on the same chain is still
  skipped until it settles.

- 1ae5543: The MDX runtime's intrinsic components always render their own tag: a `component` prop on a Markdown element no longer replaces the element, and the element's props stay reactive. `useMDXComponents()` now types each component's result as `JSX.Element` instead of `unknown`.
- 64e7a42: fix(web): pages that `defer()` keep working under a nonce Content-Security-Policy.
  React, Solid and Preact stream inline scripts to reveal a Suspense boundary that resolves after the
  shell, and none of them carried the document's nonce, so a nonce CSP blocked them and the boundary
  stayed on its fallback. `RenderAdapter.renderToStream` now receives `{ nonce }` as an optional third
  argument (`RenderStreamOptions`), and every adapter that streams scripts applies it: React and Solid
  through their own `nonce` option, Preact on the one island-runtime script it streams. A script the
  app renders itself never inherits the nonce. Vue, Svelte and the vanilla adapter stream no scripts.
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

- c39712e: Move route policy compilation and deploy-target planning behind shared internal seams, pin the Solid adapter's Babel type identity, and add a cleanup-safe cross-runtime contract-lab runner.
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

### Minor Changes

- ed5e91c: Vue, Solid and Svelte hot-patch a component edit in place on the Bun dev pipeline: the page keeps its scroll position, its open dialogs and the rest of its client state, and only the edited component re-renders. Route modules still full-reload on save, since a route carries the loader and meta the server ran. The wiring is emitted for a dev server's client compile only, so nothing reaches a production bundle.

  `@nifrajs/web-svelte/plugin` adds `svelteHmrBoundary`, the same boundary for the Vite pipeline - pass it to `@sveltejs/vite-plugin-svelte` as `dynamicCompileOptions`. Svelte's hot-patch wrapper resolves a component through a signal, which reconciles against server markup only where the component is a plain child in a template; a layout or a page is neither, and wrapping one desyncs hydration on first load. The boundary keeps the wrapper on the app's own views. (Svelte recreates the patched component, so its own `$state` restarts - Vue and Solid preserve theirs.)

  `Router.svelte` now takes `searchOfChain` from `@nifrajs/web/client` rather than the package root, so a client bundle no longer reaches server-only modules through it.

### Patch Changes

- 30f5ea3: SSR renders the code that is on disk on the Bun dev pipeline, not just for route files. An edit to anything a route imports - a component, a helper, a `*.server` module, at any depth - now reaches the server-rendered HTML on the next request, so a saved change no longer shows up on the client while the SSR pass still renders the version the server started with. All four frameworks, and both `import "./Counter"` and `import "./Counter.tsx"`.

  A module nobody edited keeps its identity, so a database client or any other module-scope singleton shared between the backend and a route is still a single instance; editing that module deliberately gives the routes the new code. The Vite pipeline is unchanged - it already owned an SSR module graph.

  `@nifrajs/web/plugins/kit` adds `rewriteSsrImports`, which a plugin that compiles its own file type passes its `generate: "ssr"` output through - the compiling plugin is the only code that sees that file's imports, so it is the only place they can be re-keyed.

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

- 2d9beaa: Preact, Vue, Solid and Svelte gain `useNavigate` and `useBlocker`, from `@nifrajs/web-<framework>/router`.

  `useNavigate` returns a programmatic navigate (a path pushes or replaces; a number is a history delta),
  matching the React adapter. `useBlocker` is the unsaved-changes guard - pass a boolean or a
  `({ currentLocation, nextLocation }) => boolean` predicate and get back a `{ state, proceed, reset }`
  value in each framework's own reactive shape (a Vue ref, a Solid accessor, a Svelte store, a plain value
  in Preact). When a navigation is intercepted, `state` becomes `"blocked"`; show your own confirmation and
  call `proceed()` or `reset()`. It also arms the native "Leave site?" prompt on tab close and reload.

  ```svelte
  <script>
    import { useBlocker } from "@nifrajs/web-svelte/router"
    let dirty = false
    const blocker = useBlocker(() => dirty)
  </script>

  {#if $blocker.state === "blocked"}
    <dialog open>
      <button on:click={$blocker.reset}>Keep editing</button>
      <button on:click={$blocker.proceed}>Discard</button>
    </dialog>
  {/if}
  ```

  In Vue, Solid and Svelte the hook is created once, so pass a function to track a changing flag
  (`useBlocker(() => dirty)`); a bare boolean is captured as-is. The guarding itself already ran on every
  adapter at the browser layer - this exposes it as a reactive hook.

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

### Patch Changes

- fd04bb5: Solid's and Vue's `useServerFn` seed their reactive state from the store rather than from the idle
  constant.

  Both values are identical today - the store is created one line above and cannot have moved - so this
  changes no behaviour. It removes the dependence on that staying true. Svelte's binding had the same
  line reading the constant, and because its subscription is lazy the first render showed idle for a
  call that had already finished. Reading the snapshot makes correctness independent of when the
  subscription attaches.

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

- Updated dependencies [39b1670]
- Updated dependencies [d428f52]
- Updated dependencies [135d0c6]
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
  - @nifrajs/i18n@2.2.0
  - @nifrajs/image@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies [bd294bb]
  - @nifrajs/web@2.1.0
  - @nifrajs/i18n@2.1.0
  - @nifrajs/image@2.1.0

## 2.0.0

### Minor Changes

- 3620546: Extend `import Icon from "./icon.svg?component"` to the Solid, Svelte, and Vue adapters (`@nifrajs/web-solid/svg`, `@nifrajs/web-svelte/svg`, `@nifrajs/web-vue/svg`), joining the React/Preact plugin.

  Each is a Bun build plugin that turns a `?component` SVG import into a framework component with the caller's props/attrs spread onto the root `<svg>`, using that framework's own compiler: Solid emits `class`-form JSX through `babel-preset-solid`; Svelte wraps the raw SVG in a Svelte 5 component (compiled by `svelte/compiler`); Vue wraps it in a single-root template so Vue's attribute inheritance forwards props to the `<svg>` (compiled by `@vue/compiler-sfc`). A plain `import "./icon.svg"` asset URL is untouched - only `?component` is intercepted. The shared `svgToJsx` transform gained a `classProp` option.

### Patch Changes

- Updated dependencies [ade0c7a]
- Updated dependencies [d91a45b]
- Updated dependencies [d91a45b]
- Updated dependencies [e97a92f]
- Updated dependencies [e8e49d1]
- Updated dependencies [a7d34e5]
  - @nifrajs/web@2.0.0
  - @nifrajs/i18n@2.0.0
  - @nifrajs/image@2.0.0

## 1.13.0

### Patch Changes

- Updated dependencies [5b6127a]
  - @nifrajs/web@1.13.0
  - @nifrajs/i18n@1.13.0
  - @nifrajs/image@1.13.0

## 1.12.0

### Patch Changes

- @nifrajs/web@1.12.0
- @nifrajs/i18n@1.12.0
- @nifrajs/image@1.12.0

## 1.11.0

### Patch Changes

- Updated dependencies [5638ada]
  - @nifrajs/web@1.11.0
  - @nifrajs/i18n@1.11.0
  - @nifrajs/image@1.11.0

## 1.10.0

### Patch Changes

- @nifrajs/web@1.10.0
- @nifrajs/i18n@1.10.0
- @nifrajs/image@1.10.0

## 1.9.1

### Patch Changes

- Updated dependencies [3eb27ae]
  - @nifrajs/web@1.9.1
  - @nifrajs/i18n@1.9.1
  - @nifrajs/image@1.9.1

## 1.9.0

### Patch Changes

- Updated dependencies [0e1b4cc]
- Updated dependencies [6b67833]
  - @nifrajs/web@1.9.0
  - @nifrajs/i18n@1.9.0
  - @nifrajs/image@1.9.0

## 1.8.0

### Patch Changes

- Updated dependencies [1ffd48b]
  - @nifrajs/web@1.8.0
  - @nifrajs/i18n@1.8.0
  - @nifrajs/image@1.8.0

## 1.7.0

### Patch Changes

- Updated dependencies [9f23e90]
  - @nifrajs/web@1.7.0
  - @nifrajs/i18n@1.7.0
  - @nifrajs/image@1.7.0

## 1.6.0

### Patch Changes

- @nifrajs/i18n@1.6.0
- @nifrajs/image@1.6.0
- @nifrajs/web@1.6.0

## 1.5.0

### Patch Changes

- @nifrajs/web@1.5.0
- @nifrajs/i18n@1.5.0
- @nifrajs/image@1.5.0

## 1.4.0

### Patch Changes

- Updated dependencies [4d25970]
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
