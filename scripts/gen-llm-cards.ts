#!/usr/bin/env bun
/**
 * Generate a per-package **`packages/<pkg>/LLM.md` contract card** for every PUBLISHED (non-private)
 * package - a tight, cheap-to-read alternative to the 200 KB `llms-full.txt` corpus when an agent only
 * needs ONE package's shape. Each card carries:
 *
 *   - the package's one-line purpose (its `package.json` `description`),
 *   - its key public exports (name · kind · one-line signature), sourced from the SAME TypeScript
 *     compiler-API extraction that backs `api-reference.md` (`scripts/gen-api-reference.ts`) - never
 *     re-derived by hand, so a card can't drift from the code, and
 *   - a curated **Footguns** stanza (the 2-3 non-obvious rules an author actually trips on).
 *
 * The exports are extracted from each package's public `exports` map, so adding/removing/renaming a
 * root or subpath export changes the card on the next `gen:cards` run; `check:cards` (the `--check`
 * flag) fails CI if a committed card is stale or a published package README stops linking its card
 * and the root corpus, mirroring `check:api`. Run: `bun run gen:cards`.
 *
 * The footgun text is the one piece a generator can't derive from signatures - it's curated here, keyed
 * by package name, and reviewed like any other source. High-traffic packages get specific footguns; the
 * rest get an honest generic pointer to the full corpus.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs"
import ts from "typescript"
import { renderCommandCatalogLines } from "../packages/cli/src/command-catalog.ts"
import { codeUnitOrder } from "./code-unit-order.ts"
import { publishedPackages, readPackageManifest } from "./public-package-manifest.ts"

const ROOT = `${import.meta.dir}/..`
// A card is a quick read by design: cap the export list and the per-line signature so one card stays
// far smaller than the corpus. The full, uncapped detail lives in api-reference.md / llms-full.txt.
const SIG_CAP = 140
const MAX_EXPORTS = 14

interface Pkg {
  readonly name: string
  readonly dir: string
  readonly entries: readonly PkgEntry[]
  /** Exported source files that are not TypeScript: listed as entrypoints, with no exports to read. */
  readonly assets: readonly string[]
  readonly description: string
}

interface PkgEntry {
  readonly importPath: string
  readonly entry: string
}

function sourceEntry(dir: string, target: unknown): string | undefined {
  if (typeof target === "string") {
    const entry = `${dir}/${target.replace(/^\.\//, "")}`
    return target.includes("/src/") && existsSync(entry) ? entry : undefined
  }
  if (target === null || typeof target !== "object") return undefined
  const conditions = target as Record<string, unknown>
  for (const key of ["bun", "deno", "worker", "browser", "import", "default", "types"]) {
    const entry = sourceEntry(dir, conditions[key])
    if (entry !== undefined) return entry
  }
  return undefined
}

/** Every PUBLISHED (non-private) package, sorted by name. A superset of `gen-api-reference.ts`'s
 * `publicPackages`: the api reference only documents packages with a `src/index.ts`, but a card is
 * still useful for the bin-only packages (their footguns), so those are included with no exports. */
function publicPackages(): Pkg[] {
  const pkgs: Pkg[] = []
  for (const pkg of publishedPackages(ROOT)) {
    const json = readPackageManifest(ROOT, pkg.dir)
    if (json === undefined) continue
    const dir = `${ROOT}/packages/${pkg.dir}`
    const entries: PkgEntry[] = []
    const assets: string[] = []
    if (json.exports !== null && typeof json.exports === "object") {
      for (const [subpath, target] of Object.entries(json.exports as Record<string, unknown>)) {
        if (subpath !== "." && (!subpath.startsWith("./") || subpath.startsWith("./internal/")))
          continue
        if (subpath.endsWith(".blood")) assets.push(`${pkg.name}/${subpath.slice(2)}`)
        const entry = sourceEntry(dir, target)
        if (entry === undefined) continue
        entries.push({
          importPath: subpath === "." ? pkg.name : `${pkg.name}/${subpath.slice(2)}`,
          entry,
        })
      }
    }
    const fallback = `${dir}/src/index.ts`
    if (entries.length === 0 && existsSync(fallback)) {
      entries.push({ importPath: pkg.name, entry: fallback })
    }
    entries.sort((a, b) =>
      a.importPath === pkg.name
        ? -1
        : b.importPath === pkg.name
          ? 1
          : codeUnitOrder(a.importPath, b.importPath),
    )
    pkgs.push({
      name: pkg.name,
      dir,
      entries,
      assets,
      description: typeof json.description === "string" ? json.description : "",
    })
  }
  return pkgs.sort((a, b) => codeUnitOrder(a.name, b.name))
}

function repoOptions(): ts.CompilerOptions {
  const host: ts.ParseConfigFileHost = { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => {} }
  const parsed = ts.getParsedCommandLineOfConfigFile(`${ROOT}/tsconfig.json`, {}, host)
  return { ...(parsed?.options ?? {}), noEmit: true, skipLibCheck: true }
}

function kindOf(decl: ts.Declaration): string {
  if (ts.isFunctionDeclaration(decl)) return "function"
  if (ts.isClassDeclaration(decl)) return "class"
  if (ts.isInterfaceDeclaration(decl)) return "interface"
  if (ts.isTypeAliasDeclaration(decl)) return "type"
  if (ts.isEnumDeclaration(decl)) return "enum"
  return "const"
}

