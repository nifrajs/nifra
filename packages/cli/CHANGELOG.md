# @nifrajs/cli

## 5.22.0

### Patch Changes

- Updated dependencies [7bdffa1]
- Updated dependencies [7e172fe]
- Updated dependencies [036ec64]
- Updated dependencies [193bf37]
- Updated dependencies [4b12731]
- Updated dependencies [fc9b702]
- Updated dependencies [a5e4d38]
- Updated dependencies [cdeea12]
  - @nifrajs/web-rust@5.22.0
  - @nifrajs/web-blood@5.22.0
  - @nifrajs/web@5.22.0
  - @nifrajs/core@5.22.0
  - @nifrajs/client@5.22.0
  - @nifrajs/i18n@5.22.0
  - @nifrajs/mcp@5.22.0
  - @nifrajs/schema@5.22.0
  - @nifrajs/testing@5.22.0
  - @nifrajs/verify@5.22.0
  - @nifrajs/agent-review@5.22.0
  - @nifrajs/mcp-db@5.22.0
  - @nifrajs/runner@5.22.0
  - @nifrajs/utils@5.22.0
  - @nifrajs/verify-core@5.22.0

## 5.21.0

### Minor Changes

- f3069ac: Add L5 formal verification on `@nifrajs/verify-core`: `@nifrajs/verify`, `nifra verify`, route
  binding, proof certificates for a project and zero-code auto-extraction.
  
  What a proof claims is narrower than "the code is correct":
  
  - Integer domains are JavaScript's safe range, and arithmetic that can leave it is not proved.
    Arithmetic on reals is not modelled. A TypeScript `number` in an extracted proof is a real.
  - A route is proved through a helper only when its handler answers with that helper.
  - `defineAgentCapability` predictors get no extracted convergence proof: declare
    `definePredictiveProof` with a server model.
  - A state-machine liveness rule shows that a target state stays reachable, not that every run gets there.
  
  `nifra verify` and the `nifra_verify` MCP tool now run formal verification. The package-script
  feedback plan they ran by default is gone; `--release` still runs the release plan.
  
  A route is proved through a helper only when the registration the running app reports uses a handler
  that does nothing but pass validated request values to it and return the result. Arithmetic has to be
  exact only on the paths that run it.
  
  `defineAssuranceConfig` accepts a `verification` block, typed as `FormalVerificationConfig` in
  `@nifrajs/core/assurance`, that configures what `nifra verify` proves and how its certificate is signed.
- 8ce1f2d: `@nifrajs/web-blood` (experimental, published under the `experimental` npm dist-tag) adds a Blood/WASM render adapter, lazy islands, a schema to Blood
  contract generator and build planning plugins. `nifra check` and `nifra contracts snapshot` refresh
  `.nifra/blood-contracts/contracts.blood` in a Blood project, and `nifra check` fails when `.blood/` is
  tracked in Git.

### Patch Changes

- Updated dependencies [e422a47]
- Updated dependencies [11c0754]
- Updated dependencies [bc1f9fd]
- Updated dependencies [f3069ac]
- Updated dependencies [a6a1f35]
- Updated dependencies [e68f5d3]
- Updated dependencies [98526da]
- Updated dependencies [eeb9e00]
- Updated dependencies [3135d79]
- Updated dependencies [11c0754]
- Updated dependencies [532f1e1]
- Updated dependencies [889b840]
- Updated dependencies [7cc6ec3]
- Updated dependencies [8ce1f2d]
- Updated dependencies [8ce1f2d]
  - @nifrajs/core@5.21.0
  - @nifrajs/web@5.21.0
  - @nifrajs/verify@5.21.0
  - @nifrajs/verify-core@5.21.0
  - @nifrajs/schema@5.21.0
  - @nifrajs/web-blood@5.21.0
  - @nifrajs/web-rust@5.21.0
  - @nifrajs/client@5.21.0
  - @nifrajs/i18n@5.21.0
  - @nifrajs/mcp@5.21.0
  - @nifrajs/testing@5.21.0
  - @nifrajs/agent-review@5.21.0
  - @nifrajs/mcp-db@5.21.0
  - @nifrajs/runner@5.21.0
  - @nifrajs/utils@5.21.0

## 5.20.0

### Minor Changes

- 84f5670: Add `nifra browse` and the `nifra_browse` MCP tool: build the app, serve it on a loopback port, run `goto`/`tap`/`fill`/`press`/`expect` steps in a real browser and report the page, browser errors and server errors, with no dev server. `playwrightEngine({ onProblem })` reports console errors, uncaught errors, failed requests and 4xx/5xx answers.

### Patch Changes

- a39b0a6: The `## MCP server` section of a generated `AGENTS.md` names `nifra_run` and `nifra_render`, and says how to verify a change without starting a dev server.
- c4eab72: Show distinct declarations first in type searches when several packages export the same signature. Exact name lookups still list every package.
- 1af4a7e: `nifra upgrade` knows the 5.20 release: it pins the packages to 5.20.0 and lists the changes an app can observe, such as `@nifrajs/kit`, `signCookie`, `engine.eagerRequestSignal`, `constantScript` and `nifra browse`.
- Updated dependencies [7cfaa40]
- Updated dependencies [797851b]
- Updated dependencies [59783af]
- Updated dependencies [5a62dab]
- Updated dependencies [31a8d06]
- Updated dependencies [c4eab72]
- Updated dependencies [c4eab72]
- Updated dependencies [48997d1]
- Updated dependencies [725b079]
- Updated dependencies [c4eab72]
- Updated dependencies [4a149f1]
- Updated dependencies [eb626b2]
  - @nifrajs/mcp-db@5.20.0
  - @nifrajs/runner@5.20.0
  - @nifrajs/agent-review@5.20.0
  - @nifrajs/client@5.20.0
  - @nifrajs/i18n@5.20.0
  - @nifrajs/mcp@5.20.0
  - @nifrajs/schema@5.20.0
  - @nifrajs/testing@5.20.0
  - @nifrajs/web@5.20.0
  - @nifrajs/core@5.20.0
  - @nifrajs/web-rust@5.20.0
  - @nifrajs/utils@5.20.0

## 5.19.0

### Patch Changes

- ff5f9f9: Add opt-in owner scoping for agent durable state across agent, AG-UI, and A2A mounts through `stateOwner`, which applies `scopeAgentStateStore`. Without `stateOwner`, the mounts use the unscoped store, as before. Enabling it keys each turn under its owner (`alice/run-1`), so a record already stored as `run-1` is not found until it is migrated; migrate records only once their owners are established.
  
  Redact secrets from the errors MCP project commands, their input validation, `nifra_verify` and project child prompt requests return. `nifra_run` and `nifra_render` results are not covered.
- 14f6b4a: Preload the initial route's eager JavaScript dependencies and share equivalent JSON refreshes. Prerendered routes can opt into `prerenderData = "reuse"` to build HTML and navigation JSON from one public loader result. Share concurrent cold prerendered file reads, batch ISR tag checks with `KVCacheStore`'s `bulkReads` option, and avoid extra async work on memory ISR hits, layout loads, and bounded in-process response bodies.
- Updated dependencies [15e8c22]
- Updated dependencies [34342fd]
- Updated dependencies [a6a912a]
- Updated dependencies [14f6b4a]
  - @nifrajs/core@5.19.0
  - @nifrajs/i18n@5.19.0
  - @nifrajs/schema@5.19.0
  - @nifrajs/web@5.19.0
  - @nifrajs/client@5.19.0
  - @nifrajs/mcp@5.19.0
  - @nifrajs/testing@5.19.0
  - @nifrajs/mcp-db@5.19.0
  - @nifrajs/agent-review@5.19.0
  - @nifrajs/runner@5.19.0
  - @nifrajs/utils@5.19.0

## 5.18.1

### Patch Changes

- Updated dependencies [6566eb8]
  - @nifrajs/client@5.18.1
  - @nifrajs/core@5.18.1
  - @nifrajs/web@5.18.1
  - @nifrajs/testing@5.18.1
  - @nifrajs/i18n@5.18.1
  - @nifrajs/mcp@5.18.1
  - @nifrajs/schema@5.18.1
  - @nifrajs/agent-review@5.18.1
  - @nifrajs/mcp-db@5.18.1
  - @nifrajs/runner@5.18.1
  - @nifrajs/utils@5.18.1

## 5.18.0

### Minor Changes

- 26e9d4f: `nifra check` reads the markup a page renders for accessibility, as two warning codes: the JSX of `.tsx` files (React, Preact, Solid) and the templates of `.vue` and `.svelte` files. NF-C062 reports ARIA that assistive technology cannot read: a role that does not exist or is abstract, a misspelled `aria-*` attribute, a value an attribute does not take, and a role missing an attribute it requires. NF-C063 reports markup that reads worse than it could: an `<img>`, `<input type="image">` or `<area href>` with no `alt`, a positive `tabindex`, a `<div role="button">` where a native element fits, a role the element already has, and an `<html>` with no `lang`. Only a lowercase element whose attributes are written out is judged, so an element with a spread, a component and a value built as an expression are left alone. `// nifra-expect NF-C063: <reason>` (`<!-- nifra-expect NF-C063: <reason> -->` in a template), or `nifra-expect a11y: <reason>` for both codes, above an element accepts a finding on purpose.
- 4d1dfa5: `nifra check` reports NF-S010 for a Deno or Bun listener that answers requests without checking `Host`, when the listener call shows it terminates TLS itself (options built elsewhere are not traced) or `nifra.check.json` declares `"hostTopology": "direct"`. `"hostTopology": "proxied"` silences it, as does `validateHost: true` on the same-file app that the listener actually serves, or a `nifra-expect NF-S010: <reason>` comment above the listener. The rule is a warning and never infers a proxy from deployment files.
- 0bba010: `nifra check` reports three more island mistakes. NF-C064 flags a `data-island` host whose id no `mountIslands` map lists. NF-C065 flags the props a host passes when they differ from the enhancer's props type: a missing required prop, an undeclared one, or a literal of another primitive type. NF-C066 flags a `data-bind-attr` pair the runtime refuses.
  
  The binding runtime now also refuses a URL attribute (`src`, `href`, `data` and the like) on `script`, `iframe`, `object`, `embed`, `link` and `base` elements, and every attribute on the SVG animation elements `set`, `animate`, `animateMotion` and `animateTransform`, which a bound value could previously set. A bound `to` or `values` on an animation can set a link's `href` to a script URL that the link then runs. The markup-island bundle grows by 74 B gzipped.

### Patch Changes

- f1e842e: Honor browser Fetch Metadata on origin-less form writes, block active content and network-path URL bindings in islands, and redact common secret formats in structured log values by default. Tighten Host and secret-comparison diagnostics, fix CLI help and JSON flags, and normalize trusted forwarded IPs. Node now rejects failed listener starts and shares the shutdown promise. The coding-agent host keeps unchanged extensions active across reloads and can retry failed module evaluation.
- 36e5760: `FileStorage.get` now buffers at most 16 MiB per object and 16 MiB per metadata file, and throws a `RangeError` above either limit. `put` is not limited, so to read larger entries pass `new FileStorage(root, { maxReadBytes, maxMetadataBytes })`. Check request authorization before replaying agent evidence. Support batched session-store reads. Reduce work in CLI startup, MCP worker reuse, proxy forwarding, logging, client header merges, and server queues. Reject malformed scaffold arguments before creating files and make CLI help easier to scan.
- a10ce62: Enforce unknown-flag checks, `nifra db --help`, `-p` on `docs-mcp`, and `--json` errors on manual CLI dispatch commands; align `template-site*` dev URLs with port 4321; and eliminate the `noConfusingVoidType` Biome warning on `serverFn`.
- 0bb38ba: Reject malformed origins when checking requests without a body schema. Share route-scanning logic for HTTP and WebSocket registrations, and derive common Vite server build options from the Bun build contract.
- c87a1db: Internal cleanup with no behavior change to routes: split the largest CLI modules, build project evidence without temporary spread objects, share the in-memory evidence store with the file store (a `FileEvidenceStore` is now also an `instanceof MemoryEvidenceStore`), and compare duplicate cookie names without slicing each one.
- 2316a77: `nifra check` on a TypeScript 7 project no longer fails closed with `ts.isTypeAssertionExpression is not a function` (NF-C017) in a file that imports `Href`. The TypeScript 7 compiler facade now also answers `isMethodSignature`, `isPropertySignature`, `canHaveModifiers` and `getModifiers`, which the same scanners call under their TypeScript 5/6 names.
  
  Generated output schemas now tolerate compiler differences in object field order and draft union members in a stable order. NF-C033 still reports changes to omitted fields and to union order when it can affect date decoding. A date-bearing union drafted in a different order may need regeneration.
- Updated dependencies [f1e842e]
- Updated dependencies [36e5760]
- Updated dependencies [a10ce62]
- Updated dependencies [b54a11d]
- Updated dependencies [0bb38ba]
- Updated dependencies [0bba010]
- Updated dependencies [0bba010]
- Updated dependencies [833fc80]
- Updated dependencies [833fc80]
- Updated dependencies [62743d9]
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
  - @nifrajs/agent-review@5.18.0
  - @nifrajs/client@5.18.0
  - @nifrajs/mcp-db@5.18.0
  - @nifrajs/testing@5.18.0
  - @nifrajs/i18n@5.18.0
  - @nifrajs/mcp@5.18.0
  - @nifrajs/schema@5.18.0
  - @nifrajs/runner@5.18.0
  - @nifrajs/utils@5.18.0

## 5.17.0

### Patch Changes

- Updated dependencies [a6d0e89]
  - @nifrajs/client@5.17.0
  - @nifrajs/core@5.17.0
  - @nifrajs/web@5.17.0
  - @nifrajs/testing@5.17.0
  - @nifrajs/i18n@5.17.0
  - @nifrajs/mcp@5.17.0
  - @nifrajs/schema@5.17.0
  - @nifrajs/agent-review@5.17.0
  - @nifrajs/mcp-db@5.17.0
  - @nifrajs/runner@5.17.0
  - @nifrajs/utils@5.17.0

## 5.16.0

### Minor Changes

- 4f432c2: Route hooks and links are typed from the route table. `useSearch(from)` on every adapter and `useParams(from)` (new on Preact, Solid, Svelte and Vue) take the route's pattern as an argument: `useSearch("/reports")`, `useParams("/users/:id")`. A pattern the table does not hold is a compile error, and an empty table (before `nifra types` has run) accepts any string with the loose types. The earlier forms are removed: `useSearch<typeof schema>()`, `useParams<{ id: string }>()` and the bare `useSearch()` / `useParams()`. `Route.ComponentProps` carries `search`, typed by the route's `searchSchema`, and the route table types the `searchSchema` of `.svelte` and `.vue` routes (visible to svelte-check and vue-tsc; a Vue page reads it with `useSearch`). `href()` takes the schema's input, so a field the schema defaults may be left out, and a route without params types `props.params` with no keys. `@nifrajs/web` exports `RouteFrom`, `ParamsOfFrom`, `SearchOfFrom`, `RouteTablePattern`, `RouteParamsOf`, `RouteSearchOf`, `RouteSearchInOf` and `SearchInputOf`.
  
  `nifra check` adds NF-C059 (a hook that names another page's route) and NF-C060 (a cast to `Href`), and warns that the route table is outside the program when a file imports `useSearch` or `useParams`. `create-nifra` scaffolds `nifra.check.json` with NF-C057, NF-C059 and NF-C060 as errors, and the starter's route types match the generator.
  
  `nifra upgrade 5.16.0 --write` rewrites the call shapes this release and the typed query keys and `formFor` retire, through three source rewrites on the syntax tree: `route-hooks` writes a page file's own route into `useSearch` and `useParams`, `query-keys` wraps the key of `getQueryData` and `setQueryData` in `queryKey(...)`, and `form-for` moves the path and method of `formFor<App, "/path">()` to `formFor<App>()("/path")`. A hook in a layout, a shared component or a `.svelte` or `.vue` file, and a `formFor` whose path is a type alias, are listed by line.
- b73f77d: Inspect page and layout loader time, output validation, initial serialization, and rendering in the `nifra_inspect` dev request trace. Use `nifra build --report` to see initial hydration JavaScript and CSS URLs and gzip totals by route with either production bundler.
- 2096f4c: `nifra check` reports `NF-C061` (info) for an SSE stream that sends no ping inside Bun's 10-second idle timeout, in a project served by `listen()` or `Bun.serve()`. A Bun listener closes a connection that moves no bytes for `idleTimeoutSec`, so a quiet `sse()` stream is cut, and a test through `app.fetch` never shows it. The rule stays quiet when the project uses `withIdleTimeout` or sets `idleTimeoutSec`. The `keepAlive` doc now says it has no default and names the Bun cut, and the streaming examples ping every 5 seconds instead of 15.
- 77d1821: Give the failures the framework throws a stable code, a cause and a fix that `nifra explain` and the dev overlay return. The new codes cover components, partial prerendering, deployment output, live, route files, route configuration, the typed wire, storage keys, OpenAPI import, assurance and effect declarations, tools, content, jobs, i18n, schemas, build output and plugins, assets, CSP, CDN adapters, headers and cookies, WebSockets, cron, GraphQL, images, and the production traps: an in-memory store in production, `cors` credentials with a wildcard origin, a short secret, and middleware installed out of order.
  
  A validation message counts as nifra's own only when the error was thrown from inside an installed `@nifrajs` package, so an app's own error with similar wording keeps its own handling.
  
  Record React, Vue, Svelte, Preact and Solid development warnings in the dev feed under `NIFRA_REACT_WARNING`, `NIFRA_VUE_WARNING`, `NIFRA_SVELTE_DIAGNOSTIC`, `NIFRA_PREACT_DIAGNOSTIC` and `NIFRA_SOLID_DIAGNOSTIC`. A warning is listed with a warning mark and does not make `nifra errors` exit 1; Solid's error-severity codes and Preact's thrown errors still do.
  
  Export an error's stable code as the `nifra.error.code` span attribute, for nifra's own error classes and codes.
  
  Add the `nifra-errors` skill: every stable error and `nifra check` code with its cause and repair, generated from the same catalogs.

### Patch Changes

- b996b1d: Plan the real verification ladder in `nifra prove` and add `--run` to execute it with source and build digests. Add opt-in phase timings and TypeScript compiler state reuse to `nifra check`, and share source reads across contract lints and doctor.
- Updated dependencies [50718d5]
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
  - @nifrajs/mcp@5.16.0
  - @nifrajs/web@5.16.0
  - @nifrajs/client@5.16.0
  - @nifrajs/i18n@5.16.0
  - @nifrajs/schema@5.16.0
  - @nifrajs/testing@5.16.0
  - @nifrajs/mcp-db@5.16.0
  - @nifrajs/agent-review@5.16.0
  - @nifrajs/runner@5.16.0
  - @nifrajs/utils@5.16.0

## 5.15.1

### Patch Changes

- @nifrajs/agent-review@5.15.1
  - @nifrajs/client@5.15.1
  - @nifrajs/core@5.15.1
  - @nifrajs/i18n@5.15.1
  - @nifrajs/mcp@5.15.1
  - @nifrajs/mcp-db@5.15.1
  - @nifrajs/runner@5.15.1
  - @nifrajs/schema@5.15.1
  - @nifrajs/testing@5.15.1
  - @nifrajs/utils@5.15.1
  - @nifrajs/web@5.15.1

## 5.15.0

### Patch Changes

- d3d7b35: Fall back to the normal body hook if render-time response construction fails. Preserve bodyless statuses when replaying cached responses. Apply the query cache cap to imperative writes and hydration. Require patched Undici peer versions. Honor promoted diagnostic errors in the CLI verdict and clear evicted query handles when the visitor changes.
- e557846: `nifra check` no longer reports server-manifest drift for a manifest git ignores. Such a file is a build output the build regenerates, so flagging it blocked the build that would have fixed it (the ISR template runs `nifra check` before its build).
- 51b7afd: `nifra frontend solid` guidance describes Solid 2.0: `omit` and `merge` replace `splitProps` and `mergeProps`, `<For keyed={false}>` replaces `<Index>`, and `createEffect` takes a compute half and an effect half whose return value is the cleanup.
- Updated dependencies [d3d7b35]
- Updated dependencies [a04a073]
- Updated dependencies [e24956f]
- Updated dependencies [5dfb947]
- Updated dependencies [1d956e6]
- Updated dependencies [09882db]
  - @nifrajs/core@5.15.0
  - @nifrajs/web@5.15.0
  - @nifrajs/client@5.15.0
  - @nifrajs/i18n@5.15.0
  - @nifrajs/mcp@5.15.0
  - @nifrajs/schema@5.15.0
  - @nifrajs/testing@5.15.0
  - @nifrajs/agent-review@5.15.0
  - @nifrajs/mcp-db@5.15.0
  - @nifrajs/runner@5.15.0
  - @nifrajs/utils@5.15.0

## 5.14.0

### Patch Changes

- ab4fa97: `nifra mcp` no longer buffers an unbounded line from a project CLI it hands a session over to. A message larger than 16 MiB, or a line that never ends, stops that CLI and answers the waiting request with an error instead of growing the server's memory. The shared line reader now reports an oversized line as soon as it crosses the limit, not when its newline arrives.
- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.
- Updated dependencies [ec5ac0d]
- Updated dependencies [342d572]
- Updated dependencies [b87c76c]
- Updated dependencies [b1ae79d]
- Updated dependencies [b1ae79d]
- Updated dependencies [ae57f24]
- Updated dependencies [f4ffe21]
- Updated dependencies [a1f020e]
  - @nifrajs/web@5.14.0
  - @nifrajs/core@5.14.0
  - @nifrajs/utils@5.14.0
  - @nifrajs/i18n@5.14.0
  - @nifrajs/schema@5.14.0
  - @nifrajs/testing@5.14.0
  - @nifrajs/client@5.14.0
  - @nifrajs/mcp@5.14.0
  - @nifrajs/mcp-db@5.14.0
  - @nifrajs/agent-review@5.14.0
  - @nifrajs/runner@5.14.0

## 5.13.0

### Minor Changes

- 99d28ad: `nifra shell tauri` adds a Tauri 2 shell to an existing app: `frontend/shell-transport.ts` and a `src-tauri/` project whose build runs `nifra build --target static --transport` into `dist-shell/` and whose content security policy allows the server's origin and socket. The window opens hidden and shows on the page's first paint (a three second timer shows it if none is reported), so there is no blank window while the web view starts. It writes files only, skips any that exist unless `--force`, and leaves `package.json` and `nifra.config.ts` alone. `--mobile android|ios|all` then runs `tauri android init` and `tauri ios init` with the project's Tauri CLI and reports each platform. The command is in the command catalog (CLI only).
  
  `nifra build` and `nifra dev` take `--transport <module>` for one run, ahead of `transport` in the config, so one app can ship a web build and a shell build. `nifra build --target static --prerender <paths>` prerenders the named pages for that build whether or not their route exports `prerender`, so a shell build ships the page it opens on without a web build serving it as a snapshot; it fails on a path that is no static page route.
- 9c47fad: Add the versioned public deployment adapter contract and a Fly.io reference adapter for Nifra's Node build target.
- 497449f: Let a page that ships inside a native shell reach its server on another origin. `createClientRouter` takes a `fetch` option that carries the route-data GETs, prefetches and action POSTs. A build takes a `transport` module whose default export the generated entry passes to the router: `buildClient({ transport })`, the Bun and Vite dev servers, and `transport` in `nifra.config.ts`.
  
  `serverFetch({ origin, headers, credentials })` from `@nifrajs/web/shell` builds that function. A path-absolute URL goes to `origin`, with headers (or an async header function, such as a refreshing bearer token) added to each request. Prerendered data files still load from the bundle, except for a navigation with a query string and, with live, the loads the live endpoint makes.
  
  The same transport reaches the rest of the app. `appFetch` from `@nifrajs/web/shell` is the `fetch` for a `useQuery` fetcher or the typed client (`client(url, { fetch: appFetch })`): the transport in a shell build, the global `fetch` anywhere else. The stubs that stand in for `*.fn.ts` modules call through it, and `serverFunctions(namespace, module, { origins })` lists the shell origins the server accepts besides its own. The live client and socket take the transport and its origin, and keep-alive layers over it.
  
  A path the shell has no page for, such as a reload at `/todos`, hydrates the document the shell ships and then navigates to that URL.

### Patch Changes

- 4636191: `nifra dev` inlines the public environment (`PUBLIC_*`, or the configured `publicEnvPrefix`) into the client bundle on the default Bun pipeline, as `nifra build` already does. Before, a `process.env.PUBLIC_X` read in the browser stayed a runtime read and was always undefined there, so a value set for the dev server never reached the page.
- 3b39e39: Refuse a cross-site HTML form post to an unsafe route that has no `schema.body`. The `403 forbidden_origin` check that body-schema routes already apply now runs ahead of every lane for a `POST`, `PUT`, `PATCH` or `DELETE` route without a body schema too, including Bun's native route table; `formOrigins` admits the same origins as before.
  
  `nifra mcp` no longer adopts a workspace member that a `workspaces` pattern reaches through `..`, an absolute path, or a symlink out of the workspace root.
- 236c56d: Clarify the reserved typed-client segment guidance so the DELETE verb call and the escaped path-segment call are not confused.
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
  - @nifrajs/client@5.13.0
  - @nifrajs/web@5.13.0
  - @nifrajs/i18n@5.13.0
  - @nifrajs/mcp@5.13.0
  - @nifrajs/schema@5.13.0
  - @nifrajs/testing@5.13.0
  - @nifrajs/agent-review@5.13.0
  - @nifrajs/mcp-db@5.13.0
  - @nifrajs/runner@5.13.0

## 5.12.1

### Patch Changes

- Updated dependencies [eae0213]
  - @nifrajs/core@5.12.1
  - @nifrajs/client@5.12.1
  - @nifrajs/i18n@5.12.1
  - @nifrajs/mcp@5.12.1
  - @nifrajs/schema@5.12.1
  - @nifrajs/testing@5.12.1
  - @nifrajs/web@5.12.1
  - @nifrajs/agent-review@5.12.1
  - @nifrajs/mcp-db@5.12.1
  - @nifrajs/runner@5.12.1

## 5.12.0

### Patch Changes

- Added a `nifra upgrade` recipe for 5.12.0 with package pins and notes for this release's app-visible changes.
- Updated dependencies [d274304]
- Updated dependencies [1834f5a]
- Updated dependencies [3a42e07]
- Updated dependencies [2383330]
- Updated dependencies [91cc290]
- Updated dependencies [28bdd6c]
- Updated dependencies [878bb89]
- Updated dependencies [c4bd5b2]
  - @nifrajs/core@5.12.0
  - @nifrajs/schema@5.12.0
  - @nifrajs/web@5.12.0
  - @nifrajs/client@5.12.0
  - @nifrajs/i18n@5.12.0
  - @nifrajs/mcp@5.12.0
  - @nifrajs/testing@5.12.0
  - @nifrajs/agent-review@5.12.0
  - @nifrajs/mcp-db@5.12.0
  - @nifrajs/runner@5.12.0

## 5.11.0

### Minor Changes

- e7660e3: When the project installs a different `@nifrajs/cli` during an MCP session, `nifra mcp` starts that CLI, replays the handshake to it, and serves the rest of the session from it, then sends `notifications/tools/list_changed`. Before, the server went on listing and running the tools of the release it started with until it was restarted. A project CLI that does not answer the handshake leaves the session where it was.
- 0c9ce18: `nifra upgrade --from <version>` names the version to upgrade from. Without it the starting version is the lowest one a `package.json` pins, so a workspace whose pins were bumped by hand has no recipe left to apply; with it, the recipes after that version apply. An option or extra argument `nifra upgrade` does not know is refused instead of ignored, and `nifra upgrade --help` prints the usage. The `servePublicDir` rewrite writes the quote style of the file it edits.
- 0c9ce18: The 5.10 upgrade wraps a string path given to `navigate()`, `redirect()` and React's `Link`, `NavLink` and `Navigate` in `rawHref(path)`, which sends the request the string did, and imports `rawHref` beside the name the file already takes from `@nifrajs/web` or an adapter's `/router` entry. A destination built from a template literal or a concatenation, a `navigate({ to })` object, and a path `rawHref` refuses are listed by their line in the rewritten file. `.vue` and `.svelte` templates are left for `tsc`.

### Patch Changes

- 9a76620: `nifra doctor` reports a renamed session cookie only where `name` is given a string, so a type such as `sessionToken: { name: string }` in a wrapper package no longer asks for `identityCookies`.
- Updated dependencies [3c8024d]
- Updated dependencies [d76f9d7]
- Updated dependencies [9a0f0a0]
- Updated dependencies [bc40a1d]
- Updated dependencies [97a55bf]
- Updated dependencies [abf5a0b]
  - @nifrajs/web@5.11.0
  - @nifrajs/core@5.11.0
  - @nifrajs/client@5.11.0
  - @nifrajs/i18n@5.11.0
  - @nifrajs/mcp@5.11.0
  - @nifrajs/schema@5.11.0
  - @nifrajs/testing@5.11.0
  - @nifrajs/agent-review@5.11.0
  - @nifrajs/mcp-db@5.11.0
  - @nifrajs/runner@5.11.0

## 5.10.0

### Minor Changes

- 15fe870: `nifra check` reports an `<a href="/path">` written as a string, using the app's routes to tell two cases apart. NF-C057 (warn) is a path that no page, no backend route and no file in `public/` serves, so the link is a 404; the message names the nearest page when it is a typo away. NF-C058 (info) is a path that is a page today; the message gives the `href()` call that replaces it. A template literal is judged by its shape and never reported as dead. `.tsx`, `.vue` and `.svelte` files are read; a project with no `routes/` directory, or a backend route path the scan cannot read, gets no dead-link verdict.
  
  Neither code fails a check by default (a warning fails only under `--strict`). Raise, lower or silence either with `rules` in `nifra.config`; keep one link as written with `rawHref(path)` or `// nifra-expect NF-C058: <reason>` above the attribute.
- fb0a18b: `nifra check` adds NF-C056 (error): `serverFunctions("todo", todos)` where `todos` is a namespace import of `todos.fn.ts`. The client stubs call the namespace named by the file, so a mount under another word 404s on every call. A mount kept on purpose takes `// nifra-expect NF-C056: <reason>` above the call.
- d2066e0: Add opt-in local `?image` metadata imports and content-hashed build-time responsive variants using the existing injectable image backends. Emit images with client, SSR and static builds, and infer imported dimensions in all five UI adapters. String image URLs retain their existing dimension requirements.
  
  Add explicit static translated-path mappings to i18n routing, with reciprocal URL/SEO helpers, availability-aware redirects and static-path enumeration. These mappings do not implicitly create filesystem route aliases.
  
  Add `vercelRuntime: "node"` for ordinary SSR Vercel builds through both bundlers, using a shared streaming Node request bridge. Vercel Edge remains the default.
- 824a75e: Partial prerendering is no longer experimental. `createWebApp` takes it as `ppr`, where it was `experimental.ppr`, and the `experimental` option is gone: passing it throws a `TypeError` that names `ppr`, and the startup errors name `ppr.origin`, `ppr.deployment` and `ppr.store`. `nifra upgrade` moves `experimental: { ppr }` to `ppr` in a `createWebApp` options literal and lists any other `experimental` shape it finds there by line (options spread in, or built in another file, are yours to check). `nifra scaffold` is stable.
- 5d1be78: `nifra dev`, `nifra build`, `nifra check` and `nifra types` write `.nifra/types/routes.d.ts`, which fills `RouteTable` (exported from `@nifrajs/web`) with one `{ params, search }` entry per URL pattern. `params` comes from the compiled pattern, the function the router matches with, and `search` is the route's `searchSchema` output (the raw query when it declares none). An optional segment such as `[[lang]]` is two entries with exact params each, and `Route.Params` is read from the same patterns. Every generated `./+types` module references the table, so a program that imports any route's types loads it. `Href` is exported as the type of a built in-app URL.
  
  `nifra check` warns when a source file imports a navigation API (`Link`, `useNavigate`, `redirect` and the like) and no program loads the table; listing `.nifra/types/routes.d.ts` under `files` in tsconfig.json clears it. The starter's `.nifra/types` includes the table.
  
  Upgrade: `RouteSearch`, `generateRouteSearchTypes` and `GenerateRouteSearchTypesOptions` are removed, and so is `nifra sync-routes` (with the `nifra_sync_routes` MCP tool). Delete `nifra-routes.d.ts` and its tsconfig `include` entry, and move any hand-written `RouteSearch` entry to `RouteTable` as `"/path": { params: ...; search: ... }`.

### Patch Changes

- be02893: NF-C057 and NF-C058 judge a link with a `${...}` in it against the pages it can reach, so `` href={`/${slug}`} `` resolves to the dynamic page `/:slug` and no longer to a page that happens to be named `x`. When two pages are equally close to a mistyped link, the diagnostic names the same one on every machine: the pages are compared in code-unit order, not in the order the file system lists them.
- a0a8b34: `nifra check` finds the links in `.vue` and `.svelte` templates on Windows, names them as `routes/about.vue`, and skips `node_modules` and test folders there as it does elsewhere.
- 7e292dd: Reject adjacent mixed-route parameter values that the router would split differently, including percent-encoded values that would become malformed captures.
  
  Make internal-link diagnostics account for stripped backend mounts, ignore commented-out and script-string anchors in Vue/Svelte components, and honor template-comment suppressions. Detect navigation imports from browser-safe router and client subpaths when checking route-table coverage.
- d2066e0: Restore the repository check gate without weakening global rules. Distinguish property names from variable self-references in SQL assembly scanning, retain detection of real interpolation and concatenation, and document reviewed comparisons of public labels/object identities and escaped table identifiers. Correct fixture dependency declarations and backend zoning while preserving intentionally unsafe PPR shell tests.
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
  - @nifrajs/i18n@5.10.0
  - @nifrajs/web@5.10.0
  - @nifrajs/core@5.10.0
  - @nifrajs/client@5.10.0
  - @nifrajs/testing@5.10.0
  - @nifrajs/mcp-db@5.10.0
  - @nifrajs/mcp@5.10.0
  - @nifrajs/schema@5.10.0
  - @nifrajs/agent-review@5.10.0
  - @nifrajs/runner@5.10.0

## 5.9.0

### Minor Changes

- fa7d102: `@nifrajs/deno`'s `serve` takes `static`, a handler that sees every request before the app does. It answers with a response, or hands the request to the app with `undefined`. A file it answers wins over any route at the same path, no hook of the app runs for it, and a throw answers a plain `500`.
  
  `nifra build --target deno` emits a server that runs on `@nifrajs/deno`'s `serve` and serves its client bundle and public files through `static`, so a Deno app installs `@nifrajs/deno` of the same release, as a Node app installs `@nifrajs/node`. The built server serves WebSocket routes, and `stop()` drains its in-flight requests. With an older adapter installed the build stops before bundling and names both versions.
  
  A built Deno server serves its static files again. Bun's browser stand-in for `node:crypto`, which the Deno entry tags files with, has no working `createHash`, so every file answered `404` and pages loaded without their client bundle. The Deno server bundle now imports `node:crypto` from Deno itself, and a `--vite` Deno build no longer refuses it as an edge built-in. `buildServer` and `buildServerVite` take `providedBuiltins`, the Node built-ins the runtime that runs the bundle has besides what its target implies.
  
  `nifra.config.ts` takes `selfHost`, the settings the server a `bun`, `node` or `deno` build emits starts with, `nifra start` included. `gracefulSignals` (`true`, or `{ drainMs, delayMs }`) drains the server on SIGTERM and SIGINT instead of letting the signal kill it. `idleTimeoutSec` is how long a Bun server keeps a connection that moves no bytes, from `0` (never) to 255; Node and Deno ignore it, and an edge build ignores `selfHost`. `buildTarget` and `generateServerEntry` take the same `selfHost` and refuse a value of the wrong shape before building.
- 7ba5c9b: `invariants.setup` in `nifra.assurance.ts` may return `witnesses` and `prepareRequest` beside `executor` and `teardown`, so a success witness can name what exists only once the throwaway target is up: a real slug, a row id, a signed-in session. Its witnesses are merged over the static `invariants.witnesses`, a `"METHOD /path"` in both taking the setup's, and validated the same way, so a malformed one fails with the same `route assurance:` error. Its `prepareRequest` replaces the static one. `setup` now runs once per L4 run before the run generates its first case, still never on import, and `teardown` still runs after a failure, a malformed setup result included. `nifra levels` lists the witnesses that came from setup under L4, and the `nifra_levels` result carries them as `setupWitnesses`. `applyInvariantSetup` from `@nifrajs/core/assurance` merges and validates a setup result for a harness that runs L4 itself.
- e19b8ad: `@nifrajs/mcp-db/postgres` checks the connected role's own privileges before every query and explain: a role that may read a masked column, an excluded table or one inheriting from it, or a view or materialized view that reads any of them or reaches outside `schemas`, is refused with the new code `NIFRA_DB_ROLE_GRANTS`. The database then refuses those reads itself, including through a function body or the rows a materialized view stores. `postgresRoleSql` takes `redaction` and writes the matching grants: a `REVOKE` for each excluded table, its partitions and children, and each view or materialized view over hidden data, and a column-level `GRANT` of the other columns of a table with a masked column. A query that names a column the role may not read is refused with `NIFRA_DB_COLUMN_REFUSED`, which names the columns it may read. `readPostgresSchema` lists a table the role may read some columns of. The gate also refuses a role that may execute a SECURITY DEFINER function, or an aggregate over one, unless `allowFunctions` names it, since such a function reads with its owner's rights through an operator, a cast, a view or another function. Either refusal names each grantee the role holds the privilege through: PUBLIC, the role itself, or a role whose privileges it has. `postgresRoleSql` takes `allowFunctions` and writes the `REVOKE EXECUTE` each function needs from each such grantee, and the `REVOKE SELECT` for a table or column grant that would still expose hidden data; a grant to the role itself is revoked by a statement, the rest are listed as comments since they reach other roles.
  
  Functions go through an allowlist read from `pg_proc`, for every function the statement names and every one its plan calls, each overload a name can resolve to: a built-in or extension function must be immutable or stable and parallel safe (plus a few value-only ones such as `random()`), one the database defines must be immutable or stable, and none may be SECURITY DEFINER. The option `allowFunctions` (`name` or `schema.name`) accepts a function past it. `lintPostgresStatement` refuses statement shapes only; function refusals come from the allowlist once connected.
  
  `nifra db` reads `devDatabase.allowFunctions`, and `nifra db role` writes the grants for the declaration's masking.
- 09c69b0: Add `nifra runtime` and the `nifra_runtime` MCP tool: a symptom-indexed catalog of where Bun, Node, Deno and Cloudflare Workers behave differently under the same app (request-target and Host handling, pipelining, JSON content-type, engine error messages, recursion depth, `.env` loading, and runtime-specific APIs), each with the fix, how to verify it, and the versions it was measured on. The frontend catalog gains entries for React `Activity` hydration, inline-style CSP, and WebKit's handling of streamed module scripts. Documented at `/docs/runtime-differences`.
- 2069cff: `nifra upgrade 5.9.0` rewrites the code the release changes, on the syntax tree, with the project's TypeScript (or the CLI's own):
  
  - each `servePublicDir(...)` call becomes the runtime's `serveStatic(...)` with options that keep its answers, and its import moves;
  - an object or array that `@nifrajs/node`'s `static` takes is wrapped in `serveStatic(...)`;
  - `signals` on `@nifrajs/node`'s and `@nifrajs/deno`'s `serve()` becomes `gracefulSignals`.
  
  A site it cannot rewrite whole, such as options built in another variable or a `cache.hashed` policy with no counterpart, is listed with its line and what to write. When no TypeScript resolves, the upgrade refuses before it writes anything.

### Patch Changes

- 123409c: `@nifrajs/node` and `@nifrajs/deno` read core's WebSocket upgrade outcome through one generated type view, which core checks its own types against, instead of two hand-written mirrors.
  
  The CLI's MCP workers share one request reader, its project children one stdout guard, six `nifra check` security scans one file walker, and its route-text scans one string-aware scanner.
  
  The Bun and Vite builds of `@nifrajs/web` share their client-entry, manifest and server-build steps, and the Vite client leak guard and server zone guard share one plugin body. `bunBundler.buildServer` and `viteBundler.buildServer` pass every option they receive through to `buildServer` and `buildServerVite`, so an option the `Bundler` type leaves out, such as `conditions`, `minify` or `lazy`, takes effect instead of being dropped.
  
  Core's evidence, diff and saga code share their schema-part mapping and saga ownership steps, its SQL and Durable Object lease stores share their row mapping and held-lease update, and the JSON body lane's byte readers share one settle step.
  
  `@nifrajs/node`'s two request sources share one base for their URL and header reads, and its Web-request fallback and Request/Response forwarding each live once.
  
  The coding agent's dispatch store checks a lease once for every write, its host and tracer share one plan index and gate check, and its two UI extension calls share one handler.
  
  `@nifrajs/agent` checks a tool step's deadline through one helper before and after approval, and its fake and replay gateways validate their scripted responses once. `@nifrajs/testing`'s agent-eval composition records its contract-lab and certification components through one helper.
  
  `@nifrajs/schema` reads one record guard from a single module.
- 7ee17d0: `nifra check --sarif` and the command catalog's check output map report entries to diagnostics through one step. The CLI's page rules read the routes manifest and a `createWebApp` call's options through shared helpers, the layout migration applies its text edits through one function, two source scans share one route-registration reader, the two sync commands share their output schema and flag, and the Python and Go SDK generators share their setup and map-type reading.
  
  `create-nifra` passes the flags it parsed to `scaffold` as they are.
  
  `@nifrajs/web`'s PostCSS and Sass plugins build their JS module through one function, its client-build guards share one import-chain search, a page route's failed loaders answer through one step, and the router and the live client build a route data request's headers through one function.
  
  `@nifrajs/web-svelte`'s Svelte and MDX plugins emit scoped CSS through the stylesheet emitter in `@nifrajs/web/plugins/kit`, as the other kit plugins do. The virtual stylesheet import they write is now `?nifra-svelte-css` (`?nifra-svelte-mdx-css` for MDX), and its resolved path stays slash-separated on Windows.
  
  `@nifrajs/mcp` builds its capabilities once for `initialize` and `server/discover`. `@nifrajs/agent-review`'s composer uses the parser's outcome rule and evidence order, and the parser reads its two string lists through one reader. `@nifrajs/pi` reads message text through one helper, and core's evidence report sorts its findings through one comparator.
- 68d9f31: Internal cleanup: the CLI's check rules, the coding agent's per-node records, the durable backends' scan pages and the web build's steps each have one implementation where there were copies. No behaviour changes.
- c04c1a9: `nifra doctor` no longer warns that nothing names an app's sign-in cookie when the app reaches `@nifrajs/auth`, Better Auth or Auth.js through a package of its own, such as a workspace or linked wrapper. It follows the app's installed and linked dependencies - a library a wrapper declares but the install lacks, such as an unmet peer or optional dependency, does not count - and prints a note instead, naming the dependency chain and the rule that covers the cookie: its default name, or Better Auth's `<prefix>.session_token` suffix. The JSON result carries it as `keepAliveIdentityCovered`. A session cookie renamed outright, in the app's own source or in a workspace or linked package on that chain, still warns, and so does an app that reaches no supported auth library and sets no `identityCookies`.
- bc42fd2: The modules a package carries as its own copy of another package's file (the static-file open helper, the agent-file generators, the Node-stream hand-off, and core's helpers inside the Node and Deno adapters) are generated from one source each, under a header naming it. No API or behavior change.
- 9942748: A partially prerendered hole ignores a fill that is an array, as it ignores any other fill that is not an object, so an interactive hole's root never renders one as its props.
  
  `@nifrajs/node` merges a plain render's headers and checks a WebSocket close through generated copies of `@nifrajs/core`'s own functions, which `check:vendored` keeps identical to their source.
  
  A WebSocket text message or close reason whose length alone cannot settle its byte cap is sized by the runtime's native `Buffer.byteLength` where a global `Buffer` exists (Bun, Node, Deno, and Workers on a recent compatibility date), and counted character by character where it does not.
  
  `nifra stylex-migrate` reads nested style objects through the CLI's shared record check.
- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 5bd225e: `nifra context`, the MCP route tools and a served `llms.txt` now print the same typed-client call for a route. A `QUERY` route is a `.$query(body, { query })` call: `nifra context` printed a plain `fetch` for it, and `llms.txt` a `.query()` call the client does not have. `nifra context` now keeps a `DELETE` route's body in its options (`.delete({ body })`), and `llms.txt` prints a path segment spelled `$query` as a call on its parent node, as it already did for the other reserved client keys. A WebSocket route is printed as the `.ws()` call that returns its handle, unawaited: `nifra context` printed a `fetch` for it, and `llms.txt` an awaited `.ws()`.
- d6e6617: More helpers that several modules of a package each defined (SHA-256 to hex, the control-character check, code-unit string order, the child-process environment allowlist, realpath with a fallback, the MCP worker's console redirect and reply line) now have one definition per package. No API change. The `git diff` that `@nifrajs/coding-agent` runs now inherits `CI` like its other child processes.
- 5bc60b7: Small helpers that several modules of a package each defined (the object check, RegExp escaping, `\` to `/` path conversion, line lookup) now have one definition per package. No API or behavior change.
- a565d7b: Expand `nifra frontend` and `nifra_frontend` with version-scoped, source-linked React, Preact, Solid, Vue, and Svelte gotchas. `nifra frontend --json` prints stable structured entries, and `nifra_frontend` now returns them as `structuredContent` beside the rendered text. `nifra frontend` now rejects unknown flags instead of ignoring them, and symptom text is capped at 256 characters. Add executable security invariant coverage and nightly mutation targets for core security boundaries.
- 3265900: NF-C055 no longer reads the options of a call with a path and no handler as a route's, such as `config.get("flags", { query: z.object({ on: z.coerce.boolean() }) })`.
- 85b88bf: NF-C054 no longer reports a call with a path and no handler as a route, such as `headers.get("if-none-match")`, `url.searchParams.get("id")` or `map.get("/")` in a file that creates the server.
- 69dc913: `nifra upgrade --write` run from a CLI whose `@nifrajs/core` is not the project's, such as `bunx @nifrajs/cli@<new> upgrade <new>` before the new release is installed, no longer prints `Hook scope: not captured (merge() requires a server() from this copy of @nifrajs/core, ...)` with a list of copies. That state is expected mid-upgrade, so it skips the hook report and prints one line saying `nifra routes --hooks` shows the hook scope once the release is installed. The JSON report carries `hooks: { "skipped": "other-core" }`.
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
- Updated dependencies [e19b8ad]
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
- Updated dependencies [2383330]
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
  - @nifrajs/testing@5.9.0
  - @nifrajs/schema@5.9.0
  - @nifrajs/mcp@5.9.0
  - @nifrajs/agent-review@5.9.0
  - @nifrajs/i18n@5.9.0
  - @nifrajs/mcp-db@5.9.0
  - @nifrajs/client@5.9.0
  - @nifrajs/runner@5.9.0

## 5.8.0

### Patch Changes

- Updated dependencies [8720338]
  - @nifrajs/core@5.8.0
  - @nifrajs/client@5.8.0
  - @nifrajs/i18n@5.8.0
  - @nifrajs/mcp@5.8.0
  - @nifrajs/schema@5.8.0
  - @nifrajs/testing@5.8.0
  - @nifrajs/web@5.8.0
  - @nifrajs/agent-review@5.8.0
  - @nifrajs/mcp-db@5.8.0
  - @nifrajs/runner@5.8.0

## 5.7.0

### Minor Changes

- 0a29798: An app run by `nifra dev` and `nifra build` names its sign-in cookies for kept pages by exporting
  `keepAlive` from `backend/framework.ts`, like the other `createWebApp` options there. The dev server,
  the generated server entry, the static prerender, `nifra mcp`'s render tool and the hydration gate all
  pass it to `createWebApp`, and a value of the wrong shape is refused at load. The
  `NIFRA_KEEPALIVE_IDENTITY_COOKIE` report and `nifra doctor` point at that export.
- 0a29798: `nifra dev`, `build`, `start` and `check` run through the project's own `@nifrajs/cli` when they are
  started from another install, such as a global or linked CLI, at any version: the app then loads one
  `@nifrajs/core`. `NIFRA_LOCAL_CLI=0` runs the CLI as invoked. When the project installs no CLI of its
  own and resolves another `@nifrajs/core` than the running CLI, the command names both paths before it
  starts. `nifra mcp` hands a session to the project's CLI on the same rule.
- 0a29798: `nifra contracts snapshot` records each part a route declares (body, query, params, headers, cookies,
  response, sse and each error status) with its own digest and its top-level fields, and warns for each
  part whose declared schema it cannot read, which the lock records as `null` and so never guards.
  `nifra contracts check` and the `nifra check` contract gate catch a change to a headers or cookies
  schema, name the side, the part and the fields that moved (`body + id: number, - name: string`),
  name a route that was added or removed, and report a part the lock recorded as `null` as newly
  covered, with the snapshot to run, rather than as a change. A lock written before parts were recorded
  keeps comparing by side until the next snapshot, and an older CLI reads the new lock as before.
  `nifra contracts check --out <file>` reads that lock. `nifra upgrade` notes the locked routes that
  send a body but record no request schema.
- d083ad2: `toOpenAPI`, `buildOpenApiDocument` and the `openapi()` plugin list every error the framework answers
  itself, as the shared `NifraError` component: `500` on every route, `404` on a path whose parameter
  has a pattern a value can miss, and `429` with a `Retry-After` header where `rateLimit()` covers the
  route, beside the `400`/`413`/`415`/`422` they already listed. A route's own `errors` schema for a
  status still wins, which is where an app whose `onError` or `notFound()` writes another body declares
  it.
  
  A query list is declared as `style: form, explode: true`, the repeated keys the parser reads
  (`?tag=a,b` is the one value `"a,b"`). A boolean read by `t.query`, `t.headers` or `t.cookies` lists
  the text it accepts (`true`/`1`, `false`/`0`/`-0`, either case) as `x-nifra-boolean-literals`; a schema
  that does not coerce lists none. `reflectSchema` and the project evidence snapshot record such a schema
  as `coerces: true`, so a document built from evidence matches one built from the app.
  
  `nifra check` adds NF-C054 (info): in a project that builds its document from the running routes
  (`openapi()`, `buildOpenApiDocument`, `toOpenAPI`), a route registered without a `response` schema,
  which the document can only describe as a `200` with no body type. Declare the schema, build the
  document with `nifra openapi`, or mark the route with `// nifra-expect NF-C054: <reason>`.
- 0e59830: A `t.object` in a route's `query`, `headers` or `cookies` slot converts the text it receives to the
  types it declares, as `t.query`, `t.headers` and `t.cookies` do: `?archived=true` is `true` and
  `?page=2` is `2`, where both were a 422. It stays closed, a `body` slot still converts nothing, and a
  schema compiled with `compileSchema` reads the same text as its source. The OpenAPI document lists
  the boolean literals such a field accepts. Core takes the converting form a schema offers under
  `Symbol.for("nifra.schema.textSlot")` on its `validate`, so it ships no conversion code.
  
  `nifra check` adds NF-C055 (warn): zod's `z.coerce.boolean()` in a route's `query`, `headers` or
  `cookies` schema. It is `Boolean(value)`, so `"false"` and `"0"` read as `true`; `z.stringbool()`
  reads them as false and refuses text it does not know.
- e7479fe: `nifra upgrade --write` leaves bun.lock as it is, where it dropped the stale `file:` entries before:
  an install that finds one missing re-resolves every package in the lock to the newest version its
  range allows, and Bun 1.4.4 also rewrites a lockfileVersion 1 lock as 2. The report lists those
  entries with the `bun update` that refreshes them and keeps every other pin, and asks for a review of
  the bun.lock diff, since Bun records each linked package.json as it is on disk. The `--json` plan no
  longer carries `lockPruned`, and NF-D003 names `bun update` as its only fix.

### Patch Changes

- 0a29798: Every catalog command answers `--help` with its usage, and a missing or unknown subcommand prints the
  usage after the error, so `nifra contracts --help` and a bare `nifra contracts` both show
  `snapshot | check`. The `nifra check` report prints a fix that several findings share once, after
  them, instead of under each one.
- b141cf4: A stop now tells the load balancer before it drains. `app.onStopping(fn)` runs as `stop()` begins,
  before in-flight requests drain, and `stop({ delayMs })` (or `gracefulSignals: { delayMs }`, and
  `signals: { delayMs }` on the Node and Deno adapters) keeps serving that long first, so a balancer
  polling readiness takes the instance out of rotation while it still answers. `onStop` hooks run after
  the drain as before, on Node and Deno too.
  
  `healthcheck()` readiness is reworked for production probes:
  
  - `/ready` answers `503 { status: "stopping" }` from the moment a stop begins, without running a
    check.
  - Each check gets an `AbortSignal` and a timeout (`timeoutMs`, default 2 s, settable per check), and
    reports `timeout` past it.
  - A check is never called again while an earlier call still runs, probes arriving during a run share
    it, and a finished run answers probes for `cacheMs` (default 1 s).
  - A check marked `optional: true` reports `degraded` and keeps `/ready` at `200`.
  - A check moving between passing and failing is logged once each way (`logger`, default
    `jsonLogger()`).
  
  The `/ready` body changes shape: each check is now `{ status: "pass" | "fail" | "timeout", ms }`
  (plus `optional: true`) where it was a boolean, and the top-level `status` can also be `degraded` or
  `stopping`. A monitor that reads the body rather than the status code needs updating.
  
  `nifra doctor` counts an `onStopping` hook as graceful-shutdown handling.
- a97b081: A `bigint` in a JSON answer is written as its decimal string, `{ "id": "9007199254740993" }`, on every
  runtime and lane: a returned value, `status(...)`, `c.json(...)`, an SSE event, the plain transport
  codec and `@nifrajs/edge`. A route returning one used to answer a 500. The typed client reads such a
  field as `string` (it was typed as absent), and `nifra openapi` describes it as a string of digits.
  
  `t.bytes()` declares a response field filled with a `Uint8Array` or a `Buffer`. A route whose
  `response` or `errors` declares one writes every `Uint8Array` in its answer as base64, the typed client
  reads a `string`, the document says `{ type: "string", contentEncoding: "base64" }`, and a mock fills
  it with valid base64. A request or `sse` schema that declares it is refused at registration with
  `RouteConfigError` `RESPONSE_ONLY_SCHEMA`. The step is `withBase64Bytes` from `@nifrajs/core/binary`,
  for a hand-written schema too. A `Uint8Array` on a route without the field is still the
  `{ "0": 1, ... }` object `JSON.stringify` writes (a `BigInt64Array`'s entries as decimal strings), and a
  Node `Buffer` the `{ "type": "Buffer", "data": [...] }` its `toJSON` writes; the client and
  `nifra openapi` now describe each as written. A hook that answers in the handler's place (a
  `beforeHandle` that answers first, an `afterHandle` that replaces the answer, an `onError`) has its
  bytes written as base64 too.
- 0a29798: A Better Auth session cookie counts as a sign-in cookie for kept pages under any
  `advanced.cookiePrefix`, so a sign-in or sign-out through `<prefix>.session_token` rotates the identity
  epoch, and its `session_data` and `dont_remember` cookies are never reported. An app's own
  `keepAlive.ignoreCookies` entry outranks the suffix. `nifra doctor` notes keep-alive routes in an app
  whose source renames a session cookie outright (Better Auth's `advanced.cookies.session_token.name`,
  Auth.js's `cookies.sessionToken.name`, `cookieName`) without naming it in `identityCookies`.
- 911204f: `nifra check` and `nifra doctor` no longer call a single-copy declaration enforced when `bunfig.toml`
  preloads the registrar for only one of `bun run` and `bun test`. Each finding lists the commands that
  still load both copies, and the report names a `preload` line written below a table such as
  `[install]`, where Bun reads it as that table's key. When `@nifrajs/core` loads twice in a process
  where no single-copy registrar ran, its warning says so.
- 4e64586: `nifra upgrade` can add a package that an imported entry needs: when a source file, a Svelte or Vue
  component included, imports an entry that names it, and the nearest package.json lists it in no
  dependency field, the upgrade adds it at the target version beside the package the entry belongs to,
  in each field that package is in. The plan lists each addition with the file that needed it. The
  5.7.0 recipe uses it for `@nifrajs/authjs`, `@nifrajs/image`, `@nifrajs/i18n` and `@nifrajs/schema`,
  which apps reached through an adapter until now.
- b141cf4: `nifra upgrade` skips gitignored files, the way `nifra check` already did, so a backup copy or a
  generated app inside the project is neither edited nor reported. NF-C007's fix text now names
  `bytes()` from `@nifrajs/core/binary` for a file or other binary body and `raw<T>()` for a
  hand-built JSON `Response`.
- Updated dependencies [0a29798]
- Updated dependencies [25f97c2]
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
- Updated dependencies [25f97c2]
- Updated dependencies [b795cd9]
- Updated dependencies [a57b75c]
- Updated dependencies [911204f]
- Updated dependencies [911204f]
- Updated dependencies [25f97c2]
- Updated dependencies [0e59830]
- Updated dependencies [911204f]
  - @nifrajs/web@5.7.0
  - @nifrajs/client@5.7.0
  - @nifrajs/core@5.7.0
  - @nifrajs/schema@5.7.0
  - @nifrajs/mcp-db@5.7.0
  - @nifrajs/testing@5.7.0
  - @nifrajs/i18n@5.7.0
  - @nifrajs/mcp@5.7.0
  - @nifrajs/agent-review@5.7.0
  - @nifrajs/runner@5.7.0

## 5.6.0

### Minor Changes

- 8315e1c: `nifra scaffold hole <route> <name>` (experimental) adds a hole to a partially prerendered route: the page gets the hole's definition, its entry in `boundaries` and a `<Hole>` where its markup ends, and the backend half a loader with its output schema. `--shared`, `--interactive` and `--timeout <ms>` shape the hole, and `--server` makes it show a new React server component. A Vue or Svelte page gets the code to paste. The MCP `nifra_scaffold` tool takes the same options as `hole`, and previews the files unless `write` is set.
  
  `nifra check` reports NF-C053 (error) for a partially prerendered page that calls `getContext()` or `tryGetContext()`, which the shell check refuses. `nifra fix --code NF-C053` moves a read held in one `const`, and the one element that uses it, into a new dynamic hole: the read becomes the hole's loader, with an output schema drafted from its type, and the element its render. A read it cannot move is refused with the reason, and nothing is written.
- c65a9bb: `nifra check` matches island markup against the code that mounts it:
  
  - NF-C047 (warning): a `data-bind-*` attribute inside a `data-island` host names a signal its `bindIsland` setup never declares with `state("...")`, or a handler the setup does not return. Vanilla `html` templates and JSX (including the `<Island>` marker) are read; a name built at runtime is not judged, nor is an island whose setup aliases, destructures or hands off `state` or its context.
  - NF-C048 (warning): a `data-bind-*` attribute outside every island host, or inside a host mounted with `defineIsland` or a plain enhancer, never binds.
  - NF-C022 now checks `bindList` from `@nifrajs/web/islands`: a key that reads a second parameter (`bindList` passes none) or hands the item to `indexOf`/`findIndex`. An `indexOf` over the item's own data, such as `u.email.indexOf("@")`, is not flagged.
  
  NF-C021 and NF-C023 are retired: `nifra explain` says so, and the codes are never reused. `nifra scaffold --variant stateful` emits a reactive island (`bindIsland` state, `data-bind-*` markup, keyed `bindList`), and both island stubs put their `data-island-props` JSON in a quoted attribute.
- c387fb9: A route can keep its page mounted across navigations: `export const keepAlive = true` (or `{ revalidate: false }`) in a React or Svelte route. Back and forward to a kept page show it at once with its state, scroll and focus as the visitor left them, then revalidate its data in the background unless `revalidate` is `false` (a route's `clientLoader` then runs again over the server data the page was built from). At most three pages are kept per tab, each for up to ten minutes hidden (`keepAlive: { maxAge }` changes that). Kept pages are dropped when the visitor signs in or out (an identity epoch cookie the server sets, shared across tabs, which expires with the session cookie and is renewed with a rolling one), and the page on screen as that happens is not kept; also on a hot update and when the document enters the browser's own back/forward cache. Pages are wrapped at the layouts they do not share with the routes they navigate to, so a shared layout keeps one instance. `usePageVisibility()` from `@nifrajs/web-react/router` and `onPageHide` / `onPageShow` from `@nifrajs/web-svelte/router` let a kept page pause its own work while hidden.
  
  `createWebApp({ keepAlive: { identityCookies, ignoreCookies } })` names the cookies that carry who the visitor is, beyond the defaults for nifra, Better Auth and Auth.js sessions; `rotateIdentityEpoch(c)` drops kept pages from a handler that changes identity another way. In development, a changed HttpOnly cookie that is neither an identity cookie nor ignored is reported once, and so is a stylesheet rule that selects a kept page as a direct child of its layout (the wrapper sits between them). `nifra doctor` names the kept routes of an app that uses an auth package.
  
  An app with no `keepAlive` route ships the same client code as before.
- 05608b9: `backend/framework.ts` takes `live`, the app's live runtime (re-export it from `nifra.config.ts` when the app has both): `nifra dev` serves its socket and `nifra build` bakes its socket and load paths into the client.
- db0bacd: `nifra check` reads slot swap markup (`@nifrajs/web/islands/swap`), judging only literal values:
  
  - NF-C049 (warning): `data-swap` on anything but `<a href>` or `<form>`, in JSX, or with a value other than `replace:<slot>` or `append:<slot>`.
  - NF-C050 (warning): a `data-swap` names a slot that no `data-swap-slot` in the project declares.
  - NF-C051 (warning): a `data-swap-slot` whose content is not its `slot()` call alone, a `slot()` placed outside its slot element, a second slot of one name in the same markup, or a malformed slot name.
  - NF-C052 (warning): a `data-swap` URL goes to a page whose module, layouts and the local files they import render no `slot()` of that name.
  - NF-C048 also flags a binding inside a `data-swap-slot` that belongs to an island outside it, and the island lints treat `enableSwap({ ... })` like `mountIslands({ ... })`.
  
  A finding in an `html` template, these and NF-C047/NF-C048 alike, now names the line of its tag rather than the template's first line.
  
  `nifra cdn-check` also sends a swap-shaped request and fails when the CDN answers it from cache.

### Patch Changes

- aa567fa: On Deno, a `Host` whose port is past 65535 is refused with 400 `invalid_host`, as `@nifrajs/node`
  refuses it. A request with such a Host for a path holding a dot segment was answered 500.
  
  The release verification plan runs `check:runtime-differential`, which serves one app on Bun, Node,
  Deno and workerd and sends each the same generated requests.
- c403814: `@nifrajs/web/islands` now carries the reactive island runtime: `signal`, `computed`, `effect`, `batch` and `untrack` with auto-tracking, plus:
  
  - `bindIsland(setup)` - an enhancer driven by markup. `state(key, fallback)` seeds a signal from the island's props, the returned handlers back `data-bind-on`, and the six `data-bind-*` attributes bind text, visibility, classes, attributes, values and events by name. `onDispose(fn)` runs on unmount, also when registered later from a handler, and at once when registered after the island unmounted. `ctx.props` is `undefined` when the props attribute is absent or malformed. A setup or binding that throws stops everything the island started; on unmount a cleanup that throws is logged and the others still run.
  - `bindList(source, container, { key, create, update })` - keyed list rendering. A surviving item keeps its node, and a reorder moves only the nodes outside the longest run already in order: swapping two rows of 1,000 moves two nodes.
  - `resource(source, fetcher)` - an async value keyed by a getter, with a `pending`/`ready`/`error` state. A newer key aborts the older request and only the newest result lands; `refetch()` and `dispose()` are on the returned reader; once disposed, `refetch()` does nothing.
  - `islandProps(value)` - the JSON for an island's props attribute. Emit it through an escaping renderer inside quotes: `data-island-props="${...}"`.
  
  Every effect, list binding and resource an enhancer creates belongs to its island and stops when `mountIslands`' disposer runs. An effect's run, the first included, finishes before the effects its writes trigger run, itself among them.
  
  Island hosts are any element with `data-island="<id>"`; props, strategy and media move to `data-island-props`, `data-island-strategy` and `data-island-media`. `<nifra-island data-id>` markers are no longer mounted. Hosts inside `data-island-ignore` are skipped, and a host already mounted is not mounted twice. `mountIslands` accepts enhancers with different props types in one map.
  
  The `@nifrajs/web-react` `<Island>` marker renders the new attributes, and `nifra scaffold` emits them.
  
  `@nifrajs/web/nano` and the `@nifrajs/islets` package are removed; `@nifrajs/web/islands` replaces both. `nifra upgrade` moves the imports and the dependency, and its notes map each removed name to its replacement. A signal is read by calling it, `computed` tracks what it reads, and an island's effects, lists and resources stop when it unmounts, so no disposer needs collecting.
- 4bc7d8d: `@nifrajs/mcp/stdio` serves an MCP server over stdin and stdout on Bun, Node and Deno: `serveStdio(createMcpServer({ ... }))` resolves once stdin ends and every pending request has answered, with progress notifications and request cancellation as over HTTP. `runStdioTransport` is the newline-delimited JSON-RPC framing underneath, with an 8 MiB cap per message in each direction.
  
  `nifra mcp` now runs on the same transport, which changes four edge cases:
  
  - A line that is not valid UTF-8 is answered with `-32700 parse error` and not dispatched; the invalid bytes were previously replaced with U+FFFD and the message ran.
  - A notification whose handler throws gets no reply, as JSON-RPC requires; it previously got an error response with a `null` id.
  - A last line without a trailing newline when stdin closes is processed; it was previously dropped.
  - When stdin closes, requests still running answer before the warm workers shut down; the workers previously closed at once.
- 9ebcb1f: Every `nifra mcp` project tool carries MCP tool annotations, so a host can tell the tools that only read the project from the ones that write files or run project code and ask before those. A tool that writes only under a flag, such as `nifra_review` with `fix` and `write`, is marked as a writer. A tool that imports the project's config or backend runs its top-level code, so `nifra_routes`, `nifra_context`, `nifra_openapi`, `nifra_diff`, `nifra_prove` and the `nifra_db_*` tools are marked as running project code. Each tool's input fields that had no description now have one. The `nifra --help` line for `nifra docs-mcp` names all six tools that server offers.
  
  `entry.html` from `@nifrajs/content` is documented as unsanitized Markdown output: render it with `trustHtml(entry.html)` for content you wrote, or run it through `sanitizeHtml(entry.html, yourSanitizer)` when contributors or a CMS write it. The `<Content>` examples in the React, Preact and Solid adapters show the `trustHtml` call.
- fb1cc25: Keep client-loader reloads safe for cyclic, deeply nested and symbol-bearing data. Limit the initial row-ID index to the sharing sample so replaced lists avoid allocating a full old-row map, and benchmark lightweight rotating-ID payloads.
  
  Preserve layout-injected child props in React and Preact and page caching and leave transitions in Vue while retaining unchanged-data render skipping.
  
  Vue keeps patching an unchanged layout chain in place after a layout re-renders on its own between router renders.
  
  Recognize Svelte's unshadowed `$state.raw()` rune without weakening SQL checks for shadowed or imported database bindings.
- 1bb2964: The release verification plan runs `test:postgres`: the live Postgres suites of `@nifrajs/mcp-db`
  and `nifra db`, against the throwaway server `NIFRA_TEST_POSTGRES_URL` names. Without the variable
  they skip.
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
- Updated dependencies [e1abda9]
- Updated dependencies [578f9dd]
- Updated dependencies [0b9fed9]
- Updated dependencies [4bc7d8d]
- Updated dependencies [4bc7d8d]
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
  - @nifrajs/client@5.6.0
  - @nifrajs/web@5.6.0
  - @nifrajs/schema@5.6.0
  - @nifrajs/mcp-db@5.6.0
  - @nifrajs/mcp@5.6.0
  - @nifrajs/testing@5.6.0
  - @nifrajs/i18n@5.6.0
  - @nifrajs/agent-review@5.6.0
  - @nifrajs/runner@5.6.0

## 5.5.1

### Patch Changes

- a0b1ab4: NF-C007 no longer reports a route handler whose plain return is a call to an imported function, such as `if (!id) return new Response("bad", { status: 400 }); return toShelfRow(id)`. The call keeps the route typed unless the imported module, read from the project, returns a `Response`.
- Updated dependencies [a0b1ab4]
  - @nifrajs/core@5.5.1
  - @nifrajs/client@5.5.1
  - @nifrajs/i18n@5.5.1
  - @nifrajs/mcp@5.5.1
  - @nifrajs/schema@5.5.1
  - @nifrajs/testing@5.5.1
  - @nifrajs/web@5.5.1
  - @nifrajs/agent-review@5.5.1
  - @nifrajs/mcp-db@5.5.1
  - @nifrajs/runner@5.5.1

## 5.5.0

### Minor Changes

- 9e6a0a5: An app that serves only some of its pages on some hosts can say so with `createHostPolicy()` from `@nifrajs/web`, and the build's own files stay reachable on those hosts. A rule names the hosts (a list or a predicate), the page routes they get, any other paths (`paths`), and whether they get the build's files (`buildAssets`, on by default). A host no rule names is not restricted. A refused request answers `404` with `cache-control: no-store`, or what `refuse` returns.
  
  - `createWebApp({ hostPolicy, buildAssets })` runs the policy before `use()` middleware, mounts and pages, on Bun and on Node's direct lane.
  - `hostPolicy` in `nifra.config.ts` is applied by `nifra build` to every target's generated server entry, static files included: the Bun, Deno and Cloudflare entries check it before serving a file, and `@nifrajs/node`'s `static` reader takes a new `allow(host, pathname)` option the Node entry sets. Cloudflare's `_routes.json` then sends every file, the client bundle included, through the worker. Vercel serves the client bundle and `public/` files from its CDN before the function runs, so there the policy covers pages and other routes only.
  - The server manifest exports `buildAssets` (every file the client build emitted and every public file) and `isBuildAsset(pathname)`. `buildServer` takes the manifest `buildClient` returned as `client`, which sets the entry, styles and this set from it; `clientEntry` stays and wins when both are given.
  - `checkHostReach()` from `@nifrajs/web/build` renders pages on a host and fetches every same-origin file they reference (scripts and their imports, stylesheets and their `url()`s, preloads, icons, images), expecting `200`, then expects each `refused` path to answer `404`. `nifra smoke` runs it for each entry of a fixture's new `hosts` list.
  
  Apps without a host policy are unchanged.
- 9e6a0a5: `nifra doctor` (and `nifra check`, as `NF-D002`) counts the nifra a `link:` or `file:` repository outside the workspace installs in its own `node_modules`. That repository loads its own copy whatever the workspace installs, so two live-linked repositories that each pin one version, at different versions, are now reported as mixed versions.
  
  `nifra upgrade` and `--list` mark a release that announces no behaviour change for the packages a project loads: a release recipe may name the packages its notes change (`affects`), and a project that loads none of them sees that beside the release. 5.4.0 names `@nifrajs/node`, `@nifrajs/web` and `@nifrajs/cli`.
- 9e6a0a5: One module inside `frontend/` or `backend/` can be declared shared where it is: name it `*.shared.ts` (any script extension), or list its path under `"nifra": { "zones": { "shared": [...] } }`. It is then held to the shared zone's rules, so it may import only shared code and packages, and `nifra check` reports each import that breaks them. A `shared` entry inside one of those folders was refused before; entries for other zones still are, and the refusal now says which entry may name such a path. A file listed under another zone keeps that zone whatever its name.
  
  NF-C028 now says which remedy applies when server code imports a frontend module: when the module imports only shared code and packages, it names the rename and the config entry that share it in place; otherwise it names the first import that keeps it from being shared, and says to move what both sides need into `shared/`.
- 9e6a0a5: `.ws()` on the typed client takes `validateReceive`: the route's `sendSchema`, checked against every received frame. A frame that fails is not delivered, and `onError` gets a `TypeError` naming the issues with the frame as its `cause`. Frames keep their arrival order with an async schema too. Without the option nothing changes.
  
  `nifra check` reports `NF-S009` (info) for an `app.ws()` route whose inline `message()` calls `JSON.parse` with no `messageSchema`.
  
  `nifra_docs` answers a query that matches a long page with that page's lead, the `###` subsections the query matches, and the headings of the rest, where it returned the page's first 2,800 characters. The WebSockets guide gains a typechecked example (`nifra_example`) with discriminated-union `messageSchema` and `sendSchema`, the client's `.ws()` handle, an exhaustive `switch` with a `never` check, and a heartbeat the client answers.
- ed55d22: `nifra check` reports an identity-sensitive package installed at more than one version as NF-C046, an error, instead of NF-C009. NF-C009 now covers only copies of one version, the duplicates a `singleCopy` declaration collapses, so a severity override on NF-C009 no longer changes how a version skew is reported. Its fix names the one version to install (`nifra upgrade <version>` in each install root for nifra's own packages) and no longer suggests a `singleCopy` declaration, which never covers a skew.
  
  `nifra upgrade` finds a linked package that loads another nifra version when its workspace hoists nifra to the workspace root, and through the workspace packages it depends on. It resolves each package from the linked package's real path, walking up through every `node_modules` as Node and Bun do, instead of reading only the linked package's own folder, and prints one upgrade command per install root.
  
  NF-D003 compares a `file:` package's `devDependencies` with what bun.lock recorded. Bun installs a `file:` package's devDependencies and never refreshes them, so a stale entry there installed an old version unreported.
  
  `nifra doctor`'s production-readiness table reads the source of `file:`, `link:` and workspace packages the app imports, and of those they import, so a setting a shared server factory applies counts as configured. The evidence names the package it came from. Registry installs and nifra's own packages are not read.
  
  NF-S002 no longer reports a comparison between two `const`s initialized from configuration reads (`const a = process.env.A_KEY`), such as a startup check that two keys differ. It reports names ending in `serviceKey`, `privateKey`, `signingKey`, `masterKey` and `encryptionKey` as secrets, which it missed before.

### Patch Changes

- aed4a76: `QUERY` is a known method label in metrics and span names instead of `_OTHER`, and `nifra check` counts the QUERY route `all()` registers.
- c5755cf: Source scans honor Git ignores for Unicode and special filenames. Git input/output uses NUL separators and exact paths, preserving literal POSIX backslashes and leading/trailing whitespace.

- 9e6a0a5: `nifra build`, `nifra dev` and `buildClient`/`buildServer` print each bundler error with its file, line and column and the source line, where they printed the message alone. The message that `buildServer` throws without a client entry now names the `client` option.
- 9dbb277: `nifra upgrade 5.5.0` pins every Nifra package to 5.5.0 and an app's `react-server-dom-webpack` to 19.3.1, and its notes list what an app or a client sees differently after the upgrade.
- 10a7854: `nifra verify` prints a line on stderr as each gate starts and finishes, with the gate's time, and the summary shows each gate's time and the total. A long run shows which gate it is on, and a slow gate can be found. The JSON result (`--json`, the `nifra_verify` MCP tool) gains `durationMs` on each gate that ran and on the result.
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
- Updated dependencies [98347c2]
- Updated dependencies [9fd49ec]
- Updated dependencies [61113d8]
- Updated dependencies [506a387]
- Updated dependencies [9e6a0a5]
- Updated dependencies [389e1b6]
- Updated dependencies [662afb0]
- Updated dependencies [a11fe77]
- Updated dependencies [fa5b67c]
- Updated dependencies [9e6a0a5]
  - @nifrajs/web@5.5.0
  - @nifrajs/core@5.5.0
  - @nifrajs/mcp-db@5.5.0
  - @nifrajs/client@5.5.0
  - @nifrajs/i18n@5.5.0
  - @nifrajs/mcp@5.5.0
  - @nifrajs/schema@5.5.0
  - @nifrajs/testing@5.5.0
  - @nifrajs/agent-review@5.5.0
  - @nifrajs/runner@5.5.0

## 5.4.0

### Patch Changes

- 19e16be: `nifra upgrade 5.4.0` prints what changes for a 5.3 app: a `node` build needs the adapter of the same release, static files carry content `ETag`s and drop `Last-Modified` for copied mtimes, the Deno entry answers validators, and `@nifrajs/node`'s `static` reader changes its types, ranges and link answers.
- Updated dependencies [e7d43ca]
- Updated dependencies [5183c00]
- Updated dependencies [01b97ec]
- Updated dependencies [e589893]
- Updated dependencies [ff66db6]
- Updated dependencies [02ac072]
- Updated dependencies [529f8d2]
  - @nifrajs/web@5.4.0
  - @nifrajs/core@5.4.0
  - @nifrajs/client@5.4.0
  - @nifrajs/i18n@5.4.0
  - @nifrajs/mcp@5.4.0
  - @nifrajs/schema@5.4.0
  - @nifrajs/testing@5.4.0
  - @nifrajs/agent-review@5.4.0
  - @nifrajs/mcp-db@5.4.0
  - @nifrajs/runner@5.4.0

## 5.3.0

### Minor Changes

- 7ab9692: `nifra check` reports NF-C045, a warning, for a route added to a server as a statement of its own (`app.get("/x", h)` with its result unused) when that server is exported or read by `typeof`. The route is served, but `typeof app`, which the typed client reads, never includes it. `// nifra-expect NF-C045: <reason>` above the statement accepts a route kept off the type on purpose.
  
  The raw-`Response` advisory (NF-C007) and the static route scan read routes chained onto `createWebApp(...)` as well as `server(...)`. NF-C007 also counts a `Response` held in a local before it is returned, a handler's `c.json()` or `c.text()`, and a call to a function imported from a relative module that returns one, reported at each route that returns it.
- 2a429e6: `nifra build --target bun` and `--target node` prerender the routes that opt in (`export const prerender = true`, or `getStaticPaths`) into `_prerendered/` beside `server.js`. The server then answers those pages from their file instead of rendering them on every request.
  
  The file is served from the page route, so `use` middleware and every request hook still run first. A gate in front of a page still applies, and response hooks still add their headers. The page carries the `content-language` and Content-Security-Policy its build-time render produced. Loader headers and cookies are not sent, as for any prerendered page.
  
  These keep rendering on demand:
  - a request with a query string
  - a navigation data or server-component request
  - a draft-mode visitor
  - a page whose build-time render set a cookie, was `private` or `no-store`, or varied on a request header
  - every page of an app with a `nonce`, whose documents need a nonce minted per request.
  
  On Node, the SSR benchmark's prerendered catalog page is served about 2.1x (Svelte) to 2.6x (Vue) faster than rendering it on each request.
  
  New in `@nifrajs/web`:
  - `createWebApp({ prerenderedPages })`
  - `prerenderedPageReader`, which opens only the build's own files inside the directory and keeps each page in memory once read, up to 32 MiB by default
  - `PrerenderEntry.serveHeaders` on `prerenderRoutes` results.
  
  Prerendering now runs during these builds, so it loads every route module and runs the opted-in loaders at build time. Two effects:
  - If a route module cannot load there, the build warns and every page renders on demand, as before.
  - A secret in a prerendered page fails the build, as it does for `--target static`.
  
  The Vite pipeline, `deno`, and the edge targets are unchanged.

### Patch Changes

- 7ab9692: `nifra check` reports NF-C044, a warning, for a `createWebApp` call that passes a `clientEntry` and no `copyChunks` in an app with copy tables (`@nifrajs/i18n/copy`). A production client build moves the tables into one chunk per locale that a page loads from the `copyChunks` its server lists, so such a server fails on the first page that renders copy, while `nifra dev` (which never splits) and e2e pass. The finding names the server manifest the module already imports from, which exports `copyChunks`; `// nifra-expect NF-C044: <reason>` on the call accepts a server that never serves those pages. An app on TypeScript 7, whose build keeps tables whole, is not reported.
- 7ab9692: Add build-time schema compilation that emits typed static validators without runtime code generation. Generated modules preserve strict validation and structured issues while avoiding the schema builder and dynamic compiler in deployed bundles.
- 84acf41: A `nifra` server that takes SIGTERM or Ctrl+C waits for the warm worker it had to SIGKILL to exit before it ends, so the worker is gone when the server is, instead of lingering in the process table until its new parent reaps it.
  
  A schema whose property key, `format` name or custom kind holds a quote, backslash or line break, or whose literal holds a backslash or line break, now validates on the eval-free checker and is refused by build-time compilation. TypeBox splices that text into generated source unescaped, so a quote could end the string and run the rest as code.
  
  Prepare immutable route modules and layout chains in production while executing authorization gates and loaders for every request. Mutable manifests can disable module preparation with `cacheRouteModules: false`.
  
  Reduce output projection bookkeeping for uniform subtrees, reuse request-bound cache views, and record completed cache spans without allocating an active observation. Span parentage, sampling, redaction, exporter isolation, and capability enforcement remain intact.
  
  Keep custom start-only `ObservationLifecycle` implementations compatible. The factory returns the extended `RecordingObservationLifecycle` interface with the new `record` method.
  
  Mark the migration parser's TypeScript keyword-kind comparison as syntax, so the security check does not mistake it for a secret comparison.
- 7ab9692: `nifra upgrade 5.3.0` prints what changes for a 5.2 app: `status()` with a `number` code types `data` as its body, a plain return beside `status(200, ...)` unions the two bodies, NF-C045, NF-C044, the wider raw-`Response` advisory, and peer ranges left alone.
- 7ab9692: `nifra upgrade` leaves a `peerDependencies` range alone when it already admits the target, and raises one that excludes it keeping its operator (a strict `<` or `>` becomes `<=` or `>=`, so the raised range admits the target), even with `--exact`: a library's `">=3.1.0"` floor stays put instead of becoming `">=5.2.0"`. A peer range no longer sets the version an upgrade starts from either: that comes from the lowest version a dependency, devDependency or override pins, then the lowest installed, and a peer floor only when nothing else names one, so a library workspace whose devDependencies are already on the target's major no longer replays the recipes of the releases its peer floor names. `nifra check` (NF-D002) and `nifra doctor` no longer count a peer floor as a second version of nifra in the workspace.
- 3fa5688: `nifra mcp` no longer hangs at startup in a project whose bunfig preload keeps its process alive. The probes that tell which variables the project's `.env` files set ran the project's preloads and waited for the process to end; they now skip the project's bunfig, exit as soon as they have printed, and are bounded in time and output. A probe that still fails stops the server with an error naming the cause, instead of serving with values it cannot attribute.
- 37e1a14: Stopping a warm `nifra_run`/`nifra_render` worker now ends the processes the app started too. The worker was signalled alone, so a child process the backend spawned kept running after the worker exited (and after the MCP server closed). It now runs in its own process group, which gets SIGTERM and then SIGKILL after the grace period, and a terminal signal to the server reaches it.
- bb38d29: GraphQL documents whose fragments reach no field are refused before validation. Such a fragment reads zero on complexity, depth and field pairs, but graphql-js compares every pair of fragments a selection set spreads before it reports an unknown fragment or a cycle, so 64 KiB of `...A1 ...A2 ...` whose fragments each spread an unknown fragment, themselves or a shared cycle passed every limit and held the event loop for about 400 ms per request. A spread of an unknown fragment and a fragment cycle are now refused with graphql-js's message (without `locations`) before `validate()`, which answers that document in about 12 ms, parsing included. A new `maxFragmentComparisons` limit (default 100,000) counts the fragment comparisons validation would make, stopping once past the limit, so many valid fragments that each select a distinct field are bounded as well: 1,000 such spreads validated in 70 ms and 2,000 in 400 ms, and are now refused. The default admits a binary tree of 255 fragments. Set it on `respondGraphql`, `graphqlWebSocket` or `mountGraphql`, which shares it with its subscriptions.
- 14f3726: A process the project starts no longer outlives an MCP call that loaded it. The cold `nifra_run`, `nifra_render` and `nifra_ws` path, the isolated project child behind `nifra mcp`'s project tools and resources, the database tools and the hydration run now stop the child's process group once the child exits (SIGTERM, then SIGKILL after the grace period), as the warm worker already did. A helper that inherited the child's stderr also held the call open until its deadline (30 s for a cold run) or, for a project tool call, which has none, until the helper exited; the call now returns when the child does.
- da2694f: NF-C007 no longer reports a route the typed client still types. A handler that returns a plain value beside a raw `Response` (`if (!note) return c.json({ error }, 404); return note`) keeps `data` typed, because the client drops a bare `Response` from the union, and a route that declares `{ response: t.… }` is typed by its schema, as the advisory's own hint says. A handler whose returns are all a `Response`, or calls `nifra check` cannot see into, is still reported. The batteries starter checks clean again, and the ISR starter marks its built-file route.
- 4254ba6: `nifra upgrade` no longer writes a range that excludes the version it upgrades to. A strict bound kept its operator, so a peer `"<5.2.0"` became `"<5.3.0"` and a dependency `">5.2.0"` became `">5.3.0"`, both still refusing 5.3.0; they now become `"<=5.3.0"` and `">=5.3.0"`. An upper bound that already admits the target, such as `"<6.0.0"`, is left as written in every field; it was rewritten to `"<5.3.0"` and refused as a rollback, which blocked the whole upgrade.
- c145f2e: `nifra upgrade` rewrites a nested npm override only inside the object it sits in. A nifra package's `{ ".": "5.2.0" }` was replaced across the whole `overrides` field, so another package's `{ ".": "5.2.0" }` at the same version moved to the nifra target too, a version that package may not have.
- 86c6573: When `nifra mcp` takes SIGINT, SIGTERM or SIGHUP, it stops every child it runs in its own process group (warm workers, a hydration run, a `nifra check` typecheck), waits for each group to exit, sends SIGKILL to what is left after the kill grace period, and only then takes the signal. It took the signal at once, so a worker that catches SIGTERM, or a process it started that ignores it, outlived the server; a Ctrl+C in the terminal no longer reaches a child in its own group directly. A second signal while the children stop ends the server at once.
- 55b9a41: `destroy(c, session)` empties and detaches the session object it is passed. Committing that object later in the same request now starts a new session holding only what was set after the call. In store mode, that commit used to vanish against the revocation marker, so a flash message set after logout was lost without an error. In cookie mode, it signed the logged-out data, user id included, into a fresh cookie. The 5.3.0 upgrade notes say so.
- 5f240c4: A Pi turn whose provider refused its sign-in or API key now fails with `PI_AUTH_REQUIRED`, so a client can ask for a new login or key; any other failed model call stays `PI_MODEL_FAILED`. An expired OAuth login (`invalid_refresh_token`) or an incorrect API key used to report `PI_MODEL_FAILED` like an overloaded model. The 5.3.0 upgrade notes say so.
- Updated dependencies [7ab9692]
- Updated dependencies [7ab9692]
- Updated dependencies [0e1d03f]
- Updated dependencies [808bac8]
- Updated dependencies [605c246]
- Updated dependencies [271917a]
- Updated dependencies [d4bae56]
- Updated dependencies [007060d]
- Updated dependencies [48c9895]
- Updated dependencies [69dfb60]
- Updated dependencies [190ab39]
- Updated dependencies [605c246]
- Updated dependencies [13224fe]
- Updated dependencies [00c266e]
- Updated dependencies [7cf8df3]
- Updated dependencies [2a429e6]
  - @nifrajs/agent-review@5.3.0
  - @nifrajs/client@5.3.0
  - @nifrajs/core@5.3.0
  - @nifrajs/i18n@5.3.0
  - @nifrajs/mcp@5.3.0
  - @nifrajs/mcp-db@5.3.0
  - @nifrajs/runner@5.3.0
  - @nifrajs/schema@5.3.0
  - @nifrajs/testing@5.3.0
  - @nifrajs/web@5.3.0

## 5.2.1

### Patch Changes

- 604967f: `nifra check`'s NF-C035 accepts `// nifra-expect NF-C035: <reason>` on a `createWebApp` call, or on its `apiPrefix` line, for an app whose backend another server already serves where `nifra dev` does. The finding at the call says so, and for a call that passes no `apiPrefix` it adds that one there would give the backend a second path that skips that server's middleware.
- ec8080c: `nifra upgrade --write` no longer runs `nifra check` against packages its edits have not installed: that check read the release being left, so it could fail on a mix of versions or pass on the old one. While package.json pins or bun.lock entries it changed are not installed, or `node_modules` holds a nifra package at another version, it prints the install command (`bun install`, or `pnpm`, `yarn` or `npm install` by lockfile) and `nifra check` to run after it, and exits 0, so `nifra upgrade <version> --write && bun install` chains. `--json` reports `install` in place of `check`. The hook-scope diff waits for the install too: the report from before the edits is saved for `nifra routes --hooks --since`.
- @nifrajs/agent-review@5.2.1
  - @nifrajs/client@5.2.1
  - @nifrajs/core@5.2.1
  - @nifrajs/i18n@5.2.1
  - @nifrajs/mcp@5.2.1
  - @nifrajs/mcp-db@5.2.1
  - @nifrajs/runner@5.2.1
  - @nifrajs/schema@5.2.1
  - @nifrajs/testing@5.2.1
  - @nifrajs/web@5.2.1

## 5.2.0

### Minor Changes

- 3860e98: `nifra check` (NF-C039) reads a contract imported from a workspace package, such as `@team/contracts/contract`, through that package's `exports`: subpaths, `*` patterns, and the `bun`, `import` and `default` conditions, plus `types` when it names a TypeScript source. A package linked from outside every `node_modules` counts as the workspace's; one installed from a registry is never read. The scan also follows `export * from` and `export { x } from` re-exports on the way to the contract, and reads a `...operations` spread of another operations object where that object is written. When the contract still cannot be read, the warning names the package and why.
- 0082cc0: `nifra explain NF-C007` (and `nifra_explain` given a code as its `error`) answers a `nifra check` rule code from the catalog: its title, the review check it reports under, what it reports and why it matters, the fix, the command that applies or starts it when there is one, and its docs page. An unknown or retired code is refused with exit 1 instead of being explained as an unhandled error.
- 744d3ba: `nifra migrate layout` lists a moved path that a JS or TS module names only in comments as a follow-up, not an issue, so it no longer fails the run. A mention in code or a string, or in a non-JS tooling file, is still an issue. `followUps[].command` is now optional: a comment to update has no command.
- a040478: `nifra doctor` and `nifra check` (NF-D003) report a `file:` dependency whose recorded dependencies in `bun.lock` differ from what its `package.json` declares now. Bun records them once and never reads that `package.json` again, even under `bun install --force`, so it keeps installing the recorded versions beside the declared ones. The fix is `bun update <package>`. `nifra upgrade` reads the lock against the manifests it is about to write: a dry run lists the entries it would leave stale, and `--write` drops them so the next `bun install` records them again. A lock not laid out one entry per line is left alone and the `bun update` is named instead. The mixed-versions advisory (NF-D002) also counts an exact nifra pin such an entry records.
- d66ba12: `nifra init-agents --sync-mcp` and `nifra upgrade --write`, run in a workspace member, also re-pin the MCP launch in the directories above it, up to the repository root: a root `.mcp.json` that launches `mcp app` is the member's to re-pin. A file is rewritten only when every nifra launch in it serves that member, resolved the way `nifra mcp` resolves it; a file that also launches another project, holds a pin no launch accounts for, or is a symlink is reported and left alone. Outside a repository nothing above the project is read.
- 5edd0ba: `nifra upgrade` stops before writing anything when a `link:` or `file:` dependency outside the project installs its own `@nifrajs/*` at a version other than the target. Its imports resolve from its own `node_modules`, so after the upgrade a `server()` it builds could no longer be merged into the app, and that only failed at the first `merge()`. The refusal names each linked repository, its versions and the commands that upgrade it; `--allow-linked-skew` upgrades the project anyway. A dry run prints the plan with the same blocker and exits non-zero. A linked copy that resolves back into the project follows its install and does not count.
  
  `merge()` given a server from another loaded copy of `@nifrajs/core` names every copy in its error, this one first, with the version of each copy that has built a `server()`, and says how to collapse them. With one copy loaded the message is unchanged. Copies older than this release are named by path alone, and a production build keeps the short message.
- df0fbb3: A project that declares `@nifrajs/cli` now launches its MCP server as `bunx @nifrajs/cli mcp`, with no version pin. `bunx` runs the CLI the project installs, so the server moves with every upgrade and the launch never goes stale. New scaffolds and `nifra init-agents` write this form. `nifra init-agents --sync-mcp` and `nifra upgrade --write` drop an existing pin in such a project, and `nifra doctor` points out a pin that is left. A project that does not declare the CLI keeps the exact-version pin, since an unpinned `bunx` there would run a cached `latest`. A launch in a workspace root's files stays pinned too, because the root need not hold the CLI's bin. `create-nifra/agent-files`: `mcpConfig(pin?)`, `mcpJson(pin?)` and `agentsMcpSection(pin?)` take an optional pin. `MCP_CONFIG` is now the unpinned config a scaffold writes.
- 000b4cb: `nifra check` reports NF-C043, a warning, for a `merge()` whose server authenticates none of its routes while the server it is merged into authenticates its own with `authenticate()` or an auth plugin that records `authenticated` for the routes after it. A merged route keeps the hooks of the server that declared it, so that authentication never runs for it. A merged server that authenticates any route of its own is not reported. `// nifra-expect NF-C043: <reason>` on the merge line accepts a module that is public on purpose. The rule reads the app `nifra.assurance.ts` loads.
  
  `@nifrajs/core/reflection` exports `reflectMergeAuthGaps(app)`, the record behind the rule, collected by a development load.
- 6082ba5: Capability provenance now also starts from the module that registered each route. While the CLI loads `nifra.assurance.ts`, a development load records the `file:line:col` of each route registration through every `group()` and `merge()`, and `reflectRouteSites()` from `@nifrajs/core/reflection` returns it. The walk adds that module to the ones the static text scan finds, so a route with a computed path, or on a server a helper builds, is covered without `provenance.routeModules`. Recording happens only with `NIFRA_ROUTE_SITES=1` outside production, and a production build carries none of it. The sites stay out of `reflectRoutes()`, so no absolute path reaches a written artifact.
- ed13e36: `nifra upgrade` carries a 5.1.0 recipe, so an upgrade across 5.1.0 prints what can change for an app: merged routes recompiled under the parent's response contract and effect ledger, cross-site form posts refused with `403`, and `clientIp.trustedHops` with no socket peer. `nifra upgrade --list` prints the notes of every release after the version the project declares, and `--json` carries `installed` and every version's `notes`.
  
  `reflectHooks` (and so `nifra routes --hooks`, and the hook-scope diff `nifra upgrade` saves) lists the runtimes a route resolved at registration beside its hooks: `responseContract` named by its mode, `effectLedger` and `idempotency`, each with the site `route`. A merged route that gains a parent's contract on upgrade now shows up in `nifra routes --hooks --since`.
  
  The release gate fails a minor or major release that has no upgrade recipe of its own.
- 7ad66f5: NF-C035 also reads app modules that call `createWebApp` from `@nifrajs/web` themselves. A call that mounts a backend (`api`) with no `apiPrefix`, or with a string different from the `apiPrefix` `nifra dev` reads from the framework config, is reported at the call with both values: production then serves the backend somewhere `nifra dev`, end-to-end runs under it and the rest of `nifra check` never exercised. An `apiPrefix` imported from `backend/framework.ts` or `nifra.config.ts` matches by construction; options built from a spread or a variable, or a value the scan cannot read, are not reported.
- 281a48e: `nifra i18n check` checks copy tables: when the entry exports a `copy` from `defineCopy()` (with or without `catalogs`), it finds that definition's tables across the project's source, turns them into a catalog per locale and runs every catalog check on them, reporting each table at its `file:line`. Two tables with one id, an id that nests under another, and a table key that a catalog also uses are errors; a table or registry it cannot read statically is a warning that says why.
- 1d20d1f: `checkCatalogs()` catches partly translated text. In a locale that does not write in Latin, `latin-share` reports a message of at least `minWords` (6) words whose share of Latin-script words is above `maxLatinShare` (0.6), with words split by `Intl.Segmenter` so Japanese and Thai count too; `latinWords` lists the brands and units a translation keeps. Each such locale's coverage row carries its `latinShare`, with a warning above `maxLocaleLatinShare` (0.1). `volume` reports a default message of at least `minVolumeGraphemes` (80) graphemes translated to under `minVolumeRatio` (0.32) of its length, a summary rather than a translation; Han scripts are left out of it. `rules` adds an app's own checks, run on every message of every locale and reported as `custom:<code>`, which `ignore` takes. `nifra i18n check` reads these options from the entry's `check` export and shows each locale's Latin share.
- 1d20d1f: An app registers its locale routing once: `export const i18n = urls` (the router `defineI18nRouting()` returns) from `backend/framework.ts`, which `nifra dev`, `nifra build` and the generated server entry pass to `createWebApp({ i18n })`. Every document then takes `<html lang dir>` from the registry's `documentMeta(localeOf(path))` unless the route's meta sets `lang`, on a hard load and after each client navigation, and carries `Content-Language`. Each adapter's new `useLocale()` returns the page's locale key, and `<I18nProvider>` formats in the page's locale when no `locale` is passed, with no loader handing either over. A route under a `[lang]` or `[[lang]]` directory runs `matchSegment()` before any middleware: an unserved locale, or a page missing from it, is a 404 through the app's `_404`, and a non-canonical prefix such as `/en/x` with an unprefixed default is a 308 to `/x`.
- 1ebc48a: `nifra check` typechecks every project `tsconfig.json` references, each as its own program, so a solution-style tsconfig (`"files": []` plus `references`) no longer passes having read nothing. A project whose code is split across sibling configs names them in `nifra.check.json` as `"tsconfigs": ["tsconfig.json", "tsconfig.server.json"]`; the list replaces the default, is echoed in the human, JSON and MCP results, and a listed config that does not exist fails the typecheck. The zone coverage check reads the union of the programs, and an error two programs both report is shown once.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- ac65b5c: `nifra doctor` prints its full report again: the bundler, the dependency scan scope, production readiness, each undeclared import and duplicate install with its fix, and the advisories (a CLI that differs from the project's nifra, mixed nifra versions, stale `file:` entries in `bun.lock`, stale MCP pins). It had printed only whether it passed, while `--json` and the MCP tool carried the detail.
- 426cbcd: `nifra check` reports a raw `Response` return (NF-C007) only inside a route handler: a function passed to `.get("/path", …)` and the other method registrations, a function value of an `implement(contract, {...})` map, a local function either one names, and a local function a handler returns a call to. A helper that returns a `Response` for an auth stage's `rejected`, or any other function no route registers, is no longer flagged. A handler registered from data, such as a loop over route objects, is not followed.
- 3edee08: `nifra verify --release` runs a `site` gate, `bun run check:site`, after `sitemap`. A project without that script reports the gate as undeclared, as it does for the other repository gates.
- a3e6c9f: `nifra upgrade 5.2.0` prints what changes for a 5.1 app: closed header schemas read only declared names, `extra: "strip"` projects tagged unions, the development hook audit reports more ordering mistakes (and throws on them under `unusedScopedHooks: "error"`), NF-C043, the wider capability walk, the unpinned MCP launch and the linked-repository refusal.
- b9e7c6b: The Bun production build (`buildClient`, `buildServer`, `nifra build`) and the `nifra dev --bun` client expand `import.meta.glob` the way Vite does, through the new `importGlobPlugin` in `@nifrajs/web/build`. A literal pattern, or an array of them, starting with `./`, `../` or `/` (the app root) with `!` exclusions becomes an object keyed as Vite keys it, of lazy `() => import(...)` loaders or, with `eager: true`, the modules themselves; `import: "default"` (or a name) picks one export, and `typeof import.meta.glob` reads `"function"`. A mention in a comment, a string or JSX text is left as written. A computed pattern, an alias or another option fails the build naming the file and line, and a client bundle that still calls `import.meta.glob` (a module another plugin loaded first) is refused instead of shipping a glob that loads nothing.
- 9b7a0b4: Capability provenance (`nifra check` NF-C014, `nifra assure`) walks each installed package's import closure once per run, under its own 5000-module budget, instead of once per route inside the route's 500-module budget. A dependency with hundreds of data modules, such as a validation library's locale tables, no longer truncates every route that imports it, and its imports are still read: a forbidden effect import anywhere in the package is reported for each route that reaches it. A package past its own budget still fails closed, naming the package entry.
- ddca15d: `nifra migrate layout` reads `import.meta.glob`: the files a literal pattern loads count as imports of the module that loads them, so they move with it, and each pattern is checked after the moves. One whose files moved together into another folder is re-pointed there (`!` exclusions included); one whose files no longer sit under one folder, or a computed pattern, is reported instead of silently matching nothing.
- 0afa2b4: `nifra migrate layout` follows a top-level `const dir = import.meta.dir` (or `import.meta.dirname`, `__dirname`) the way it follows the expression itself: `resolve(dir, "src/x.tsx")`, `join(dir, ...)`, `dir + "/x"` and `` `${dir}/x` `` are re-pointed when the file they name moves, in a module that moves and in one that stays, such as a root build script. A name the file also declares elsewhere is left alone and reported.
- 46ffd25: `nifra migrate layout` rewrites the moved files the app's own `package.json` names by exact path in `main`, `module`, `types`, `browser`, `source`, `bin`, `exports`, `imports`, `files` and `scripts`, keeping a written `./`, and lists the change under `tooling`. A value with a `*` outside `scripts` is a pattern over a folder and stays, as do `"//"` note keys; the path scan still reports what stays.
- a56a67d: `nifra migrate layout` re-points the paths a moved shell script builds from its own folder: `$(dirname "$0")/..`, `$(dirname "${BASH_SOURCE[0]}")/../..` and `${0%/*}/x.sh` name the same place from the script's new folder. A script that uses its folder with no literal path after it, such as `$(cd "$(dirname "$0")" && pwd)`, is reported as an issue to check by hand.
- 288d68f: `nifra migrate layout` lists every line where a workspace sibling names a moved app file, not only the first. A sibling that names the path in code is an issue whose message gives each code line and any comment lines beside them; a sibling that names it only in comments is a follow-up, as a comment inside the app already is.
- 8f125db: With both `nifra.config.ts` and `backend/framework.ts`, `nifra dev` (Vite and Bun pipelines) and `nifra build` take `publicEnvPrefix` from `backend/framework.ts` when `nifra.config.ts` leaves it unset, as they already did for the server options. `nifra check` reads `nifra.config.ts` first, so every command draws the browser environment line from the same value. A `publicEnvPrefix` that is not a string is refused at load, naming the file.
- 2aa2fb0: `nifra upgrade` from 3.x names two 4.0 changes that show up in tests and tooling rather than in pages: page data arrives in one `<script type="application/json" id="__nifra-handover">` (read it through `HANDOVER_ID`) instead of a script assigning `window.__NIFRA_DATA__`, and `x-nifra-isr-revalidate` / `x-nifra-isr-tags` are set only under a cache wrapper such as `withISR`. The 5.0 migration guide lists both, and covers an app that strips `/api` in its own `Proxy` or `fetch` wrapper: replace it with `apiStrip`, and serve any other prefix it handled through `mounts`.
- 5479750: `tablesToCatalogs()` builds every catalog and nested block with a null prototype, so a copy table id segment or a locale key named `__proto__` is an ordinary entry and never reaches `Object.prototype`. The copy scanner substitutes a tsconfig `paths` match into its target as written, so a `$&` in an import path stays literal. `nifra upgrade` prints a linked repository's path with forward slashes on every platform, in the blocker line and in the `cd` command it suggests.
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
  - @nifrajs/agent-review@5.2.0
  - @nifrajs/client@5.2.0
  - @nifrajs/core@5.2.0
  - @nifrajs/i18n@5.2.0
  - @nifrajs/mcp@5.2.0
  - @nifrajs/mcp-db@5.2.0
  - @nifrajs/runner@5.2.0
  - @nifrajs/schema@5.2.0
  - @nifrajs/testing@5.2.0
  - @nifrajs/web@5.2.0

## 5.1.0

### Minor Changes

- 2a0a5d3: `nifra explain` brings the `nifra_explain` MCP tool to the command line: `nifra explain "<message>" --stack "<stack>"` prints the diagnostic code, the frame in the app's source with its codeframe, and the cause and fix when nifra recognises the error; with no message it explains the running dev server's latest error. `--json` prints the diagnostic, and the command exits `2` when there is nothing to explain.
- b276c67: `nifra assure --bundle` (and `--strict`) carries an `assurance` gate. Route-assurance findings fail it; before, the bundle never evaluated the route policy, so a failing policy could still come back green. A declared response or error schema that no `responseContract()` enforces is a warning there, so `--strict` refuses a green verdict while any route is typed-only or warn-only.
  
  `nifra levels` names the typed-only routes and says where the plugin has to go: on the server that registers them, before them. When `responseContract()` already covers other routes, the reason says so, instead of advising an install that has already happened. It also prints the baseline rule that makes L1 require enforcement.
  
  The static route scan follows one import hop: a module that builds its server with a local helper (`newServer().get(...)`, where `newServer` comes from a project file that calls `server()`) is read as a backend. A route that still has no static provenance coverage now says why: which file appears to register it on a server the scan cannot identify, or that no file registers it with a readable path. Either way the reason points at `capabilities.provenance.routeModules`.
- 513ec28: `nifra migrate layout --zones` keeps every module the layout would move into `frontend/`, `backend/` or `shared/` where it is and lists it in the app's `"nifra": { "zones": ... }` instead: the widest folder whose files all belong to one side, or the file itself where its folder holds both. A data file a zone imports is listed the same way instead of being reported. Route files are still split, the root `backend.ts` and `framework.ts` still move, and a second run lists nothing new.
- 2a0a5d3: `nifra schemas --check` exits `1` when a loader or action has no output schema, a generated one is stale, or a draft admits any value, for CI. A value typed `any` or `unknown` still drafts as `t.json()`; `nifra schemas` and `nifra migrate layout` now list each such path, and NF-C030 warns on the line in a generated schema. A drafted union no longer adds `t.optional(t.null())` for the keys only other branches declare.
- e8c482a: `nifra check` reports NF-C042, a warning, for a layout loader that refuses access in its own body (`redirect()`, `statusPage(401)` or `statusPage(403)`, or `new Response(...)`) when the layout does not export `gate = true` and has no `middleware`. A client navigation that keeps the layout skips that loader, and an action below it runs without it, so the check does not protect the pages under it. A refusal inside a helper the loader calls is not seen; the development warning in `@nifrajs/web` catches that case when it runs.

### Patch Changes

- 30c2a6e: With both `nifra.config.ts` and `backend/framework.ts`, every command takes `apiPrefix`, `apiStrip`, `mounts`, `csp`, `nonce`, `serverComponents` and `use` from `backend/framework.ts` when `nifra.config.ts` leaves them unset, and validates them there. Before, `nifra dev` loaded only `nifra.config.ts` and the server entry `nifra build` generates imported only the options it set, so an `apiPrefix` set in `backend/framework.ts` alone served the backend nowhere over HTTP. NF-C035 reads the same merged value, reports a missing `apiPrefix` as a warning instead of information, and `nifra fix --code NF-C035` adds the mount to `backend/framework.ts`. A new site scaffold states `export const apiPrefix = ""` in `backend/framework.ts`, so it starts without the warning.
- 2a0a5d3: `nifra check` reports a route, layout, error, not-found, status or loading `.tsx`/`.jsx` that exports `loader`, `action`, `middleware` or another server-only name as NF-C041, an error, matching the build and the server, which already refuse it. `nifra fix --code NF-C041` moves the export and the code only it uses into the route's `.backend.ts`, merging with the one that exists. `nifra fix --code NF-C038` now runs the layout migration it names; its recipe was missing, so the fix did nothing.
- bab2b2e: NF-S001 (a gate whose catch block fails open) is a warning, not an error, in browser code proven to belong to a nifra web app (a route's page, `frontend/`), the same proof NF-S002 already uses: a check that fails open in the browser grants nothing the server does not check again. Backend, shared, API-only and unclassified files still fail the check, a `// nifra-expect NF-S001: <reason>` comment still makes the finding information, and the retired `@nifra-gate-reviewed` marker still silences nothing.
- 2a0a5d3: NF-S001 accepts more ways a gate's `catch` denies. A returned object whose `ok`, `allowed`, `authorized`, `authenticated`, `valid`, `success` or `granted` field is `false` is a denial, and so is an `authenticate…` function returning `null`, `undefined` or nothing. A `check…`/`verify…`/`ensure…`/`validate…` name is a gate only when the security word ends the name or a word in it, so `validateTokenizer`, `checkAccessibility` and `validateOriginalUrl` are no longer gates while `checkPermissions` and `verifySignatures` still are.
- 13d64c1: `nifra migrate layout` rewrites an alias import of a moved module as a relative path when no target of that alias covers the new location (`"@/*": ["./src/*"]` cannot name `frontend/src/`), instead of leaving it as written. Every rewritten specifier, aliased or relative, is checked to resolve to its module in the layout the migration leaves, and one that does not is reported. An alias with a `?query` suffix resolves and keeps its suffix, a package.json `#import` keeps its leading `#`, and an import of a moved route export through an alias that cannot name the backend half is pointed at it by a relative path.
- 83ab40c: `nifra migrate layout` reads a config module path built with `resolve`/`join` from `node:path` on the config's own folder (`import.meta.dir`, `import.meta.dirname`, `__dirname`), or with `fileURLToPath(new URL(..., import.meta.url))`, as an entry, and re-points it when its module moves; `nifra check` reads `clientModule` the same way for NF-C028. A moved file's own-folder path is re-pointed even when the file itself stays. A test moves with the subject beside it (`x.test.ts` next to `x.ts`, or in `__tests__/`), with its `__snapshots__` file, instead of zoning on its own imports; one whose subjects land in different folders stays and is reported. Every `tsconfig*.json` at the app root keeps each file in, or out of, its program as before: an entry naming a moved file follows it, a folder or glob gains its twin under the zone folder (`src` -> `frontend/src`) where adding the whole zone folder would take in files it left out, and an excluded folder gains its twin in `exclude`. A sibling package in the same workspace that names a moved file, by a relative import or a path string, is reported; the migration never edits files outside the app.
- 2a0a5d3: `nifra migrate layout` keeps the `/api` mount 3.x and 4.x made by default: moving a root `backend.ts` adds `export const apiPrefix = "/api"` to the framework config unless one is set. A folder whose imported files all go to one zone now moves whole, so files nothing imports yet stay beside their folder instead of being left behind; a file using `node:` or `bun:` never follows its folder into `frontend/` or `shared/`, and a nested package stops the move. A missing output schema on a backend half the run did not write is listed under `next` (`followUps` with `--json`) with the `nifra schemas --write` command and no longer makes the command exit `1`.
- 2846361: `nifra migrate layout` drafts the missing `loaderOutput`/`actionOutput` of each backend half it writes from the function's return type, read from the layout as planned, so the dry run lists the drafts (`schemas` in the result) and `--write` writes them with the `nifra:generated` line. A half where no draft can be written (an unreadable type, `t` or the schema name already bound) is reported with the reason. NF-C030 now carries a fix: `nifra fix --code NF-C030` drafts only the declaration the finding names, the same draft `nifra schemas --write` writes, and leaves every other schema in the file as it is. A draft's marker line asks the author to review what the browser may see, and `nifra schemas` lists the returned fields a draft leaves out (credential-like names, values that are not JSON). TypeScript 7 reads a file that is not on disk yet under the root as the caller spells it.
- bb9e858: `nifra migrate layout` splits a route more cleanly. A local `export { X }` or `export { X as Y }` counts as a read of `X` by the half that keeps that export, so the page keeps the import it re-exports and an export list shared with `loader` gives each half only its own names. An import a half reads only in types becomes `import type` (always in the backend half, and in the page where the split narrowed the import), so neither bundler loads the module for it and `nifra check` sees no zone edge. Constant data both halves read (literals, arrays and objects of them, `Object.keys`-style reads, and the types they need) moves once to a `x.shared.ts` beside the route, which both halves import and the page re-exports from; data that changes, runs code or reads an import is still copied into each half, and the report says why. An `import()` of a split route read only for moved exports (`(await import(x)).loader`, a destructuring, or a variable used only as `mod.loader`) loads the backend half instead.
- 5372e3a: A package's own `"nifra": { "environment": ... }` may give each export entry its own side: `{ ".": "backend", "./react": "frontend", "./schema": "library" }`. An import is judged by the entry it names, the exact subpath first and then the most specific `*` pattern, so two entries backed by one file keep their own sides; importing an entry the map leaves out is an error, as is a key or side the map cannot use. A file reached by path alone, through a relative or aliased deep import, takes the side of every mapped entry that reaches it through the package's own imports under any export condition, and a file no mapped entry reaches is an error. An import that binds only types (`import type`, `export type`, or a `{ }` list of `type` specifiers) grants no ownership, so a backend file a frontend entry only types against stays backend. The Bun and Vite client and server builds, both dev servers, `nifra check` (NF-C028 and NF-C004) and the editor plugin apply the same rules. The Vite builds record the specifier behind each such import, since Rollup keeps only the resolved file. `classify(file, specifier)` on a zone classifier takes the import as written, and `declaredSide(environment, specifier)` reads one declaration. A package-wide string and the app's `"zones": { "packages": ... }` defaults behave as before, and a package's own declaration outranks them. A third-party package's side is read from its root manifest, past a nested `package.json` such as `dist/esm/package.json`.
- 2a0a5d3: With `apiPrefix` set and `apiStrip` off, the backend sees each request's full path, so a route registered outside the prefix is reachable only in-process through `ctx.api`. `nifra routes` marks such a route `in-process only` (`inProcessOnly` with `--json`), and `nifra dev` and `nifra build` warn about them.
- c1beda1: `nifra check` decides which imports load a module the way the compiler emits them. An import whose named specifiers are all `type` (`import { type X } from "./x"`) is no zone edge (NF-C028), as it already was no server-only edge (NF-C004), unless the file's tsconfig sets `verbatimModuleSyntax`, under which it is emitted as `import {} from "./x"` and both rules check it. An import with a default binding (`import x, { type Y } from "./x"`) and an explicit `import {} from "./x"` or `export {} from "./x"` load their module and are checked by both rules.
- 0950139: `nifra upgrade --write` moves the MCP launch pin in `.mcp.json`, `.cursor/mcp.json`, `CLAUDE.md` and the `## MCP server` section of `AGENTS.md` to the target version, the same edit `nifra init-agents --sync-mcp` makes, and the dry run lists each one. A symlinked file or folder is left alone. Other versions pinned in `CLAUDE.md` and `AGENTS.md` are listed with their line, alongside the Dockerfiles, CI workflows and other lockfiles the upgrade already lists.
- 2a0a5d3: NF-D002 ignores an installed nifra package that neither the workspace nor an installed nifra package declares, such as a leftover `create-nifra`, and groups the installs it reports by version and location (`5 packages at 4.0.2 under <dir> (@nifrajs/cli, @nifrajs/client, @nifrajs/core and 2 more)`) instead of listing every package on one line.
- 40df00d: `nifra check` (and MCP `nifra_check`) reports contract drift when every route schema the contract lock recorded has been removed. It used to see that no route declares a schema now, answer with only the "trust manifest is vacuous" note, and pass while `nifra contracts check` failed. The note now appears only when the lock and the routes agree.
- 347a882: `nifra fix` with no `--code` no longer rewrites `contracts.lock.json` or migrates the project layout. Both accept a change a person should review first, so a bare `nifra fix` lists them under `skipped` with the command that applies each; `nifra fix --code NF-K001` still re-snapshots the lock.
- badfd1e: `nifra review --diff` run from an app inside a larger repository (`apps/web` in a monorepo) now reviews the app's changed files. Git listed changed tracked files relative to the repository root while findings are relative to the app, so a new error in a changed file was counted out of scope and the review passed.
- 02ba421: `nifra check` (and `nifra_check`) now fails when the directory has TypeScript sources but no `tsconfig.json`, with a `typecheck` error that says the gate did not run and how to add one, as it already did for a `tsconfig.json` with no `typescript` install. Before, the typecheck was reported as skipped and the check passed, so a project with type errors and no tsconfig got a green check. A project with only JavaScript (and declaration files) still skips the typecheck and passes.
- 5a5dbaf: `nifra dev`, `nifra build` and `nifra start` now read `--flag=value` as well as `--flag value` (`nifra build --target=vercel` builds for Vercel), and refuse an unknown flag, a stray argument or a flag missing its value with exit code 1 instead of ignoring it. Before, `nifra build --target=vercel` or a mistyped `--targt vercel` built the default target and exited 0. `--help` after one of these commands now prints the usage instead of starting the command.
- 6db673f: `nifra build`, `nifra sdk` and `nifra upgrade --write` now exit once they finish, even when the app they imported keeps the process alive (a database or Redis client, an interval). nifra waits two seconds, says on stderr what is holding the process, and exits with the command's own exit code, as the read-only commands such as `nifra routes` already did. Before, these commands finished their work and then never exited, so a CI step or script running them hung.
- 346fddb: A command run with `--json` that stops on an error (`nifra routes --json` outside a project, an unknown option, an exception the command throws) now prints `{ "ok": false, "error": "<message>" }` on stdout, beside the message on stderr and the same nonzero exit code. Before, stdout stayed empty, so a script or agent parsing it got a JSON parse error instead of the reason.
- 1a4a7a3: A cancelled or timed-out `nifra_run`, `nifra_render` or `nifra_ws` call, a replaced warm worker, and a cancelled or timed-out `nifra_hydrate` run now end even when the app catches SIGTERM. The child gets SIGTERM, then SIGKILL two seconds later, as `nifra_test` already did. Before, an app with a SIGTERM handler and a request that never answered kept the tool call waiting forever and left the process running after the MCP server moved on.
- 9176f43: The MCP tools, `nifra fix` and `nifra review` now refuse a project path that is a dangling symlink pointing outside the project, such as an `api-snapshot.json` linked to a file that does not exist yet elsewhere. Before, the containment check walked up to the link's existing parent, found it inside the project and allowed the path, so a write through the link created the file outside the project. A dangling link whose target is inside the project still works and resolves to that target.
- 7dae126: When `nifra mcp` hands the session to the project's own `@nifrajs/cli` (the project installs another release), that CLI now runs with no `.env` files loaded, the same as the server itself. Before, the hand-off started the project's `node_modules/.bin/nifra` shim, whose Bun loaded the project's `.env`, and the inherited marker then told that CLI the values were already gone, so the project's secrets stayed inside the MCP process. The hand-off now runs the script the package's `bin` names with `bun --no-env-file`.
- 1747473: `nifra mcp` now answers `initialize` (and `ping`) straight away while the app loads in the background, and a monorepo's apps load side by side. Before, the server read the app's declared tools before it answered anything, one app after another, so a backend whose import awaited a database connection held up the handshake for as long as the import took (up to 30 seconds per app), and an MCP client could give up on the server. Tool, resource and prompt calls still wait for the app as before.
- 4ff8188: `nifra migrate --from tailwind --to stylex --write` now places its StyleX import and `create()` block after the file's directives and imports even when comments sit around them. Before, a comment above `"use client"` put the block above the directive, so the file lost its client boundary, and a trailing `// comment` on the last import pushed the block to the end of the file, so the module threw a ReferenceError when it loaded.
- fc0eba0: The release verification runner, started as a script (`bun packages/cli/src/release-verification.ts`, which the nifra repository's `bun run verify` and `bun run check:release` use), now fails a gate whose `package.json` script is missing and skips the gates after it, with the missing script named in the fix. Before, the gate was reported as `undeclared` and the run still passed, so renaming a script silently dropped its gate from the release check. `nifra verify` and the `nifra_verify` MCP tool keep reporting such a gate as `undeclared` for a project that does not declare the nifra repository's scripts.
- 62bce1c: On Windows, `nifra fix`, `nifra review --sarif` and the other project path checks accept a project whose directory path has an 8.3 short name in it (such as `C:\Users\RUNNER~1`). The dangling-symlink check in this release (9176f43) compared the project root and the path through two canonicalizers, one that expands short names and one that keeps them, so every path in such a project read as outside it. Both sides now go through the same one.
- 03e8ebe: `nifra verify --release` runs the library test suites once. Its `coverage` gate already fails on any failing test, so the release plan no longer has a separate `tests` gate. A new `rest-tests` gate runs `bun run test:rest`, the suites the coverage run leaves out. The default plan (`nifra verify`) still runs `tests`.
- Updated dependencies [78b2a04]
- Updated dependencies [638efe5]
- Updated dependencies [2a0a5d3]
- Updated dependencies [abb4354]
- Updated dependencies [5372e3a]
- Updated dependencies [b276c67]
- Updated dependencies [50d510f]
- Updated dependencies [29d6649]
- Updated dependencies [2a0a5d3]
- Updated dependencies [72e1b4b]
- Updated dependencies [7bb8a67]
- Updated dependencies [513ec28]
  - @nifrajs/web@5.1.0
  - @nifrajs/agent-review@5.1.0
  - @nifrajs/mcp@5.1.0
  - @nifrajs/mcp-db@5.1.0
  - @nifrajs/testing@5.1.0
  - @nifrajs/core@5.1.0
  - @nifrajs/runner@5.1.0
  - @nifrajs/client@5.1.0
  - @nifrajs/i18n@5.1.0
  - @nifrajs/schema@5.1.0

## 5.0.0

### Major Changes

- 3db36b3: `createWebApp` serves `api` over HTTP only at the `apiPrefix` it is given; without one the backend is loader-only (`ctx.api`) and a request under `/api` reaches page routing. 4.x mounted it at `/api` by default. `nifra dev`, `nifra build`, `nifra routes` and the page-under-mount check (NF-C027) follow the same rule for `backend/framework.ts`.

  `nifra check` reports a `backend/framework.ts` that sets no `apiPrefix` while `backend/app.ts` exports a backend (NF-C035, info), and `nifra fix --code NF-C035` adds `export const apiPrefix = "/api"` to keep the 4.x mount. Set `apiPrefix = ""` to state that the backend is loader-only.

- e7a275b: `nifra check` findings are silenced with one comment form: `// nifra-expect <code>: <reason>`, on the flagged line or anywhere in the comment block directly above it. It answers only the code it names. Every security finding (NF-S001 to NF-S006) and every error needs the reason; an advisory accepts the comment without one. The names `sql-dynamic` (NF-C006), `raw-response` (NF-C007), `reserved-segment` (NF-C018), `route-overlap` (NF-C024, NF-C025) and `param-modifier` (NF-C026) still work in place of the code, so `// nifra-expect route-overlap` now needs a reason too. A silenced security finding stays in the report as information, with the comment and its reason as evidence.

  `@nifra-gate-reviewed` silences nothing: the finding under it fails as any other and names the comment to write instead. `nifra upgrade 5.0.0` lists every such comment with the line it covered and never writes a reason.

- 58e27a5: `nifra check` fails with NF-C038 on an app still on the retired root layout: a root `backend.ts` or `framework.ts` in an app with `routes/` or a config, or, elsewhere, one that exports `backend` or `adapter`. No contract gate reads those files there, so the check no longer passes without running them. The finding names `nifra migrate layout`. A `backend.ts` module in a project that is not a routed app, and exports no `backend`, is no longer read as the retired layout by any command. NF-C035 no longer reports an API-only app, which has no page routing for `/api` to fall into.
- eeee88b: `nifra check` reports a non-constant-time secret comparison (NF-S002) as advisory only for browser code inside a nifra web app: a directory with `nifra.config.ts` or `backend/framework.ts`, or whose nearest package.json depends on `@nifrajs/web` or a `@nifrajs/web-*` adapter. A `routes/` or `frontend/` file anywhere else, such as in an API-only project or a package without a web dependency, is server code, so the comparison fails the check. `nifra fix --code NF-S002` rewrites exactly the comparisons the check reports.
- 15a3a66: Root status pages (`_404.tsx`, `_<status>.tsx`) and `_error.tsx` render inside the layouts above them with their loader data, and the server puts a status page's `meta` in the head. For an unmatched URL the root middleware and layout loaders run first; otherwise the page reuses the layout data the request already loaded. When those layouts cannot render it (a loader throws, a gate or the middleware refuses) a root status page renders alone and is not hydrated, and an `_error` renders inside its layouts without their data, with the same status. A page rendered with layout data is `private, no-store`, and a client navigation that lands on one loads the URL as a document. `export const inLayouts = false` renders a page the 4.x way and runs no layout loader for it.

  `createClientRouter` takes `layoutStatusRoutes`: status route ids whose page renders inside layouts, which a soft navigation loads as a document.

  `nifra check` reports a root status page that imports the root layout to wrap itself, since it now renders that layout twice (NF-C034, warning). The site templates' `_404` pages no longer wrap the layout.

- 3976f19: `nifra check` follows the imports the bundler follows when it checks zones (NF-C028) and server-only imports (NF-C004): relative paths, tsconfig `paths` and `baseUrl` (through `extends`, from the nearest `tsconfig.json` or `jsconfig.json`), and package.json `imports`. A route that reaches backend code or a file in no zone through `~/lib/x` or `#db` is reported as it is through `../lib/x`. The app's `clientModule` counts as browser code wherever it lives: a `clientModule` in no zone or in backend code is an NF-C028 error at the config line, and what it imports is checked like a route's imports. A file in no zone is followed into what it imports, so every file the build would refuse is reported, each at its own import.

### Minor Changes

- 78a639a: `"nifra": { "kind": "api" }` in package.json declares a project that serves no pages. `nifra check` reads it from the nearest package.json, statically, and there skips the checks that read zones (NF-C028 to NF-C033) and the server-only import check (NF-C004), and treats every file as server code for NF-S002. A directory with web config (`nifra.config.ts` exporting `adapter`, or `backend/framework.ts`) keeps its zone checks under the setting, and NF-C037 reports the clash as an error. A value other than `"api"` or `"web"` is an NF-C028 error naming the file. An NF-C028 or NF-C004 finding outside any web app now names the setting. Builds and dev servers do not read it.
- 503682a: A directory with `backend/app.ts` and no web config is read as an API-only app by `nifra routes`, `nifra context`, `nifra openapi` and `nifra mcp`. They load `backend/app.ts` alone, without an adapter. `nifra context` names the app API-only and lists no pages. `nifra routes --modes` says it has no page routes to read. The tools, resources and prompts the backend declares are listed by `nifra mcp`, and the `nifra://routes` and `nifra://openapi` resources answer. `nifra dev` and `nifra build` still need a web config; their error names the API-only reading when `backend/app.ts` exists.
- 0aed425: Required `basicAuth`, `bearer`, `apiKey` and `jwt` refuse in the `authenticate()` stage: before the body is read or validated and before any `derive` or `beforeHandle`. An unauthenticated request gets the 401 and its challenge, never a 413 or a 422, on every route shape, lane and WebSocket handshake. With valid credentials an invalid body is still a 422. `optional: true` never refuses and keeps validation first. A `verify` that throws in required mode is a 503. A rate limiter written as a `beforeHandle` behind these guards no longer sees refused requests; `rateLimit()` runs in `onRequest` and still counts them.

  The `authenticate()` input adds `params`, the raw `search`, the parsed and frozen `query` (the parser `c.query` uses; a repeated key is an array) and the `request` (its body must not be read). The query is for short-lived, single-use tickets, such as one for a WebSocket handshake.

  Project evidence and reflection keep a route's chosen `validationOrder`.

  `nifra check` reports a route that claims runtime authentication, declares an input schema and authenticates in a hook that runs after validation (NF-S008, warning). It reads the backend the contract-lock check loads, so it runs when `contracts.lock.json` exists. Fix it with `authenticate()`, or with `validationOrder: "auth-before-validation"` on the route.

  The dev feed (`nifra_logs`, `nifra_errors`, request traces and the persisted log) records a query's keys and never its values.

- 448817b: `nifra check` treats the mounts its assurance source declares `opaque` (a better-auth handler mounted with `mounts: [{ path, app, opaque }]`) as external mounts, so a `fetch` into one is no longer reported as a hand-rolled API call. A mount without that declaration, and a path that escapes the prefix with `..`, are still checked. The prefixes are listed with the `nifra.check.json` `externalMounts` in the report.
- 200a590: `nifra check` accepts `// nifra-expect NF-C002: <reason>` on a hand-rolled `fetch`, `EventSource` or `WebSocket` call to the app's own API, for a call no typed client covers, such as a static file or a foreign handler's endpoint. The finding stays in the report as `info`, with the comment as evidence. A comment with no reason after the colon silences nothing, and the error says so.
- 3b325d0: `nifra schemas` drafts `loaderOutput` and `actionOutput` from each loader's and action's TypeScript return type. A dry run reports what every route needs; `--write` puts a schema, marked `nifra:generated`, above each loader or action that has none, leaving out credential-like field names and values that are not JSON. Marked schemas are kept in step with the return type on later runs, and `nifra check` reports NF-C033 when one has drifted. Hand-written schemas are never rewritten: the report lists the returned fields each one drops, by path. Works with TypeScript 5, 6 and 7.
- b89f48b: The static route scan reads a path given as a module-level string `const`, with or without `as const`, in the same file or exported from a project file it imports, and a template with no substitution. Capability provenance and the route lints now see those routes. A route whose path is another expression, such as an interpolated template, gets an NF-C036 finding (info) that names the expression; `// nifra-expect NF-C036: <reason>` above the registration accepts it.
- 357c390: `nifra check` reports contract operations the source implements but `backend/app.ts` does not serve (NF-C039, a warning). It finds each `implement(contract, ...)` call from `@nifrajs/core/contract` in the checked package (a nested package with its own package.json is left to its own check) (also through a project module that re-exports it), reads the contract's `defineContract({...})` in the same file or in a module imported through a relative path or an alias, and compares each operation's method and path with the routes the backend serves, a group or mount prefix included. The served routes come from the backend the contract-lock check loads, so the comparison runs when `contracts.lock.json` exists. With no `backend/app.ts`, one finding counts the implemented operations no gate can see. An operation whose method or path is not a string literal, or a contract the scan cannot read, is reported instead of skipped.
- c87bf7c: `nifra check` reports NF-C030 (a loader or action without its output schema) as an error when the
  function's own body returns a data literal: an object, array, string, template, number or boolean,
  as an expression body or a `return` of the function itself, including one inside `if`, `else`,
  `for`, `while`, `try` or a `switch` case. The runtime refuses every request that reaches such a
  return. A `return` inside a nested function, method, class or braced `case` block, and any
  expression whose value the source does not show (a call, a variable, a ternary), keep the warning.
- 412a9ee: The Bun dev server answers only loopback host names (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`) and refuses any other `Host` with 403. It already listened on 127.0.0.1 only, but answered any `Host`, so a page on another site whose name a DNS rebind pointed at 127.0.0.1 could read SSR pages, loader data and the error overlay. A name the server should answer under (a hosts-file entry, a tunnel) goes in the new `allowedHosts` option of `createDevServer`, or in `export const dev = { allowedHosts: [...] }` in `nifra.config.ts`.
- b9cc68c: `nifra doctor` flags a `buildManifest(...)` call whose file list, an array literal or
  `import.meta.glob` patterns, reaches a page under `routes/` but not the `.backend.*` half beside it.
  `buildManifest` pairs the halves only from the list it is given, so such a manifest serves that page
  without its loader, action and guards, which a test then passes against. The advisory names the
  missing halves and points to `discoverRoutes(dir)` from `@nifrajs/web/fs` or the generated
  `server-manifest`. It never fails the run. The testing guide documents both as the way to give a test
  the routes the app serves.
- 1a6616f: `reflectHooks(server)` from `@nifrajs/core/reflection` reports, for every route and for each prefix's unmatched paths, the hooks that run in order: their kind, the plugin or function name, and the site that registered them (`app`, `group <prefix>`, `merge #n`, `mount <path>`). Static `responseHeaders()` declarations appear with their header names. Origins are recorded only outside production builds; a production report sets `complete: false`.

  `nifra routes --hooks [--json]` prints that report, and `--since <file>` prints only what runs differently from a saved one. `nifra upgrade --write` saves the report to `.nifra/hooks-before-upgrade.json` before it edits anything and prints the hook-scope diff (`--no-hooks` skips it). `nifra check --json` includes the report as `hooks` when `nifra.assurance.ts` names a `source`.

- 846e2f6: `invariants` in `nifra.assurance.ts` accepts the L4 runner's fixture options - `witnesses`, `prepareRequest`, `isRejected`, `include` and `maxMutationsPerInput` - and `nifra levels` and the `nifra_levels` MCP tool pass them to every L4 run. `invariants.setup` provisions a throwaway target only when L4 runs: it is called once, before the first L4 request and never when the config is imported, and the `teardown` it returns runs after the run, a failing one included. A config needs an `executor`, a `setup`, or both. The contract witness and case-context types now live in `@nifrajs/core/assurance`; `@nifrajs/testing` re-exports them unchanged.
- d3e79c4: A layout's `meta` receives its own loader data as `data`, the value its component renders, or `null` when the layout has no loader, and the page's data as `pageData`. A layout that loads the locale sets `<html lang>` from its data, and a client navigation keeps it, since the soft-navigation head resolves each layout's `meta` with the same data the server used. A page's `meta` is unchanged and also receives `pageData`. `resolveChainMeta` from `@nifrajs/web/client` resolves a route's `meta` chain this way. Generated route types add `Route.MetaArgs`, typed with the module's own loader data.

  Upgrading: a layout `meta` that read the page's data as `data` reads `pageData` now. `nifra check` reports a layout with no loader whose `meta` reads `data` (NF-C040), and the 5.0.0 upgrade notes name the change.

- 66554bd: `nifra migrate layout` migrates an API-only app: one that declares `"nifra": { "kind": "api" }`, or has no web config, no `routes/` and a `backend.ts` that exports `backend`. Only `backend.ts` moves, to `backend/app.ts`, with its own relative imports and the imports that name it. Nothing is split or zoned. The migration adds `backend` to tsconfig `include` and `.nifra/` to `.gitignore`, and adds `"nifra": { "kind": "api" }` to package.json when the app declares no kind: the dry run lists it, `--write` writes it. Web config without `routes/` stops the migration with the choice to make, and so does a declared API kind beside web config. The JSON result carries `mode: "web" | "api"`.
- 47d1723: `nifra migrate layout` follows imports through tsconfig `paths` and `baseUrl` and package.json `imports`, so a module reached only through an alias is zoned and moved like any other. An alias import of a moved module is rewritten through the same alias, keeping its style (extension, index), when one of that alias's targets covers the new location; otherwise it is left as written and reported. The config's `clientModule` and `componentPipeline.entries` paths are entries too: `clientModule` and `entries.client` are browser code, `entries.ssr` and `entries.rsc` server code, and each path is rewritten when its module moves. A specifier that names no installed package, built-in or app file is reported instead of skipped.
- fc0284a: Add opt-in server components across React, Vue, Svelte, Solid and Preact. Closed schemas project public props, owner GET admission and read capabilities govern every refresh, and private responses bypass shared caches. React uses native Flight; Vue, Svelte, Solid and Preact preserve native island state and owned ranges.

  Add coordinated Vite builds and development generations, guarded component references, generated Bun/Node/Deno/Workers/Pages/Vercel outputs, typed outlets, router and server-function refresh integration, and release certification for browsers, packaged consumers, resource limits and performance. Existing applications retain their default rendering pipeline.

  Reuse registered Web middleware continuations across requests while retaining request-local state.

- 9f58295: An opaque mount can declare the routes it serves: `opaque: { reason, routes: [{ method, path, capabilities }] }` on `mount()`, `mountFetch()` and a `createWebApp` `mounts` entry. Capability assurance reports those routes with `analysis: "declared"` beside the known gap, checks their capabilities against the policy (an unknown id, or a domain write on a safe method, fails), and records them in the lockfile. `reflectMounts` returns them, project evidence carries them, the `nifra context` index lists them, and an adversarial contract run notes them as having no contract to test. A malformed declaration or a path outside the mount stops the analysis with an error that names it. A mount without a reason fails as before.
- fe75b54: CLI commands that import the app only to read its declarations (`check`, `routes`, `context`, `openapi`, `contracts`, `capabilities`, `manifest`, `doctor`, `diff`, `sync-routes`, `sync-manifest`, and `assure` without its bundle flags) set `NIFRA_REFLECT` to the command name first, so app code can skip connecting to its services. A catalog command whose app keeps the process open after the command has answered (a client that reconnects, an interval) now exits 2 seconds later with its own exit code and a note, instead of running until it is killed.
- b70b18a: The generated `./+types/<name>` module declares `Route.Loader` and `Route.Action`. Annotate a
  route's loader, `export const loader: Route.Loader = async ({ params, api }) => ...`, and what it
  returns is checked against `loaderOutput` at compile time. A field of the wrong type, a `defer(...)`
  whose value does not match its `t.deferred(...)` field, or any data from a loader with no
  `loaderOutput` is a type error. A redirect, a `Response` and returning nothing stay allowed.
  `Route.Action` does the same against `actionOutput`, `revalidate(paths, data)` included. A field the
  schema does not declare is not a type error, because the output guard drops it.

  `@nifrajs/client` exports the types behind them: `InputOf<Module, Name>` (what a route module's
  output schema accepts), `RouteLoaderReturn<Module>` and `RouteActionReturn<Module>`.

  `nifra scaffold` and the `create-nifra` starters write the annotation. `nifra schemas` reports a
  generated schema over an annotated loader or action as unchecked (NF-C033 warns), because the
  annotation, not the body, is then the function's return type.

- b5607a3: `nifra check` and `nifra capabilities` read a WebSocket route's path given as a module-level string `const`, in the same file or imported from a project file, as they do for HTTP routes. A socket path built at runtime gets the same NF-C036 finding, listed as `WS`.
- 8d55d0b: The interpolated-SQL check (NF-C006) reads a function-local `const` as static text when its initializer is, so `const dir = desc ? "DESC" : "ASC"` or `const cols = "id, email"` inside a handler no longer flags. It also reads `.join(sep?)` with a literal or absent separator over an array that still holds its literal elements: an inline array, `Object.freeze([...])`, or a `const` array in the same file that is not exported and is only ever read with `.join()`, `.includes()`, `.indexOf()` or `.length`. An imported array counts only when frozen; `as const` does not count. A `let`, a parameter, an array that is pushed to, passed to a call or exported unfrozen, a shadowed name, and a template with a call inside still flag.
- a18cef3: `nifra upgrade 5.0.0` pins the fixed group to 5.0.0 and prints each changed default with the `nifra check` finding or the one-line setting that keeps the 4.x behavior: the backend's `apiPrefix` (NF-C035), status pages inside their layouts (NF-C034, `inLayouts = false`), the WebSocket handshake's route chain, per-request Response ownership, and the optional `invariants.executor`.
- b782d6c: `nifra doctor` and `nifra check` report mixed nifra versions in one workspace. They read the
  versions pinned in `package.json` files, the versions installed in `node_modules` (followed to their
  real location, so a linked repository reports its own) and the running CLI. When more than one
  version appears, doctor prints an advisory naming each version and its source, and check reports
  `NF-D002` (info) with the fix `nifra upgrade <highest>`, which runs each release's migration steps
  before re-pinning. Neither fails the run, and both only read files.

  The `nifra upgrade` plan now lists group packages linked from outside the workspace root under
  "Left alone" (`UpgradePlan.linkedOutside`). The upgrade edits only files under the root and never
  follows a symlinked package directory or `package.json`.

- e0a25fe: `app.ws(path, { capabilities })` declares the capability ids a socket's code may reach, as an HTTP route's `capabilities` does. Reflection lists them on the `"WS"` route, and `nifra capabilities check` covers sockets: it finds each `.ws("/path", ...)` registration, compares the declaration with the effects reachable from that module, and reports an undeclared reach. A write whose definition needs request idempotency fails on a socket, which has no request idempotency. The handshake context carries the guard, so a runtime capability beacon in `upgrade()` fails closed on an undeclared capability.
- 3630b6e: `reflectRoutes()` lists each WebSocket route under the pseudo-method `"WS"`, after the HTTP routes, with the evidence its handshake enforces: `nifra.authenticated` from the auth guards registered before it and `nifra.rate-limited` from the app's request hooks. A socket never claims evidence whose enforcement its message handlers bypass. Route assurance therefore classifies every socket, and an assurance rule selects sockets with `methods: ["WS"]`; a policy whose rules name only HTTP methods reports each socket as `unclassified-route`.

### Patch Changes

- Preserve the complete compiler file list when Bun exits with buffered output, so fresh scaffolds and large projects receive accurate TypeScript program coverage checks.
- Normalize upgrade and version-drift report paths across Windows and Unix, and reject invalid TypeScript path substitutions with multiple wildcards.

- 22e3df7: feat(web): the app's package.json can set zones with `"nifra": { "zones": { ... } }`. `packages` gives a side to packages that do not declare one, by exact name or a trailing-`*` prefix (`"@shop/*": "library"`); a package's own declaration still wins. `backend`, `frontend` and `shared` list extra app folders that count as that zone folder (`"backend": ["migrations"]`). Every build, dev server, `nifra check` and the TypeScript plugin read the setting; an invalid one fails with the exact key. An undeclared package is now reported once for the whole package, in the build and in `nifra check`, instead of once per file.
- 4ce36d6: `nifra check` treats a module as backend-only only when it imports `@nifrajs/web/backend-only` in code. A mention of that import in a comment or a string, such as a note on how to opt in, no longer makes every route that imports the module fail with a server-only import error.
- 8325581: Capability provenance follows an installed package hoisted above the app (a monorepo's root `node_modules`) the way it already followed one in the app's own `node_modules`. A route reaching a forbidden import through a hoisted package reported clean.
- ad489d5: Capability provenance now follows imports into a workspace package that lives beside the app, as in an `apps/web` + `packages/*` monorepo. Before, a route reaching a forbidden import through such a package reported clean, because the walk stopped at any module outside the app directory. Installed packages under `node_modules` outside the app are still not entered.
- b2fe060: `nifra check`'s server-only import walk (NF-C004) no longer stops at 8 hops or 200 modules. A sink past either limit, such as one module in a barrel of 250, was dropped without a word and the check passed. The walk now reads, parses and resolves each module once per check and searches each module's chain once, however many routes share it: 400 routes over 250 shared modules went from about 101,000 module reads and 1.3 s to 251 reads and 49 ms. `createServerOnlyChains` is the per-check entry point; `resolveServerOnlyChains` still answers for one module.
- f2f037e: The `nifra check` help and the CLI README now say that with a `contracts.lock.json`, `nifra check` imports `backend/app.ts`, running its top-level code, in `--lints-only` mode too, to compare the routes it serves against the lock. They described the gate as static only.
- d8315d2: `nifra check` keeps an interpolated-SQL site that a `// nifra-expect NF-C006: <reason>` comment silences in the report, as information carrying the comment's reason, as it already did for silenced security findings. A silenced finding from a rule outside the named sections is now reported with severity `info` instead of `warning`, and a report section that holds only information is marked `•` and `(info)` instead of the warning sign.
- eb37e45: The `nifra check` report counts info findings as info, not as advisory: a section reads `⚠ <rule>: 1 (advisory) (+1 info)` or `✗ <rule>: 1 (+1 info)`, and the closing line reads `✓ check passed (1 advisory, 2 info)`. Before, a silenced finding (info) was counted as advisory.
- 21adacc: `nifra check` reads an output schema given by name. `export const loaderOutput = userOutput` (or `output: userOutput` on a server function) passed NF-C031 even when `userOutput` named a credential field, because only the text after the `=` was read. The check now follows a bare name to its top-level declaration in the same file, through aliases, and reports each sensitive field once.
- 83dccf3: NF-C031 reads the schemas an output schema names inside it (`t.object({ user: userSchema })`, `t.array(member)`) and schemas imported from another project file, each where it is declared. A sensitive field in such a schema passed `nifra check` and failed only when the route loaded. A schema under `t.declassified(...)` is not followed, and a schema shared by several routes is reported once, at its declaration.
- 0d5c101: `nifra check` reads every file a build loads, not only TypeScript. `.jsx`, `.svelte` and `.vue` files, and `.js`/`.mjs`/`.cjs` files under `routes/`, `frontend/`, `shared/` or `backend/` (or with a zone suffix), now get the source rules: a `.jsx` or `.svelte` route importing `pg`, reading `process.env.DATABASE_URL` or carrying a secret key passed before. Svelte and Vue files are scanned as their `<script>` blocks, with the whole file read where markup can hold code, and this works on a TypeScript 7 install too. JavaScript files outside a zone (bundler configs, scripts) stay out of the scan.
- 9e041e6: `nifra check` no longer compares every pair of routes in a file for overlaps (NF-C024): only routes whose leading literal segments agree are compared, so a file with 2,000 routes under distinct prefixes is checked in milliseconds instead of seconds. The verification work graph de-duplicates edges and walks impact through an edge index, so building and querying it grow linearly with the number of routes.
- 4d894b0: `nifra check`'s server-only import rule (NF-C004) names server code the way the browser build does. It knew eight drivers; it now takes the build's list of server packages and driver entries (`stripe`, `@prisma/client`, `jsonwebtoken`, `bcrypt`, `nodemailer` and the rest), bare Node builtins with no browser counterpart (`fs`, `child_process`, `crypto`, ...), `require("x")` and `import x = require("x")`, and an installed workspace package that declares `"nifra": { "environment": "backend" }`. Bare `events`, `buffer`, `path` and `util` still pass, since each also names a browser polyfill. `@nifrajs/web/zones` exports the check as `isServerPackageSpecifier`.
- a9a7317: `nifra check`'s interpolated-SQL rule (NF-C006) now reads the ways a statement reaches a driver that it used to miss:

  - A statement held in a `var` or a reassigned `let`, or built up in steps (`let q = "SELECT …"; q += \` AND name = '${name}'\``). The rule checks every value assigned to the variable.
  - A pg or mysql2 config object (`{ text }` or `{ sql }`).
  - node-sqlite3's `all`/`get`/`each` and pg-promise's `any`/`one`/`none`/`many` and related calls. These names are common outside SQL, so these calls, and bare calls such as a destructured `query(…)`, only flag text that starts like a statement.
  - A statement passed through `String(…)`, `.trim()`, `.toString()`, `.concat(…)` or `[…].join(…)`.
  - A template that only joins values (`` `${where}` ``).
  - A template-literal method key (`` db[`query`](…) ``).
  - A same-file function that passes one of its parameters to a query. Its callers are now checked.

  A `sql` tag that the same file defines as a function is no longer trusted as a driver's binding tag. A `nifra-expect NF-C006` marker now has to sit in a comment; inside a string the call passes, it no longer silences the finding.

- b2e1ad2: A cancelled `nifra check` (an MCP cancel, or Ctrl+C) now stops every process its typecheck started, not only the `tsc` entry, so it ends at once instead of waiting for a compiler process still holding its output. Ctrl+C in a terminal still stops the check.
- 19eb11d: feat(check): `nifra check` fails the typecheck when TypeScript files under `routes/`, `frontend/`, `backend/` or `shared/` sit outside the tsc program, so a stale tsconfig `include` can no longer pass a typecheck that never read them. One finding per folder lists the files. A file the tsconfig's `exclude` names (inherited through `extends`) is out on purpose and not reported; others kept out on purpose go under `"typecheck": { "ignore": [...] }` in `nifra.check.json`.
- 1bf6625: `nifra check`'s zone rules (NF-C028, NF-C029, NF-C032 and the data guards) see every file the build zones. A file outside `routes/`, `frontend/`, `backend/` and `shared/` was skipped, so a folder declared in `"nifra": { "zones": { "frontend": [...] } }` and a `lib/x.frontend.ts` file could read private environment variables or carry a secret key without a finding. Such a file now belongs to the nearest app around it. A relative project root passed to `collectCheckResult` is resolved first; before, it left every file unzoned.
- ea2e861: `nifra check` and `nifra doctor` read a regex literal that contains a quote or backtick as a regex, so the code after it is no longer misread as a string or a template.
- 0feb6f4: Flags typed before the command (`nifra --json check`, `nifra --env-file .env dev`) now reach the command instead of being silently ignored.
- de63922: `nifra mcp` exits when its client closes stdin, also after a `warm: true` call to `nifra_run` or `nifra_render`. The warm worker those calls start used to keep the server process alive after the session ended. The server now stops every warm worker and starts no new ones once stdin closes.
- e57f36c: `nifra migrate layout` keeps the import a page's classic JSX compiles to. A route written with a `/** @jsx h */` pragma lost `import { h } from "preact"` when its loader moved to the backend half, because no identifier in the page names `h`. JSX now counts as a use of the `@jsx` and `@jsxFrag` pragma bindings, or of `React` when the file sets neither and no `@jsxImportSource`.
- 817492d: fix(cli): `@nifrajs/cli` no longer depends on `create-nifra`. It ships its own copy of the agent-file generators, so installing the CLI pulls in only `@nifrajs/*` packages and a scoped release-age exclusion covers the whole tree.
- fcbbfa8: `nifra scaffold` and the `nifra_scaffold` tool write a vanilla page as `routes/<name>.tsx`. They wrote `routes/<name>.ts`, which route discovery does not read as a page, so the app failed to load with `"<name>.backend.ts" has no frontend half`. The page needs no JSX to use the `.tsx` extension.
- 232df6f: `nifra sdk --language python` writes a model's required fields before its optional ones. A model that listed an optional property before a required one produced a dataclass that Python refused to import (`non-default argument follows default argument`). Each group keeps the schema's order.
- 917f942: The MCP tools that run project code in a subprocess (`nifra_test`, `nifra_run`, `nifra_render`, `nifra_ws`, the database tools and the app's own tools) end on time when their timeout or a cancel fires. A process the project started could hold the output pipes open after its parent was killed, so a 2 second `nifra_test` timeout took as long as that process lived. On macOS and Linux these subprocesses now lead their own process group, and stopping one stops everything it started. `nifra_test` follows a SIGTERM with SIGKILL after two seconds.
- 4330e40: Server components and `nifra check` no longer crash on a project that installs TypeScript 7. TypeScript 7's package exports only `version`, with no in-process compiler API, so loading the component pipeline used to fail with a TypeError on first use. The pipeline now raises `NIFRA_TS_UNSUPPORTED` with the fix: pin the project to TypeScript 6. `nifra check` reports the same code. It gives no component module a receipt, so each one is checked as an ordinary backend import. The pipeline reads `componentPipeline` from a config file through `staticComponentPipeline` in `@nifrajs/web/server-components/source`.
- 82b511f: NF-C039 counts a contract's operations as served only where one mount prefix serves them together. Each operation was matched on its own by path suffix, so a `/` operation matched any route of its method and `/:id` matched any route ending in `/:id`: an implementation `backend/app.ts` never mounted could pass when unrelated routes happened to end the same way.
- 8c2c76a: feat(contracts): `contracts.lock.json` records the digest format it was hashed with. A lock from another format fails `nifra contracts check` (NF-K001) with one "re-snapshot" diagnostic instead of reporting every route as changed, and a lock without a format notes that it may predate the 4.0.1 rehash when it reports drift.
- 77621c5: `nifra dev --bun` now carries a bunfig string holding a newline, tab or other control character into the dev server's config intact; such a value used to make the generated config unparseable.
- 4db7481: `nifra dev` on Bun applies the `package.json` single-copy declaration (`"nifra": { "singleCopy": [...] }`) to the browser bundle, as `buildClient` does, so a linked package with its own copy of a declared package loads the app's copy without a `clientPlugins` entry. An app that also lists `singleCopyPlugin()` gets that instance in the resolver's place, once.
- 39e2346: `nifra diff` with a missing baseline says where it looked and to create it with `nifra snapshot`, instead of a raw file error. Its text output lists each change with its severity, breaking first, and a summary line; the `--json` shape is unchanged. `nifra snapshot` and `nifra diff` on an app still on the retired root layout name `nifra migrate layout`. The contract proof reports a baseline outside the project as `the baseline <path> is outside the project directory`, a symlink that leaves it included.
- 26c584e: `nifra doctor` (and the undeclared-dependency rule in `nifra check`) now read `tsconfig.json` the way TypeScript does. It used strict `JSON.parse` and ignored `extends`. A tsconfig with a comment or a trailing comma, or one that takes its `paths` from a shared base, made every alias import look like an undeclared package and failed the check. Doctor now uses the nearest tsconfig at or above each package, follows its `extends` chain, and accepts comments and trailing commas.
- 714ba4b: `nifra check` reports packages duplicated with the same cause and install topology as one `duplicate-install` finding: the message names every package, and the fix and suggested config carry one `singleCopy` list covering all of them. `identityPreflight` in `--json` output still lists each package.
- 96f440d: `nifra check` reads a `nifra-expect` marker on a finding's own line only from that line's comment. A marker inside a string literal on the flagged line, such as `token === expected ? "nifra-expect NF-S002: ..." : ""`, no longer silences or downgrades the finding.
- cc81d85: `nifra check`'s fail-open gate rule (NF-S001) now reads a gate's catch block as code. Before, the words "throw" or "return false" anywhere in the block counted as failing closed, even inside a comment, a string, or a callback the catch never runs. The rule also recognises more gate names:

  - `authenticate…`, `authorise…` and names ending in `Guard`.
  - `ensure`, `verify`, `check` or `validate` followed by what a gate decides on, such as `verifyToken`, `ensureLoggedIn` or `checkPermission`. `ensureDir` and `checkHealth` are still not treated as gates.

- 7c32c99: A `nifra:generated` output schema that was edited by hand is no longer reported as current. Before, `nifra schemas` and `nifra check` (NF-C033) compared only the hash in the marker line with a fresh render. The marker still matched after an edit, so a schema widened to `t.json()` passed. Both now also compare the schema's text with what `nifra schemas --write` would write. Reformatting, comments, quote style, quoted keys, trailing commas and semicolons do not count as edits. An edited schema is reported as stale with `edited: true`, and `--write` restores the generated version.
- 077657f: `server({ gracefulSignals: { drainMs } })`, and `serve(app, { signals: { drainMs } })` on Node and Deno, set how long in-flight requests get to finish when SIGTERM or SIGINT stops the server before the stop forces them closed. `true` keeps the 10 second default. `nifra doctor` counts the object form as a graceful lifecycle.
- 9a71e97: A hydration run (`nifra assure --hydration`, `nifra replay`) that times out or is cancelled now stops every process the project's code started, not only its own child, so it ends at its timeout instead of waiting on a process still holding its output. Ctrl+C in a terminal still stops the run.
- 6d92f92: `nifra init-agents` now reports a symlinked agent file (a `CLAUDE.md` aliased to `AGENTS.md`, say) as left alone and writes the rest, instead of stopping the whole run. It still never writes through a symlink.
- 437d3cd: `postgresRoleSql` and `nifra db-role` grant the role `SELECT` on each allowed schema only. On Postgres 14 and later, with nothing excluded, the role used to get `pg_read_all_data`, which reads every schema in the database whatever `schemas` named.
- 3caaa91: On Windows, the `nifra_explain` MCP tool no longer shows a source codeframe for a file on another drive than the project; only files inside the project are shown.
- 4877175: The `nifra_routes` MCP tool now holds `since` to the project directory, like every other path argument, instead of reading a hook report from any path.
- 177915f: fix(mcp): `nifra mcp` re-reads the nifra version the project installs on every tool call, not only at startup. After an upgrade during a session, the version-sensitive tools (`nifra_check`, `nifra_types`, `nifra_docs`, `nifra_example`, `nifra_assure`, `nifra_contracts`) refuse with the restart fix instead of answering for the release the server started with.
- ca54a23: `nifra mcp` started at a workspace root no longer walks every `node_modules` below a `**` workspace pattern to find the nifra app. The probe reads only the directories a pattern can match, within a fixed budget, and an unreadable `node_modules` no longer makes it fail.
- 4893381: The `nifra_ws` MCP tool starts the project's backend on 127.0.0.1 for its WebSocket check. It listened on every interface, so the app, with its environment loaded, was reachable from the network while the check ran.
- 347d7f4: `nifra migrate layout` keeps the `;` a file was written with on every import and export it rebuilds. A module that imports a moved export (`loader`, `action`, ...) from a route, a test included, now imports it from the route's backend half, and a statement that also names what stayed is split in two; a namespace or dynamic import that reads a moved name, and `export *`, are reported. When the app is one folder down in a package (`--dir src`), imports in the code beside it that the migration moves or splits out from under them are reported with the new path, and run from the package folder it names the `--dir` to use. A loader or action without an output schema is reported with `nifra schemas --write` as the way to draft one.
- 20016a1: `nifra migrate layout --write` runs on a machine without git, falling back to the app's own `.gitignore` to decide whether `.nifra/` is ignored. It now removes only the folders its moves emptied, leaving folders that were already empty in place.
- d96c958: feat(cli): `nifra migrate layout` updates the tooling around moved code. It rewrites `mock.module()`, `vi.mock()` and `jest.mock()` paths with the imports, adds the zone folders moved TypeScript lands in to tsconfig `include` (editing only that array, comments kept), adds `.nifra/` to `.gitignore` when nothing ignores it, and reports Tailwind `content` globs that no longer match moved files. Data files (JSON, YAML, CSV and similar) are reported instead of moved, since other tools may read them by path, and folders listed under `"nifra": { "zones" }` in package.json stay where they are.
- 838187b: `nifra port` now scans a source file whose name only starts with "build" (such as `buildings.ts`). It still skips build scripts: `build.ts`, `build-<target>.ts` and `build.<name>.ts`.
- 3fc5246: The generated Python SDK imports when a named array or union schema refers to a model declared after it: model aliases are now lazy `type` statements. Responses and error bodies typed by an alias now decode into their models instead of staying plain dicts.
- e6cfcd7: `nifra verify --release` runs the sitemap gate (`check:sitemap`), which the default plan already ran. The full release plan skipped it, so a docs page added or removed without regenerating the sitemap passed release verification.
- 7396253: `nifra replay` and the `nifra_replay` MCP tool now work in a project reached through a symlinked directory, and refuse a replay file that is itself a link out of the project.
- 0d439a5: `nifra review` files every built-in check code under its own check. Codes added after NF-C023 fell through to `configuration`, so a private environment read or a credential in browser code (NF-C029, NF-C032) and the output-schema data guard (NF-C030, NF-C031, NF-C033) were reported as configuration rather than security. Route-table codes now report under `route-boundary`, zone imports under `server-boundary`, and contract visibility (NF-C039) under `contract-witness`.
- aed07a2: `nifra review --diff` no longer drops a server-only import finding (NF-C004) whose route did not change. When a changed module adds the import that pulls server code into the browser bundle, the finding is reported on the route's import line. Review now keeps the finding in scope when any project file on the chain changed. Each NF-C004 finding records the files its chain runs through, and the diagnostic's compatibility view carries them as `modules`.
- 7f12784: `nifra check` no longer reports these as non-constant-time secret comparisons (NF-S002): a comparison against `true` or `false`; a name whose last word states a fact about the secret rather than holding it (`type`, `kind`, `name`, `id`, `ids`, `length`, `len`, `count`, `size`, `mode`, `policy`, `version`, `sqlstate`, `status`, `enabled`, `required`, `ttl`, `expiry`, `expires`), such as `tokenType` or `SECRET_CAP_SQLSTATE`; and a comparison of two configuration reads (`process.env.X`, `Bun.env.X`, `import.meta.env.X`, `Deno.env.get("X")`, and `env.X` or `c.env.UPPER_SNAKE` where `env` or `c` is a parameter of the enclosing function). The secret word anywhere else in a name still matches, so `tokenValue`, `passwordHash`, `secretCode` and `tokenPrefix` are still reported, as is a configuration read compared with anything else.
- cda6392: `nifra check`'s interpolated SQL rule (NF-C006) reads a `$${...}` span as a Postgres placeholder number when the expression provably evaluates to a number: arithmetic other than `+` (which always yields one), a `+` of two numbers, the index parameter of an array callback (`map`, `forEach`, `Array.from` and the like) that is never reassigned, a `const` or `for` counter that only ever holds numbers, `params.push(...)`, `Number`/`parseInt`/`parseFloat`/`Math.*`, and the `.length` of an array a local binding builds from a literal. `xs.map(fn).join(...)` and `Array.from(n, fn).join(...)` resolve when the callback's text does, so batch `VALUES ($1, $2), ...` and `IN ($1, $2, ...)` lists no longer need a `nifra-expect` comment, and a local array built with `.push(...)` of such text (a `WHERE` builder) resolves as well. A type annotation proves nothing, so a parameter typed `number` still flags.
- 25d3d2b: `nifra migrate --from tailwind --to stylex` now rewrites only real JSX `className` attributes. A `className=` inside a template literal, string, comment, regex or JSX text is left as written, and a `.ts` module (which cannot hold JSX) is not rewritten.
- f4e6ce5: `nifra upgrade --write --json` now prints one JSON document: the post-upgrade check result is included as `check` instead of being printed as a text report after the JSON.
- 2b8aa01: `nifra upgrade` moves the fixed group's pins in `overrides` (npm and Bun, nested ones included), `resolutions` (Yarn and Bun) and `pnpm.overrides` along with the dependency fields, refusing a rollback there the same way, and rewrites each pin only inside the field it was read from. An override also counts toward the installed version that picks the recipes to run and toward the mixed-versions report in `nifra doctor` and `nifra check`. Another version pinned outside package.json is listed with its line and never edited: MCP configs such as `.mcp.json`, Dockerfiles and compose files, CI workflows, and lockfiles other than the workspace's own, with a note to regenerate them. The JSON plan carries them as `strayPins`.
- 47ed9a9: `nifra check` runs the checks that read zones (NF-C028 to NF-C033) and the server-only import check (NF-C004) only on nifra code. The directory the check runs in always counts. Below it, a package whose package.json names neither `nifra` nor a `@nifrajs/` package and has no `nifra` setting, with no `nifra.config.ts` or `backend/framework.ts` on the way up, is another project, such as another framework's app kept in the same repository, so its `routes/` folder is not read as nifra routes.
- Updated dependencies [7169820]
- Updated dependencies [42153fb]
- Updated dependencies [22e3df7]
- Updated dependencies [a0a02f4]
- Updated dependencies [0aed425]
- Updated dependencies [eaf030b]
- Updated dependencies [7de0397]
- Updated dependencies [1af7543]
- Updated dependencies [674c658]
- Updated dependencies [de27557]
- Updated dependencies [dd0e530]
- Updated dependencies [2173644]
- Updated dependencies [c333ca7]
- Updated dependencies [4d894b0]
- Updated dependencies [4edee67]
- Updated dependencies [281f5de]
- Updated dependencies [6a95376]
- Updated dependencies [6426107]
- Updated dependencies [23b3672]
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
- Updated dependencies [8860117]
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
- Updated dependencies [3db36b3]
- Updated dependencies [7544cc0]
- Updated dependencies [dab880c]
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
- Updated dependencies [5b17850]
- Updated dependencies [e58690c]
- Updated dependencies [5377b66]
- Updated dependencies [437d3cd]
- Updated dependencies [cd07938]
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
- Updated dependencies [b77ae4c]
- Updated dependencies [6ad9582]
- Updated dependencies [48aad8c]
- Updated dependencies [c669308]
- Updated dependencies [2fbb4f0]
- Updated dependencies [1d66252]
- Updated dependencies [a6a6834]
- Updated dependencies [166a6ff]
- Updated dependencies [79be5af]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [c92f85f]
- Updated dependencies [bf6eeb0]
- Updated dependencies [5a3c27a]
- Updated dependencies [15a3a66]
- Updated dependencies [b7eff12]
- Updated dependencies [c669c6a]
- Updated dependencies [b40e83e]
- Updated dependencies [067ea67]
- Updated dependencies [b80ce77]
- Updated dependencies [6e88552]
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
  - @nifrajs/agent-review@5.0.0
  - @nifrajs/core@5.0.0
  - @nifrajs/mcp@5.0.0
  - @nifrajs/testing@5.0.0
  - @nifrajs/client@5.0.0
  - @nifrajs/i18n@5.0.0
  - @nifrajs/mcp-db@5.0.0
  - @nifrajs/schema@5.0.0
  - @nifrajs/runner@5.0.0

## 4.0.2

### Patch Changes

- Updated dependencies [fcd6a5b]
  - @nifrajs/web@4.0.2
  - @nifrajs/agent-review@4.0.2
  - @nifrajs/client@4.0.2
  - @nifrajs/core@4.0.2
  - @nifrajs/i18n@4.0.2
  - @nifrajs/mcp@4.0.2
  - @nifrajs/mcp-db@4.0.2
  - @nifrajs/runner@4.0.2
  - @nifrajs/schema@4.0.2
  - @nifrajs/testing@4.0.2
  - create-nifra@4.0.2

## 4.0.1

### Patch Changes

- 3fffcd1: `nifra migrate layout` puts a module only route pages use in `frontend/` even when a generated
  `server-manifest.ts` imports every page. The server renders a page it imports rather than running it,
  so the server's reach stops at route pages.
- fb8e364: `nifra migrate layout` re-points a moved module's paths from its own location so each still reaches
  what it did: `join(import.meta.dir, "..", "x")`, `import.meta.dir + "/../x"`, `` `${__dirname}/../x` ``
  and `new URL("../x", import.meta.url)` with literal segments; any other use of its location is
  reported. It also reports a folder that some files leave while others stay (a runner that lists
  `migrations/` misses what moved), and scripts or config beside the code (`package.json`, shell scripts,
  YAML, TOML) that name a moved file by path. An import that still reads like an old path but resolves
  after the moves is no longer reported.
- 12e420e: `nifra sync-manifest` fails when `routes/` does not build a route table, such as a duplicate route or
  two routes of one shape that share a path. It prints the error under the manifest's file name, leaves
  the manifest untouched, and exits with status 1, where it used to report that no generated
  server-manifest.ts was found and exit 0. The `nifra_sync_manifest` MCP tool answers `ok: false` with
  the error on that manifest's result, and the `manifest.sync` fix recipe refuses with the same error.
  The command also prints one line per manifest: synced (with added and removed routes), already in
  sync, or refused.
- be27a41: `nifra upgrade` to 4.0 notes two more changes an app may hit. Page routes of one shape that share a
  path fail with "overlapping routes", and same-method backend registrations that accept a shared path
  are reported (NF-C024). `contracts.lock.json` also needs one `nifra contracts snapshot`: a route whose
  schema has a property named `description`, `title`, `default`, `example` or `examples` gets a new
  digest, because earlier digests skipped those properties.
- Updated dependencies [bbb2b27]
- Updated dependencies [2957acd]
- Updated dependencies [4bd292a]
- Updated dependencies [55e813b]
  - @nifrajs/web@4.0.1
  - @nifrajs/agent-review@4.0.1
  - @nifrajs/client@4.0.1
  - @nifrajs/core@4.0.1
  - @nifrajs/i18n@4.0.1
  - @nifrajs/mcp@4.0.1
  - @nifrajs/mcp-db@4.0.1
  - @nifrajs/runner@4.0.1
  - @nifrajs/schema@4.0.1
  - @nifrajs/testing@4.0.1
  - create-nifra@4.0.1

## 4.0.0

### Major Changes

- 214d674: feat(cli)!: `backend/app.ts` and `backend/framework.ts`, and `nifra migrate layout`

  The CLI reads the backend from `backend/app.ts` and the render adapter from `backend/framework.ts`.
  An app that still has a root `backend.ts` or `framework.ts` is refused with the command that moves it.

  `nifra migrate layout` moves an app onto the zoned layout: it splits each route into `x.tsx` and
  `x.backend.ts`, folds `_middleware.ts` into `_layout.backend.ts`, moves the root files under
  `backend/`, places every other module in `frontend/`, `backend/` or `shared/` by who imports it, and
  rewrites the imports. It is a dry run until `--write`, and it lists what it could not decide - a
  helper both halves need, a page that reads a server export at runtime, a path named in a string.

  `nifra check` holds source to the same zones the builds enforce, with the same classifier
  (`@nifrajs/web/zones`). NF-C004 follows browser code - a route's frontend half, `frontend/` and
  `shared/` - to Node and Bun built-ins, server packages, backend modules and the `backend-only` marker,
  naming the chain; a `*.fn.ts` module counts as its stub. NF-C028 reports a zoned file importing one in
  no zone, backend code importing frontend code, and shared code importing anything but shared code.
  NF-C029 reports browser code reading a private environment variable, honouring a literal
  `publicEnvPrefix` in `backend/framework.ts`. NF-C005 names the retired `@nifrajs/web/server-only` and
  `@nifrajs/web/plugins/vite-server-only` imports with their replacements. A route's `x.backend.ts` half
  counts as a route file for manifest drift (NF-C012), and NF-S002 grades severity by zone.

- 6c978a1: feat(cli)!: the deploy target lives in `nifra.config.ts`

  - `export const target = "node"` in `nifra.config.ts` is what `nifra build` emits without
    `--target` (still `bun` when neither is given). `nifra port` and `nifra doctor` read it before any
    script heuristic.
  - `nifra target` shows it; `nifra target <t>` switches it, rewriting only that line.
  - The Cloudflare Pages target is `cloudflare` in `nifra build --target`, `nifra port --target` and the
    config; `cf-pages` is refused with the new name.

### Minor Changes

- c3057ee: feat: AGENTS.md is the one copy of an app's agent guidance

  A scaffold and `nifra init-agents` write `AGENTS.md` plus a pointer to it for each agent:
  `CLAUDE.md` and `GEMINI.md` import it, `.cursor/rules/nifra.mdc` is an always-applied Cursor rule
  that attaches it, and `.github/copilot-instructions.md` names it. None of them carries guidance of its
  own, so they cannot drift apart. A web app's `AGENTS.md` gains a "Project structure" section on the
  frontend/backend zones the build enforces, and `nifra init-agents` appends it to an app with `routes/`.

- 4e31e3f: `nifra cdn-check <url>` checks a deployed page behind a CDN. It requests the page twice and once as a soft navigation, names the CDN (Cloudflare, Vercel or Fastly) from its status header, and reports whether the second request was served from cache. It fails, exiting 1, when `x-nifra-isr-*` headers reach the visitor or when a soft navigation is answered with the cached document, which is what a Cloudflare zone does without a Cache Rule bypassing requests that carry `x-nifra-data`. It also warns when CDN-only headers are visible or when browsers may keep the HTML. CLI only.
- 6902bac: fix(cli): `nifra check` follows a literal dynamic `import()` from browser code

  The backend-code check (NF-C004) treats `import("../lib/x")` with a string-literal specifier like a
  static import: from a page and through its local imports, down to backend code, a Node built-in, a
  known server package or a module marked `@nifrajs/web/backend-only`. The client build bundles a
  dynamic import's target as a lazy chunk, so these were build failures `nifra check` passed. Type
  positions (`typeof import("x")`, `import("x").Pool`) and computed specifiers are not followed. A
  removed package imported dynamically is reported too.

- d680264: feat(cli): `nifra check` reports route data without an output schema

  NF-C030 warns about a route backend half whose loader or action may return data without its
  `loaderOutput` or `actionOutput`. NF-C031 is an error for an output schema that names a sensitive
  field (`password`, `token`, `apiKey`, ...) without `t.declassified`.

- a4428b2: `nifra db` and the `nifra_db_schema`, `nifra_db_query` and `nifra_db_role` MCP tools read the development database an app declares as `devDatabase` in `nifra.config.ts`, SQLite or Postgres. `DATABASE_URL` is never read on its own.

  - `nifra db schema [<table>]` lists tables, row estimates, columns, keys and indexes. `nifra db query "<sql>"` runs one read-only SELECT, and `--explain [--analyze]` returns its plan. Queries are on for a declared database unless `query: false`; a Postgres host other than loopback, `*.localhost` or a unix socket needs `allowHosts`.
  - Each call runs in a fresh process that is killed at `timeoutMs` plus one second, so a runaway query or a crash comes back as a refusal with a stable `NIFRA_DB_*` code, a fix and a docs link.
  - A Postgres superuser, or a role that can reach server files, server programs or another database, is refused queries. `nifra db role` prints the SQL for a read-only role and runs none of it.
  - A query that reads a credential column (or one in `redactColumns`) in any form is refused with `NIFRA_DB_COLUMN_REFUSED`, unless `revealColumns` names it. Rows are capped by `maxRows` and `maxResultBytes`, values pass through the dev feed's redactor, and every answer is marked untrusted.
  - Each call is appended to `.nifra/db-audit.jsonl` (owner-only, rotated at 1 MB) with its redacted SQL, fingerprint, row count, duration and refusal code, never its rows. `nifra db audit` shows it.

- 8b99424: feat: `nifra errors`, `nifra logs` and their MCP tools read the running dev server

  `nifra errors` / `nifra_errors` and `nifra logs` / `nifra_logs` find the project's running
  `nifra dev` server without being given a port (its record, else the one live server among a
  workspace's apps), check that it answers as itself, and read what it recorded: errors as structured
  diagnostics with filters by category, request and staleness, and console output by level, source,
  request and text. Pass the returned `cursor` as `since` to see only what is new. When the server is
  gone they read the log it left behind, so a crash still leaves a record. `nifra errors` exits 1 while
  the current code has open errors. Every answer says that entry text is application output, to be
  read as data.

  `nifra_explain` no longer needs a port: with no pasted error it returns the latest error of any
  kind. `nifra_inspect` reads the dev server's own request traces (with a `requestId` filter), so it
  no longer needs the `@nifrajs/devtools` plugin, and falls back to it only for a port no record names.
  `nifra_run` results carry the console output and the structured errors each request produced.

- 20c05b2: `nifra i18n check` looks for its entry module at `shared/i18n.ts` first, where an app keeps the locales and catalogs both sides import.
- 595a4e3: feat(cli): `nifra init-agents` at a workspace root names its nifra member in the MCP launch. When the
  root is not itself a nifra project and exactly one workspace member is, the `.mcp.json` and
  `.cursor/mcp.json` it writes launch `mcp <member>`, and `--sync-mcp` adds the member to an existing
  launch that names no directory. A launch that already names one keeps it, the markdown launch commands
  keep their wording, and with several nifra members nothing is named. `--sync-mcp` also pins to the
  member's installed nifra when the root has none, as in an isolated install.
- 4acb99f: feat(cli): `nifra mcp` started at a package-manager workspace root serves its nifra app.
  When neither the spawn directory nor any ancestor is a nifra project, the server reads the spawn
  directory's `package.json` `workspaces` (the array form or `{ packages }`), and adopts the one member
  that depends on `@nifrajs/*` or has a `nifra.config.ts`. The root's source reads `workspace`. With
  several nifra members it adopts none, and project tools refuse with a message naming each member to
  pass to `nifra mcp <dir>`. A client workspace folder that is a workspace root offers its nifra member
  the same way. An explicit `nifra mcp <dir>` is never redirected, and `node_modules` is never a member.
- 505a5f4: `nifra migrate layout` also moves an app off the retired names and reports what the data guard needs:

  - each `x.server.ts` module moves under `backend/` without the suffix (`lib/db.server.ts` becomes
    `backend/lib/db.ts`), and every import of it is rewritten; one a route frontend still imports at
    runtime, or whose new path is taken, is reported instead;
  - `@nifrajs/web/server-only` imports become `@nifrajs/web/backend-only`, and `ServerOnly` imported from
    `@nifrajs/web` becomes `BackendOnly`;
  - an import of `@nifrajs/web/plugins/vite-server-only` is reported for removal;
  - a loader or action that returns data without `loaderOutput` / `actionOutput` is reported, since the
    server refuses that data.

- a8b33bc: `nifra check` reports an import of a name that moved to a package subpath under NF-C005, naming the module that exports it now, and `nifra fix --code NF-C005` rewrites the import - re-exports and aliases included. It covers `solidBunPlugin` (`@nifrajs/web-solid/plugin`) and `svelteBunPlugin` (`@nifrajs/web-svelte/plugin`).
- df9352a: `nifra_scaffold` returns a route pair: the page, typed through its generated `./+types` module, and
  its `.backend.ts` half with the loader and its `loaderOutput` schema. With `write`, it creates both
  files (refusing when either exists) and generates the route's types. Vanilla pages declare
  `hydrate = false` and their `islandScripts` in the backend half.
- 22e2af8: feat(cli): `nifra check` reports credentials in browser code

  NF-C032 is an error for what looks like a credential in a route's frontend half, `frontend/`,
  `shared/` or `public/`, with the scanner `nifra build` runs. `nifra build` reads `secretExemptions`
  from `nifra.config.ts`, and `nifra check` honors the same entries when they are written as literals.

- 046a1e1: feat(cli): `nifra upgrade` runs every release recipe between the installed version and the target

  The installed version is the lowest `@nifrajs/*`, `nifra` or `create-nifra` version the workspace
  declares. `nifra upgrade <version>` applies each release recipe after it, up to the target, oldest
  first - dependency moves, import moves and notes labeled by release - then pins the fixed group to the
  target, so a 1.x or 2.x app reaches the target in one run. Any version up to the CLI's own is a target.
  `--exact` pins exact versions instead of keeping `^`/`~`.

  A target newer than the CLI prints the command for that release's CLI
  (`bunx @nifrajs/cli@<version> upgrade <version>`, with the same flags) and changes nothing; a target
  that is not a bare release version is refused. The 4.0.0 recipe moves `@nifrajs/web/server-only`
  imports to `@nifrajs/web/backend-only`, leads with `nifra migrate layout`, and notes the changes an
  existing app may observe: the zoned layout, required output schemas, the credential scan, the
  `cloudflare` target name, `withISR` query bypass, pages under a mount failing at startup, exact method matching,
  resolved dot segments, JSON media-type matching, required endpoint secrets, the empty `clientEntry`
  error, typed-client dot-segment refusal, canonical base64url signatures and locale-formatted plural `#`.

- a0cfffa: `export const clientIp = "platform"` in `nifra.config.ts` makes a `cloudflare` or `vercel` build read `c.clientIp` from the header that platform's edge overwrites (`cf-connecting-ip`, `x-real-ip`), so per-caller middleware such as `rateLimit` works there. Without it an edge build still has no caller address; Bun, Node and Deno builds use the socket peer either way. `buildTarget` and `generateServerEntry` take the same `clientIp` option. Site scaffolds declare it.
- 93e5e7f: Errors come with a prompt to paste into a coding agent: the error, where it is, the recognised cause, one fix, and steps that end in a check the agent runs itself (`nifra_errors` with a `since` cursor, then `nifra check`). App-supplied text is fenced and labeled as data, paths are project-relative, the home directory never appears, and the prompt is capped at 8000 characters.

  - Codes with more than one right fix (`NIFRA_BACKEND_IN_CLIENT`, `NIFRA_BACKEND_ONLY_IN_CLIENT`, `NIFRA_OUTPUT_SENSITIVE_FIELD`, `NIFRA_OUTPUT_UNDECLARED_DEFERRED`, `NIFRA_OUTPUT_RAW_RESPONSE`, `NIFRA_OUTPUT_SCHEMA_MISMATCH`) list each as a labeled `fixOptions` entry on the `Diagnostic`, with one prompt per option.
  - The dev overlay has a Copy prompt button per fix. A page load whose render throws gets the overlay on both dev pipelines; data requests and API calls keep the app's JSON 500.
  - A dev page that reports a browser error shows a badge listing that page's errors with their code, message, codeframe, fix and Copy prompt buttons. It renders in a closed shadow root, loads under the page's CSP (nonce, exact URL, or `'strict-dynamic'`), is only fetched once a page errors, and turns off with `nifra dev --no-indicator`, `export const dev = { indicator: false }` in `nifra.config.ts`, or `indicator: false` on `createDevServer`/`createViteDevServer`.
  - `nifra errors --prompt` (and `nifra_errors` with `prompt: true`) prints the prompt for the newest entry; `--id` picks an entry and `--option` picks a fix by its label.
  - `@nifrajs/web/diagnostic-prompt` exports `buildFixPrompt`, `fixPrompts` and `catalogFixPrompts` without Node APIs, for use in a browser bundle.

- 772249a: feat(i18n): catalog checks - `checkCatalogs()` and `nifra i18n check`

  `checkCatalogs({ locales, catalogs, ignore })` from the new `@nifrajs/i18n/check` entry checks every
  catalog in a locale registry the way `t()` reads it: coverage per locale (counting messages inherited
  through `chain()`), missing keys and keys the default catalog does not have, ICU syntax,
  placeholder and rich-tag parity with the default message, a missing `other` case, plural categories
  the locale's grammar uses that a message never states, script purity (letters outside
  `Intl.Locale(tag).maximize().script`, and, as a warning, words mixing Latin with it), and messages identical to the
  default in another language. It returns findings with a severity (`error`, `warning`, `info`) and a
  per-locale coverage table; `ignore` skips keys per check.

  `nifra i18n check [entry]` imports the module exporting `locales` and `catalogs` (the first
  `i18n.ts` in the project root, `lib/`, `src/`, `src/lib/` or `app/` by default; catalogs may be
  lazy loaders such as `() => import("./fr.json")`) and prints the report. It exits 1 on an error, and
  with `--strict` on a warning; `--json` prints the result.

- ff4a062: feat(core): one handler can be registered under several methods, and under a method outside the
  standard seven, with `all()` and `method()` from `@nifrajs/core/methods`:

  ```ts
  import { server } from "@nifrajs/core/server";
  import { all, method } from "@nifrajs/core/methods";

  const app = server()
    // GET, POST, PUT, PATCH, DELETE, HEAD and OPTIONS /echo
    .use(all("/echo", (c) => ({ method: c.req.method })))
    .use(method("PURGE", "/cache/:key", (c) => ({ purged: c.params.key })))
    .use(method(["GET", "POST"], "/search", (c) => ({ q: c.query.get("q") })));
  ```

  - Each method is an ordinary route: it is listed by `app.routes()`, takes a schema and hooks, works
    inside `group()`, and throws `DUPLICATE_ROUTE` against a route already registered for the same
    method and path. One call is one registration: if any of its routes is refused, none is added.
  - `all()` is the seven standard methods, not a catch-all. A request with any other method is still a
    `405` with an `Allow` header. `mount()` remains the way to pass every method through.
  - A method name is case-insensitive and registered uppercase. It is a token of letters, digits and
    hyphens that starts with a letter, at most 32 characters. `TRACE`, `CONNECT` and `TRACK` cannot be
    registered; those and any other value throw `INVALID_METHOD`.
  - The standard methods in a call join the typed registry and the typed client. A custom method has
    no typed-client call.
  - An assurance policy's `methods` selector takes standard methods only, so it never matches a
    custom-method route. Classify such a route with a path rule; unmatched, it is reported as
    `unclassified-route`.
  - Whether a custom method reaches the app is up to the runtime's HTTP parser: `PROPFIND`, `REPORT`,
    `PURGE` and `QUERY` arrive on Bun, Node, Deno and workerd, and a token the parser does not know
    can be answered by the runtime itself.
  - `Router.add` from `@nifrajs/core/router` accepts the same method tokens, and
    `isRegistrableMethod(name)` from that subpath reports whether a name is one.
    `RouteDescriptor.method` is typed `RouteMethod`: a standard `Method` or another such token.

  feat(schema): `toOpenAPI` leaves a custom-method route out of the document. A path item has a field
  for each standard method and none for any other.

  feat(cli): `nifra check` reads the routes `all()` and `method()` register, so the duplicate,
  overlap, reserved-segment and param-modifier rules cover them, reported once per call. The route
  brief and `--json` output list a custom-method route with a `fetch` call. The capability report
  attributes a module to every path an optional-param route serves, and to `all()` and `method()`
  routes.

- 8e30090: feat: a mount nifra cannot analyze is a declared known gap, not a silent hole. Routes behind
  `mount()` and `mountFetch()` are invisible to route reflection, so capability assurance could not
  see them and said nothing. Both now take `opaque: "<reason>"`, and so does a `createWebApp`
  `mounts` entry. Capability assurance lists a mount with a reason as a known gap
  (`report.gaps`, `{ kind: "opaque-mount", path, reason }`): `nifra check` and
  `nifra capabilities check` print it on every run, and it fails nothing and lowers no level. A mount
  on the analyzed app without a reason fails with the new `opaque-mount-undeclared` finding, which
  suggests `merge()` for a nifra `server()` and `opaque` for anything else. A mount whose app publishes
  composed evidence (the API `createWebApp` mounts) is not reported. `webProjectEvidence` accepts a
  `mounts` entry without an evidence provider when it declares `opaque`. New exports:
  `reflectMounts` and `ReflectedMount` from `@nifrajs/core/reflection`, `CapabilityGap` from
  `@nifrajs/core/capabilities`; project evidence snapshots gain an optional `mounts` list, absent for
  an app with no mounts.
- 28f3aaf: feat(core): a path can end in optional params, written `:name?`. The route serves the path with the
  param and without it:

  ```ts
  app
    // GET /users and GET /users/42
    .get("/users/:id?", (c) =>
      c.params.id === undefined ? { all: true } : { id: c.params.id }
    )
    // GET /archive, GET /archive/2026 and GET /archive/2026/09
    .get("/archive/:year?/:month?", (c) => ({
      year: c.params.year,
      month: c.params.month,
    }));
  ```

  - Optional params are whole segments at the end of the path. Several in a row are filled left to
    right: a later one is present only when every earlier one is. A `?` anywhere else (`/a/:id?/b`,
    `/v-:id?`) is literal text, as before.
  - An optional param is typed `string | undefined`. When the path omits it, it is absent from
    `c.params`, not an empty string. A `params` schema that requires it answers `422` on the shorter
    path.
  - The route is registered once per path it serves, with the same handler, schema and hooks.
    `app.routes()`, `group()`, `merge()`, `implement()`, `ws()` and the typed registry all see those
    paths, so `GET /users` registered next to `GET /users/:id?` throws `DUPLICATE_ROUTE`. A route that
    is rejected leaves none of its HTTP paths registered.
  - The typed client calls each path: `api.users.get()` and `api.users({ id }).get()`.
  - `defineContract` accepts the same paths; two operations that serve the same method and path are
    refused.
  - `expandOptionalParams(pattern)` from `@nifrajs/core/pattern` returns the paths a pattern serves,
    shortest first. `Router.add` from `@nifrajs/core/router` registers exactly the pattern it is given;
    a caller that wants the optional form adds each expanded pattern.
  - `routePatternOverlap` compares every path each side serves, under one work budget for the call.

  feat(edge): the compact server accepts the same optional params.

  feat(schema): `toOpenAPI` emits one operation per path an optional-param route serves. A shorter
  path declares only the parameters it has. For a contract, the operation name is the `operationId` of
  the full path, and the shorter paths carry none.

  feat(cli): `nifra check` reports `NF-C026` (warning) for a param followed by `?`, `*`, `+`, `{`, `(`
  or `<` that the path grammar reads as literal text, and names a `?` route that no request can reach.
  `// nifra-expect param-modifier` above the registration marks a deliberate literal. Overlap and
  duplicate checks read an optional-param route as every path it serves.

- 6d20355: feat(core): a path param can say which values it accepts, written in braces after the name. A
  request whose value does not fit is not served by that route:

  ```ts
  app
    // /users/me is its own route; /users/42 is this one; /users/ada is a 404
    .get("/users/me", () => ({ me: true }))
    .get("/users/:id{[0-9]+}", (c) => ({ id: Number(c.params.id) }))
    // a list of values, and a count
    .get("/img/:size{thumb|full}/:file", (c) => ({
      size: c.params.size,
      file: c.params.file,
    }))
    .get("/countries/:code{[A-Z]{2}}", (c) => ({ code: c.params.code }))
    // inside a segment, and optional at the end of a path
    .get("/files/:name.:ext{png|jpg}", (c) => ({
      name: c.params.name,
      ext: c.params.ext,
    }))
    .get("/posts/:page{[0-9]+}?", (c) => ({ page: c.params.page ?? "1" }));
  ```

  - A constraint is one character class with an optional count (`[0-9]`, `[a-z0-9_-]+`, `\d{4}`,
    `\w{2,8}`), or a list of two or more values (`png|jpg|webp`). A class holds letters, digits, ranges
    of them, `\d`, `\w` and `. _ ~ ! $ & ' ( ) + , ; = @ -`; there is no negated class and a count
    starts at one. Anything else in braces (`:id{int}`, `:id{.+}`, `:id{[0-9]+|[a-z]+}`) is literal
    text, as before.
  - The param stays a `string`, keyed by its bare name: `Params<"/users/:id{[0-9]+}">` is
    `{ id: string }`.
  - The value is checked as it was sent, before percent-decoding. `/users/4%32` does not fit
    `:id{[0-9]+}`; a broader route beside it serves that request.
  - The narrowest route answers, whatever the order of registration: literal text, then a list, then a
    class, then a bare `:param`, then a wildcard. Between two constraints of a kind, the one that
    accepts fewer values is tried first. A method the narrowest matching route does not have answers
    `405`, as it does for a literal route beside a param route.
  - Two spellings of one constraint (`[0-9]+`, `\d+`, `[0-9]{1,}`) are one route: the same method
    registered on both throws `DUPLICATE_ROUTE`.
  - Inside a segment the text around the params is placed first and each value is then checked; the
    router does not look for another split.
  - `routePatternOverlap` takes constraints into account: `/users/me` and `/users/:id{[0-9]+}` do not
    overlap.
  - `@nifrajs/core/pattern` exports `paramConstraint(text)`, which reads a constraint at the start of
    `text`, and the `ParamConstraint` type. A param part of a compiled mixed segment carries its
    constraint as `c`.

  feat(edge): the compact server accepts the same constraints.

  feat(schema): `toOpenAPI` writes a constrained param into the path template by its bare name
  (`/users/{id}`). Its schema is `{ type: "string", pattern }` for a character class and
  `{ type: "string", enum }` for a list of values; a declared `params` schema still takes precedence.

  feat(client): a constrained param is passed by its bare name, `api.users({ id: "42" }).get()`. Two
  param routes at one position (`/users/:id{[0-9]+}` beside `/users/:slug`, or a param beside a
  wildcard) are each callable, picked by the name of the key. The client does not check a value
  against its constraint.

  feat(cli): `nifra check` accepts a supported constraint and keeps reporting other text in braces
  (`NF-C026`); `NF-C024` and `NF-C025` follow the router's reading of a constraint. `nifra routes` and
  the generated client calls print the bare name. `nifra scaffold` refuses a page path that carries a
  constraint.

  feat(testing): `runAdversarialContract` builds a request path whose values satisfy each param's
  constraint, and fills a part-literal segment (`/files/:name.json`) param by param.

  feat(web): a route file name that would read as a param constraint (`[id]{a|b}.tsx`) is refused at
  build time with a message that names the file. `llms.txt` prints client calls with the bare name.

- d50f73e: feat: generated route types

  Every route file gets a generated `Route` namespace, imported from `./+types/<name>` by both halves
  of the route:

  ```ts
  // routes/blog/[slug].backend.ts
  import type { Route } from "./+types/[slug]"
  export const loaderOutput = t.object({ title: t.string() })
  export async function loader({ api, params }: Route.LoaderArgs) { ... }

  // routes/blog/[slug].tsx
  import type { Route } from "./+types/[slug]"
  export default function Post({ data, params }: Route.ComponentProps) { ... }
  ```

  `Route.Params` comes from the path (`[id]`, optional `[[lang]]`, catch-all `[...path]`).
  `Route.LoaderData` and `Route.ActionData` are the output types of `loaderOutput` and `actionOutput`,
  so a component is typed with exactly what reaches it. `Route.LoaderArgs` types `api` from the app's
  `backend/app.ts`, which `.nifra/types/register.d.ts` registers once with `@nifrajs/client`'s new
  `Register` interface; no route imports the backend for its types.

  `nifra types` writes the files to `.nifra/types` (and `--check` fails when one is stale); `nifra dev`,
  `nifra build` and `nifra check` refresh them, and `nifra dev` keeps them current as routes are added
  or removed. A route resolves `./+types/<name>` through `"rootDirs": [".", "./.nifra/types"]` in
  tsconfig, which the scaffolded site and ISR apps now carry; `nifra types` says so when it is missing.
  `@nifrajs/web/route-types` exports the generator.

- 52bb49e: Support TypeScript 5, 6, and 7 in Nifra's syntax and response-reflection scanners. TypeScript 7 projects use its unstable AST and asynchronous project APIs through a shared compatibility session, with unsupported compiler majors failing closed.
- a158b74: feat(web): a page file under a mount fails at startup, at build and in `nifra check`, instead of
  answering with the mount's 404. A mount in front of the page router - the backend at `apiPrefix`, a
  `mounts` entry, or an `app.mount()` inside `use` - answers every request under its path, and its 404
  is final (`fallbackOn: 404` only tries the next mount), so a page there could never render.
  `createWebApp` now throws at startup, naming each file, the URL it serves and the mount; `nifra build`
  refuses to build; and `nifra check` reports `NF-C027` for a page under the backend's prefix, reading
  `apiPrefix` when `backend/framework.ts` exports it as a string literal (an `info` finding says so when it does
  not).

  `backend/framework.ts` can export `apiPrefix`, `apiStrip`, `mounts`, `csp` and `nonce`. `nifra dev`,
  `nifra build` (the generated server entry and the static prerender), `nifra mcp`'s render tool and the
  hydration gate pass the same set to `createWebApp`, and the render tool and the hydration gate now
  apply `use` as well. A field of the wrong type fails at load, naming it, and a value
  `nifra.config.ts` exports must be the one `backend/framework.ts` exports, or the build stops. `nifra routes`
  lists the backend under the configured prefix, at the served path when `apiStrip` is set.

  New exports: `preRouteMountPaths` from `@nifrajs/core/mount`; `shadowedPages`,
  `formatShadowedPages`, `normalizeMountPath` and `ShadowedPage` from `@nifrajs/web/route-manifest`;
  `SERVER_ENTRY_OPTIONS` and the `optionImports` option of `generateServerEntry` and `buildTarget` from
  `@nifrajs/web/build`.

  Upgrading: an app with a page file under its backend prefix (`routes/api/*` with a backend)
  started before and answered that page with a 404; it now fails to start until the file moves out of
  the prefix or the prefix changes.

### Patch Changes

- f96196f: `nifra dev` on the Bun pipeline applies the `define` from `nifra.config.ts` to the browser bundle and to server rendering, as `nifra build` does. Vue's feature flags reach the dev client, so the "Feature flags ... are not explicitly defined" warning no longer appears. A config `define` entry wins over the same name in the app's own `bunfig.toml`, and a value that is not a string is refused by name.
- 20c05b2: `nifra check` reports its import finding as "backend code in browser code", and `nifra_frontend` and `nifra_learn` point at the route's `.backend.ts` half for loaders, actions and their output schemas.
- 736fae8: `nifra check` treats a value re-export (`export { x } from "y"`, `export * from "y"`, `export * as ns from "y"`) as an import edge, the way a bundler does. The server-only import scan, its transitive chain through barrel files, and the zone import check (NF-C028) now follow re-exports. `export type …` re-exports, and with a TypeScript install an all-type named re-export, are skipped as before.
- a5cf1c3: `nifra check` on a project using TypeScript 7 completes when it follows an import into a module outside the scanned set, such as a `.js` helper with its own imports. Previously the whole check stopped with "TypeScript 7 source file was not preloaded". The import scan reads such a module with its lexical rule. For the SQL scan, such a module proves no constant, the same as a module that does not parse.
- 2ed4c59: `nifra_run`, `nifra_render`, `nifra_ws`, `nifra_test`, the `nifra check` typecheck and the `nifra fix` rebuild and codemod start their child processes with the Bun that runs nifra, not the first `bun` on `PATH`. An MCP client that starts `nifra mcp` with a minimal `PATH` no longer breaks them, and a `bun` shim earlier on `PATH` is never picked up.
- 8b8dde2: `nifra contracts snapshot` writes `contracts.lock.json` routes, and `nifra sdk` emits operations, in code-unit order instead of `localeCompare` order, so the files a project commits come out the same on every machine. A lock or SDK whose routes the two orders rank differently (mixed case, `-` beside `_`) is reordered once when it is next written; `nifra contracts check` compares routes by key and is unaffected.
- 8739624: The contracts lock digest covers schema properties named `title`, `description`, `default`, `example` or `examples`, and the instance data inside `enum` and `const`. Those annotation keywords on a schema itself still do not count as a contract change. A lock written by an earlier release reports each route with such a property as changed once; review it and run `nifra contracts snapshot`.
- cc3e0fa: The contracts lock digest covers a schema property named `__proto__`, so `nifra contracts check` reports a change to that property's schema.
- 20c05b2: `nifra_docs`, `nifra_example` and `nifra_types` match a camelCase heading by its whole word as well as its parts, so a `websocket` query finds the WebSockets section by name.
- f23d036: `nifra doctor --fix` re-points a path dependency it copies from an ancestor `package.json` (`file:`, `link:`, `portal:`, or `./`/`../` specs) so the copy names the same directory from the package being fixed. Previously the spec was copied unchanged and resolved against the wrong directory. Version ranges and `workspace:` specs are copied as before.
- 612fdfe: `nifra_explain` shows a codeframe only from project source files. A stack frame naming a dotfile or anything under a dot directory, such as `.env` or `.git/config`, gets no source excerpt.
- 0e622ae: NF-S001 reads a gate written as an arrow or function expression by the name it is bound to, such as `const requireAuth = async () => …` or `{ canEdit: () => … }`, so a fail-open catch in one is reported like one in a function declaration.
- d90e509: fix(cli): the `nifra_gallery` MCP tool declares itself non-destructive and idempotent in its
  annotations, so clients that gate tool calls on those hints run it without asking.
- 8a2e7e5: fix(cli): `nifra assure --hydration` hydrates every route in its DOM run and fails when hydration does
  not happen. With `happy-dom` installed, the run could not load a code-split client entry, imported
  the entry only once (so routes after the first were never hydrated), and checked the page before the
  framework had hydrated it. It now builds the entry so its chunks load from disk, gives each route its
  own copy, waits for the document's `data-nifra-hydrated` marker (up to 5s) and reports a route that
  never gets there. An error the client throws while hydrating is reported too. The page data comes
  only from the document's handover, as in a browser, and framework runtimes get the DOM globals they
  use (Vue's `SVGElement`).
- d1e82be: The hydration gate (`nifra assure --hydration`, `nifra_hydrate`, hydration replays) no longer reports a false NF-H001 when a project's config or loader prints to stdout: the runner's answer travels on its own tagged line, and `console.log` output from project code goes to stderr. A run now stops after five minutes, `nifra_hydrate` stops when the MCP call is cancelled, and the runner's output is bounded.
- 3e7cb83: The import scanners behind `nifra check`, `nifra doctor` and the capability provenance check read an import or re-export clause by its grammar: a default binding, then `* as name` or a `{ … }` list. Previously they scanned lazily to the next `from`. A long module with many `export const` lines and no string literal now scans in linear time; 16,000 lines took over 4 seconds before. Each re-export is attributed to its own line, and minified `import{a}from"x"` is read too.
- d2e392a: feat(cli): `nifra init-agents --sync-mcp` re-pins the `@nifrajs/cli@x.y.z` MCP launch in `.mcp.json`,
  `.cursor/mcp.json`, `CLAUDE.md` and the `## MCP server` section of `AGENTS.md` to the nifra the
  project installs. Only the version changes; every other byte stays as it is, no file is created, and
  a second run is a no-op. The CLI-version drift warnings from `nifra mcp` and `nifra doctor` recommend
  it, `nifra doctor` flags a stale pin even when the CLI itself matches, and a plain `nifra init-agents`
  run points any kept file with a stale pin at the flag.
- a84f546: `nifra verify --release` runs the leak matrix (`bun run check:leak-matrix`): every way server code or a
  credential can reach a browser, against both bundlers, both dev servers, the server build, each
  framework's route syntax and each deploy target's output.
- 9fc5ef3: `nifra manifest emit --sign <keyId>` is available only from the CLI. The `nifra_manifest` MCP tool no longer lists `sign` in its input schema and answers a call that passes it with `{ ok: false, error: "sign is available only from the nifra CLI" }`, so an agent cannot ask the operator's `manifest.signer` callback to sign a manifest. Commands declare such fields with the new `cliOnlyFields` on their spec; the catalog entry carries them, and `commandMcpInputSchema()` gives the schema an MCP tool advertises.
- 0140def: `nifra_run` and `nifra_ws` return as soon as the answer is written. An app that keeps a handle open at load, such as a database pool or an interval, made each call wait out the 30-second child timeout.
- 6745d2a: `nifra mcp` runs no project code in its own process and keeps none of the project's `.env`. The tools that load the app (`nifra_context`, `nifra_routes`, `nifra_check`, `nifra_openapi` and the rest), the routes and OpenAPI resources, and the tools, resources and prompts the app declares on its backend run in a fresh subprocess per call, started in the project's directory. Each call sees the project's current code and its `.env`, wherever the client started the server, and a config or backend that exits or hangs fails only that call. `nifra_run`, `nifra_render`, `nifra_ws` and `nifra_hydrate` also start their processes in the project's directory. A server that Bun started with `.env` values serves from a copy of itself that never loads them; values set in the environment and `--env-file` values are kept. In a monorepo, each app's tools see that app's `.env` and no longer the root's; to share values across apps, set them in the environment or pass `--env-file`. A call that loads the app costs one process start, tens of milliseconds, more when the config imports heavy plugins.
- 3c70d9c: `nifra mcp --env-file <path>` values now reach the processes its tools start: `nifra_run` (one-off and `warm`), `nifra_render`, `nifra_ws`, `nifra_hydrate`, `nifra_test` and the `nifra_db_*` tools see them, as the app's own tools and the tools that load the app do.
- 429eff5: `nifra_run` and `nifra_render` with `warm: true` reuse one hot worker for the whole MCP session, as documented, instead of starting a new one per call. The source fingerprint that restarts the worker on a change no longer walks `node_modules`, build output or dot directories.
- ed12674: `nifra openapi` works on an API-only app: with no `nifra.config.ts` or `backend/framework.ts`, it reads `backend/app.ts` alone instead of asking for a UI adapter.
- c224eda: `nifra review --diff` no longer passes a change while the project has a type error in a file outside the diff. A change can break a caller it never touched, so the `typecheck` check reports `unavailable` with reason `filtered-out-of-scope` and the review is `inconclusive`. The text report names the reason next to each unavailable check.
- 58c092b: `nifra sdk` generates the client for a backend whose routes it reads from `backend/app.ts`, instead
  of failing before it writes anything.
- 82f2e7d: `nifra sdk --lang go` writes a property's JSON name into a struct tag only when Go's `encoding/json` can read it there. A property name with a quote, backslash, backtick, comma or control character has no struct-tag spelling. Such a field is left out and reported like any other unsupported schema, and `--strict` refuses the document. A property named `-` is tagged `json:"-,"`, so it is no longer dropped.
- 7911e4a: NF-S002 flags a comparison against a secret read from configuration: an `UPPER_SNAKE` member such as `process.env.API_TOKEN` or `env.WEBHOOK_SECRET`, and a string-keyed read such as `process.env["API_KEY"]`. PascalCase enum members such as `ts.SyntaxKind.PlusToken` stay unflagged.
- c8a345d: `nifra check` reads every `secretExemptions` entry in `nifra.config.ts` when a string in it holds a bracket, brace or colon, such as the file `routes/[lang]/index.tsx`, instead of dropping that entry and the ones after it.
- bc73e9c: `nifra_test` keeps `pattern` inside the selected project. A pattern that resolves outside it, by `../`, an absolute path or a symlink, is refused before `bun test` starts.
- c4567cf: `nifra_test` keeps only the first 4,000 and last 8,000 characters of a test run's output as it reads, instead of holding all of it before trimming, so a run that prints hundreds of megabytes no longer grows the MCP server's memory with it. When output was dropped, the result marks where and how many bytes were left out.
- e8df2af: `nifra fix --code NF-S002` rewrites every flagged comparison in a file in one pass, found from the syntax tree rather than the reported line. A file with several comparisons, a property operand such as `headers.signature`, or a `"use server"` directive now comes out correct, and an existing `timingSafeEqual` import no longer collides with the added helper.
- e414818: `nifra check` parses a `.ts`, `.mts`, or `.cts` file as TypeScript instead of TSX in its SQL interpolation scan, security rules, nano and island lints, and route source facts. A generic arrow (`<T>(items: T[]) => ...`) or an angle-bracket cast in such a file no longer makes the file unparsable or hides the code after it from those checks, so findings they missed there now appear.
- 0fb7a13: `nifra check`'s typed-client rewrite for a simple own-API `fetch` appends a path segment the client reserves (`get`, `post`, `options`, `index`, `then` and the rest) with a call, as in `api.blog("post").get()`, so the suggested code reaches the route. Previously it suggested `api.blog.post.get()`, which the client cannot resolve.
- 88178b4: `nifra upgrade`:

  - Removing a dependency whose successor is already declared keeps `package.json` valid when the removed entry is the last one in its block. An edit that would leave a manifest unparseable is not written.
  - `dist/`, `build/` and `coverage/` directories at the workspace root are skipped like nested ones, so build output and coverage reports are no longer rewritten.

- 38cf032: `nifra build` for the `vercel` target writes to `.vercel/output`, where `vercel deploy --prebuilt`
  reads it, unless `--out` names another directory.
- 19f1c8b: `nifra verify` and `nifra_verify` report a gate whose `package.json` script the project does not declare as `undeclared` instead of running it and failing. A project that declares `lint` and `test` gets those two gates run and the rest listed as not declared; the run passes when every gate that ran passed, and fails when none ran.
- 3734451: The verification work graph behind `nifra prove` (`nifra_prove`):

  - `.svelte`, `.vue`, `.mdx` and `.css` files are app source. An edit to one after the last build makes the build stale, and each file is a node of the graph.
  - A changed file under `routes/`, `frontend/`, `backend/` or `shared/` that the graph does not model, such as a deleted module, impacts every route and needs proof. Previously the plan was empty and the change was reported as done.

- 4801cac: `diffNifraManifests` and `nifra manifest diff` diff a route that is new in the candidate manifest against an empty route. The capabilities it declares are reported as added and breaking, and a `pii` or `secret` response classification as an increase that is breaking, the same as when an existing route makes that change. A new route that declares no capability and returns public data is still only an added route.
- ef28ef9: CLI output that lists routes, files, findings or packages - `nifra routes`, `nifra doctor`, `nifra check`, `nifra port`, `nifra manifest`, `nifra sync-manifest`, `nifra graph`, `nifra types` and the generated SDK - is ordered by code unit, so it comes out the same on every machine and in every locale.
- 9ccf198: `handleRpc` takes `exposeToolErrors`, which answers a throwing tool with `Tool execution failed: <message>` instead of the bare text. It is off by default, so a remote caller still sees nothing from an error message. `nifra mcp` turns it on for its stdio server, so the local agent sees why a project tool failed, for example the error that stopped the backend from loading.
- 0d8d426: fix(cli): `nifra mcp` no longer answers for a different nifra release than the project installs. When
  the project has its own `@nifrajs/cli` at another version, the server hands the stdio session to the
  project's `node_modules/.bin/nifra mcp` (passing an explicit project dir through). When that is
  impossible - no project CLI, no linked bin, or a hand-off that still disagrees - `nifra_check`,
  `nifra_types`, `nifra_docs`, `nifra_example`, `nifra_assure` and `nifra_contracts` fail with the
  version split and the command that fixes it, while release-independent tools keep working.
- ff87ed3: `nifra migrate layout` finds an SFC's script blocks however their closing tag is spaced (`</script >`).
- ba5dd1c: feat(web): a directory's route middleware runs before every page in it and below.

  ```ts
  // routes/account/_layout.backend.ts
  import { type RouteMiddleware, redirect } from "@nifrajs/web";

  export const middleware: RouteMiddleware = ({ request }) => {
    const signedIn =
      request.headers.get("cookie")?.includes("session=") ?? false;
    return signedIn ? undefined : redirect("/login");
  };
  ```

  Route middleware runs on the server, outermost first, before the layouts' loaders (gates included)
  and the page's loader or action, for document requests, client navigations and form posts alike, and
  before a nested `_404` in its directory. It returns nothing to let the request through, or returns or
  throws a `redirect()`, a status such as `notFound()`, or a `Response` to answer with it. `ctx.set` adds
  headers and cookies, and `ctx.params` holds the params of its directory's URL prefix. It never reaches
  the client bundle, and a directory may export it from `_layout.backend.ts` without a frontend layout.

- dc2d4d3: fix(cli): duplicate-install findings name a copy reached through a symlink out of its install

  When an importer reaches a copy of an identity-sensitive package through a symlink that points
  outside its own install (another project's `node_modules` linked into a shared package, or a
  `bun link`), `nifra doctor` prints a `links:` line with each link and its target, and the
  `nifra check` duplicate-install diagnostic names the link on that copy and lists it ahead of both
  fixes. The identity preflight carries it as `copies[].links` and `provenance`. Package-manager store
  links inside an install are not reported.

- d1e2f50: feat: starters type their routes with the generated `./+types`

  The site and ISR starters type the landing page as `import type { Route } from "./+types/index"`:
  `props: Route.ComponentProps` in the page, `Route.LoaderArgs` / `Route.ActionArgs` in its backend
  half. `data` is the `loaderOutput` schema's type, which is what reaches the browser. A scaffold
  ships its `.nifra/types`, so the types resolve right after `bun install`, before any nifra command
  has run. The Svelte starter types its `$props()` the same way, and the Vue starter types the props it
  declares from `Route`. Svelte and Vue scaffolds include their `.svelte` / `.vue` files in
  `tsconfig.json`, so svelte-check, vue-tsc and the editor type-check routes. `nifra_frontend`'s
  loader-typing guidance now points at the route types.

- 562b4af: fix(client): a `.` or `..` param value is refused instead of sent

  A URL reads a `.` or `..` path segment as a step to another path, in every encoding, so
  `api.users({ id: ".." }).delete()` was a request for `DELETE /`, not for a user named `..`.

  - A call whose path has a `.` or `..` segment sends nothing and resolves to
    `{ ok: false, status: 0, data: null, error: { error: "invalid_path" } }` - the shape a network
    failure takes. No `onRequest` hook runs and nothing is retried.
  - `.subscribe()` reports `invalid_path` through `onError`, then closes. `.ws()` throws before a
    socket is opened.
  - `inProcessClient` and `testClient` behave the same way.
  - Values that only contain dots (`a.b`, `...`, `.hidden`) and a wildcard value such as `a/../b`
    (sent as one encoded segment) are unaffected.
  - The Python and Go clients from `nifra sdk` refuse the same values: Python raises `ValueError`,
    Go returns an error.

  Validate a param where it is read: a `.` or `..` sent by another client still reaches the route
  as the param's value.

- 81c720e: fix(client): a segment that is part literal, part param is callable through the typed client

  A route such as `/files/:name.json`, `/post-:id` or `/v:major.:minor` could not be reached through
  the typed client: `:name.json` was typed as a param named `name.json` whose call sent the value
  without `.json`, and `post-:id` was typed as a property that sent the pattern text itself. Such a
  segment is now a call with the segment as the request carries it:

  ```ts
  await api.files("report.json").get(); // GET /files/:name.json, c.params.name === "report"
  await api("post-42").get(); // GET /post-:id
  await api("v1.2").get(); // GET /v:major.:minor
  ```

  - The argument is typed as the segment's literal text around any string (`` `${string}.json` ``), so
    `api.files("report.txt")` does not compile. A constraint is not part of the text:
    `/img/:id{[0-9]+}.png` takes `` `${string}.png` ``, and the server decides whether the value fits.
  - The value is sent as one encoded segment, as a param value is: a `/` in it never adds a path level.
  - A static segment at the same position keeps its exact text (`api.files("index.json")` is
    `/files/index.json` when that route exists, which is the route the server picks), and a
    whole-segment param keeps its call by name (`api.files({ id })`).
  - Two such segments at one position that accept the same text resolve to the types of the one
    registered first.
  - `@nifrajs/core` exports `RequestPath<Path>`, the same reading for a whole path:
    `RequestPath<"/files/:name.json">` is `` `/files/${string}.json` ``, a constraint reads as
    `${string}`, and a path ending in optional params is one template per form.
  - The cli's route listings and the generated `llms.txt` print the call the same way
    (`` api.files(`${name}.json`) ``), and print an unnamed wildcard as `({ "*": rest })`.

- af1e8af: Release verification takes `--shared-runner`, which leaves out the timing gates and names them for a local run, and a failed gate now shows the last lines its command printed.
- 5a63dd4: feat(web): pages can carry a strict Content-Security-Policy and still be cached.
  A per-request nonce makes every document unique, so nifra marks a nonce-bearing page
  `private, no-store` and no shared cache (`withISR`, a CDN) may store it. `createCspPolicy({ header })`
  is the cacheable alternative: pass it to `createWebApp({ csp })` (or `renderPage({ csp })`) instead of
  `nonce`. A document then carries a nonce only when it has a script specific to this request (a
  deferred value, or `meta` naming the nonce in `unsafeInlineScript`). Every other document is
  nonce-free, its constant inline scripts are allowed by sha256 hash, and its CSP header is the same on
  every request. `header` receives `sources`, the `script-src` list the document needs.
  `nifraScriptHashes(adapter)` returns the hashes for a policy set at a proxy or CDN. Passing both `csp`
  and `nonce` throws.

  The page-state handover is now one inert `<script type="application/json" id="__nifra-handover">`
  instead of an executable script that assigned `window.__NIFRA_DATA__` and its siblings, so page data
  needs no nonce or hash under any policy. The client entry assigns the same globals before anything
  reads them. Code that read those globals from an inline script running before the client entry must
  run after it, or read the handover element (`HANDOVER_ID`). `nifra assure --hydration` reads the new
  format. `RenderAssemblyCache` loses its `tailMid` and `tailData` slots.

  `withISR` warns once when it wraps an app created with `nonce`, since it can never store one of its
  pages. It also remembers, for its revalidate window, keys whose page answered `private` or
  `no-store` and skips the store lookup for them. A remembered key that turns cacheable is stored again.

- f90bf81: On Windows, `nifra upgrade` leaves build output and coverage alone, `nifra_explain` shows a codeframe for project source under a short path, and `nifra i18n check` names its entry with `/`. `nifra check` reports findings in the same order on every platform, and `nifra mcp` keeps the variables a process has besides its `.env` files: the ones Windows copies into every subprocess and the ones a bunfig preload sets.
- Updated dependencies [a8b33bc]
- Updated dependencies [c3057ee]
- Updated dependencies [dde125b]
- Updated dependencies [22e2af8]
- Updated dependencies [72b62fa]
- Updated dependencies [aa44e93]
- Updated dependencies [4a3ee60]
- Updated dependencies [963694f]
- Updated dependencies [57356c0]
- Updated dependencies [682d8bf]
- Updated dependencies [4ab5c6a]
- Updated dependencies [bd6786e]
- Updated dependencies [a0cfffa]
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
- Updated dependencies [9868241]
- Updated dependencies [dd0d5c1]
- Updated dependencies [6ce7975]
- Updated dependencies [5f1f3d8]
- Updated dependencies [6c978a1]
- Updated dependencies [7669f56]
- Updated dependencies [a77b341]
- Updated dependencies [ce169a2]
- Updated dependencies [b83d400]
- Updated dependencies [214d674]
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
- Updated dependencies [0e9b167]
- Updated dependencies [bbdc5a1]
- Updated dependencies [10bc446]
- Updated dependencies [e8270d9]
- Updated dependencies [d942c33]
- Updated dependencies [ef28ef9]
- Updated dependencies [ef28ef9]
- Updated dependencies [d4d40a5]
- Updated dependencies [0f486f2]
- Updated dependencies [37dff1d]
- Updated dependencies [d4a79de]
- Updated dependencies [9ccf198]
- Updated dependencies [ff4a062]
- Updated dependencies [29c6c94]
- Updated dependencies [43ba944]
- Updated dependencies [46c741a]
- Updated dependencies [7bfa25e]
- Updated dependencies [216fe27]
- Updated dependencies [52bb49e]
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
- Updated dependencies [4936309]
- Updated dependencies [fb7c5b3]
- Updated dependencies [715186c]
- Updated dependencies [4b8d8de]
- Updated dependencies [f56b6a8]
- Updated dependencies [8fa902c]
- Updated dependencies [085e852]
- Updated dependencies [0dac7ec]
- Updated dependencies [b64c3ee]
- Updated dependencies [dc2d4d3]
- Updated dependencies [d1e2f50]
- Updated dependencies [784d772]
- Updated dependencies [af7648c]
- Updated dependencies [fab1d24]
- Updated dependencies [1afbe9f]
- Updated dependencies [bda9637]
- Updated dependencies [562b4af]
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
  - create-nifra@4.0.0
  - @nifrajs/core@4.0.0
  - @nifrajs/schema@4.0.0
  - @nifrajs/web@4.0.0
  - @nifrajs/client@4.0.0
  - @nifrajs/i18n@4.0.0
  - @nifrajs/testing@4.0.0
  - @nifrajs/mcp@4.0.0
  - @nifrajs/mcp-db@4.0.0
  - @nifrajs/runner@4.0.0
  - @nifrajs/agent-review@4.0.0

## 3.5.0

### Patch Changes

- 6430334: Add the provider-neutral, content-free review report contract and expose `nifra review` through the CLI, authenticated agent RPC, and Workbench-safe view projections.
- Updated dependencies [6046984]
- Updated dependencies [ac27343]
- Updated dependencies [d5b7c22]
- Updated dependencies [6430334]
- Updated dependencies [82c3018]
  - @nifrajs/core@3.5.0
  - @nifrajs/web@3.5.0
  - @nifrajs/agent-review@3.5.0
  - @nifrajs/schema@3.5.0
  - @nifrajs/testing@3.5.0
  - @nifrajs/client@3.5.0
  - @nifrajs/mcp@3.5.0
  - @nifrajs/runner@3.5.0
  - create-nifra@3.5.0

## 3.4.0

### Patch Changes

- 8d23613: Add the opt-in `@nifrajs/webmcp` package: typed WebMCP registration, core-backed receipts, deterministic predictive-UI reconciliation, and host-independent conformance checks. Also tighten agent execution cancellation cleanup so aborted local work cannot leak into later turns.
- 8d23613: Add an opt-in Vite aggregate-CSS and deferred stylesheet-loading path that prevents lazy-route prefetch from attaching additional stylesheets before hydration.
- Harden MCP error responses and browser-origin defaults, confine scaffold writes to `routes/`, and
  make sanitized HTML require an explicit sanitizer function.
- Updated dependencies [8d23613]
- Updated dependencies [8d23613]
- Updated dependencies
- Updated dependencies [719d82e]
  - @nifrajs/mcp@3.4.0
  - @nifrajs/web@3.4.0
  - @nifrajs/core@3.4.0
  - @nifrajs/schema@3.4.0
  - @nifrajs/testing@3.4.0
  - @nifrajs/client@3.4.0
  - @nifrajs/runner@3.4.0
  - create-nifra@3.4.0

## 3.3.0

### Patch Changes

- @nifrajs/client@3.3.0
- @nifrajs/core@3.3.0
- @nifrajs/mcp@3.3.0
- @nifrajs/runner@3.3.0
- @nifrajs/schema@3.3.0
- @nifrajs/testing@3.3.0
- @nifrajs/web@3.3.0
- create-nifra@3.3.0

## 3.2.0

### Minor Changes

- 652201a: Make islands the first-class interactivity lane for zero-runtime vanilla pages. `@nifrajs/web/islands`
  now exports `defineIsland` to type an enhancer's props and `createIslandBus` for typed pub/sub between
  islands that share no state. `nifra check` gains `NF-C020`, warning when an island enhancer wires an
  event listener but returns no cleanup, and `nifra scaffold` emits a golden vanilla route stub. New
  "Islands" cookbook documents the counter, cart-badge, and filter patterns.
- 19a9f84: Add `nifra_frontend` (MCP) and `nifra frontend` (CLI): a symptom-indexed catalog of client-side
  footguns across every adapter (React, Preact, Solid, Vue, Svelte, vanilla). Each entry returns the
  cause, the concrete fix, and how to verify it. It splits along the seam `nifra_check` already owns: the
  adapter-independent boundary issues (a server-only import leaking into a client component, a hydration
  mismatch, a duplicated framework runtime, loader-data typing) point at the `nifra_*` tool that fixes
  and checks them, while the per-framework reactivity-loss idioms (Vue ref, Solid props, Svelte runes,
  React effect deps) point at that framework's own ESLint plugin rather than re-implementing it. Reach
  for it when a rendered page misbehaves and the static check is green. The tool is project-independent,
  so it is served on every transport (project stdio, `nifra docs-mcp`, and the site's `/mcp` worker), and
  the per-framework `nifra_scaffold` notes now route to it.
- 25305bb: Add `@nifrajs/web/nano`, the explicit-reactivity lane for small apps that want local state without a
  framework runtime. It exports `signal`, `computed(fn, [deps])` with an explicit dependency array,
  `resource(fetcher, [deps])` - an async cell with a `pending`/`error`/`ready` value union that aborts a
  superseded fetch and drops its stale result - and `bind` / `bindList` / `bindResource` DOM edges, all
  with no virtual DOM and no auto-tracking. Because every reactive edge is a visible call, `nifra check`
  gains three static lints: `NF-C021` (a `bind`/`bindList`/`bindResource` whose disposer is discarded),
  `NF-C022` (a `bindList` keyed by the array index), and `NF-C023` (a `computed`/`resource` that reads a
  signal its deps omit). `nifra scaffold` accepts `variant: "stateful"` to emit the golden nano island
  pattern on a vanilla project, and a new "nano" cookbook documents signals, keyed lists, async state,
  and where the lane stops.

### Patch Changes

- e7d55cc: Centralize repository verification gates behind stable, ID-addressed plans and expose the same plan through the project MCP server, so default and release verification cannot drift when gates change.
- e88c23a: Infer typed status responses across lifecycle hooks and contract-first routes, preserve precise
  success and error narrowing in the client, and optionally include supported response types in
  build-time OpenAPI output. Unsupported TypeScript types remain opaque and explicit runtime schemas
  remain authoritative.
- 4c81384: Harden Windows Bun dev re-exec entry detection and TypeScript route navigation across short/long path aliases.
- Updated dependencies [1a041a9]
- Updated dependencies [652201a]
- Updated dependencies [6aa39aa]
- Updated dependencies [3aefb12]
- Updated dependencies [8b58d1f]
- Updated dependencies [c4ed8f7]
- Updated dependencies [cefedc2]
- Updated dependencies [25305bb]
- Updated dependencies [095c320]
- Updated dependencies [7504864]
- Updated dependencies [e88c23a]
- Updated dependencies [c39712e]
- Updated dependencies [9010fd3]
- Updated dependencies [7551709]
- Updated dependencies [ea2356e]
- Updated dependencies [a816b87]
  - @nifrajs/mcp@3.2.0
  - @nifrajs/testing@3.2.0
  - @nifrajs/web@3.2.0
  - @nifrajs/core@3.2.0
  - @nifrajs/client@3.2.0
  - @nifrajs/schema@3.2.0
  - @nifrajs/runner@3.2.0
  - create-nifra@3.2.0

## 3.1.0

### Patch Changes

- Updated dependencies [5b78473]
- Updated dependencies [1400f6c]
- Updated dependencies [8b136ee]
- Updated dependencies [a7db515]
  - @nifrajs/core@3.1.0
  - @nifrajs/web@3.1.0
  - @nifrajs/client@3.1.0
  - @nifrajs/mcp@3.1.0
  - @nifrajs/schema@3.1.0
  - @nifrajs/testing@3.1.0
  - @nifrajs/runner@3.1.0
  - create-nifra@3.1.0

## 3.0.0

### Minor Changes

- 5a94db4: The reserved typed-client proxy keys are now a frozen, published contract with a migration path.

  `nifra fix --code NF-C018` rewrites the call sites a reserved-named route segment breaks. It reads the sites from the compiler rather than from a text search, so it finds every one and never mistakes a real `.delete` verb call for a path segment; a site it cannot rewrite confidently (bracket access, a node held in a variable) is reported and left alone rather than guessed at.

  `nifra routes` now annotates a colliding route with the reserved key and the spelling that reaches it, in both the table and `--json`, so the closed set is visible while the route is being written instead of when a build breaks. The typed-client call form printed by `nifra context` and the `nifra_routes` MCP tool is corrected for these routes too: a reserved segment is emitted as a call on the parent node, never as a property or bracket access, both of which the proxy intercepts.

  `@nifrajs/client` exports the set itself - `RESERVED_VERB_KEYS`, `RESERVED_EXACT_KEYS`, `RESERVED_KEY_READOUT`, and `reservedKeyFor(segment)` - as the one place it is written down. The list is frozen: no name is ever added to it, because adding one breaks, at compile time, every consumer that happens to have a route segment with that name. Anything the client gains from here on is reached through a namespaced or symbol key, which no URL path segment can spell.

  Client 2.12.0 should have been a major release: its reserved-segment types reject a property access that compiled in 2.11. Its changelog entry now says so, and `CONTRIBUTING.md` states the rule - a type that stops compiling is a breaking change, runtime behavior notwithstanding, and ships with a codemod.

### Patch Changes

- 5948f24: A new `check:changesets` gate fails when a package's source changed since the last release without a changeset naming it. Versioning is fixed across the workspace, so an undeclared package still bumps - it just ships with a changelog that says nothing about what moved, which is how a consumer upgrades into a change no release note mentions. The gate anchors on the last release commit in git history, so it needs no tag, base ref, or network, and it runs in `nifra check` release mode as well as CI.
- 627b0ba: `nifra` now accepts `--env-file <path>` on every command, repeatable, with later files winning and a variable already set in the process environment never overwritten.

  Commands that reflect a project (`check`, `assure`, `levels`, `routes`, `capabilities`, `manifest`, `contracts`, `openapi`, `types`) do so by importing it, and a production-grade app validates its environment at module scope. Without that environment the app aborted the process before nifra reached its first check, so the entire output was the app's own `FATAL: invalid environment` with nothing tying it to the command that was run - an app whose environment lives in an uncommitted `.env.local` simply could not be checked. A missing `--env-file` is a hard error rather than a silent no-op, so a command never looks like it verified an environment it did not load.

  When a reflected import kills the process anyway, the CLI now names the cause on the way out instead of leaving the app's bare abort as the only output.

- 293a7fe: Identity-parity findings now state the install topology, and `nifra doctor` and the build guard now answer on the same basis.

  Both tools already shared one walker, but they anchored it differently: doctor scanned the workspace that governs the project while the build guard scanned the app directory it was invoked in, so a duplicate that lives in a sibling workspace package could show up in one output and not the other. Since neither printed which directory it had scanned, that read as two tools contradicting each other about the same invariant. The scan is now always anchored on the governing workspace, both tools name the root they answered on, and a scan that stopped at the workspace-enumeration cap reports itself as partial instead of returning "no duplicates".

  A finding whose copies lie outside the directory the command was run in now says why it is still fatal there: the gate is workspace-wide deliberately, because a copy reached through a workspace-linked dependency is not visible from the app directory - the exact case that once had the check report "none" against an already-broken dev server. Running a build inside one app can therefore fail on a copy held by a sibling app, and the message states that trade rather than leaving it to look like the tool checking the wrong project.

  Each finding also carries a topology line: how many physical paths, how many install roots they fall under, and whether any of those roots sits outside the scanned root. That distinction is the whole fix decision - copies under one workspace collapse with a single reinstall from the root, while a copy under a linked checkout or a standalone sibling install belongs to another project and no reinstall here can remove it. Previously the error listed paths only, leaving that to be reverse-engineered.

  The hard gate now fails closed on a truncated scan. A scan that stopped at any of its caps - workspace packages, linked packages, or link probes - and then found no duplicates has not shown there is none; the duplicate can be sitting in the part it never reached. `assertIdentityParity` treats that state as inconclusive and throws, rather than reading an incomplete scan as a pass. The reporting surfaces (`nifra doctor`, the dev warning) still print the partial result and name the limit that was hit.

- 36801ae: New: a static `singleCopy` declaration that collapses an identity-sensitive package to one physical copy, for the duplicate no install can remove.

  An app that consumes a package by `link:` from a **separate checkout** cannot deduplicate React (or `@nifrajs/*`) by installing differently. The linked files live in the other repo, so their imports resolve from that repo's real path, and that repo's install owns its `node_modules`: peer dependencies are already satisfied there, `overrides` govern the consuming install only, and a deleted nested copy returns on the sibling's next install. The build's existing per-framework dedupe covers bundled output, but nothing covered `bun test`, `bun run`, or a preloaded script - and `nifra check` failed the app with remediation ("deduplicate the install") that the topology makes impossible.

  An app now declares the packages in its own `package.json`:

  ```json
  { "nifra": { "singleCopy": ["react", "react-dom", "@nifrajs/*"] } }
  ```

  Entries are exact names or `@scope/*` patterns; `true` expands to the built-in identity-sensitive set (`@nifrajs/*`, `react`, `react-dom`, `preact`, `solid-js`, `svelte`, `vue`). `@nifrajs/*` is in that set because two copies of `@nifrajs/core` are two distinct `Server` classes, so `.merge()` stops accepting an app built against the other one. The declaration is static so `nifra check` can read it without importing the app's config, which would mean executing app code inside a preflight.

  `buildClient` and `buildServer` inject the resolver from the declaration, so bundled output needs no wiring. Unbundled phases are not covered automatically - Bun's runtime resolver never offers a bare specifier to a plugin - so an app preloads `@nifrajs/core/single-copy/register` from `bunfig.toml` (`preload` for `bun run`, `[test].preload` for `bun test`). `nifra check` now names the phase that is left uncovered when the declaration exists without the preload.

  The redirect refuses to cross versions: two copies at different versions are skipped as `version-skew` and stay fatal, because collapsing them would turn a loud install problem into a quiet behavioural one. A declared duplicate is reported, not suppressed - `nifra check` keeps printing the copies as a warning and `nifra doctor` lists them under `deduplicatedInstalls` - so the topology stays visible without failing the gate.

  New exports: `@nifrajs/core/single-copy` (`singleCopyPlugin`, `registerSingleCopy`, `planSingleCopy`, `readSingleCopyDeclaration`, `readSingleCopyRegistration`, `matchesSingleCopyDeclaration`, `IDENTITY_SENSITIVE_PACKAGES`) and the side-effect entry `@nifrajs/core/single-copy/register`.

  The registration proof reads `preload` as entries rather than as text: an entry counts only when it **is** the register specifier, not when it merely contains it. A neighbouring path such as `"./vendor/@nifrajs/core/single-copy/register-shim.ts"` used to satisfy the check while Bun loaded that other module and the registrar never ran, so enforcement was reported as armed on a process still loading both copies. A `preload` this cannot read as quoted entries - a multi-line array, an interpolated value - now reports "not registered" instead of standing in for proof.

- 8895dca: `nifra check` picks up a TypeScript install that lands while a long-lived process is running, and refuses a "typescript" that is not the compiler.

  The rule that parses source with the project's TypeScript resolved it through a resolver that memoizes a specifier for the life of the process and, when the project has none installed, falls back to the global download cache. In a long-lived process - the MCP server - the first lookup before `bun install` pinned that cache entry, so every later check in the same session kept using it: the typecheck went phantom until the server was restarted. Resolution is now a filesystem probe for `node_modules/typescript` from the project root upward, the same walk the typecheck gate uses to find `tsc`, so an install that lands mid-session is seen on the next run.

  The cache entry it resolved to was also not a compiler, only a version stub, which crashed the scan with `undefined is not an object (evaluating 'ts.ScriptKind.TSX')` - a Nifra-looking stack trace for "no compiler is installed here". A module that does not expose the compiler API is now treated as a resolution miss, so the CLI falls back to its own copy or reports TypeScript as missing.

- 53fd454: Make `NF-C010` (workspace-linked dist older than its source) actually fixable.

  The `workspace-dist.rebuild` recipe resolved the package through the project-contained path check, but a
  workspace link points outside the project by definition - the only kind of install that can go stale - so
  the check rejected every package the diagnostic can name and `nifra fix --code NF-C010` was a silent
  no-op. Resolution now goes through the same lookup the staleness scan uses (package name -> the project's
  own `node_modules` chain -> realpath), refuses with a stated reason (registry install, no `build` script,
  not installed) instead of reporting nothing, and surfaces the package's own build failure.

  `nifra check` now names the directory and script in the warning (`cd ../pkg && bun run build`) instead of
  "usually `bun run build` in its directory", and `doctor --json` gained `packageDir` and `buildScript` on
  each stale-dist finding. `nifra fix` gained a `failed` array so one recipe that cannot act reports why
  without cancelling the rest of the run.

- Updated dependencies [f3d2a35]
- Updated dependencies [6e43c15]
- Updated dependencies [293a7fe]
- Updated dependencies [485ae60]
- Updated dependencies [627b0ba]
- Updated dependencies [f0fd370]
- Updated dependencies [004deee]
- Updated dependencies [5a94db4]
- Updated dependencies [86a555b]
- Updated dependencies [8c5f4cf]
- Updated dependencies [ee2744c]
- Updated dependencies [f0fd370]
- Updated dependencies [381bbf3]
- Updated dependencies [36801ae]
- Updated dependencies [9acadba]
- Updated dependencies [99fc683]
- Updated dependencies [73d894d]
  - @nifrajs/core@3.0.0
  - @nifrajs/web@3.0.0
  - @nifrajs/client@3.0.0
  - @nifrajs/runner@3.0.0
  - @nifrajs/mcp@3.0.0
  - @nifrajs/schema@3.0.0
  - @nifrajs/testing@3.0.0
  - create-nifra@3.0.0

## 2.14.1

### Patch Changes

- Updated dependencies [bf93902]
  - @nifrajs/core@2.14.1
  - @nifrajs/client@2.14.1
  - @nifrajs/mcp@2.14.1
  - @nifrajs/schema@2.14.1
  - @nifrajs/testing@2.14.1
  - @nifrajs/web@2.14.1
  - @nifrajs/runner@2.14.1
  - create-nifra@2.14.1

## 2.14.0

### Minor Changes

- 489c6b6: `nifra assure --json` again emits the route-assurance report `{ ok, routes, findings }`. A prior release
  had silently repurposed `--json` to print the structured `{ version, gates, verdict }` assurance bundle,
  so a consumer parsing the report shape saw its fields vanish with no version signal. The bundle is now
  opt-in behind an explicit `nifra assure --bundle` (always JSON); the bundle-only flags `--strict`,
  `--hydration`, `--interact`, and `--out` continue to imply it, and `--bundle --json` still yields the
  bundle. Plain `nifra assure` prints the human table as before. If you adopted `assure --json` for the
  bundle since it changed, switch to `assure --bundle`.
- a8130aa: `nifra build` now fails when a workspace-linked dependency ships a `dist` artifact that is missing or
  older than its source. The `"bun": "./src"` / `"default": "./dist"` conditional-export split lets Bun
  (the build, the tests) read live source while the deployed app and any Node consumer read `dist`, so a
  green build could bundle stale or absent compiled output and nothing in a diff would show it. The check
  runs after the compile proves the source is buildable and names each offending package so the fix
  (rebuild it) is obvious. It is a no-op outside a workspace, since a tarball-installed dependency cannot
  drift. The doctor already surfaces the same skew as a development-time advisory; at build time it is now
  a hard failure, because that is the artifact that ships.
- ea6b82a: `nifra --help` now lists a stable project command catalog, and the CLI, the `nifra mcp` project tools,
  and the generated `@nifrajs/cli` card all describe those commands - `check`, `assure`, `levels`,
  `capabilities`, `manifest`, `routes`, `context`, `doctor`, `fix`, `snapshot`, `diff`, `contracts`,
  `sync-manifest`, `sync-routes` - from one projection, so a command's name, one-line summary, and input
  schema can no longer drift between the three surfaces. A parity check fails the build if they do.
  `nifra verify` and `nifra prove` are intentionally excluded and stay hand-rolled.

  `nifra fix` now prints a human summary by default and reserves JSON for `nifra fix --json`; the `--json`
  shape gains an `ok` field alongside `changed` and `diagnostics`. A script that parsed plain `nifra fix`
  output as JSON must pass `--json`.

  Structured `--json` results carry a versioned envelope, and the reader still accepts the prior
  un-enveloped shape, so an existing consumer keeps working across the change.

- 489c6b6: `nifra dev` gains `--allow-duplicate-identity`, which downgrades the Vite dev server's startup
  identity-parity check from a hard failure to a loud warning. The check catches two physical copies of
  an identity-sensitive package (React, the framework adapter, `@nifrajs/core`) resolving in one process,
  which reliably breaks hydration and framework context - so it stays a hard stop by default, and
  `nifra build` never honors the flag. But when the duplicate originates in a linked sibling repo you
  cannot fix in the moment, the previous behavior took the dev server down with no way to keep working.
  With the flag, the server prints the same finding detail (packages, versions, resolved paths) and a
  reminder that duplicate identity can still corrupt hydration, then continues at exit 0. The web option
  `createViteDevServer({ allowDuplicateIdentity: true })` exposes the same escape programmatically.
- a8130aa: The interpolated-SQL rule now resolves a query-call argument identifier to its same-file initializer
  before shaping it, so extracting a variable no longer launders a finding. Previously
  `` await c.query(`SELECT ... '${input}'`) `` was flagged but the identical hoisted form
  `` const q = `SELECT ... '${input}'`; await c.query(q) `` passed clean, because const-resolution
  reached consts referenced inside a template but never the argument identifier itself.

  Resolution covers const and never-reassigned `let`, at both function-local and module scope, and
  follows a chain of identifier initializers transitively. The nearest enclosing binding wins, so a local
  never resolves through a shadowed outer name. A resolved dynamic statement is an error exactly as the
  inline form is; a static hoisted statement (including a const assembled from other static consts) stays
  green. Identifiers that cannot be resolved in-file - parameters, imports, reassigned bindings - are left
  unflagged rather than guessed at, so a helper that receives a prepared statement as a parameter is not
  falsely accused.

  New per-statement escape hatch for the case where a dynamic-looking statement is provably safe (a
  generated placeholder list, say): a `// nifra-expect sql-dynamic: <reason>` comment on or directly above
  the flagged line silences that one statement. The reason is mandatory - a bare marker with no reason
  does not suppress.

### Patch Changes

- 8dd97c0: App load now rejects a `clientModule` that has no `./` prefix but names a real local file. Such a
  specifier is read as a bare package specifier and resolved against `node_modules`, not the project - so
  `src/client.tsx` (a forgotten `./`) is ignored, no package is found, and the bundle fails deep in the
  build with an opaque "cannot resolve". Load catches it up front and reports the one-character fix
  (`./src/client.tsx`), so `nifra dev` and `nifra build` resolve the same local entry. Scoped (`@…`),
  absolute, and genuine bare-package specifiers are unaffected.
- a8130aa: `nifra doctor` now flags a running CLI whose feature version differs from the `@nifrajs/cli` (or
  `@nifrajs/core`) the project installs. A stale global or `bunx`-cached binary answering about a
  project it does not match returns types, checks, and docs that describe a surface the code does not
  have, and every answer still reads as authoritative. The finding is advisory - it names both versions
  and points at the project's own CLI, but never fails the gate on its own, since a version mismatch of
  the binary is an environment condition rather than a defect in the project. Reported only when the
  command supplies its own version, so callers that already annotate drift (the MCP server) do not
  double-report; the `--json` shape gains an optional `toolingDrift` field. Patch differences are
  ignored - they never change the described surface.
- a8130aa: `nifra check` now prints an advisory when the contract lock is vacuous - every route hashes to the
  empty-schema digest because no route declares a `body`, `query`, `params`, or `response` schema. Such a
  lock passes drift detection unconditionally: it can only ever compare an empty schema to an empty
  schema, so it guards nothing. The advisory says so and points at declaring route schemas, so a first
  run on an unschematized app does not leave a lock that looks protective but is not. A lock with no
  routes at all is not treated as vacuous, since there is no unguarded contract to warn about.
- Updated dependencies [489c6b6]
- Updated dependencies [701961a]
- Updated dependencies [62e22e2]
- Updated dependencies [62e22e2]
- Updated dependencies [62133bf]
- Updated dependencies [8dffdf4]
- Updated dependencies [489c6b6]
  - @nifrajs/web@2.14.0
  - @nifrajs/core@2.14.0
  - @nifrajs/client@2.14.0
  - @nifrajs/mcp@2.14.0
  - @nifrajs/schema@2.14.0
  - @nifrajs/testing@2.14.0
  - @nifrajs/runner@2.14.0
  - create-nifra@2.14.0

## 2.13.0

### Minor Changes

- 6510fdc: Add `nifra verify`, one command that runs the repository verification gate. `--release` runs the full
  build, test, coverage, corpus, consumer, and cross-runtime set; the default runs a fast lint,
  typecheck, and test pass. `--json` emits a machine-readable result carrying each gate's status and
  remediation, so the same gate serves humans, CI, and agents.

### Patch Changes

- Updated dependencies [e0b2dd6]
- Updated dependencies [7535ce1]
- Updated dependencies [1704308]
- Updated dependencies [6510fdc]
  - @nifrajs/core@2.13.0
  - @nifrajs/web@2.13.0
  - @nifrajs/client@2.13.0
  - @nifrajs/mcp@2.13.0
  - @nifrajs/schema@2.13.0
  - @nifrajs/testing@2.13.0
  - @nifrajs/runner@2.13.0
  - create-nifra@2.13.0

## 2.12.1

### Patch Changes

- Updated dependencies [fba30c7]
  - @nifrajs/core@2.12.1
  - @nifrajs/client@2.12.1
  - @nifrajs/mcp@2.12.1
  - @nifrajs/schema@2.12.1
  - @nifrajs/testing@2.12.1
  - @nifrajs/web@2.12.1
  - @nifrajs/runner@2.12.1
  - create-nifra@2.12.1

## 2.12.0

### Minor Changes

- df100d3: Canonical project evidence: a single reflected snapshot of a project's routes, schemas, assurance,
  and capabilities, exported as `@nifrajs/core/evidence` (`snapshotProjectEvidence`). Tools that used
  to reflect the app a second time now project from the snapshot instead, so the manifest, the check
  report, and introspection cannot disagree about what the app declares.

  `createManifest` accepts the snapshot as `evidence` and skips its own reflection when given one. It
  refuses to emit a manifest whose route-assurance or capability evidence is failing, so a manifest is
  never a record of a project that does not pass its own gates. The previous `source` input still
  works; one of the two is required.

- df100d3: `nifra check`'s text-scanning rules confirm their candidates against a parsed source model before
  reporting. A route path spelled inside an ordinary string, a `return new Response(` written in a
  comment or template text, and an erased inline `import { type X }` no longer produce findings that
  a reader has to dismiss by hand.

  The parser is a refinement, never a relaxation: it is invoked lazily - only once a lexical scan
  finds something worth disambiguating - the parse is cached across rules for the run, and a file that
  fails to parse keeps its lexical finding so the security rules stay fail-closed.

- b5aa099: `nifra check` verdicts are now install- and cwd-invariant, fully visible in the text report, and configurable per rule:

  - **Report parity.** Every diagnostic that affects the exit code now appears in the human text report, not only in `--json` - registry rules and application rule packs render under their code titles, and the trailer states the exact error/advisory counts behind the verdict.
  - **Typecheck can no longer skip silently.** A project with a `tsconfig.json` but no installed TypeScript now fails the check with an actionable diagnostic (`bun add -d typescript`) instead of a dim skip line, and the skip note names the reason.
  - **Project-resolved compiler.** `tsc` and the TypeScript API used by compiler-backed lints resolve upward from the project root (monorepo hoisting included), so verdicts no longer depend on the working directory or on how the CLI was installed. Security lints that cannot run without TypeScript emit an explicit "did NOT run" advisory instead of passing silently.
  - **`nifra.check.json` rule overrides.** A new `rules` map accepts per-rule `severity` (`error`/`warn`/`info`/`off`) and `ignore` globs, keyed by NF- code or legacy rule name; applied overrides are echoed in the report and the JSON result for auditability, and invalid entries warn instead of silently applying.
  - **NF-S002 severity by file role.** Non-constant-time secret comparisons in server-role files (`*.server.ts`, `server/`, `backend.ts`) stay errors; the same pattern in client-leaning files (`.tsx`/`.jsx`, `routes/`) reports as a warning. The `@nifra-gate-reviewed` marker now applies from anywhere inside the preceding comment block.

- 27e06a9: Typed collision escape for reserved-named route segments. The client proxy resolves the seven HTTP verbs (any casing) plus `subscribe`, `ws`, `index`, and `then` before path segments, so a route like `POST /api/delete` cannot be reached by dot access - `api.delete` is the DELETE verb. The typed spelling is now a call on the parent node: `api.api("delete").post()` sends `POST /api/delete`. The call signature accepts exactly the colliding segment names under that node (it is not a general string path builder), coexists with param calls on the same node (an object is a param bag, a string literal the segment), and covers all eleven reserved names including `then`. Purely additive - no runtime change, no existing call site affected.

  `NF-C018` accordingly downgrades from error to warning and its message now spells out the escape call for the flagged route, alongside the existing rename and `nifra-expect reserved-segment` options.

- 9314567: `nifra doctor` follows linked dependencies when looking for duplicate installs. A package linked in
  from a sibling repo (`link:`, `npm link`, a local file dependency) resolves through a symlink that
  leaves the workspace, and the copies of `@nifrajs/*` installed inside that sibling were invisible to
  the duplicate check - the exact shape that produces two incompatible copies of core in one build.
  Doctor now resolves each linked dependency to its real path, probes it for identity-sensitive
  packages, and reports every copy with the path it was found at. The scan is bounded (linked roots
  and probes are capped) and stays inside the linked package's own repository.
- 3d8d8e4: Add production-readiness checks to `nifra doctor`, including target-aware reporting and a `--strict` mode for failing when applicable guarantees are absent.
- ce3128f: `nifra mcp` resolves the project it describes instead of trusting the directory it was spawned in.
  An MCP client configured with a different working directory used to get confident answers about
  whatever happened to be there - or about no project at all - with nothing in the response saying so.

  - `nifra mcp <dir>` takes an explicit project directory; a human-named root always wins.
  - Without one, the spawn directory walks UP to the nearest nifra marker (a `package.json` depending
    on `@nifrajs/*`, or a `nifra.config.ts` monorepo root), so starting in a subdirectory still lands
    on the project.
  - After the handshake the server reads the client's MCP `roots`. When the guess found no project, or
    found one disjoint from every workspace root, and exactly ONE workspace root is a nifra project,
    that root is adopted. Ambiguity adopts nothing.
  - What cannot be resolved fails closed: project-scoped tools refuse with a remediation message that
    lists the candidate roots. When a root IS in effect, every project tool result carries a note
    naming it, and the `initialize` instructions announce it.

- ba85ce7: The MCP server says when it is answering from a different nifra than the project builds with. A
  client that launches a globally installed `nifra mcp` gets confident, authoritative answers about
  types, checks, and docs from whichever CLI version happens to be on the machine - the mismatch is
  invisible in every answer. The server now compares its own version against the `@nifrajs/cli` (or
  `@nifrajs/core`) installed in the resolved project root, and when the feature versions differ it
  stamps a warning naming both versions on the `initialize` instructions and on every project tool
  result, with the command that runs the project's own CLI instead. Patch-level differences are not
  reported.
- 5a02c51: Route-table lints in `nifra check`: `NF-C018` (error) flags routes whose static path segments spell a reserved typed-client proxy key (get/post/put/patch/delete/head/options in any casing, plus `subscribe`, `ws`, `index`, `then`) - such routes are unreachable through the typed client; opt out for an intentionally non-typed-client route with `// nifra-expect reserved-segment` above the registration. `NF-C019` (error) flags the same method+path registered twice in one file, where which registration serves is undefined.
- 0aadd62: Four new built-in security lints in `nifra check`: `NF-S004` warns when a `cors` origin predicate never reads the origin (it allows every origin), `NF-S005` warns on `redirect(..., { external: true })` call sites so open-redirect surfaces stay auditable, `NF-S006` warns when a security escape hatch (`allowLengthless`, `allowGlobalKey`, `allowInProduction`) is enabled and names the assurance claim it weakens, and `NF-S007` (info) nudges Secure cookies toward `__Host-`/`__Secure-` prefixes. All four honor the `@nifra-gate-reviewed` marker and share the existing one-parse-per-file pipeline.
- 866d59f: `nifra check`'s interpolated-SQL rule follows a query fragment into the module that exports it. A project that keeps its column lists and order clauses in a `sql-fragments.ts` and imports them by name no longer gets an error on every query assembled from them, so the rule's errors stay the ones worth reading.

  Resolution stops wherever proof does, because a wrong resolution here silences a real SQL injection rather than reporting a false one. It follows `export const NAME = "…"`, the two-statement `const NAME = …; export { NAME }`, and barrels (`export { NAME } from`, `export *`), reached by a named import from a relative specifier that lands on real source inside the project. Everything else still flags: a default or namespace import, an exported `let`, an initializer that is a call, a bare specifier (a dependency's exports are not the project's to prove), two `export *` sources offering the same name, a chain longer than three modules, a cyclic barrel, a file that does not parse, and a local binding that shadows the import. A resolved fragment still feeds the keyword scan, so hostile SQL parked in a shared constant is found rather than trusted, and the fragment's own identifiers are read in its own module - never in the file that imported it.

- a5d3f5b: Add stable diagnostic codes, application-supplied rule packs, fix recipes, assurance bundles, contract lock snapshots, hydration assurance hooks, replay metadata, security verification rules, and idempotency proofs.
- e2d1939: Add typed tool contracts with shared fail-closed adapters, static verification work graphs, bounded provider-neutral agent turns, deterministic trajectory replay, and an explicit execution-policy seam with a non-isolating local process adapter.
- e83e6eb: A capability provenance rule that matches nothing is now a finding. Seam specifiers in
  `provenance.imports` and `provenance.routeModules` are compared with the text the code imports, so a
  rule written as `src/db` when the module is imported as `./src/db.ts` silently governed zero
  modules - the policy looked satisfied because nothing was ever attributed to it. `nifra check` now
  reports `unmatched-provenance-seam` for every declared seam no scanned source matched, with the
  nearest specifiers that were actually seen ("did you mean ...?") and a fix that points at rewriting
  the rule to match the import, or deleting it.

  `forbiddenImports` is deliberately excluded: zero matches there is the success state.

  A rule that is genuinely absent in some projects sharing one policy can opt out with
  `optional: true`, which suppresses the finding for that seam only.

### Patch Changes

- 33548fe: The two CLI paths that bound a caller-supplied path to the project root now resolve it through the
  filesystem instead of comparing strings. `loadBackend`'s entry check and `resolveProjectDir` both
  compared the textual path, so a symlink inside the project pointed anywhere and still read as inside -
  and importing an entry executes it. Both now canonicalize with `realpath` before the containment test
  (`resolveProjectDir` walks up to the deepest existing ancestor, so a not-yet-created directory still
  resolves), and the test itself covers the Windows cross-drive case where `relative()` returns an
  absolute path that starts with neither `..` nor a separator.

  `nifra init-agents` refuses to write through a symlink: a symlinked ancestor directory or a symlinked
  target file aborts with an error rather than landing the file wherever the link points. Writes are
  also atomic (temp file plus rename, `wx` so the temp cannot follow an existing name), so an
  interrupted run can no longer leave a half-written config behind.

- 0a91064: The docs, examples, and types MCP searches bound their own cost. A query is truncated to 256
  characters and 12 distinct terms before scoring (`MAX_QUERY_CHARS` / `MAX_QUERY_TERMS`), and the
  schemas advertise the same 256-character limit. Each bundled corpus is read once per process and its
  sections are parsed, tokenized, and lowercased once, instead of on every call - the corpus ships
  immutable in a published build, so there is nothing to invalidate.

  Auto-fixes write only inside the project. A diagnostic path is rejected when it is absolute, when it
  escapes the root lexically, or when its real path lands outside after symlinks resolve; the fix is
  skipped rather than applied. Both the generic MCP edit path and the fix recipes share the one
  `resolveInsideProject` helper.

- Updated dependencies [df100d3]
- Updated dependencies [0efacea]
- Updated dependencies [cd1732c]
- Updated dependencies [df100d3]
- Updated dependencies [27e06a9]
- Updated dependencies [9a9346e]
- Updated dependencies [b5f47c0]
- Updated dependencies [fc33c0f]
- Updated dependencies [7dd3f28]
- Updated dependencies [fa51aba]
- Updated dependencies [c4e8bb0]
- Updated dependencies [11d1658]
- Updated dependencies [33ee9ff]
- Updated dependencies [9a692a2]
- Updated dependencies [5f71c23]
- Updated dependencies [3788b36]
- Updated dependencies [0863ef0]
- Updated dependencies [ae5338f]
- Updated dependencies [8847825]
- Updated dependencies [cb04de8]
- Updated dependencies [f3cc02e]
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
- Updated dependencies [3868e1b]
- Updated dependencies [a5d3f5b]
- Updated dependencies [00819c5]
- Updated dependencies [e2bdd4a]
- Updated dependencies [e2d1939]
- Updated dependencies [e83e6eb]
- Updated dependencies [64d25db]
- Updated dependencies [c55f7a3]
- Updated dependencies [f8b0097]
  - @nifrajs/core@2.12.0
  - @nifrajs/client@2.12.0
  - create-nifra@2.12.0
  - @nifrajs/web@2.12.0
  - @nifrajs/mcp@2.12.0
  - @nifrajs/schema@2.12.0
  - @nifrajs/testing@2.12.0
  - @nifrajs/runner@2.12.0

## 2.11.0

### Minor Changes

- b80a1af: Every run says which bundler it is on. `nifra dev` and `nifra build` print a `bundler:` line under their banner - the pipeline, and how it was arrived at: the Bun default with the flag that switches away from it, a `--vite` / `--bun` the user asked for, or an automatic Vite selection with the config reason that forced it. An auto-selected Vite build no longer looks like the default.

  `nifra check` and `nifra doctor` answer the same question without starting a server, and the `nifra_check`, `nifra_doctor` and `nifra_context` MCP tools return it in their results. They read the config as text, so the answer is available on a repo before its dependencies are installed.

  They also report the hazards that exist only because there are two pipelines:

  - a plugin in the slot the other bundler reads - accepted, never called, and the build still succeeds
  - a dev toolchain imported by the file `nifra build` bundles into the production server entry, which builds cleanly and then fails at startup on a bundler dependency
  - `conditions` under `nifra dev` on Bun, whose client bundler takes no resolve conditions

  Slot mistakes and a toolchain in the server entry fail the check; the resolve-condition notice is advisory.

  The dev-and-HMR guide gains a "Which pipeline runs, when" table covering every config and flag combination, and the terminal output that answers it for a given app.

### Patch Changes

- c29e0d0: Svelte runs on the Vite pipeline. `nifra dev` and `nifra build` now serve and build a Svelte app on either bundler, so a Svelte app is no longer the one framework pinned to a single pipeline, and pages render with routing context, typed search and layout data intact on both.

  `@nifrajs/web` adds `setSsrModuleLoader` / `ssrModuleLoader`, the seam that makes it work. A dev server that owns SSR resolution publishes its module loader; a render adapter that has to load a compiled asset on the server reads it and loads through it, so that asset is compiled by the same toolchain as the app's routes and renders through the same copy of the framework runtime. Adapters that ship no compiled assets are unaffected.

  `conditions` on the Bun dev pipeline reaches SSR, and says so when it cannot reach the client bundle Bun's dev server serves - a one-line startup notice instead of a package that quietly resolves to one file in dev and another in `nifra build`.

  CSS Modules class names are now identical on both pipelines. The same class hashes to the same scoped name under `nifra dev`, `nifra dev --bun` and `nifra build`, so a selector written against a generated name behaves the same everywhere.

  The dev-and-HMR guide gains a Gotchas section covering the config/adapter file split, plugin slots, resolve conditions, non-route SSR freshness, and the adapter loader.

- Updated dependencies [ed5e91c]
- Updated dependencies [30f5ea3]
- Updated dependencies [c29e0d0]
  - @nifrajs/web@2.11.0
  - @nifrajs/client@2.11.0
  - @nifrajs/core@2.11.0
  - @nifrajs/mcp@2.11.0
  - @nifrajs/runner@2.11.0
  - @nifrajs/schema@2.11.0
  - @nifrajs/testing@2.11.0
  - create-nifra@2.11.0

## 2.10.0

### Patch Changes

- 15bffdd: Add request-bound data capability evidence, resumable bounded channel subscriptions, ISR tag
  invalidation for memory and KV stores, and dependency-free Open Graph image responses with an
  optional rasterizer seam.
- Updated dependencies [5263c4e]
- Updated dependencies [15bffdd]
- Updated dependencies [15bffdd]
- Updated dependencies [15bffdd]
  - @nifrajs/web@2.10.0
  - @nifrajs/core@2.10.0
  - @nifrajs/client@2.10.0
  - @nifrajs/schema@2.10.0
  - @nifrajs/testing@2.10.0
  - @nifrajs/mcp@2.10.0
  - @nifrajs/runner@2.10.0
  - create-nifra@2.10.0

## 2.9.1

### Patch Changes

- Updated dependencies [01e36fb]
  - @nifrajs/core@2.9.1
  - @nifrajs/client@2.9.1
  - @nifrajs/schema@2.9.1
  - @nifrajs/testing@2.9.1
  - @nifrajs/web@2.9.1
  - @nifrajs/mcp@2.9.1
  - @nifrajs/runner@2.9.1
  - create-nifra@2.9.1

## 2.9.0

### Patch Changes

- Updated dependencies [b006d07]
- Updated dependencies [e05e56d]
  - @nifrajs/client@2.9.0
  - @nifrajs/schema@2.9.0
  - @nifrajs/core@2.9.0
  - @nifrajs/web@2.9.0
  - @nifrajs/testing@2.9.0
  - @nifrajs/mcp@2.9.0
  - @nifrajs/runner@2.9.0
  - create-nifra@2.9.0

## 2.8.2

### Patch Changes

- f7d68e8: Numeric limit options (body/payload byte caps, TTLs, cache sizes, concurrency, ISR revalidate windows) are now validated at construction and throw a `RangeError` on non-finite or out-of-range values instead of silently disabling the bound - a `NaN` cap previously made `size > max` comparisons fail open. JWT `requiredClaims` now checks own properties only, so inherited names like `toString` no longer satisfy a required claim. `@nifrajs/mcp-db` gates multi-statement input with a real tokenizer, bounds `run_query` materialization to `maxRows + 1` via a wrapping subquery, and skips SQLite planner pseudo-nodes when verifying the table allowlist. `nifra scaffold` refuses to write through symlinked route directories.
- Updated dependencies [f7d68e8]
  - @nifrajs/core@2.8.2
  - @nifrajs/mcp@2.8.2
  - @nifrajs/web@2.8.2
  - @nifrajs/client@2.8.2
  - @nifrajs/schema@2.8.2
  - @nifrajs/testing@2.8.2
  - @nifrajs/runner@2.8.2
  - create-nifra@2.8.2

## 2.8.1

### Patch Changes

- 93fdc89: `nifra doctor` now scans `*.test.ts`/`*.spec.ts` files for undeclared imports. Tests are part of the typechecked surface, so a package imported only by a test and declared nowhere still breaks a clean `bun install` build - doctor previously shared `nifra check`'s test exclusion and missed it. `nifra check`'s own scans still skip tests, which legitimately drive `fetch` and call routes directly.
- Updated dependencies [78d66a4]
- Updated dependencies [93fdc89]
  - @nifrajs/core@2.8.1
  - @nifrajs/client@2.8.1
  - @nifrajs/schema@2.8.1
  - @nifrajs/testing@2.8.1
  - @nifrajs/web@2.8.1
  - @nifrajs/mcp@2.8.1
  - @nifrajs/runner@2.8.1
  - create-nifra@2.8.1

## 2.8.0

### Minor Changes

- 118e4a5: `nifra dev --bun` now supports server functions and `*.server` modules. Bun's dev-server bundler accepts plugins only through bunfig's `[serve.static]` channel, so the CLI generates a config under `.nifra/dev-bun/` carrying the same production boundary plugins (server-fn RPC stubs, server-only emptying), merges the app's own bunfig `[serve.static] plugins` and `preload` entries, and re-launches itself once with `--config=` pointing at it - identical stubs across dev and build, and the old fail-closed refusal for those modules is gone. The relaunch is verified with a per-launch random token (matched against a file the parent just wrote, consumed on first read, constant-time compare), so no fixed environment value can make the server skip the boundary configuration; an unverifiable launch regenerates and re-launches instead of serving. The app's entire bunfig is carried into the generated config verbatim - jsx, defines, loaders, install settings - with path-bearing entries re-rooted; a bunfig field the generator cannot round-trip, or malformed TOML, fails loudly instead of being dropped. CSS Modules remain gated under `--bun`.

  Also fixed in `@nifrajs/web`: `serverFn<Input, Output>(...)` with explicit type arguments is now recognized by the client-boundary scanner - it previously produced an exportless stub that failed the client build with a missing-export link error (a type argument containing parentheses still fails loudly with guidance, never silently). The dev loop's background leak guard now reports the underlying bundler errors instead of a bare "Bundle failed".

- 9a6b0c3: The docs MCP's example-browsing widget tool is now `nifra_gallery` (was `nifra_examples_app`), keeping every tool on the single-word `nifra_<noun>` pattern. Its description and `nifra_example`'s now state the split explicitly: `nifra_example` returns one verified snippet as text, `nifra_gallery` opens the browsable widget. The exported `examplesAppTool` API is unchanged.
- ca60337: `nifra check`'s interpolated-SQL rule now resolves same-file constants. A module-scope `const` interpolated into a query - the shared column-projection idiom (`const COLS = "id, name"` ... `` `SELECT ${COLS} FROM ...` ``), a `const LIMIT = 50`, a const built from other consts, or a ternary whose branches are both literal - is compile-time text and no longer flags, with zero suppression config. Resolution is pure syntax with a depth cap: imported names, `let`, parameters, call results, member accesses, and shadowed names (including a hoisted `var` anywhere in the enclosing function) stay flagged exactly as before, and a resolved const still feeds the SQL-keyword scan, so hostile statement text in a const alongside a dynamic span is still caught. The named escape hatches (`unsafe`, `$queryRawUnsafe`) keep flagging statement-from-variable regardless.

### Patch Changes

- Updated dependencies [118e4a5]
  - @nifrajs/web@2.8.0
  - @nifrajs/client@2.8.0
  - @nifrajs/core@2.8.0
  - @nifrajs/mcp@2.8.0
  - @nifrajs/runner@2.8.0
  - @nifrajs/schema@2.8.0
  - @nifrajs/testing@2.8.0
  - create-nifra@2.8.0

## 2.7.1

### Patch Changes

- Updated dependencies [52c89e0]
  - @nifrajs/core@2.7.1
  - @nifrajs/client@2.7.1
  - @nifrajs/schema@2.7.1
  - @nifrajs/testing@2.7.1
  - @nifrajs/web@2.7.1
  - @nifrajs/mcp@2.7.1
  - @nifrajs/runner@2.7.1
  - create-nifra@2.7.1

## 2.7.0

### Patch Changes

- Updated dependencies [7fd0fc7]
  - create-nifra@2.7.0
  - @nifrajs/client@2.7.0
  - @nifrajs/core@2.7.0
  - @nifrajs/mcp@2.7.0
  - @nifrajs/runner@2.7.0
  - @nifrajs/schema@2.7.0
  - @nifrajs/testing@2.7.0
  - @nifrajs/web@2.7.0

## 2.6.1

### Patch Changes

- Updated dependencies [5840c98]
- Updated dependencies [80419f5]
  - @nifrajs/core@2.6.1
  - @nifrajs/web@2.6.1
  - @nifrajs/client@2.6.1
  - @nifrajs/schema@2.6.1
  - @nifrajs/testing@2.6.1
  - @nifrajs/mcp@2.6.1
  - @nifrajs/runner@2.6.1
  - create-nifra@2.6.1

## 2.6.0

### Patch Changes

- e6349e5: Security hardening across input parsing and code generation. Every regex that runs on caller-influenced input (URL paths, route patterns, stylesheet and SVG sources, manifest text) is now linear - no polynomial backtracking on adversarial input. SVG preamble stripping and tag removal can no longer splice removed delimiters into new markers. Static file serving rejects `..` traversal in the request form outright and confines the resolved path with a `relative()` containment check. Generated code embeds strings through an escaper that neutralizes `</script>` breakout and the U+2028/U+2029 line separators, and HTML entity decoding resolves `&amp;` last so double-encoded entities cannot double-unescape.
- 10fb70c: `defineMcpTool` accepts `annotations` (the MCP tool safety hints - `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`, `title`), surfaced in `tools/list` and `tools/describe`. Hosts use these to pick confirmation UX, and connector directory reviews expect every tool to declare them. The hosted docs tools (`nifra_docs`, `nifra_example`, `nifra_types`, `nifra_learn`, `nifra_examples_app`) now all declare themselves read-only and closed-world.
- Updated dependencies [e6349e5]
- Updated dependencies [08fe221]
- Updated dependencies [8383063]
- Updated dependencies [10fb70c]
  - @nifrajs/web@2.6.0
  - @nifrajs/core@2.6.0
  - @nifrajs/mcp@2.6.0
  - @nifrajs/client@2.6.0
  - @nifrajs/schema@2.6.0
  - @nifrajs/testing@2.6.0
  - @nifrajs/runner@2.6.0
  - create-nifra@2.6.0

## 2.5.0

### Minor Changes

- 8251dfd: `nifra doctor` and `nifra check` now flag stale workspace dists. A workspace-linked dependency whose export map splits `bun` (source) from `default` (a `dist` artifact) serves live source to Bun but a build artifact to Vite's SSR runner and node consumers - and nothing in the dev loop rebuilds that artifact. Because `dist/` is gitignored, the drift never shows in a diff; it surfaces as a 500 inside the package's code and reads like an upstream regression. The new `stale-workspace-dist` rule compares each linked dependency's `default` target mtime against its newest source file and reports "rebuild <pkg>" with the lag (or "never built" when the artifact is missing). Advisory severity: it warns in the report and the `--json`/MCP diagnostics but never fails the gate, since a linked package's dist is legitimately behind while you are mid-edit. npm tarball installs are immutable and never flagged.

### Patch Changes

- Updated dependencies [3731c69]
- Updated dependencies [31ccc27]
- Updated dependencies [02d9aa8]
- Updated dependencies [0740f77]
  - @nifrajs/mcp@2.5.0
  - @nifrajs/testing@2.5.0
  - @nifrajs/web@2.5.0
  - @nifrajs/client@2.5.0
  - @nifrajs/core@2.5.0
  - @nifrajs/runner@2.5.0
  - @nifrajs/schema@2.5.0
  - create-nifra@2.5.0

## 2.4.0

### Minor Changes

- 1c2bf5a: The self-hosted docs MCP (`nifra docs-mcp` / `handleMcpHttp`) now serves `nifra_examples_app`, an MCP Apps widget that renders the verified code examples as an interactive, filterable list in hosts that support it; text-only hosts still get the example names. It reads the same bundled examples corpus as `nifra_example`, so every self-host exposes it from one definition.
- 335eb2a: A guided, ordered path to build a nifra app end to end.

  `nifra_learn` (MCP) and `nifra learn` (CLI) walk the same sequence - create the app, add a page route, load data, add a typed API, call it through the typed client, protect a route, do background work, deploy. Each step names the tool that emits the correct artifact (`nifra_scaffold`, `nifra_example`, `nifra_run`) and how to verify it, so the path composes the existing tools instead of pasting code that can drift from the installed version. Random-access search stays `nifra_docs`/`nifra_example`; this is the sequence for building something new.

- 795357f: DevTools' request-trace buffer is now queryable, not just streamable.

  Alongside the live SSE overlay, the plugin serves a one-shot JSON snapshot at `/_nifra/devtools/state` - the recent request traces (method, path, status, duration, ISR status, response bytes), filterable by a `path` prefix and a `limit`, and guarded exactly like the stream (loopback-only unless `allowRemote`, origin-checked, optional `authorize` hook). A new `filterDevToolsEvents` export defines that query once, shared by the endpoint and its consumers.

  `nifra_inspect` (MCP) reads that snapshot for a running dev server, so an agent can SEE what its requests actually did - which route answered, the status, how long, ISR hit or miss - instead of inferring it from the response alone. It needs the app to mount the `devtools()` plugin (which auto-enables in development).

- 23e6eb1: Errors resolve to a structured diagnostic - one object a person reads in the overlay and an agent reads as JSON.

  The dev error overlay now shows a source codeframe around the offending line and, for failures nifra recognises (a server-only module or a `node:` built-in reaching the client, a schema mismatch), a plain-language cause and fix with a docs anchor. A new `@nifrajs/web/diagnostic` export builds that `Diagnostic` - stable `code`, the top frame in your own source, the codeframe, and the cause/fix - from any thrown value, and the dev server serves the most recent one as JSON at `/__nifra/last-error`.

  `nifra_explain` (MCP) turns an error - pasted from `nifra_run`/`nifra_test` output, or the dev server's last - into that same diagnostic, so an agent gets the code, the codeframe in your source, and the fix instead of eyeballing a stack trace.

- 06f4aaa: `nifra upgrade` refuses to roll a dependency backward, and duplicate-install diagnostics name the type-inference symptom.

  `nifra upgrade <version>` now fails closed when a target would set any pin below the installed version (for example running an older recipe on a newer install), listing each pin that would roll back and writing nothing; pass `--allow-downgrade` to apply it intentionally. `nifra doctor` and `nifra check` additionally call out that a second `@nifrajs/core` copy is the usual cause of `typeof backend` collapsing to `any` at `.merge()`.

### Patch Changes

- 1c2bf5a: Harden the dev-only diagnostics endpoint and the agent-facing reads of it. The dev server now binds to `127.0.0.1`, answers `/__nifra/last-error` with an identity header, and resolves source paths so the codeframe stays inside the project. The Vite dev server serves that endpoint at parity with the Bun one. `nifra_explain` and `nifra_inspect` validate the target port, time out, cap the response size, and only return a body from a verified nifra endpoint - so pointing them at an unrelated local service returns a clear error instead of that service's response.
- 1c2bf5a: `nifra upgrade`'s downgrade guard now respects prerelease precedence, so a target of `2.3.0-beta` is correctly treated as older than an installed `2.3.0` and blocked without `--allow-downgrade`. Previously only the numeric core was compared, so a release-to-prerelease step slipped past the guard.
- Updated dependencies [06f4aaa]
- Updated dependencies [1c2bf5a]
- Updated dependencies [138bfba]
- Updated dependencies [23e6eb1]
- Updated dependencies [06f4aaa]
  - create-nifra@2.4.0
  - @nifrajs/web@2.4.0
  - @nifrajs/core@2.4.0
  - @nifrajs/testing@2.4.0
  - @nifrajs/client@2.4.0
  - @nifrajs/schema@2.4.0
  - @nifrajs/mcp@2.4.0
  - @nifrajs/runner@2.4.0

## 2.3.0

### Minor Changes

- 77715ca: `nifra check` fails on SQL built by interpolating a value into the statement text.

  ```ts
  db.query(`SELECT * FROM notes WHERE id = ${id}`); // fails the check
  db.query("SELECT * FROM notes WHERE id = ?").get(id); // bound
  db.execute(sql`SELECT * FROM notes WHERE id = ${id}`); // bound by the tag
  ```

  The interpolated value becomes statement rather than parameter, so anything the caller controls can end
  the literal and continue as SQL.

  Two things it deliberately stays quiet about, because flagging a safe idiom is how a rule gets ignored:
  a TAGGED template (`` sql`… ${id} …` `` in postgres.js, drizzle and kysely binds its substitutions -
  that IS the parameterised form), and any literal without a substitution. A SQL keyword is required in
  the literal too, so `cache.query(`user:${id}`)` is left alone; the named escape hatches
  (`$queryRawUnsafe`, `sql.unsafe`) are flagged on the call alone, since taking a statement as text is
  their entire purpose.

- ea0a27f: Capability provenance says when it could not finish, instead of reporting a clean project.

  The reachability walk stops at a module count and an import depth so a pathological graph cannot hang
  the check. Hitting either limit used to end the walk quietly, and the route came back covered - a
  passing report whose subject was partly unexamined, which is the shape of failure this whole gate
  exists to prevent.

  Both limits now produce a `provenance-truncated` finding naming the route and the chain that reached
  it, the check fails, and the lockfile refuses to record a snapshot taken from a truncated walk.

- a4ecca9: The `.server` convention now holds in every client pipeline, not just one.

  A `*.server.ts` module is server-only: the client build empties it so its import subtree - `node:`
  builtins, native modules, secrets - never reaches a browser. That was implemented once, as a
  `Bun.build` plugin, so it held in exactly one of the four client paths. `nifra build` emptied the
  module; `nifra dev` (Vite), a Vite production build, and `nifra dev --bun` all bundled it whole.

  A guard that holds in one pipeline is worse than no guard, because the file NAME reads as protection
  everywhere it appears.

  - `@nifrajs/web/plugins/vite-server-only` empties the module for Vite, registered in both the dev
    server and the production build. A parity test asserts it emits bytes identical to the Bun plugin.
  - `nifra dev --bun` refuses to start on an app containing one, naming the files - the same treatment
    `*.fn` already had, because Bun's dev bundler takes no plugins and cannot be fixed with one.

  The three `nifra dev --bun` refusals (CSS Modules, `*.fn`, `*.server`) now have tests. Two of them
  guard secrets, and none of them had one.

- a92104e: The interpolated-SQL rule catches string concatenation, the oldest injection shape.

  ```ts
  db.query("SELECT * FROM users WHERE id = " + req.params.id); // now fails the check
  ```

  The rule inspected template literals only: a quoted string was skipped before the SQL-keyword test ever
  ran. So a codebase predating template literals - or an LLM emitting older-style JS - got a clean
  `nifra check` on textbook-injectable SQL, and `nifra check` reporting clean is a security claim that
  feeds the assurance ladder.

  The same keyword requirement applies, so `cache.query("user:" + id)` stays quiet, and a statement built
  into a variable elsewhere still says nothing at the call site.

  Also fixes the service-worker test suite, whose offline case never reached the code it claimed to test:
  the stub was assigned to `globalThis.fetch` after the worker had already captured `fetch` as a
  parameter, so the assertion was satisfied by a real network failure. A worker mutated to serve the
  offline page to every visitor passed all 19 tests; it now fails, and an online navigation is covered.

- ea0a27f: The interpolated-SQL rule reads the syntax tree, and TypeScript is an optional peer rather than a
  dependency.

  The rule used to work on text, which meant guessing where strings and comments began and ending up
  lenient in the direction that matters: EVERY tagged template was treated as parameter binding, so
  `String.raw` or any no-op custom tag hid an interpolated statement from the check. It now parses with
  the compiler and trusts only `sql` and `Prisma.sql`. It also reads a concatenated statement built
  across `+`, and skips a file the parser could not read rather than turning recovery nodes into a second
  misleading diagnostic.

  Trust is by NAME, and that is the honest limit of a scanner that reads syntax and runs no type checker:
  `sql` is what postgres.js, drizzle, slonik and Bun's driver all call theirs, and nothing here can prove
  a given `sql` binds anything. A no-op function with that name is trusted too. The rule finds mistakes,
  not an adversary who has read it - deciding otherwise needs a type checker, which is a different tool.
  Names earn their place on that list by being what drivers already call the thing.

  The compiler is a ~25 MB install, and the CLI's own typecheck step already treats `tsc` as something
  the project provides. Forcing it on every install to run one rule was the wrong trade, so it is an
  optional peer resolved when the rule runs. Every Nifra project has TypeScript - the templates all ship
  a `typecheck` script - so this resolves in practice.

  When it does not, `nifra check` says the rule did not run and how to enable it. That part is not
  cosmetic: an empty result is indistinguishable from a clean one, and for this rule a clean result means
  "no SQL injection was found". Silence there is the one answer it must never give.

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

### Patch Changes

- e88f36b: Two CI gates that could report success having measured nothing.

  `@nifrajs/events` shipped with 17 passing tests CI had never executed. The two run scripts list their
  30-odd test directories by hand and nobody added the new one, so the package published untested and the
  coverage ratchet was blind to it. The dead suite was the fail-closed half of a durable event boundary.
  A completeness check now asserts every package with test files appears in both scripts, with an
  explicit, reasoned opt-out list.

  `check:size` dropped any row that failed to build - logging to stderr, returning null - and then
  compared budgets only against rows that survived. Rename a `@nifrajs/core/*` subpath and its row
  vanishes with its budget, every remaining row passes, and the gate exits 0. It now reconciles measured
  rows against declared rows, and the budget table against the feature matrix, before comparing anything.

- b9f4525: `nifra build` and `nifra dev` now print the real cause of a failed bundle. When `Bun.build` throws, it raises an `AggregateError` whose own message is a generic "Bundle failed" and whose underlying errors - the unresolved import, the plugin that threw, each with a file and line - were dropped by the CLI's error output. Those causes are now unwrapped and printed, one per line, at every CLI error boundary.
- 1fbfb62: A `clientModule` given as a relative path (a local client entry, e.g. `./src/client.tsx`) now works in both `nifra dev` and `nifra build`. It is resolved to an absolute path when the framework config loads, so the generated client entry - which dev and build write into different directories - resolves it identically in both phases instead of loading in one and breaking in the other. A bare or package specifier (`@nifrajs/web-react/client`) is location-independent and unchanged.
- c42d777: Documents seven packages that shipped without a single reference.

  `web-vanilla` (zero-framework adapter) joins the frameworks page and gains `examples/web-vanilla`;
  `devtools` joins dev; `mock` joins testing; `events` joins backends; `prompt`, `agent-telemetry` and
  `mcp-db` join the coding-agents page.

  All were real - 185 to 381 lines each, 9 to 23 tests each - and none were findable. Every added sample
  is compiled by the docs gate against the live API.

- fc034c6: Documents server functions and effect provenance.

  Two features shipped without a page. Server functions span seven packages and had none at all, and the
  effect provenance firewall - now armed in every template - emits a finding (`unconfined-write-reach`)
  whose fix is structural and was explained nowhere outside code comments.

  Both pages join the docs corpus the MCP server and `nifra_docs` search read from, so an agent finds them
  too.

- 45b0733: `nifra dev --bun` no longer waves `.fn.mts` / `.fn.cts` / `.fn.mjs` / `.fn.cjs` into the browser.

  The refusal that keeps a server function off the Bun dev pipeline matched a hand-written glob,
  `**/*.fn.{ts,tsx,js,jsx}`, while both build pipelines stub anything matching
  `/\.fn(\.[cm]?[jt]sx?)?$/`. So a `todos.fn.mts` was a server function everywhere except the one check
  that exists to stop it leaking - it started the dev server and shipped the function bodies, and
  whatever they close over, to the browser. Measured across all eight extensions, four leaked.

  Both refusals now test against the same matchers the transforms use, exported as `SERVER_FN_MODULE`
  and `SERVER_ONLY_MODULE` from `@nifrajs/web`. `SERVER_ONLY_MODULE` had two definitions and now has one
  owner. A test drives every accepted extension through the guard, so widening a convention without
  widening the guard fails there rather than in someone's browser.

- ea0a27f: A scaffolded project's `check` script runs the assurance gate it ships with, and the dev refusals cover
  extensionless modules.

  Every template ships an assurance config, and every template's `check` script ran `nifra check` only -
  so the policy was shipped, documented, and never executed by the command a project actually runs in CI.
  It now runs `nifra check && nifra assure`.

  `nifra dev --bun` refuses `.server` and `.fn` modules because Bun's dev bundler takes no plugins and
  would ship them whole. The refusal missed a module with no extension at all, which is the one shape a
  directory import produces.

- 1ed58b8: The documentation site now holds the bar it sells: `nifra.assurance.ts` plus a capability lockfile, at
  L2.

  It is also the first validation of the capability model on an app nobody designed around it. Two things
  that only a real app can answer:

  - **No false positives.** 47 route files carry dozens of documentation samples containing
    `import { Database } from "bun:sqlite"` and friends inside template literals. None became capability
    evidence, because the scanner blanks template contents before reading imports.
  - **Real imports are still caught.** Adding one genuine `bun:sqlite` import to the backend immediately
    flagged all four routes, including the GET dead end with its structural message.

- 803ec9d: `nifra_types` answers for every published package.

  `@nifrajs/deno`, `@nifrajs/content` and `@nifrajs/workers` contributed nothing to the type index the
  MCP tool reads. They ship `files: ["src"]` and point `types` at `./src/index.ts`, which is right for a
  package resolved by Deno, workerd or Bun, while the index only ever looked for a built `dist/*.d.ts`.
  Asked about `serve`, `defineCollection` or `createWebSocketHub`, an agent got nothing back and wrote
  the API it guessed instead.

  Their declarations are now emitted from source, per file and without a type checker, so the index
  starts where a consumer's resolver starts either way. Signatures are declarations, not implementations
  pasted in; the 1,545 entries already there are byte-identical.

  The `--check` gate could not have caught this - it compares the regenerated file against the committed
  one, and a package missing from both matches forever. So `gen:llms` now fails when a published package
  contributes no types at all, which also turns the quietest failure here into a loud one: run it without
  building first and the file used to be rewritten with almost nothing in it.

- 5177627: `nifra check`, `nifra assure` and `nifra levels` are three views of one project verification.

  All three read the same reflected project: the typed-contract scan, the route-assurance evaluation,
  and the static capability provenance. Each had grown its own orchestration over those pieces, so which
  command ran which policy was something a caller had to keep in their head, and `nifra levels` paid for
  it twice. Its L0 rung runs the whole check, and then L1 and L2 re-derived the route-assurance and
  capability-provenance evidence that same check had just produced. On a project with a capabilities
  policy the provenance walk is the expensive part, and it ran on every `levels` invocation once for the
  check and again for the ladder.

  They now derive from a single verification pass. Each command renders its own slice of it: `assure`
  still never triggers the typecheck it has no use for, and `levels` climbs the ladder from evidence
  gathered once rather than a second time per rung. The output of all three is unchanged down to the
  byte, and a golden test per command and per mode holds that line so it stays that way.

- 4eb4e15: The release's version script regenerates the llms corpora, so the "Version Packages" PR can pass CI.

  `types.json` stores exported signatures verbatim, including core's `VERSION` as the literal type
  `export declare const VERSION: "2.2.0"`. Bumping the version rewrote that constant and regenerated
  `api-reference.md` and the LLM cards, but not the corpora - so every Version PR failed `check:llms` on a
  stale `types.json`, and since Release only publishes after CI concludes successfully, nothing could
  ship.

- Updated dependencies [6f5b3ad]
- Updated dependencies [cee03d7]
- Updated dependencies [85b354d]
- Updated dependencies [9b110b9]
- Updated dependencies [7293a1c]
- Updated dependencies [c8b79d7]
- Updated dependencies [8514caa]
- Updated dependencies [ea0a27f]
- Updated dependencies [ea0a27f]
- Updated dependencies [45b0733]
- Updated dependencies [c42d777]
- Updated dependencies [ea0a27f]
- Updated dependencies [82b2053]
- Updated dependencies [b271164]
- Updated dependencies [8c77d47]
- Updated dependencies [ea0a27f]
- Updated dependencies [26cec7d]
- Updated dependencies [8807004]
- Updated dependencies [ea0a27f]
- Updated dependencies [35af9fe]
- Updated dependencies [ea0a27f]
- Updated dependencies [d190b1c]
- Updated dependencies [a4ecca9]
- Updated dependencies [de8d992]
- Updated dependencies [a92104e]
- Updated dependencies [7f55876]
- Updated dependencies [5fe332a]
- Updated dependencies [c823915]
- Updated dependencies [d2840ac]
- Updated dependencies [62a8d03]
- Updated dependencies [dcacfe7]
- Updated dependencies [28704d7]
- Updated dependencies [ea0a27f]
- Updated dependencies [0c2de22]
  - @nifrajs/core@2.3.0
  - create-nifra@2.3.0
  - @nifrajs/client@2.3.0
  - @nifrajs/web@2.3.0
  - @nifrajs/schema@2.3.0
  - @nifrajs/testing@2.3.0
  - @nifrajs/mcp@2.3.0
  - @nifrajs/runner@2.3.0

## 2.2.0

### Minor Changes

- 2441577: `nifra build` picks its bundler from your config instead of a fixed default, and `--bun` joins `--vite`.

  The two phases default differently on purpose: `nifra dev` is Vite (for the plugin ecosystem, and because
  Bun's dev-server bundler cannot compile CSS Modules), `nifra build` is Bun (faster, Bun-native). For an app
  with no transforms that costs nothing - there is nothing for the two to disagree about. For an app whose
  only transforms are `vitePlugins` it cost a class of production-only bug: those plugins ran in dev, and the
  Bun build reads `clientPlugins`/`serverPlugins` and never `vitePlugins`, so it dropped them. The build
  succeeded, the output looked plausible, and the transform had simply not happened.

  That is the failure the pipeline-separation guard already refuses to allow - a plugin whose pipeline never
  runs - reached by crossing phases instead of slots, where the slot check cannot see it because the plugins
  are correctly placed.

  So the default now follows the app. Vite plugins with no Bun counterpart means exactly one pipeline can
  build it, and that is the one used; `nifra build` prints the reason so an auto-selected Vite build never
  looks like you got the default. An app declaring both slots has supplied the Bun equivalent deliberately -
  nothing is dropped - so the faster Bun default stands, unchanged. An app with no plugins is unaffected.

  `--vite` and the new `--bun` force the choice, with one exception: `--bun` on an app whose only transforms
  are `vitePlugins` is refused, naming the plugins it would discard, rather than producing the silently
  incomplete build the flag would otherwise ask for. Passing both flags is an error.

- a7d740a: Mount sub-apps and standalone-shaped backends without a `Proxy`; bound the render worker; lint removed imports.

  **`mounts` and `apiStrip` on `createWebApp`.** Two shapes previously needed a hand-written ~40-line
  `Proxy` around the backend. The auto-mount dispatches the full `/api/v1/forms`, but a backend that also
  runs standalone declares its routes without the prefix and lets its own shell supply it - so every
  request 404'd inside it. And better-auth is not a `backend` route, so `/api/auth/*` hit the backend and
  404'd silently. `apiStrip: true` removes the prefix before dispatch, and `mounts` takes any
  `{ path, app: { fetch } }` - so any library exposing its routes in that shape mounts directly, with no
  dependency from `@nifrajs/web` on it. Mounts are matched longest-path-first and before the `api`
  prefix, so `/api/auth` wins over `/api` regardless of declaration order.

  **A layout that exports a `loader` now fails loudly.** Layouts do not run one - only route files do -
  and rendering while ignoring the export was the worst possible handling: it looks wired, the page
  renders, and the data is simply never there. The error names the file and says where the fetch should
  go instead. Running loaders in layouts is a real feature and is not this change.

  **`nifra_render` and `nifra_run` can no longer hang.** The cold-path child wrote its result and then
  fell off the end of the module without exiting, unlike the warm-worker branch beside it. Loading an
  app runs its module side effects, so a database pool, a Redis client, or an interval kept the child's
  event loop alive forever while the parent waited on `proc.exited`. The child now exits explicitly, and
  both the cold and warm paths carry a 30s timeout as a backstop, reporting the likely cause rather than
  hanging.

  **A `removed-import` lint in `nifra check`.** `@nifrajs/budget` folded into core in 2.x with no npm
  deprecation - `latest` is still 1.13.0, so a `^2` range resolves to nothing and `bun install` fails
  workspace-wide with an error naming neither cause nor replacement. The 2.0 WebSocket change has the
  same shape: `import "@nifrajs/core/ws"` no longer installs the runtime, and a consuming package kept
  it while its whole test suite stayed green and the app could not boot. Both are now caught before
  boot, with the replacement named. The WS rule flags only the bare side-effect form, since the module
  still exports `websocket` and a rule that fires on correct code gets ignored.

- 78e0b02: `nifra dev --bun` - the Bun pipeline is now selectable in dev, completing the pipeline matrix.

  `nifra build --vite` already let an app choose its production bundler, but dev was Vite-only from the
  CLI: the Bun dev server existed solely as a library entry (`@nifrajs/web/dev`), so using it meant
  hand-writing a `dev.ts`. `nifra dev --bun` runs it directly - `Bun.serve`'s native HMR bundles and
  hot-reloads the client while Bun's runtime resolves SSR, with no Vite in the process. Both pipelines are
  now selectable in both phases, and neither ever runs inside the other.

  It refuses one case rather than breaking quietly. Bun's DEV-server bundler and `Bun.build` are not the
  same bundler: `Bun.build` compiles `*.module.css` into a scoped class map (so the Bun production build of
  a CSS-Modules app is fine), but the dev server's bundler has no such transform - the import becomes a
  dangling reference and the browser throws `ReferenceError: import_X_module is not defined` from inside the
  component, naming neither CSS Modules nor the dev server. So `--bun` checks for CSS Modules up front and
  refuses with the offending files named and both ways forward. The check is deliberately narrow: only the
  transform proven missing is refused, so an app without CSS Modules gets the Bun dev loop.

  Bun applies React Fast Refresh natively on this path - verified: editing a component-only module swaps its
  markup while a `useState` counter keeps its value, with no reload. The boundary rule is the same one Vite
  has (a route file that also exports `loader`/`meta` is not a refresh boundary, so saving it reloads). Plain
  CSS and Tailwind work; only `*.module.css` is refused.

  Default is unchanged - `nifra dev` stays Vite, for its plugin ecosystem.

- 15ad6ca: Enforce pipeline separation, and make the client-leak guards bundler-neutral.

  nifra supports both Vite and Bun, and the config already keeps them in separate slots - `vitePlugins`
  for the Vite pipeline, `clientPlugins` / `serverPlugins` for the Bun one. Nothing enforced the split,
  and the failure mode is silent: `Bun.build` has no `transform` hook and Vite never calls `setup`, so a
  plugin in the wrong slot is accepted, never invoked, and the build succeeds with the transform simply
  missing.

  Loading an app now refuses that config, naming the plugin, the slot it is in, the pipeline that slot
  feeds, and where to move it. Checked at load rather than in `nifra check`, which holds a deliberate
  pre-`loadApp` invariant - reading plugins means importing the app's config. So `dev`, `build` and
  `start` are covered from one place, immediately before the plugins reach a bundler. Detection is by
  hook shape and deliberately conservative: a plugin matching neither shape is left alone, because a
  guard that fires on correct config is a guard people turn off.

  The two client-leak guards - server-only code reaching the browser, `node:` builtins in client code -
  now take a bundler-neutral module graph instead of Bun's metafile, with a `fromBunMetafile` adapter
  behind it. Nothing changes today: Bun remains the only producer and the existing 19 tests pass
  unchanged, now routed through the adapter so it is covered too.

  The point is what it makes possible. These are security guards - one stops secrets and database access
  shipping to a browser - so a second production pipeline must not arrive without them, and porting them
  under pressure beside a new bundler is how a guard ends up "mostly" ported. Introducing the seam while
  Bun is the only producer means the adapter can be verified against known-good behaviour, and adding
  Rollup later is one more adapter rather than a second copy of the detection logic.

- 6ba3173: `nifra routes --modes` - every route's render mode, hydration, and cache policy, gated against the target.

  The facts were always in the route modules: `prerender`, `getStaticPaths`, `revalidate`, `hydrate`.
  Nowhere read them together. Answering "which pages are static?", "which revalidate, how often?", "which
  ship no JS?" meant opening every route file and holding the answer in your head - and the answer changes
  with the deploy target, which is nowhere near the route file.

  The new `@nifrajs/web/route-manifest` derives one record per route - static | isr | ssr, hydration, cache
  policy - and resolves it against a target. `nifra routes --modes` prints the table; `--modes --target <t>`
  gates: a route the target cannot honour exits non-zero, so CI fails the build instead of production
  failing the request. The two cases that were previously silent are exactly the ones it catches: an ssr or
  isr route in a `static` build (no server, so the URL 404s in production while working in dev), and ISR
  where the target has no revalidation. Each conflict names the consequence, not the rule.

  Two derivations are deliberate. `prerender` wins over `revalidate`, because a page rendered at build time
  is not revalidated at runtime - the build-time answer is the one that ships. And a dynamic route counts as
  static only once the build has actually emitted paths for it: `getStaticPaths` is the intent, the emitted
  paths are the evidence, and treating intent as sufficient is how a "static" build ships a page that 404s.
  Pass the paths `prerenderRoutes` produced via `buildRouteManifest`'s `prerendered` option to resolve those
  routes against what was really built.

- ca71a2e: `nifra_types` collapses oversized declarations in search results, and a bad `clientModule` says so.

  **`nifra_types` query mode.** A search returned the complete declaration of every match, and the corpus
  is wildly uneven: the median symbol is small while `Server` alone is ~32,000 characters, five times the
  next largest. One broad query that happened to match it returned the entire class for near-zero value.

  A `query` now returns a one-line summary plus the signature, collapsing an oversized body to its head
  and a member count, and saying which `name` call returns the rest. Measured on the real corpus:
  `"server"` drops from 36,355 to 1,739 characters (95%), `"route schema"` by 87%, `"rate limit"` by 69%.

  An exact `name` lookup is **never** collapsed - there the caller asked for that symbol. Pass
  `full: true` to opt a query back into whole declarations.

  **`clientModule`.** The option is a module specifier resolved by the bundler, so nothing type-checks
  that the module actually exports `mountRouter`. A self-executing client entry therefore built cleanly
  and failed at first paint with `mountRouter is not a function`, from inside a bundled chunk, naming
  neither the module nor the requirement - diagnosable only by reading `build.ts`.

  The generated bootstrap now throws immediately, naming the offending specifier, the missing export, its
  call signature, and the specific trap that a self-executing entry will not work. The contract is also
  spelled out on the option's own type rather than in a parenthetical.

- 0fc215b: The Vite dev pipeline now resolves SSR too, which removes the dual-React class of bug.

  `nifra dev` served the client through Vite while resolving route modules for SSR through Bun - two
  resolvers disagreeing about one specifier, inside one process. That is what made `resolve.dedupe`
  govern only half the app: an app added a hand-written React alias in `nifra.config.ts`, and it still
  crashed, because the alias reached Vite and SSR never asked Vite. The symptom named a React internal
  (`resolveDispatcher().useState` is null), so the actual cause - two copies at different paths - was
  hours of inference away.

  `discoverRoutes` accepts a `load` option, and the Vite dev server passes `ssrLoadModule`. Both halves
  now resolve through the same toolchain, so an alias, a `dedupe`, or a condition configured for the
  client governs the server as well.

  Two things follow from that and are removed rather than kept "just in case":

  - **Bun's SFC plugins are no longer registered in `nifra dev`.** Vite compiles `.vue` / `.svelte` /
    Solid for SSR through the app's `vitePlugins`. Registering Bun's alongside was the intermix itself -
    two toolchains compiling one file, only one of them governed by Vite's resolution. `nifra start` and
    the build path keep theirs, which is correct: those are the Bun pipeline.
  - **The `importQuery` cache-buster is gone from the Vite path.** It existed to defeat Bun's import
    cache; Vite re-evaluates changed modules itself. `discoverRoutes` ignores `importQuery` when `load`
    is supplied, because appending one would mint a new module id per request and defeat that.

  The dev server still re-creates the app on change, now only so a hard reload picks up a route add or
  remove - the manifest comes from a directory scan, which `ssrLoadModule` cannot invalidate.

- 2ff661f: The full Vite/Rollup production build: `buildClientVite`, `buildServerVite`, `buildTargetVite`, and `nifra build --vite`.

  Production stays Bun by default - faster and Bun-native, the profile nifra is tuned for. This completes
  the escape hatch for the one case that default cannot serve: an app whose client needs a Vite-only
  transform with no Bun equivalent. It now has a real, full production path, not just the leak-guard plugin.

  The design point is that this is NOT a second orchestrator. `buildTarget`'s deploy assembly - per-target
  server-entry codegen, `_worker.js` / `server.js` placement, `_routes.json`, prerender, size report - is
  bundler-agnostic and now lives behind `buildTargetWith(target, options, bundler)`, which takes a `Bundler`
  strategy (its two bundling steps). `buildTarget` passes the Bun strategy; `buildTargetVite` passes the
  Vite one. So the deploy-dir shape is produced in exactly one place and cannot drift between pipelines -
  `buildTargetVite` emits the identical directory for every target.

  `buildClientVite` reconstructs the same `BuildManifest` the Bun `buildClient` does - content-hashed entry,
  per-route chunk lists, aggregate + per-route CSS, copied `public/` - from Vite's own `.vite/manifest.json`.
  It wires `viteLeakGuard()`, and it keeps `node:` builtins external so the guard names the offending builtin:
  left alone, rolldown-vite silently rewrites a `node:` import to a browser stub, which builds and ships and
  is a no-op at runtime - a worse footgun than Bun's polyfill, now a build failure. `buildServerVite`
  produces the same self-contained `ServerBuild`, tagging the bundle `NIFRA_SSR_BUNDLED` so the web-react
  adapter uses the bundled, deduped react-dom rather than re-rooting to a disk copy.

  `nifra build --vite` selects the pipeline; the app's Vite plugins drive both halves. Verified end to end by
  building the React example for the `node` target, running the server, and confirming SSR plus live
  hydration in a real browser, alongside `cf-pages` (`_worker.js` + `_routes.json`) and `static` (prerender,
  no server) deploy shapes.

  No change to the default Bun build: `buildTarget` now delegates to `buildTargetWith` with the Bun strategy,
  and its behaviour and output are identical.

### Patch Changes

- 135d0c6: Find duplicate installs when `nifra check` runs from an app subdirectory.

  The duplicate-install check anchored its discovery at the directory it was run from. In a monorepo you
  run it from the app - `apps/web` - and that manifest declares no `workspaces`, so the scan collapsed to
  the app itself and the sibling package holding the second copy was never probed. It printed
  `✓ duplicate identity-sensitive dependency install: none` while the dev server returned 500 on every
  page using a shared-kit hook, from exactly the condition the check exists to detect. Running from an
  app subdirectory is the normal case, so that was the configuration it was blind in.

  Discovery now walks up to the workspace root that actually governs the directory, and probes from
  there. An ancestor is adopted only when its `workspaces` patterns genuinely match - a parent that
  merely contains a manifest is not this project's root - and the walk stops at a `.git` boundary.
  Findings are still reported relative to where you ran the command.

  **Expect this to start reporting real findings in monorepos that were previously green.** That is the
  point rather than a regression: the duplicate was always there, and the check simply never looked in
  the right place.

  An SSR error carrying a duplicate-instance signature (`resolveDispatcher()`, `Invalid hook call`, a
  null hook read) now names the likely cause. Two copies at the same version still fail, because module
  identity is path-based, and the raw error points at a React internal - so the message now says two
  copies are installed at different paths, that matching versions do not fix it, and to run
  `nifra check` for the paths.

- 1857d39: Serve `public/` in production, not just in dev.

  `nifra dev` served a project's `public/` directory; production did not. There was no `publicDir`
  concept anywhere - dev got the behaviour for free because the HMR path runs on Vite, and Vite serves
  `public/` by default. So a file worked all the way through development and 404'd the moment it was
  deployed, and every app had to notice this and hand-roll static serving in its own server entry.

  The failure is inverted, which is what makes it expensive: it appears only in production, and only for
  the assets nobody smoke-tests. It has already shipped once as a self-hosted webfont that 404'd in prod
  and silently fell back to a system font. Nothing errored and nothing alerted.

  `publicDir` (default `"public"`) is now a first-class option. The build copies the directory into the
  output and records the file list on the build manifest, and `servePublicDir` is exported for a server
  entry to mount. Dev routes through the **same** handler rather than inheriting Vite's - two code paths
  with different defaults was the whole bug, so there is now one owner.

  Behaviour, matching what apps arrived at independently: only paths with a file extension are probed,
  so a page route never pays a filesystem stat; a miss falls through to routing, so no route is shadowed;
  and cache headers differ by subtree - content-hashed `/assets/*` immutable, `public/` a day, both
  overridable. Path traversal is confined by resolving and then verifying containment, rather than
  scanning the input for `..` - a blocklist over encodings is the version that gets bypassed - and
  percent-encoded and NUL-bearing paths have tests.

  Note that `publicPath` is a different thing: the URL prefix for content-hashed bundle chunks. It never
  covered user-authored files, and the name similarity actively misleads.

  `nifra check` now points out that an app with a `public/` directory can delete its hand-rolled static
  serving. A tip rather than a finding - an existing handler still works, since it runs first.

  On Cloudflare Pages the copied files are named individually in `_routes.json` so the CDN serves them
  without invoking the worker, within Cloudflare's cap of 100 include+exclude rules of at most 100
  characters each. An ordinary `public/` of icons, fonts and share images clears that cap, and the
  rejection lands at `wrangler pages deploy` - after a build that reported success.

  Past the cap a directory is compacted to one `/dir/*` rule, but only after checking it against the
  app's real route patterns. The glob does not merely describe today's files; it hands Pages every future
  path under that prefix, so a `public/blog/hero.png` beside a `/blog/:slug` route would send
  `/blog/my-post` to a CDN that has no such file and 404 the page in production only. A directory
  therefore collapses only when no route can be served beneath it, and a single route with a dynamic
  first segment (`/:locale/…`) disables collapsing everywhere, since it can match under any name. A
  collapsed directory does give up the app's 404 page for a missing file beneath it - the right trade for
  a directory of static files, where a missing image should fail as a fast CDN 404 rather than an HTML
  error page.

  Whatever still does not fit is dropped rather than widened, which is safe because the list is only an
  optimization: the emitted worker serves any path it recognises through the `ASSETS` binding, so an
  omitted file costs one worker invocation rather than a 404, and nothing else reaches that binding. The
  build prints how many it left out, since a cap you cannot see reads as coverage you do not have.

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
  - create-nifra@2.2.0
  - @nifrajs/core@2.2.0
  - @nifrajs/client@2.2.0
  - @nifrajs/schema@2.2.0
  - @nifrajs/testing@2.2.0
  - @nifrajs/mcp@2.2.0
  - @nifrajs/runner@2.2.0

## 2.1.0

### Patch Changes

- Updated dependencies [bd294bb]
- Updated dependencies [d3aac63]
  - @nifrajs/core@2.1.0
  - @nifrajs/client@2.1.0
  - @nifrajs/web@2.1.0
  - @nifrajs/schema@2.1.0
  - @nifrajs/testing@2.1.0
  - @nifrajs/mcp@2.1.0
  - @nifrajs/runner@2.1.0
  - create-nifra@2.1.0

## 2.0.0

### Major Changes

- d91a45b: Remove Nifra's remaining deprecated and compatibility-only public surfaces for the 2.0 cutover.

  - `@nifrajs/core` and `nifra` now expose only the lean HTTP server API at their package roots. Import
    optional systems from their documented subpaths. The deprecated invariant runner and the
    `@nifrajs/budget` compatibility package are removed; use `@nifrajs/testing` and
    `@nifrajs/core/budget` respectively.
  - Web redirects accept only an options object as their second argument, the prerender enumeration
    wrapper is removed in favor of `enumerateStaticRoutes()`, and fragment navigation resolves IDs only.
  - MCP Apps metadata uses only `_meta.ui.resourceUri`; the deprecated flat `ui/resourceUri` key is gone.
  - Telemetry uses `ObservationAdapter` directly; the `AgentSpan`, `AgentSpanExporter`, and `SpanExporter`
    aliases are removed.
  - Invalid HTTP method overrides always fail closed with 400; the legacy ignore mode is removed.
  - `nifra build` always emits a complete target deploy directory and defaults to Bun. The old
    client-only build branch is removed; `nifra start` runs the generated Bun `server.js`.

### Minor Changes

- 6b0dbc3: Ship the executable 2.0 migration path and consolidated upgrade documentation.

  - `nifra upgrade 2.0.0` updates the fixed Nifra package group while preserving range style, moves
    the removed `@nifrajs/budget` dependency to `@nifrajs/core`, rewrites its source imports to
    `@nifrajs/core/budget`, and prints the structural cutover notes it cannot safely infer.
  - Pin rules now treat bare package names as exact matches, so upgrading `nifra` cannot rewrite an
    unrelated dependency such as `nifra-plugin`.
  - The 1.x → 2.0 guide covers opt-in runtime plugins, lean subpath imports, backend mounts, typed
    client failures, web/protocol changes, release gates, and `nifra.check.json` external mounts for
    Better Auth-style route owners.
  - External-mount matching rejects percent-encoded parent traversal as well as literal `..`, so the
    lint exception cannot hide a fetch that URL normalization moves outside its declared prefix.

- 2324d38: `nifra check` can now reach green on an app that intentionally mounts a non-typed sub-app, and raw-Response routes have an explicit opt-out.

  - **`nifra.check.json` external-mount allowlist.** A relative `fetch()` to a mounted handler that lives outside the typed contract (e.g. an auth plugin that owns `/auth/**`) was flagged as a hand-rolled own-API call - an error you could never clear. Declare those prefixes in `nifra.check.json` (`{ "externalMounts": ["/auth"] }`, segment-anchored: `/auth` blesses `/auth` and `/auth/**` but not `/authors`) and the typed-client scan skips them. The blessed prefixes are echoed on the result and printed in the report, so a suppressed mount stays auditable instead of silently hiding real drift. A malformed `nifra.check.json` is a non-fatal warning; the allowlist is simply ignored.
  - **`// nifra-expect raw-response` pragma.** A route that deliberately returns a raw `Response` (a file or redirect) raised the `response-route` advisory with no way to mark it intentional. A pragma comment on the return line, or the line above, now silences it for that route.
  - **Streaming guidance.** The `response-route` advisory now points streaming routes at the typed SSE route (`app.sse(...)`), which keeps typed events instead of collapsing the client to `data: never`.

- 5917e68: Add the `nifra_levels` MCP tool, so an agent can read the verification ladder it was already able to
  run from the CLI. It returns `{ achieved, levels[] }` across L0 typed contract, L1 route assurance,
  L2 capability lockfile, L3 route trust manifest, and L4 contract invariants, with the reasons a level
  does not hold. A project with no assurance config still answers, stopping at L0 rather than failing.
- e97a92f: `nifra sync-manifest`, plus two toolchain guards that turn opaque failures into actionable ones.

  - **`nifra sync-manifest`.** After adding/renaming/removing a page route, the committed `server-manifest.ts` drifts and `nifra check` flags it - and clearing that used to mean a full build (server + worker + migrate bundles). `nifra sync-manifest` re-scans `routes/` and rewrites just the manifest's route table in milliseconds, preserving the baked client-asset references. It does not rebuild the client bundle, so it prints a caveat: a brand-new hydrating route component still needs a full build for its client chunk. `@nifrajs/web/build` gains the pure `resyncServerManifestSource` (+ `parseManifestStyles` / `parseManifestRouteStyles`) it is built on.
  - **`nifra dev` peer preflight.** Run under `bunx @nifrajs/cli dev` (an isolated install where the project's peers do not resolve), the Vite import failed with an opaque `ERR_MODULE_NOT_FOUND`. It now checks `vite` resolves from the project first and, if not, says to run the workspace-local `bun run dev`.
  - **`nifra start` build-target guard.** Pointed at a Cloudflare Pages output (a `_worker.js` bundle, no `server.js`), `nifra start` now names the mismatch and the fix (`nifra build --target bun`, or serve with `wrangler pages`) instead of a bare "no server.js".

### Patch Changes

- 7791470: `nifra check` now prints a one-line tip when the project has no `.mcp.json`, pointing at `nifra init-agents` (which wires `.mcp.json` + `.cursor/mcp.json` + a CLAUDE.md preamble, no-clobber). The tip is non-fatal and only in the human report - the `--json` path is unchanged - so a coding agent discovers the MCP wiring instead of learning the framework from sibling-app source.
- Updated dependencies [a7b1d60]
- Updated dependencies [a7b1d60]
- Updated dependencies [eaac3d7]
- Updated dependencies [ade0c7a]
- Updated dependencies [82676e0]
- Updated dependencies [1522d06]
- Updated dependencies [b7017b9]
- Updated dependencies [d91a45b]
- Updated dependencies [d91a45b]
- Updated dependencies [e97a92f]
- Updated dependencies [202e758]
- Updated dependencies [a7b1d60]
- Updated dependencies [e8e49d1]
- Updated dependencies [a7d34e5]
- Updated dependencies [a7b1d60]
  - @nifrajs/core@2.0.0
  - @nifrajs/client@2.0.0
  - @nifrajs/schema@2.0.0
  - @nifrajs/web@2.0.0
  - create-nifra@2.0.0
  - @nifrajs/testing@2.0.0
  - @nifrajs/mcp@2.0.0
  - @nifrajs/runner@2.0.0

## 1.13.0

### Patch Changes

- f644556: `nifra doctor` also probes the workspace root for identity-sensitive packages, so it reports the split
  where every declaring package resolves one physical copy and the root holds another. Consulting only
  the packages that declare the dependency saw a single copy and stayed quiet.
- Updated dependencies [aae8614]
- Updated dependencies [5b6127a]
  - @nifrajs/core@1.13.0
  - @nifrajs/client@1.13.0
  - @nifrajs/web@1.13.0
  - @nifrajs/schema@1.13.0
  - @nifrajs/testing@1.13.0
  - @nifrajs/mcp@1.13.0
  - @nifrajs/runner@1.13.0
  - create-nifra@1.13.0

## 1.12.0

### Minor Changes

- 63d3845: Add bounded execution-causality contracts and propagation, OpenTelemetry causal links, event-envelope lineage, and a deterministic durable failure laboratory. `nifra levels` L4 now uses the deep adversarial contract engine through its explicitly isolated executor. Also add hash-verifiable adapter certification profiles and duplicate physical Nifra/React install detection in `nifra doctor`/`nifra check`.

### Patch Changes

- Updated dependencies [63d3845]
- Updated dependencies [246f498]
  - @nifrajs/core@1.12.0
  - @nifrajs/testing@1.12.0
  - @nifrajs/client@1.12.0
  - @nifrajs/schema@1.12.0
  - @nifrajs/web@1.12.0
  - @nifrajs/mcp@1.12.0
  - @nifrajs/runner@1.12.0
  - create-nifra@1.12.0

## 1.11.0

### Minor Changes

- 2dde7e5: Add the effect ledger, sandboxed contract-generated invariant tests, and the verification ladder.

  **Effect ledger** - a per-request, append-only, ordered record of side-effect intents and outcomes.
  Routes that declare `schema.capabilities` get a bounded, token-only ledger when the server enables
  `server({ effectLedger })`; each `useCapability(c, id, { target, cost, digest })` beacon
  records an intent, `recordCapabilityOutcome` records its terminal result without double-debiting
  admission, and the sink receives the sealed ledger when the response settles - on success and
  error responses alike, so partial work is audited. Entries carry capability ids, phases, adapter
  tokens, dimensionless cost counters, an optional keyed-HMAC payload digest, and bounded error codes;
  the entry type has no payload field, and the sealed ledger names the route _pattern_ plus the declared
  capability set, never the concrete URL - redaction holds by construction. Includes an optional
  tamper-evident hash chain, a bounded in-memory sink,
  and `computeEffectDigest` (keyed HMAC-SHA-256, so low-entropy data cannot be brute-forced from a
  stored digest). The hash chain binds route identity, declarations, timestamps, and entries. Sink
  failures are logged without their potentially-sensitive message and do not turn a successful effect
  into a retryable 500; transactional audit belongs in the effect's owning transaction. Routes without
  capability declarations keep the existing fast path unchanged.

  **Contract-generated invariant tests** - `runContractInvariants(app, { executor })` fuzzes each route from its
  declared JSON Schema with a deterministic seeded generator and verifies what the contract promises:
  valid inputs never crash, 2xx responses conform to the declared response schema, schema-violating
  bodies are rejected (never accepted, never a crash), and a route-level classification never
  understates its field-level tags. Findings carry the case seed for exact reproduction; ungeneratable
  routes are reported as skipped, never silently dropped.
  Dynamic execution requires an explicit `invariants.executor` backed by a disposable app/sandbox;
  verification never invokes a live app implicitly, and any skipped route prevents L4.

  **Verification ladder** - `nifra levels` computes L0 typed contract → L1 route assurance → L2
  capability lockfile → L3 route manifest → L4 invariant-tested from the existing gates. Levels are
  cumulative and computed, never self-declared; `--min <n>` gates CI on a required floor.

- 279f80c: Add a deterministic versioned Nifra manifest that joins route schemas, assurance evidence,
  capabilities, and field-level response classification in one hash-verified artifact. Manifests can be
  signed through an operator-provided Ed25519 KMS/HSM callback; Nifra never handles private keys.

  `nifra manifest emit` refuses failing assurance and writes byte-stable output, while
  `nifra manifest diff <before> <after>` hash-verifies both artifacts and fails deployment promotion on
  breaking contract, lost assurance, expanded effects, or increased data sensitivity.

### Patch Changes

- Updated dependencies [2dde7e5]
- Updated dependencies [80ed7b8]
- Updated dependencies [279f80c]
- Updated dependencies [5638ada]
- Updated dependencies [279f80c]
  - @nifrajs/core@1.11.0
  - create-nifra@1.11.0
  - @nifrajs/client@1.11.0
  - @nifrajs/web@1.11.0
  - @nifrajs/schema@1.11.0
  - @nifrajs/mcp@1.11.0
  - @nifrajs/runner@1.11.0

## 1.10.0

### Minor Changes

- 92181be: Add hardened effect and capability assurance: reflected route declarations, fail-closed runtime
  beacons, static effect-provenance analysis, deterministic capability lockfiles, HTTP safe-method
  guards, and effect-specific request or durable idempotency requirements.

  Add `nifra capabilities snapshot` and `nifra capabilities check` so capability drift and raw
  provider bypasses can be enforced in CI without adding work to the default request path.

### Patch Changes

- Updated dependencies [92181be]
- Updated dependencies [3773f0a]
- Updated dependencies [92181be]
  - @nifrajs/core@1.10.0
  - @nifrajs/client@1.10.0
  - @nifrajs/schema@1.10.0
  - @nifrajs/web@1.10.0
  - @nifrajs/mcp@1.10.0
  - @nifrajs/runner@1.10.0
  - create-nifra@1.10.0

## 1.9.1

### Patch Changes

- 3eb27ae: Internal tidy - remove a dead local variable in the query engine and clean up example wording in doc comments. No API or behavior change.
- Updated dependencies [3eb27ae]
  - @nifrajs/web@1.9.1
  - @nifrajs/mcp@1.9.1
  - @nifrajs/client@1.9.1
  - @nifrajs/core@1.9.1
  - @nifrajs/runner@1.9.1
  - @nifrajs/schema@1.9.1
  - create-nifra@1.9.1

## 1.9.0

### Patch Changes

- Updated dependencies [03cd76f]
- Updated dependencies [0e1b4cc]
- Updated dependencies [6b67833]
- Updated dependencies [03cd76f]
  - @nifrajs/core@1.9.0
  - @nifrajs/web@1.9.0
  - @nifrajs/client@1.9.0
  - @nifrajs/schema@1.9.0
  - @nifrajs/mcp@1.9.0
  - @nifrajs/runner@1.9.0
  - create-nifra@1.9.0

## 1.8.0

### Minor Changes

- e47c4c5: Add reflection-time route assurance: middleware and plugins can publish lifecycle-accurate enforcement
  evidence, ordered policies fail closed on unclassified/missing/forbidden evidence, official hardening
  middleware emits canonical evidence, and `nifra assure` exposes a human/JSON CI gate.
- 9433ad9: Add `nifra upgrade <version>`: an executable, per-release upgrade runner. A recipe declares the
  mechanical edits a target version needs - a dependency-pin sweep (sets every matching `@nifrajs/*`
  dependency to the target version across the workspace, preserving each spec's `^`/`~`/exact style and
  skipping `workspace:`/`link:` specs) and exact import-specifier moves - and the runner applies them
  `detect → transform → verify`, reusing the existing `nifra check` gate rather than adding a new one.
  Dry-run by default (`--write` applies, `--no-verify` skips the check, `--list` shows targets); fail-closed
  on an unknown version or a missing package.json; deterministic and idempotent. Ships the 1.8.0 recipe.
  Transforms are intentionally string/specifier-level - structural (AST) codemods are deferred until a
  recipe needs one.

### Patch Changes

- Updated dependencies [e47c4c5]
- Updated dependencies [1ffd48b]
  - @nifrajs/core@1.8.0
  - @nifrajs/web@1.8.0
  - @nifrajs/client@1.8.0
  - @nifrajs/schema@1.8.0
  - @nifrajs/mcp@1.8.0
  - @nifrajs/runner@1.8.0
  - create-nifra@1.8.0

## 1.7.0

### Patch Changes

- 9f23e90: Fix `nifra build --target static` producing pages that render but never hydrate. The prerender pass hardcoded a placeholder client entry, but the real bundle is content-hashed - so the prerendered HTML's hydration `<script src>` 404'd and every control was inert. `BuildTargetOptions.prerenderApp` is now a factory `(client: BuildManifest) => app` invoked with the completed client build, so the emitted `<script src>` uses the real hashed entry (plus the same styles / route-preload the SSR targets use). A regression test asserts the static HTML references the emitted hashed entry and that the file exists under `/assets`. Breaking only for code calling `buildTarget("static", …)` directly (pass a factory instead of a prebuilt app); `nifra build --target static` users just get working hydration.
- Updated dependencies [bd95181]
- Updated dependencies [9f23e90]
  - @nifrajs/core@1.7.0
  - @nifrajs/web@1.7.0
  - @nifrajs/client@1.7.0
  - @nifrajs/schema@1.7.0
  - @nifrajs/mcp@1.7.0
  - @nifrajs/runner@1.7.0
  - create-nifra@1.7.0

## 1.6.0

### Patch Changes

- @nifrajs/client@1.6.0
- @nifrajs/core@1.6.0
- @nifrajs/mcp@1.6.0
- @nifrajs/runner@1.6.0
- @nifrajs/schema@1.6.0
- @nifrajs/web@1.6.0
- create-nifra@1.6.0

## 1.5.0

### Minor Changes

- 1ac2fde: API breaking-change gate: `snapshotRoutes` + `diffRouteSnapshots` in `@nifrajs/core/diff` (direction-aware - a new required request field or a removed response field breaks; widening a request enum or adding a response field doesn't; fails closed on anything unprovable), and `nifra snapshot` / `nifra diff <baseline>` CLI commands that exit non-zero on breaking changes for CI.

### Patch Changes

- Updated dependencies [1ac2fde]
- Updated dependencies [bd3433f]
- Updated dependencies [70aa836]
  - @nifrajs/core@1.5.0
  - @nifrajs/schema@1.5.0
  - @nifrajs/client@1.5.0
  - @nifrajs/web@1.5.0
  - @nifrajs/mcp@1.5.0
  - @nifrajs/runner@1.5.0
  - create-nifra@1.5.0

## 1.4.0

### Patch Changes

- 4d25970: Add one fail-open request-observation lifecycle shared by tracing, agent telemetry, and DevTools; secured development tooling; contract-based mock responses; validator-neutral schema/route reflection; executable render and storage adapter conformance modules; optional storage pagination/signing/copy capabilities; and metadata-preserving local file storage.
- Updated dependencies [4d25970]
  - @nifrajs/core@1.4.0
  - @nifrajs/schema@1.4.0
  - @nifrajs/web@1.4.0
  - @nifrajs/client@1.4.0
  - @nifrajs/mcp@1.4.0
  - @nifrajs/runner@1.4.0
  - create-nifra@1.4.0

## 1.3.1

### Patch Changes

- 578da89: fix(cli): refresh the `nifra mcp` types/examples corpus for the 1.3.0 API + gate it

  `@nifrajs/cli` bundles the MCP corpus (`docs/types.json` / `examples.json`) behind `nifra_types` and
  `nifra_context`. It shipped **stale in 1.3.0** - the release regenerated `api-reference.md` + the LLM cards
  but not this corpus - so agents couldn't see `server().tool()` / `.resource()` / `.prompt()`,
  `onValidationError`, `RouteSchema.errors`, `ToolAnnotations`, or `generateLlmsTxt` via MCP. Regenerated.

  To prevent recurrence: `changeset:publish` now runs `gen:llms` after the build, so every published tarball
  carries a corpus regenerated from that exact build - the corpus can no longer ship stale regardless of what's
  committed.

  - @nifrajs/client@1.3.1
  - @nifrajs/mcp@1.3.1
  - @nifrajs/runner@1.3.1
  - @nifrajs/schema@1.3.1
  - @nifrajs/web@1.3.1
  - create-nifra@1.3.1

## 1.3.0

### Minor Changes

- 9f8d2aa: feat(cli): `nifra_check` / `nifra_test` MCP tools accept a `dir` to scope a subdirectory

  The MCP server runs at the project root, so `nifra check` / `nifra test` always ran from there - no way to
  target one app in a monorepo (a common pain: the root holds a builder + generated apps, but you want to
  check just `app/`). Both tools now take an optional `dir` (relative to the root, e.g. `"app"` or
  `"packages/api"`); the check/test runs against that subtree. Path-traversal-guarded - a `dir` that climbs
  out of the root (`../`, an absolute path elsewhere) is rejected, not run.

- 4a4b1c4: feat: `server().resource()` / `.prompt()` - app-declared MCP resources & prompts

  Completing the MCP trio alongside `.tool()`: an app can now expose its own MCP **resources**
  (`.resource(uri, { name, description?, mimeType? }, read)`) and **prompts** (`.prompt(name, { description,
arguments? }, handler)`). `nifra mcp` surfaces them in `resources/list` + `resources/read` and `prompts/list`

  - `prompts/get` (namespaced per app in a monorepo). The `read`/`handler` closures run in the app process, so
    they capture whatever app state they need - no HTTP round-trip.

### Patch Changes

- Updated dependencies [4a4b1c4]
- Updated dependencies [4a4b1c4]
  - @nifrajs/mcp@1.3.0
  - @nifrajs/schema@1.3.0
  - @nifrajs/web@1.3.0
  - @nifrajs/client@1.3.0
  - @nifrajs/runner@1.3.0
  - create-nifra@1.3.0

## 1.2.2

### Patch Changes

- 281844e: fix(cli): `nifra check` respects `.gitignore` and bounds the MCP result

  Two fixes so `nifra check` (and the `nifra_check` MCP tool) can't drown in a repo full of generated apps:

  - **Scanner honours `.gitignore`** - `walkSource` now filters candidates through one batched
    `git check-ignore`, so a gitignored generated/build tree isn't walked. A repo that gitignores, e.g., a
    238-app generated-output dir went from a **52 MB** check result to ~130 KB. Degrades to the built-in
    ignore list (node_modules/dist/…) when there's no git repo - never throws.
  - **`nifra_check` MCP tool caps its output** - `collectCheckResult` gains `maxDiagnostics` (the tool sets 100) and reports `truncated: { shown, total }`, so a huge project can't emit an MCP message large enough
    to break the stdio transport (`-32000: Connection closed`). `ok` still reflects the FULL set; the CLI
    terminal / `--json` output stays unbounded.
  - @nifrajs/client@1.2.2
  - @nifrajs/mcp@1.2.2
  - @nifrajs/runner@1.2.2
  - @nifrajs/schema@1.2.2
  - @nifrajs/web@1.2.2
  - create-nifra@1.2.2

## 1.2.1

### Patch Changes

- Updated dependencies [c3ebd73]
  - @nifrajs/web@1.2.1
  - @nifrajs/client@1.2.1
  - @nifrajs/mcp@1.2.1
  - @nifrajs/runner@1.2.1
  - @nifrajs/schema@1.2.1
  - create-nifra@1.2.1

## 1.2.0

### Patch Changes

- @nifrajs/client@1.2.0
- @nifrajs/schema@1.2.0
- @nifrajs/web@1.2.0
- @nifrajs/mcp@1.2.0
- @nifrajs/runner@1.2.0
- create-nifra@1.2.0

## 1.1.0

### Patch Changes

- Updated dependencies [9905f7f]
- Updated dependencies [17e57c4]
- Updated dependencies [37d2383]
  - create-nifra@1.1.0
  - @nifrajs/schema@1.1.0
  - @nifrajs/web@1.1.0
  - @nifrajs/client@1.1.0
  - @nifrajs/mcp@1.1.0
  - @nifrajs/runner@1.1.0

## 1.0.0

### Minor Changes

- 5673ff1: `nifra_types` - a new MCP tool that returns the **exact TypeScript** of any exported `@nifrajs/*` symbol (interface, type, class, function, const). Each signature is generated at build time from the package's built `.d.ts` with the TS compiler - the literal declaration, complete and authoritative, never prose and never truncated - and shipped inside `@nifrajs/cli` (`docs/types.json`), so it works offline and on every transport (stdio, HTTP, the edge `/mcp`).

  This closes the gap that made agents fall back to reading `.d.ts`: when an agent needs the precise shape of a type (`RateLimitStore`, `RouteSchema`, a function signature), `nifra_types({ name })` returns the literal block. The tool description makes the completeness explicit ("the source of truth - do NOT read `.d.ts`"), and `nifra_docs` now points at it for exact types. `nifra_examples_app` on the public docs MCP, and the `@nifrajs/cli/mcp` self-host surface, both expose it too (`TypeEntry` is re-exported).

### Patch Changes

- c099d5f: Add `@nifrajs/mcp` - build MCP servers, and **MCP Apps** (interactive `ui://` widgets, SEP-1865), for a nifra app.

  MCP tools have only ever returned text. MCP Apps lets a tool return **interactive UI**: a tool links a `ui://` resource (MIME `text/html;profile=mcp-app`); the host renders it in a sandboxed iframe and bridges it to the server over MCP-JSON-RPC-on-`postMessage`. `@nifrajs/mcp` ships:

  - The transport-agnostic JSON-RPC core (`handleRpc`, shared with `@nifrajs/cli`'s dev MCP) extended for MCP Apps - `structuredContent`, `_meta.ui.resourceUri`, and the `io.modelcontextprotocol/ui` capability.
  - `respondMcpHttp` - a Web `fetch` handler you mount at `POST /mcp`. nifra route handlers can return a raw `Response`, so mounting is one line per verb.
  - `defineMcpWidget` - author a `ui://` widget as one self-contained HTML doc with a tiny zero-dependency `postMessage` bridge inlined (`mcpApp.onData(render)` to render the host-pushed `structuredContent`; `mcpApp.callTool(...)` to re-invoke a tool through the host).
  - `defineMcpTool` + `createMcpServer` - wire tools to widgets and get a mountable server. See `examples/mcp-app/`.
  - `@nifrajs/mcp/react` - `reactWidget({ component })` authors a widget from a React component instead of an HTML string: the component is bundled for the browser (Bun.build) and re-renders on each `structuredContent` push over the bridge. `react`/`react-dom` resolve from the consumer; the core stays dependency-free.
  - **Host theming + render intent** (see `THEMING.md`). `defineMcpTool({ intent })` adds `_meta.ui.intent` (`table`/`list`/`form`/…) so a generative host renders `structuredContent` with its own themed component. For iframe widgets, the bridge handles a `ui/notifications/theme` push and auto-applies the host's shadcn/Tailwind semantic tokens (`--primary`, `--card`, `--border`, `--radius`, …) to the widget root - so a widget that styles with `hsl(var(--primary))` matches the embedding app with zero extra code.

  `@nifrajs/cli`'s MCP protocol core moved into `@nifrajs/mcp` (the CLI re-exports it); behavior is unchanged - a tool whose handler returns a plain `string` behaves exactly as before. nifra's own public docs MCP (nifra.dev `/mcp`) now also dogfoods this - `nifra_examples_app` renders the examples as an interactive widget.

- bb31594: Surface `@nifrajs/middleware` where agents look. The `nifra_context` conventions (and a scaffolded app's `AGENTS.md`) now carry a one-line pointer: cross-cutting concerns - rate limiting (`429`), CORS, security headers, body limits, auth, CSRF, IP restriction, caching, compression - are `app.use(...)` plugins in `@nifrajs/middleware`; call `nifra_docs("middleware")` for the full list. So an agent setting up routes finds the built-in middleware (it already shipped) without having to think to search for it.
- de9675b: Pre-1.0 security hardening pass. A framework-wide audit found no critical/high issues; these close the medium/low items it surfaced.

  - **`cache()` - no cross-user leak by default.** A `200` to a request bearing `Authorization`/`Cookie` is no longer stored (and replayed to other users) unless the response is explicitly `Cache-Control: public`/`s-maxage` (RFC 9111 §3.5). Opt back in per cache with `cacheAuthenticated: true` for a route that's identical for every caller.
  - **`idempotency()` - route-scoped keys + a `key` hook.** The default store key is now scoped by method+path, so the same `Idempotency-Key` on a different endpoint can't collide and replay another resource's response. Added a `key(req, header)` option to scope by principal (e.g. user id). Method matching normalized to upper-case.
  - **`etag()` - a `304` no longer carries the `200`'s `Content-Length`/`Content-Type`.**
  - **`@nifrajs/core` - inbound WebSocket frames are capped** when serving on Bun (`listen()`): frames over `wsMaxPayloadBytes` (default `maxBodyBytes`, 1 MB) are rejected by the runtime before reaching a handler, so a huge frame can't be buffered/parsed into memory. New `ServerOptions.wsMaxPayloadBytes`.
  - **`@nifrajs/core` - WebSocket routes are same-origin by default (CSWSH).** A `ws()` route with no `allowedOrigins` now rejects a **cross-origin browser** handshake (an `Origin` whose host differs from the request's) with `403` - closing cross-site WebSocket hijacking, since browsers send cookies on WS handshakes and don't apply CORS. Non-browser clients (no `Origin`) and same-origin browsers are unaffected. **Breaking** for a route that served a cross-origin browser without declaring `allowedOrigins`: set `allowedOrigins` to the permitted origins (or `() => true` for a genuinely public socket).
  - **`@nifrajs/node` - static file handler** now adds `X-Content-Type-Options: nosniff` and re-checks the real path (symlink containment) before streaming, matching the image server.
  - **`@nifrajs/mcp` - widget bridge** now rejects `postMessage` events whose source isn't the parent window (including null-source synthetic events), closing a spoofing gap the previous guard left open.
  - **`@nifrajs/cli` - the MCP `nifra_run`/`nifra_ws` `entry` arg** is kept inside the project root, so a crafted `entry` can't import/execute a module outside the project.

- a001558: **MCP warm worker survives a single per-request cancel.** The warm `nifra_run`/`nifra_render` worker is shared across concurrent calls (its `pending` map is id-keyed so several requests can be outstanding at once). Cancelling one request used to kill the whole worker process, which rejected every other in-flight request and forced a cold rebuild - defeating the warm reuse + concurrency the tool is built for. A per-request cancel now drops only that request and leaves the worker hot; it's still replaced on file change as before.
- Updated dependencies [f1f0e18]
- Updated dependencies [c099d5f]
- Updated dependencies [bb31594]
- Updated dependencies [3efb7cd]
- Updated dependencies [de9675b]
  - @nifrajs/client@1.0.0
  - @nifrajs/web@1.0.0
  - @nifrajs/mcp@1.0.0
  - create-nifra@1.0.0
  - @nifrajs/schema@1.0.0
  - @nifrajs/runner@1.0.0

## 1.0.0-beta.4

### Patch Changes

- Updated dependencies [5181a35]
  - create-nifra@1.0.0-beta.4
  - @nifrajs/client@1.0.0-beta.4
  - @nifrajs/runner@1.0.0-beta.4
  - @nifrajs/schema@1.0.0-beta.4
  - @nifrajs/web@1.0.0-beta.4

## 1.0.0-beta.3

### Patch Changes

- @nifrajs/client@1.0.0-beta.3
- @nifrajs/runner@1.0.0-beta.3
- @nifrajs/schema@1.0.0-beta.3
- @nifrajs/web@1.0.0-beta.3
- create-nifra@1.0.0-beta.3

## 0.1.0-beta.2

### Patch Changes

- Updated dependencies [5018546]
  - @nifrajs/web@0.1.0-beta.2
  - @nifrajs/client@0.1.0-beta.2
  - @nifrajs/runner@0.1.0-beta.2
  - @nifrajs/schema@0.1.0-beta.2
  - create-nifra@0.1.0-beta.2