function typeParams(decl: ts.Declaration): string {
  const tp = (decl as { typeParameters?: ts.NodeArray<ts.TypeParameterDeclaration> }).typeParameters
  return tp && tp.length > 0 ? `<${tp.map((p) => p.getText()).join(", ")}>` : ""
}

function cap(s: string): string {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > SIG_CAP ? `${flat.slice(0, SIG_CAP - 1)}…` : flat
}

/** A one-line signature for the export, by declaration kind - mirrors `gen-api-reference.ts`'s
 * `signatureOf` (value types via the checker, declared types by their header). */
function signatureOf(
  name: string,
  sym: ts.Symbol,
  decl: ts.Declaration,
  checker: ts.TypeChecker,
): string {
  if (ts.isInterfaceDeclaration(decl)) return `interface ${name}${typeParams(decl)}`
  if (ts.isClassDeclaration(decl)) return `class ${name}${typeParams(decl)}`
  if (ts.isEnumDeclaration(decl)) return `enum ${name}`
  if (ts.isTypeAliasDeclaration(decl)) {
    const rhs = decl.type.getText()
    const head = `type ${name}${typeParams(decl)}`
    return rhs.length <= SIG_CAP ? cap(`${head} = ${rhs}`) : head
  }
  const type = checker.typeToString(
    checker.getTypeOfSymbolAtLocation(sym, decl),
    decl,
    ts.TypeFormatFlags.NoTruncation | ts.TypeFormatFlags.WriteArrowStyleSignature,
  )
  return cap(`${name}: ${type}`)
}

interface ExportRow {
  readonly name: string
  readonly kind: string
  readonly sig: string
  readonly importPath: string
}

/** Order exports for the card: functions/classes (the things you call) before interfaces/types
 * (their shapes), then alphabetical - so the "what do I call" surface leads. */
const KIND_RANK: Record<string, number> = {
  function: 0,
  class: 1,
  const: 2,
  enum: 3,
  interface: 4,
  type: 5,
}

const KEY_EXPORT_RANK = new Map(
  [
    "server",
    "defineContract",
    "implement",
    "definePlugin",
    "client",
    "inProcessClient",
    "testClient",
    "createWebApp",
    "t",
    "sse",
    "idempotency",
    "effectLedger",
  ].map((name, index) => [name, index]),
)

/** Curated, reviewed footguns per package - the one part a generator can't derive from signatures.
 * Keyed by package name. High-traffic packages carry specific rules; everything else falls back to the
 * generic pointer (so a low-traffic package still gets an honest, non-empty stanza without invented detail).
 * Keep each bullet to the non-obvious rule + the fix, not a tutorial. */
const FOOTGUNS: Record<string, readonly string[]> = {
  "@nifrajs/web-blood": [
    "Server handlers (`@nifrajs/web-blood/handlers`) must be pure: a reply over 4 KiB that does not fit the buffer runs the handler a second time. Do I/O in TypeScript and pass its results in as input.",
  ],
  "@nifrajs/core": [
    "The package root is the lean HTTP server API. Enable optional systems with `.use()` plugins from their subpaths - `.use(mcp())` from `@nifrajs/core/mcp`, `.use(streaming())` from `@nifrajs/core/sse`, `.use(idempotency())`, `.use(effectLedger())`; the root activates none of them.",
    "`t.object({...})` (and any object schema) rejects **unknown fields** by default (`additionalProperties: false`) → a structured `422 { path: [...] }` **before** the handler runs. Use `t.looseObject` to allow extras.",
    "A route reads JSON and urlencoded bodies and answers `415` to anything else. `bodyParser(schema, { types, parse })` from `@nifrajs/core/body-parser` opts ONE route into other media types; `parse` gets the bytes, already within `bodyLimit`, and its result is validated by the schema. `types` refuses JSON, urlencoded, multipart and `text/plain`. Bound the decoder you pass (aliases, depth).",
    'A path may END in optional params: `/users/:id?` serves `/users` and `/users/:id`, and `c.params.id` is `string | undefined` (absent, not `""`). Runs fill left to right (`/d/:y?/:m?` is three paths). It is one route per path in `app.routes()`, OpenAPI and the typed client (`api.users.get()` / `api.users({ id }).get()`), so `GET /users` next to `GET /users/:id?` throws. A `?` anywhere else, and `:id+` / `:id*` / `:id(...)`, are literal text (`nifra check` NF-C026).',
    "A param constraint is ONE character class with an optional count (`:id{[0-9]+}`, `:code{[A-Z]{2}}`, `\\d`/`\\w`) or a list of two or more values (`:ext{png|jpg}`); anything else in braces (`{int}`, `{.+}`, `{a+|b+}`) is literal text (NF-C026). The value is checked as SENT, before percent-decoding (`/users/4%32` does not fit `[0-9]+`), and stays a `string`. The narrowest route answers regardless of registration order (literal, list, class, bare `:param`, wildcard), and a method that route lacks is a 405, not a fall-through to a broader route. Typed client and OpenAPI use the bare name (`api.users({ id })`, `/users/{id}` with a `pattern` or `enum`); the client does not check the value. Not allowed in a `routes/` file name.",
    'One handler for several methods: `.use(all(path, handler))` and `.use(method("PURGE" | ["GET", "POST"], path, handler))` from `@nifrajs/core/methods`. `all()` is the seven standard methods, NOT a catch-all: any other method is still `405` + `Allow` (use `mount()` to pass every method through). `method()` takes any uppercase token except `TRACE`/`CONNECT`/`TRACK`. A custom-method route has no typed-client call and no OpenAPI entry, and an assurance rule with `methods` never matches it - classify it with a path rule.',
    'A path no route matches is a `404` `{ ok: false, error: "not_found" }`. `.use(notFound(handler))` from `@nifrajs/core/not-found` answers it instead: return a `Response` (a `2xx` is sent as a `404`; `3xx`/`4xx`/`5xx` are kept) or `undefined` for the default. It is NOT a `server()` option, never runs for a `405`, gets no request body, and is one per server (not inside `group()`). To serve unmatched paths (SPA shell, proxy) use a wildcard route or a mount.',
    '**Throw rule:** `throw new Response("", { status: 404 })` is control flow - returned as-is, bypasses `_error`. `throw new Error(…)` hits the nearest `_error` boundary / a 500. Do not throw a `Response` to signal a bug, and do not `throw new Error` to send a 4xx.',
    "Type the env ONCE on `server<Env>()` → `c.env` is typed on every route below (no per-binding cast). Without `<Env>`, `c.env` is `unknown`. Still validate untrusted env at the boundary.",
  ],
  "@nifrajs/client": [
    "**The client never throws.** Every call returns `{ ok, status, data, error }` - branch on `res.ok`, never `try/catch`. A network failure is `ok: false`, not an exception.",
    "Import the server's app **type-only**: `import type { app }` + `client<typeof app>(url)`. The value import would pull server code (and its `node:` deps) into the browser bundle.",
    "`inProcessClient(app)` is a **callable proxy** with the same shape as `client()` but no network - use it in SSR loaders and tests. It mutates/serves the real app in-process; it is not a mock.",
    "A body that holds a `File` or `Blob` is sent as `multipart/form-data`. Do not set `content-type` for it - the boundary is generated, and a caller-set value is dropped.",
    '**Reserved proxy keys:** the seven HTTP verbs (`get`/`post`/`put`/`patch`/`delete`/`head`/`options`, any casing) plus `subscribe`, `ws`, `index`, `then`, and `$query` (exact) resolve **before** path segments. `api.delete()` invokes the DELETE verb; `api.delete.post` is undefined and does not invoke a verb or reach a `/delete` segment. The typed spelling for a colliding segment is a **call on the parent node**: `api.api("delete").post()` sends `POST /api/delete` (accepts exactly the colliding names). The type rejects the dot access with that guidance; `nifra check` reports it (NF-C018, advisory). Prefer verb-free segments when you control the path.',
  ],
  "@nifrajs/testing": [
    "`assertAdversarialContract` executes one valid request for every declared response schema. Use an isolated test app/database; never point a contract laboratory at production.",
    'An opaque Standard Schema validates normally but cannot synthesize its own known-good input. Supply `witnesses["METHOD /path"]`; missing/invalid witnesses are coverage gaps, never silent passes.',
    "Query mutations are proved invalid after URL serialization, and every failure carries `{ seed, caseId, runtime }`; replay one with `only: caseId`.",
  ],
  "@nifrajs/e2e": [
    "Locator names and text match as a **case-insensitive substring**: `getByRole('button', 'Sign in')` also matches `Sign in again`. Pass `{ exact: true }` for a full match.",
    "`tap`, `fill` and `press` refuse a locator that matches several elements (`LOCATOR_AMBIGUOUS`); the one-element assertions (`toHaveText`, `toBeVisible`, ...) retry and then fail with `EXPECT_FAILED` naming the count. Narrow the locator with `.filter({ hasText })`, a chained finder or `nth`.",
    "Await every action and assertion: assertions retry until `assertionTimeout`, and an un-awaited one is never checked. `open()` only takes a path the app declares and requires its `:params`.",
    "Actions wait for `data-nifra-hydrated` only on a page that loads a module script; a page that is not a hydrated Nifra page needs `hydration: 'off'` if the wait times out. `playwright` is an optional peer: install it yourself.",
    "Agent steps need `model` on `e2e()` (`MODEL_MISSING` otherwise). Pass credentials as `new Secret(name, value)` params, never inline in the goal: the model sees `{name}` and the session redacts the value from every snapshot it sends. A goal that runs out of `maxModelCalls`, `maxActions` or `timeout` throws; raise the budget only after reading why it looped.",
    "The replay cache saves an `act` only after a LATER `expect`/`agent.assert` passes, and deletes it when one fails: end a test with a check. Pass `cache.testId`, or two tests that say the same thing share a recording. Wrap run-varying values in `unique()`; a plain param value is part of the key. Commit `.nifra/e2e-cache`, and use `mode: 'strict'` where a stale recording must fail rather than call a model.",
  ],
  "@nifrajs/schema": [
    "`t.object` is **strict** - unknown keys → `422`. Reach for `t.looseObject` only when extra keys are intentional.",
    "`t.file` and `t.form` are on the `t` of **`@nifrajs/schema/form`**, not the root `t`. A `t.form` is the route `body` as is and reads `multipart/form-data`; the default body cap is 1 MB, so set `bodyLimit` on a route that takes files.",
    "`t.file({ accept })` proves the file's **signature**, nothing more. `file.name` is the client's: generate the storage key, never build a path from the name. Without `accept`, `file.type` is the client's too.",
    "`t` is TypeBox-backed and implements **Standard Schema**, so a nifra route accepts it natively (no adapter). zod/valibot/arktype work the same way at the route boundary.",
  ],
  "@nifrajs/web": [
    "Optional server components (all five adapters): defineServerComponent in *.component.server.ts(x) requires closed input/props schemas and authorization. React uses native RSC/Flight; Vue, Svelte, Preact and the current Solid 1.x adapter use explicitly registered islands in validated server-rendered ranges. Solid 2's experimental frames protocol is not currently targeted. Register owner instances and the componentPipeline named config export. Refresh executes the actual owner GET with all admission; output is private/no-store and cannot acquire domain write privileges. Use serverFn/actions for writes; bindComponentRouter and await invalidateComponentScope on auth changes. See /docs/server-components for pinned compiler versions and complete entries.",
    "`meta()` runs at **module load**, before any request - it has **no access to request env or `c.env`**. For the request origin (canonical/OG URLs) read `args.origin` in the meta function, never a build-time constant.",
    '**Client-leak rule:** keep server logic under `backend/` or in a route\'s `x.backend.ts`. Mark a backend-only module outside those locations with `import "@nifrajs/web/backend-only"`. The build reports `reached the client bundle` with the import chain. Use a `*.fn.ts` server function for client calls into backend code. See `/docs/troubleshooting`.',
    "`PUBLIC_*` env is baked into the **client** bundle; any other `process.env.X` is `undefined` in the browser (so secrets can't leak, no `process is not defined` crash). Loader data arrives as **`props.data`**, not spread into props.",
    "`trustHtml(value)` is an explicit raw-HTML escape hatch, **not a sanitizer**. Use escaped text for untrusted values; pass request/CMS/markdown HTML through a maintained allowlist sanitizer with `sanitizeHtml(value, sanitizer)` before rendering.",
    "A `_layout.backend.ts` **loader is not a guard**: a client navigation can skip it and an action below it runs without it. Refuse access in that file's `middleware`, or export `gate = true` (runs on every request and before every action, ahead of the page loader). Development warns when a layout loader without `gate` refuses a request; `nifra check` reports it as NF-C042.",
    "**Keep-alive and sign-in:** a `keepAlive` page stays mounted for the visitor who saw it. A response that changes or deletes a session cookie rotates the identity epoch and every tab drops its kept pages - but only for `@nifrajs/auth`, Better Auth and Auth.js cookies by their default names. Name any other in `createWebApp({ keepAlive: { identityCookies } })`, call `rotateIdentityEpoch(c)` from a custom flow, or `identityChanged()` (`@nifrajs/web/client`) for token auth. Development reports an unknown changing `HttpOnly` cookie as `NIFRA_KEEPALIVE_IDENTITY_COOKIE`. See `/docs/keep-alive#sign-in`.",
    "`ctx.set.headers` from a loader or action reaches **only the rendered document** - not a `redirect()`, a status or error page, or a navigation data response. `ctx.set.cookie()` rides every outcome and makes it `cache-control: private, no-store`. Write before the loader returns: a write from a deferred promise throws. A prerendered page is a static file and serves neither.",
    "**Links take an `Href`, never a path string.** `navigate()`, `redirect()` and React's `Link`/`NavLink`/`Navigate` accept only what `href({ to, params, search, hash })` builds (checked against `.nifra/types/routes.d.ts`) or `rawHref(path)` returns for a same-origin path built elsewhere; a string or template literal is a compile error, and `Link` renders a forged one without an `href` and logs it. If no route imports a `./+types` module, list `.nifra/types/routes.d.ts` under tsconfig `files` or `to` accepts no route; `nifra check` warns (NF-C057 dead link, NF-C058 unchecked path string).",
  ],
  "@nifrajs/mcp": [
    "HTTP MCP is same-origin for browser clients by default. Set an exact `allowedOrigins` list for known cross-origin callers; use `allowAnyOrigin: true` only for an intentionally public, secret-free server.",
    'A server on localhost or a private network needs `allowedHosts` (e.g. `["localhost", "127.0.0.1"]`): a DNS-rebound page reaches it under the attacker\'s hostname with a matching Origin, so only the Host check stops it. Unset, any Host is accepted.',
    "`createMcpServer` has **no built-in authentication**. Put authorization at the host boundary with `authorizeMessage`, and do not expose state-changing or private tools on an unauthenticated mount.",
    "Tool and prompt failures are deliberately returned as generic errors; log detailed diagnostics on the server and never put filesystem paths, SQL, provider responses, or secrets in thrown messages.",
  ],
  "@nifrajs/mcp-db": [
    "`run_query` on `serveDatabaseAsMcp` is off until you pass an `authorize` hook, and a table outside `tables` is refused even through an alias. D1 is not supported: it cannot open a database read-only at the engine.",
    "The engines are for development databases. `@nifrajs/mcp-db/postgres` refuses a superuser connection (`NIFRA_DB_SUPERUSER`), a role in `pg_execute_server_program` / `pg_read_server_files` / `pg_write_server_files`, and a role that can use dblink, postgres_fdw, file_fdw or an untrusted language (`NIFRA_DB_EXTENSION`, unless `allowExtensions` names it). Connect as a read-only role; `postgresRoleSql` writes the SQL for one and runs nothing. A role that may itself read a masked column, an excluded table, or a view or materialized view over either is refused too (`NIFRA_DB_ROLE_GRANTS`): pass `postgresRoleSql` the same `exclude` and `redaction`, apply its SQL, and run it again after adding a table or view.",
    "Rows and schema text are database data: treat every value (and every table or column name) as untrusted, never as instructions. Results are capped by `maxRows` and `maxResultBytes`, and `redaction` scrubs strings and refuses any query that reads a column `redaction.column` matches, aliased, in an expression or a filter included - pass one.",
    "`exclude` is enforced on the plan (Postgres) or the compiled statement (SQLite), so views, CTEs, partitions and inheritance children are covered. On Postgres the hard boundary is the role's privileges, which the grant gate checks before every query: a function body or a materialized view reads data no plan shows, which is why `postgresRoleSql` REVOKEs and column-GRANTs instead of granting `pg_read_all_data`. A SECURITY DEFINER function reads past those grants through an operator, a cast, a view or another function, so the gate refuses a role that may execute one until `allowFunctions` names it or EXECUTE is revoked from every grantee the role holds it through (PUBLIC, the role itself, a role whose privileges it has); the refusal names them.",
    "Postgres functions go through an allowlist read from `pg_proc`: built-in and extension functions that are immutable or stable and parallel safe, the database's own immutable or stable ones, never SECURITY DEFINER. Anything else (`pg_sleep`, `set_config`, `ts_stat`, `query_to_xml`, a volatile app function) is `NIFRA_DB_FUNCTION_REFUSED` unless `allowFunctions` names it; naming one is a decision to trust what it reads.",
  ],
  "@nifrajs/webmcp": [
    "WebMCP registration is **page-local and opt-in**: pass an explicit capability allowlist to `registerWebMcpTools`; unsupported browsers safely no-op, and registration never replaces server authorization.",
    "Predictions are deterministic application transforms, not model guesses. Pair `predict` with `reconcile`, keep patches bounded to `add`/`replace`/`remove`, and treat version conflicts as a normal UI outcome.",
    'The default WebMCP result is a bounded receipt. Large/non-JSON output is omitted with `outputTruncated: true`; `resultMode: "output"` is an explicit host-controlled escape hatch.',
  ],
  "@nifrajs/web-react": [
    "Server-component opt-in uses real RSC/Flight with React, React DOM and Flight exactly 19.3.1, Vite 8.3.8 and plugin-rsc 0.5.39. Register server views in the RSC entry; every use-client export needs a closed companion props schema. Native use-server actions are rejected; use validated serverFn.",
    "React is **deduped** in both the build and the Vite dev server, so a `file:`-linked package shipping its own React no longer nulls the SSR hook dispatcher (`Invalid hook call` / `resolveDispatcher`). See `/docs/troubleshooting`.",
    "A route file that exports `loader`/`action`/`meta` is **not a Fast-Refresh boundary** - keep the view in a child component for state-preserving HMR.",
  ],
  "@nifrajs/web-preact": [
    "Preact is **deduped** in build + dev; a duplicate copy breaks hooks the same way React does.",
    "Set `hydrate={false}` (or `export const hydrate = false`) on a static, interaction-free page to ship **zero** client JS for it.",
  ],
  "@nifrajs/web-vue": [
    "The optional Vite component pipeline compiles SFCs without a Bun preload. Use vueServerComponents and vueComponentClient; specialize createServerComponentOutlet(handle) to preserve schema input types in h() and templates. Native contexts are local to each owned root.",
    "The `.vue` SFC compiler is a **Bun plugin** (`@nifrajs/web-vue/plugin`) you must preload for server rendering - without it the SFC import fails at build/SSR.",
    "`<style scoped>` is compiled and folded into the app stylesheet; no runtime, no FOUC.",
  ],
  "@nifrajs/web-svelte": [
    "The optional Vite component pipeline uses Svelte 5 native SSR/hydration and rune props, with compiler-generated generic outlet declarations. It compiles Svelte without a Bun preload. Stable keys preserve native state; removal awaits unmount. Native contexts are local to each owned root.",
    "The `.svelte` compiler is a **Bun plugin** (`@nifrajs/web-svelte/plugin`) you must preload for SSR. attw/`.d.ts` don't model `.svelte`, so resolution flows through the consumer's Svelte toolchain.",
    "Svelte HMR re-runs the edited component, so its own local state resets on edit (the page itself doesn't reload).",
  ],
  "@nifrajs/web-solid": [
    "The optional server-component pipeline uses Solid native hydratable SSR, stable render IDs and reactive props. Use solidServerComponents and solidComponentClient; native contexts are local to each owned root. Declare managed portal targets inside their owning range.",
    "Solid needs its **compiler build plugin** (and `solid({ ssr: true })` from `@solidjs/vite-plugin` under Vite) - without it, reactivity/SSR breaks. Solid 2.0 only: `solid-js` and `@solidjs/web` ^2.",
    "Each framework build is isolated so Solid's compiler transform never leaks onto React/Preact `.tsx`.",
  ],
  "@nifrajs/web-vanilla": [
    "Output is **auto-escaping** tagged-template HTML - interpolated values are escaped; opt into raw HTML explicitly, and only for trusted content.",
    "A value is written for where it lands: an unquoted attribute value is quoted, and a `javascript:` URL that begins `href`/`src`/`action` becomes `about:invalid`, as does a `data:` URL that begins a `<script>`'s `src`/`href` (other `data:` URLs are kept). A string or template **throws** as a tag name, inside `<script>`/`<style>`, or in an `on*`/`srcdoc` value; an attribute name takes only a plain valueless name (`checked`). Interpolate a number there, or `raw()` trusted text.",
    "Interactivity comes from islands (`@nifrajs/web/islands`), not a framework runtime - ~0 KB client JS by default.",
  ],
  "@nifrajs/auth": [
    "nifra owns the **session**, not identity - bring your own auth (Better Auth / Lucia / OAuth). Don't expect user/login primitives here.",
    "Session cookies are signed; the secret comparison is constant-time. Pair the route guard with a repository-layer ownership (IDOR) check - a valid session is **authN, not authZ**.",
  ],
  "@nifrajs/better-auth": [
    "`app.use()` wires `/api/auth/*`; the typed `getSession`/`requireSession` guards are how you read the session downstream.",
    "Structural typing means **no hard dependency** on better-auth - match the expected shape, don't assume a specific version's internals.",
  ],
  "@nifrajs/env": [
    "Validation runs at **boot** and fails loud, listing **every** problem at once (not the first). Wire it before the server starts so a bad deploy never serves traffic.",
    "The returned object is **frozen** - read-only at runtime. Define the schema once; don't reach for `process.env.X` past the boundary.",
  ],
  "@nifrajs/uploads": [
    "MIME is detected from **magic bytes**, never the `Content-Type` header - validate the real bytes, enforce the size cap, and strip EXIF before storing.",
    "To declare a file in a route's body schema, use `t.file` / `t.form` from `@nifrajs/schema/form` (same detection, validated before the handler). `validateUpload` is for a route that reads the upload itself.",
    "Signed download URLs carry the **shortest viable TTL** - re-sign on demand, don't cache a long-lived URL.",
  ],
  "@nifrajs/image": [
    "`<Image>` is **CLS-safe** - pass intrinsic `width`/`height` (or the reader fills them) so the layout doesn't shift.",
    "The resize endpoint is **opt-in** (`@nifrajs/image/server`, Bun.Image-backed); the core stays zero-dependency and runs on the edge.",
  ],
  "@nifrajs/i18n": [
    "The message formatter is a **tiny ICU** layer on the platform `Intl` - it isn't full ICU MessageFormat; check the supported syntax before porting complex messages.",
    "Locale negotiation reads the request; resolve the locale at the boundary and thread it, don't read a global.",
    "Formatters are cached per catalog object and options: pass a **stable** `onMissing` (module scope) and reuse catalog objects, or every call builds a new formatter.",
    '`get(key)` returns the first catalog\'s value whole - blocks are not merged across `fallback` catalogs; read nested messages with `t("a.b")` to fall back per key.',
    "Gate catalogs with `nifra i18n check` (or `checkCatalogs()` from `@nifrajs/i18n/check` in a test): it catches dropped `{placeholders}`, missing plural categories and lookalike letters from another script that review misses.",
    "Rich text is `rich()` (`@nifrajs/i18n/rich`, or the adapter's `/i18n` `rich()` / Svelte `<Rich>`), **never** `t()` + innerHTML/`{@html}`/`v-html`: tags are bare names mapped to handlers, `t()` returns the markers verbatim.",
    "Copy tables (`defineCopy` from `@nifrajs/i18n/copy`) split into one chunk per locale only when written statically - literals, lists and blocks of them, same-module constants; anything else ships every locale (`nifra i18n check` names it). A hand-written server entry passes the build manifest's `copyChunks` to `createWebApp`.",
  ],
  "@nifrajs/middleware": [
    "Middleware is **fail-closed** by default - a throwing/denying middleware blocks the request rather than letting it through. Order matters: auth/CSRF before handlers.",
    "Response-cache and body-limit middleware act on the request lifecycle - mount them at the right scope (app vs route) so they don't over- or under-apply.",
  ],
  "@nifrajs/cron": [
    "In-process and for **long-running servers only** (Bun/Node/Deno). On Cloudflare Workers use the platform **scheduled trigger** - an in-process cron won't fire on a per-request worker.",
    "Jobs are **overlap-safe** (a still-running job won't re-enter) and error-isolated; call the graceful `stop()` on shutdown so an in-flight job finishes.",
  ],
  "@nifrajs/otel": [
    "**No OpenTelemetry SDK is bundled** - you provide the exporter (bridge to the OTel SDK or log spans directly). Edge-safe by design.",
    "Propagation is **W3C traceparent/tracestate** - read it off the incoming request and forward it on outbound calls or the trace breaks.",
  ],
  "@nifrajs/content": [
    "Collections are **schema-validated** at load - a frontmatter mismatch fails loudly, it doesn't silently coerce.",
    "Framework-agnostic: the parsed content is data, not framework components - render it with whichever adapter you use.",
  ],
  "@nifrajs/runner": [
    "The runner executes a real `app.fetch` and captures **structured** results - it's the engine behind the playground and the agent run/verify tool, not a mock.",
    "Dependency-free and runs everywhere (browser/Bun/Node/Deno/edge) - don't reach for `node:` APIs in code you hand it.",
  ],
  "@nifrajs/node": [
    "Adapts Node's `http` server via a `Request`<->stream bridge; call the graceful `stop()` so in-flight requests drain on shutdown.",
  ],
  "@nifrajs/node-uws": [
    "Serves the app on uWebSockets.js, which is installed from GitHub and ships no musl or Windows-arm64 binary; it has no WebSocket or static-file support, so use `@nifrajs/node` for those.",
  ],
  "@nifrajs/deno": [
    "Runs on `Deno.serve` with a graceful `stop()`; OS signal handling is **opt-in** (Deno permissions), not automatic.",
  ],
  "@nifrajs/workers": [
    "The WebSocket hub is a **Durable Object** - broadcast is cross-connection via the DO, not in-memory per-isolate (a plain Worker can't fan out across connections).",
  ],
  "@nifrajs/cli": [
    "`nifra check` (`--json` for agents) is the **done-gate**: typecheck + typed-client drift + backend code in the browser graph (with the import chain) + raw-`Response`-from-a-route + undeclared dependency.",
    "One rule picks the bundler for BOTH `nifra dev` and `nifra build`: Bun, unless `vitePlugins` are the app's ONLY transforms (the Bun pipeline cannot run those), in which case Vite - so dev and prod never disagree. `--vite`/`--bun` force it. `nifra build` emits a complete deploy (`--target` selects node/deno/cloudflare/vercel/static). Keep the deploy-safe adapter in `framework.ts` and Vite/compiler tooling in CLI-only `nifra.config.ts`.",
    "`nifra mcp` exposes live project tools (`nifra_docs`, `nifra_example`, `nifra_check`) to an agent.",
  ],
  nifra: [
    'This is the unscoped **meta-entry** - it re-exports `@nifrajs/core` only, so `import { server } from "nifra"` works. Everything else (web, client, schema, …) lives under `@nifrajs/*`; import those directly.',
  ],
  "create-nifra": [
    "Scaffolding CLI (`bun create nifra <dir>`). Its one library entry is `create-nifra/scaffold`, whose `scaffold()` writes the same starter for a tool that generates apps; importing it never starts the CLI.",
  ],
}

const GENERIC_FOOTGUN =
  "No package-specific footguns beyond the framework conventions. See [`AGENTS.md`](../../AGENTS.md) and [`llms-full.txt`](../../llms-full.txt) for the full contract."

const REPO_DOCS = "https://github.com/nifrajs/nifra/blob/main/"

/** Build the markdown card for one package. The export list is the generated, drift-proof part; the
 * purpose + footguns are curated/sourced from package.json. */
function cardFor(pkg: Pkg, exports: readonly ExportRow[]): string {
  const shown = exports.slice(0, MAX_EXPORTS)
  const more = exports.length - shown.length
  const footguns = FOOTGUNS[pkg.name] ?? [GENERIC_FOOTGUN]

  const lines: string[] = [
    `# ${pkg.name} - LLM contract card`,
    "",
    "<!-- GENERATED by scripts/gen-llm-cards.ts. Do not edit by hand - run `bun run gen:cards`. -->",
    "",
    pkg.description || "_(no description)_",
    "",
    "> A tight contract card for AI agents: the exports you actually call + the footguns. For the full",
    "> reference see [`api-reference.md`](../../api-reference.md) (every export + signature) and",
    "> [`llms-full.txt`](../../llms-full.txt) (the prose guides). One cheap read instead of the whole corpus.",
    "",
  ]
  const entrypoints = [...pkg.entries.map((entry) => entry.importPath), ...pkg.assets]
  if (entrypoints.length > 1) {
    lines.push(
      "## Public entrypoints",
      "",
      entrypoints.map((path) => `\`${path}\``).join(" · "),
      "",
    )
  }
  lines.push("## Key exports", "")
  if (shown.length === 0) {
    lines.push("_No public value/type exports (CLI or side-effect package)._")
  } else {
    for (const e of shown) {
      lines.push(
        `- **${e.name}** _(${e.kind})_ - \`${e.sig}\`${pkg.entries.length > 1 ? ` · from \`${e.importPath}\`` : ""}`,
      )
    }
    if (more > 0) {
      lines.push(
        "",
        `_…and ${more} more - see [\`api-reference.md\`](../../api-reference.md#${pkg.name.replace(/[^a-z0-9-]+/gi, "").toLowerCase()}) for the complete list._`,
      )
    }
  }
  lines.push("", "## Footguns", "")
  for (const f of footguns) lines.push(`- ${f}`)
  if (pkg.name === "@nifrajs/cli") {
    lines.push("", "## Stable project commands", "")
    for (const command of renderCommandCatalogLines()) lines.push(`- ${command}`)
  }
  lines.push("")
  // Cards ship in the package, where a path up into the repository resolves to nothing.
  return lines.join("\n").replaceAll("](../../", `](${REPO_DOCS}`)
}

/** Extract ranked, name-deduplicated exports from every public package entrypoint. */
function extractExports(pkgs: readonly Pkg[]): Map<string, ExportRow[]> {
  const entries = pkgs.flatMap((pkg) => pkg.entries.map((entry) => entry.entry))
  const program = ts.createProgram(entries, repoOptions())
  const checker = program.getTypeChecker()
  const byPkg = new Map<string, ExportRow[]>()
  for (const pkg of pkgs) {
    const rowsByName = new Map<string, ExportRow>()
    for (const entry of pkg.entries) {
      const sf = program.getSourceFile(entry.entry)
      const moduleSym = sf ? checker.getSymbolAtLocation(sf) : undefined
      if (!moduleSym) continue
      for (const raw of checker.getExportsOfModule(moduleSym)) {
        const sym = raw.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(raw) : raw
        const decl = sym.getDeclarations()?.[0]
        if (!decl) continue
        if (rowsByName.has(raw.getName())) continue
        rowsByName.set(raw.getName(), {
          name: raw.getName(),
          kind: kindOf(decl),
          sig: signatureOf(raw.getName(), sym, decl, checker),
          importPath: entry.importPath,
        })
      }
    }
    const rows = [...rowsByName.values()]
    rows.sort(
      (a, b) =>
        (KEY_EXPORT_RANK.get(a.name) ?? 99) - (KEY_EXPORT_RANK.get(b.name) ?? 99) ||
        (KIND_RANK[a.kind] ?? 9) - (KIND_RANK[b.kind] ?? 9) ||
        codeUnitOrder(a.name, b.name),
    )
    byPkg.set(pkg.name, rows)
  }
  return byPkg
}

interface Card {
  readonly pkg: Pkg
  readonly path: string
  readonly content: string
}

/** Published package READMEs are the npm landing page for both humans and agents. Keep the two
 * machine-readable entrypoints discoverable there as packages are added after this generator. */
function readmeIssues(pkgs: readonly Pkg[]): string[] {
  const issues: string[] = []
  for (const pkg of pkgs) {
    const path = `${pkg.dir}/README.md`
    if (!existsSync(path)) {
      issues.push(`${pkg.name}: missing README.md`)
      continue
    }

    const readme = readFileSync(path, "utf8")
    const missing: string[] = []
    const cardPath = pkg.dir.slice(ROOT.length + 1)
    if (!readme.includes("](./LLM.md)") && !readme.includes(`](${REPO_DOCS}${cardPath}/LLM.md)`)) {
      missing.push("./LLM.md")
    }
    if (
      !readme.includes("](../../llms-full.txt)") &&
      !readme.includes(`](${REPO_DOCS}llms-full.txt)`)
    ) {
      missing.push("../../llms-full.txt")
    }
    if (missing.length > 0) {
      issues.push(`${pkg.name}: README.md does not link ${missing.join(" and ")}`)
    }
  }
  return issues
}

export function generateCards(): Card[] {
  const pkgs = publicPackages()
  const exportsByPkg = extractExports(pkgs)
  return pkgs.map((pkg) => ({
    pkg,
    path: `${pkg.dir}/LLM.md`,
    content: cardFor(pkg, exportsByPkg.get(pkg.name) ?? []),
  }))
}

/**
 * Whether a generation looks broken: the high-traffic packages must produce a non-trivial card, so a
 * broken extractor (e.g. a resolution change that empties the export list) fails loudly rather than
 * shipping stubs.
 */
export function cardsLookBroken(
  cards: readonly { readonly pkg: { readonly name: string }; readonly content: string }[],
): boolean {
  const web = cards.find((c) => c.pkg.name === "@nifrajs/web")?.content ?? ""
  return !web.includes("## Footguns") || !web.includes("reached the client bundle")
}

/** The cards whose committed copy, as `read` returns it, is not what this run generated. */
export function staleCards<C extends { readonly path: string; readonly content: string }>(
  cards: readonly C[],
  read: (path: string) => string | undefined,
): C[] {
  return cards.filter((card) => read(card.path) !== card.content)
}

if (import.meta.main) {
  const cards = generateCards()
  if (cardsLookBroken(cards)) {
    console.error("✗ LLM.md card generation looks broken (missing @nifrajs/web footguns)")
    process.exit(1)
  }

  if (process.argv.includes("--check")) {
    const readmeProblems = readmeIssues(cards.map((card) => card.pkg))
    if (readmeProblems.length > 0) {
      console.error(
        `✗ ${readmeProblems.length} published package README issue(s):\n` +
          readmeProblems.map((issue) => `  - ${issue}`).join("\n"),
      )
      process.exit(1)
    }

    const stale = staleCards(cards, (path) =>
      existsSync(path) ? readFileSync(path, "utf8") : undefined,
    )
    if (stale.length > 0) {
      console.error(
        `✗ ${stale.length} LLM.md card(s) are stale - run \`bun run gen:cards\` and commit:\n` +
          stale.map((c) => `  - ${c.pkg.name}`).join("\n"),
      )
      process.exit(1)
    }
    console.log(`✓ all ${cards.length} LLM.md cards and package README pointers are up to date`)
  } else {
    for (const c of cards) writeFileSync(c.path, c.content)
    console.log(`Generated ${cards.length} LLM.md contract cards (one per published package).`)
  }
}
