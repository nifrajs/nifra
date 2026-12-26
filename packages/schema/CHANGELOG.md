# @nifrajs/schema

## 5.22.0

No changes in this release.

## 5.21.0

### Patch Changes

- e68f5d3: A schema that nests a schema-valued `additionalProperties` inside another no longer throws on valid
  input. TypeBox's generated code reads `value[key][key]` there, so such a schema is checked without
  code generation.
- 98526da: Faster output contracts in `bun compile` executables: the projector that strips undeclared fields now
  uses closures there instead of generated code, which such an executable only interprets. Under a JIT
  nothing changes. The detection both this and `t` validation use lives in `@nifrajs/core`.
- 3135d79: Faster validation in `bun compile` executables and on runtimes that forbid `new Function`: `t` schemas
  are checked by closures there, instead of interpreted generated code or TypeBox's `Value.Check`.
  Under Bun, Node and Deno with a JIT nothing changes. For large payloads in a compiled executable,
  `compileSchema` from `@nifrajs/schema/compile` is faster still.

## 5.20.0

### Patch Changes

- 59783af: Clear non-test/non-benchmark anti-slop findings across node and schema and eliminate within-package clones in node (no public API behavior changes).

## 5.19.0

### Patch Changes

- a6a912a: Speed up dynamic route lookup (`Router.matchNode` and direct cache state) and zero-parameter native GET/HEAD dispatch on Bun, extract `@nifrajs/web/internal/route-slot-host` so UI adapters do not pull `route-slot-runtime` into apps without `<RouteSlot>`, and remove duplicate `noHelperCopy` helpers.
  
  Query strings with `+` or percent escapes are decoded in place, and urlencoded form bodies use the same
  parser.

## 5.18.1

No changes in this release.

## 5.18.0

No changes in this release.

## 5.17.0

No changes in this release.

## 5.16.0

No changes in this release.

## 5.15.1

No changes in this release.

## 5.15.0

No changes in this release.

## 5.14.0

### Patch Changes

- b1ae79d: Copied record, hash, hex and regex-escape helpers and a few chained type assertions are replaced by the shared `@nifrajs/utils` helpers and single assertions. The runtime expressions are the same, so behavior does not change.
- ae57f24: Chained type assertions in the source are replaced by single assertions or typed declarations. The edits are type-only, so behavior does not change.

## 5.13.0

No changes in this release.

## 5.12.1

No changes in this release.

## 5.12.0

### Patch Changes

- 1834f5a: A schema key named after an `Object.prototype` member (`constructor`, `toString`, `valueOf`, `hasOwnProperty` and the rest) is absent from a value that does not carry it, as any other key is. An optional one no longer fails `{}` against the inherited member (`Expected array` at `["constructor"]`) in `t.object`, `t.query`, a `fromTypeBox` schema or `compileSchema` output, on the compiled and the eval-free validator alike, so a body, query, params or enforced response contract holding one no longer answers 422 or 500 for a value without it. A coercing schema no longer writes the inherited member onto the input, and a required `unknown` or `any` key is no longer satisfied by it. A present key is checked as before. Such a schema validates a copy of the value whose plain objects have no prototype, so it costs more per call; a coercing one returns that converted copy and leaves a plain-object input untouched. Every other schema validates as before.
- 2383330: `compileSchema` output typechecks under `strict` TypeScript, `noUnusedLocals` and `noUnusedParameters` included, and Node loads it with its built-in type stripping. An array check no longer annotates its `for...of` binding (TS2483, which Node's type stripping also refuses), the import line names only what the module uses, and the schema literal converts to the source schema's type through `unknown` instead of failing TS2352. A schema whose own text holds the statement `for(const value: any of array)` is refused.
- c4bd5b2: Allow server apps to provide a WebSocket `TopicAdapter`, and extend the schema coercion fast path to scalar arrays and primitive literal unions.

## 5.11.0

No changes in this release.

## 5.10.0

No changes in this release.

## 5.9.0

### Minor Changes

- 5f4416a: `t.date()` is a `Date` in code and an RFC 3339 `date-time` string on the wire, in a request and a response alike.
  
  - A request `body`, `query` or `params`, and a server function's `input`, that declares `t.date()` takes the string and hands the handler a `Date`. Only places the schema declares `t.date()` are read as dates: a `t.string()` holding a date-like string stays a string. In a union, the first branch that accepts the value decides.
  - A route `response` may declare `t.date()` for a timestamp column: the handler returns the `Date` or the string, and the JSON carries the string.
  - `responseContract()` judges a `Date` as the ISO string JSON writes for it when the schema carries its JSON Schema (every `t` schema), so a `Date` under `t.string({ format: "date-time" })` passes `enforce` and logs nothing in `warn`, at any depth and under `extra: "strip"`. A schema without one (zod, valibot) is still shown the `Date`.
  - The `date-time`, `date` and `time` string formats follow RFC 3339 in full: a day the calendar lacks (`2026-02-30`), an hour of `24` and an offset past `23:59` fail.
  - A `c.json(...)` reply on a route with a contract calls each `toJSON` hook once, a `Date`'s included, and sends the value the contract judged.
  - The typed client writes a `Date` in `query` as its ISO string.

### Patch Changes

- 123409c: `@nifrajs/node` and `@nifrajs/deno` read core's WebSocket upgrade outcome through one generated type view, which core checks its own types against, instead of two hand-written mirrors.
  
  The CLI's MCP workers share one request reader, its project children one stdout guard, six `nifra check` security scans one file walker, and its route-text scans one string-aware scanner.
  
  The Bun and Vite builds of `@nifrajs/web` share their client-entry, manifest and server-build steps, and the Vite client leak guard and server zone guard share one plugin body. `bunBundler.buildServer` and `viteBundler.buildServer` pass every option they receive through to `buildServer` and `buildServerVite`, so an option the `Bundler` type leaves out, such as `conditions`, `minify` or `lazy`, takes effect instead of being dropped.
  
  Core's evidence, diff and saga code share their schema-part mapping and saga ownership steps, its SQL and Durable Object lease stores share their row mapping and held-lease update, and the JSON body lane's byte readers share one settle step.
  
  `@nifrajs/node`'s two request sources share one base for their URL and header reads, and its Web-request fallback and Request/Response forwarding each live once.
  
  The coding agent's dispatch store checks a lease once for every write, its host and tracer share one plan index and gate check, and its two UI extension calls share one handler.
  
  `@nifrajs/agent` checks a tool step's deadline through one helper before and after approval, and its fake and replay gateways validate their scripted responses once. `@nifrajs/testing`'s agent-eval composition records its contract-lab and certification components through one helper.
  
  `@nifrajs/schema` reads one record guard from a single module.
- 0445564: Trailing trims, base64 padding strips and a few parsers run in time linear in their input. `parseByteRange` reads the range set after `bytes=` without its two quantifiers trading spaces, the srcset reader in server components, the keep-alive `:has(> ...)` check, the OpenAPI `$defs` reference reader and the build secret scan's credential-URL check no longer backtrack over a long run of one character, and a trailing run of slashes, dashes, commas, semicolons, underscores, newlines or `=` padding is stripped without retrying the run at every position.
- 2383330: `compileSchema` output typechecks under `strict` TypeScript, `noUnusedLocals` and `noUnusedParameters` included, and Node loads it with its built-in type stripping. An array check no longer annotates its `for...of` binding (TS2483, which Node's type stripping also refuses), the import line names only what the module uses, and the schema literal converts to the source schema's type through `unknown` instead of failing TS2352. A schema whose own text holds the statement `for(const value: any of array)` is refused.

## 5.8.0

No changes in this release.

## 5.7.0

### Minor Changes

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

### Patch Changes

- 25f97c2: Decode JSON Pointer escapes in validation issue paths so runtime and precompiled validators identify field names containing slashes or tildes correctly.

## 5.6.0

### Minor Changes

- 9efc061: `toOpenAPI` describes routes whose schemas come from a library that implements Standard JSON Schema (`~standard.jsonSchema`, as zod 4 does): a request is described by the schema's input side, a response by its output side. A type the library cannot express, such as zod's `z.date()`, leaves that route without detail, as before. `$defs` in such a schema become components, and a `$ref` to the schema's own root points at a component of its own, so every ref resolves inside the document.
  
  Every operation lists the errors the framework answers before its handler runs. A route with a body lists `400`, `413` and `415` as the shared `NifraError` component (`{ ok: false, error }`), and a route with any request schema lists `422` as `NifraValidationError` (`{ ok: false, error: "validation", issues }`, at most 100 issues). The `422` is left out when a route's `onValidationError` hook or the app's `server({ onValidationError })` writes that body. A response the route or contract declares for the same status wins. A user schema whose `$id` matches one of these names gets a component of its own.
  
  A union whose members all require one property and pin it to distinct values (`t.union` of objects tagged by a `t.literal`, or a zod discriminated union) is emitted as a `oneOf`. When every member is a component it also gets a `discriminator` with a `mapping`; OpenAPI discriminators never consider inline members.
  
  `t.integer()` is bounded to the safe-integer range by default (`minimum: Number.MIN_SAFE_INTEGER`, `maximum: Number.MAX_SAFE_INTEGER`) and its JSON Schema says so. A JSON body or query value past 2^53 - 1 has already been rounded when it is parsed (`9007199254740993` arrives as `9007199254740992`), so it now fails validation with a 422 instead of reaching the handler as a different number. A bound passed to `t.integer()` replaces the default on that side.
  
  `reflectSchema(value, side)` from `@nifrajs/core/reflection` reads a Standard JSON Schema when the value carries no JSON Schema of its own, on the `"input"` (default) or `"output"` side, and marks the result `converted: true`. Route reflection reads response, error and SSE schemas on the output side, and sets `validationErrorHook: true` on a route whose validation failures an `onValidationError` hook answers; project evidence carries that flag. A tool whose input is such a schema now lists its real input schema instead of an empty object.
  
  `@nifrajs/mock` and `@nifrajs/testing` keep deriving a converted schema through their `reflectJsonSchema` hook, as before. `@nifrajs/mock` treats a safe-integer limit as an open side that still caps the range, so a `t.integer()` field still mocks a value between 0 and 100, and one whose own bound sits near a limit stays inside it.

### Patch Changes

- 13f6b38: `@nifrajs/core/file-type` exports the magic-byte detector: `detectFileType`, `DETECTABLE_MIME_TYPES`,
  `FILE_TYPE_PREFIX_BYTES` and the `FileType` type. It imports nothing and stays out of the
  `@nifrajs/core` entry. `t.file({ accept })` in `@nifrajs/schema/form` and `validateUpload` in
  `@nifrajs/uploads` both judge a file by it.
  
  `@nifrajs/uploads` exports `validateUpload`, the signed download URLs and `stripImageMetadata`; the
  detector's names are imported from `@nifrajs/core/file-type`, and the `@nifrajs/uploads/detect`
  subpath is gone. `@nifrajs/uploads` takes `@nifrajs/core` as a peer dependency.
  
  `@nifrajs/schema` depends on `@sinclair/typebox` alone, with `@nifrajs/core` as its peer.
- 740a781: `t.object`, `t.looseObject`, `t.query`, `t.cookies` and `t.headers` refuse a field named `__proto__`
  with a `TypeError`, as `t.form` already does. That key replaced the properties' prototype instead of
  declaring a field, so the field was left out of the schema without a word.

## 5.5.1

### Patch Changes

- @nifrajs/uploads@5.5.1

## 5.5.0

### Minor Changes

- aed4a76: `toOpenAPI(app, { openapiVersion: "3.2.0" })` describes a QUERY route as the path item's `query` operation, with its request body. A 3.1 document has no field for it and leaves the route out, as before. `importOpenAPI()` accepts OpenAPI 3.2 documents, and reads a `query` operation only from one.

### Patch Changes

- 625a315: The output guard now validates a `t` schema's projected value without re-checking each projected object for undeclared keys, which projection had already removed. The check walked every object of loader, action and server-function data a second time on each request. One behavior changes with it: an object in that data carrying a non-enumerable undeclared property is no longer refused. The property is still never sent, since JSON skips it and client component props refuse it.
- Updated dependencies [5f68512]
- Updated dependencies [56515ec]
  - @nifrajs/uploads@5.5.0

## 5.4.0

### Patch Changes

- @nifrajs/uploads@5.4.0

## 5.3.0

### Minor Changes

- 7ab9692: Add build-time schema compilation that emits typed static validators without runtime code generation. Generated modules preserve strict validation and structured issues while avoiding the schema builder and dynamic compiler in deployed bundles.
  
  A schema whose property key, `format` name or custom kind holds a quote, backslash or line break, or whose literal holds a backslash or line break, now validates on the eval-free checker and is refused by build-time compilation. TypeBox splices that text into generated source unescaped, so a quote could end the string and run the rest as code.
  
  Prepare immutable route modules and layout chains in production while executing authorization gates and loaders for every request. Mutable manifests can disable module preparation with `cacheRouteModules: false`.
  
  Reduce output projection bookkeeping for uniform subtrees, reuse request-bound cache views, and record completed cache spans without allocating an active observation. Span parentage, sampling, redaction, exporter isolation, and capability enforcement remain intact.
  
  Keep custom start-only `ObservationLifecycle` implementations compatible. The factory returns the extended `RecordingObservationLifecycle` interface with the new `record` method.
  
  Mark the migration parser's TypeScript keyword-kind comparison as syntax, so the security check does not mistake it for a secret comparison.

### Patch Changes

- f47bbd1: `compileSchema` refuses `t.form` and any schema whose `validate` does more than check its `jsonSchema`. It detected coercion only through the query schemas' marker, so a text-only form compiled into a validator without the form's coercion, list defaults or multipart reader, and a route using it rejected every real form post.
- Updated dependencies [0dea5b3]
  - @nifrajs/uploads@5.3.0

## 5.2.1

### Patch Changes

- @nifrajs/uploads@5.2.1

## 5.2.0

### Minor Changes

- 1f3ff32: A closed request-header schema (`headers: t.object({...})`) validates only the header names it declares, each read case-insensitively and keyed as declared. Every client sends headers a route never declares (`host`, `user-agent`, `accept`), so such a schema used to answer every over-the-wire request with a 422; it now matches the OpenAPI document, which lists one `in: header` parameter per declared name. Open schemas, and schemas that do not expose their JSON Schema, still receive every header. `declaredHeaderNames` is exported from `@nifrajs/core/reflection`.
  
  `t.headers({...})` is the open header-slot schema: every header arrives with its name lower-cased, and declared `t.integer()` / `t.number()` / `t.boolean()` fields are coerced from text. It refuses an upper-case name.
  
  `runAdversarialContract` sends the headers real clients send (`accept`, `accept-encoding`, `accept-language`, `user-agent`), validates a header witness the way the route's slot does, and names the refused fields when a witness is rejected or a valid witness is answered with a validation 422.

### Patch Changes

- 9498cf8: The package ships its `CHANGELOG.md`, so the installed package has the notes for every version, as the GitHub release does. Before, the tarball held only the code, `README.md`, `LICENSE` and `package.json`.
- Updated dependencies [9498cf8]
  - @nifrajs/uploads@5.2.0

## 5.1.0

### Patch Changes

- @nifrajs/uploads@5.1.0

## 5.0.0

### Minor Changes

- 62d73a7: A typed SSE route (`app.sse()`) is now in the OpenAPI document. Before, it was a bare `200` with no content, so a client generator for another language had nothing to build the event type from. Its `200` answers `text/event-stream`, and its event schema becomes a named component (`<operationId>Event`, or one named after the path, deduplicated) so a generator emits a type for it. `toOpenAPI(app, { openapiVersion: "3.2.0" })` (and `openapi({ openapiVersion })`) declares OpenAPI 3.2 and describes each event with the standard `itemSchema`: a `data` string whose `contentSchema` is the event schema, plus `event`, `id`, and `retry`. The default stays 3.1, which has no field for stream items, so the same schema rides as `x-itemSchema` beside `schema: { type: "string" }`. A new docs page, /docs/control-api, shows a control API built this way: methods as routes, a resumable typed event stream, the typed client, and the document for other languages.
- 2fbb4f0: `t.date()` and `t.json()` for page data. A `loaderOutput` or `actionOutput` field declared `t.date()` reaches the page as a `Date` in the server render, on hydration, on client navigations, in streamed `t.deferred` values and in server function results; a `Date` or an ISO date string is accepted, anything else fails the route by path. `t.json()` declares a field that is any JSON value and passes it through whole. `JsonValue` is exported from `@nifrajs/schema`.

### Patch Changes

- c669308: A schema validating in a browser page uses TypeBox's eval-free checker from the start. It used to try a `new Function` compile first, which under a Content-Security-Policy without `'unsafe-eval'`, or under Trusted Types, is a violation the browser logs and sends to any report endpoint, once per schema, before the fallback took over. Servers and edge runtimes are unchanged.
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
- Updated dependencies [b9608ac]
- Updated dependencies [7a165de]
- Updated dependencies [4064f36]
- Updated dependencies [48aad8c]
- Updated dependencies [41050ed]
- Updated dependencies [fc837cb]
- Updated dependencies [b80ce77]
- Updated dependencies [8bf8bc7]
- Updated dependencies [9b1acc9]
- Updated dependencies [740109f]
- Updated dependencies [e0a25fe]
- Updated dependencies [3630b6e]
- Updated dependencies [1290c6d]
- Updated dependencies [d0a7d58]
  - @nifrajs/core@5.0.0
  - @nifrajs/uploads@5.0.0

## 4.0.2

### Patch Changes

- @nifrajs/uploads@4.0.2

## 4.0.1

### Patch Changes

- @nifrajs/uploads@4.0.1

## 4.0.0

### Minor Changes

- dde125b: feat(core): `bodyParser(schema, { types, parse })` from `@nifrajs/core/body-parser` lets one route
  read a request body in a media type other than JSON, urlencoded, or multipart. `parse` is handed the
  body's bytes and what it returns is validated by `schema`, so the handler sees the same typed body
  whatever format it arrived in. JSON and urlencoded bodies still reach the schema through their own
  lanes, and a route that does not opt in still answers `415`.

  ```ts
  import { bodyParser } from "@nifrajs/core/body-parser";
  import { parse } from "yaml";

  const utf8 = new TextDecoder("utf-8", { fatal: true });

  app.post(
    "/pipelines",
    {
      body: bodyParser(Pipeline, {
        types: ["application/yaml"],
        parse: (bytes) => parse(utf8.decode(bytes), { maxAliasCount: 0 }),
      }),
    },
    (c) => c.body.name
  );
  ```

  - The request's media type is matched in full against `types`: case folded, parameters set aside.
    `parse` also receives `{ mediaType, contentType }`.
  - The body is read under the route's `bodyLimit` before `parse` runs: `413 payload_too_large` over
    it, `400 invalid_content_length` for a length that is not one.
  - A `parse` that throws or rejects answers `400 invalid_body`.
  - The decoded value must be a tree. An object, array, `Map` or `Set` reached twice, which is what an
    alias or a cycle decodes to, answers `400 invalid_body` under every `protoPoisoning` setting.
  - `protoPoisoning` applies to the decoded value: a `__proto__` key, a `constructor` that carries a
    `prototype`, and a plain object whose prototype the decoder replaced are rejected or stripped.
    Instances of a class, such as a `Date` or a `Uint8Array`, pass through as they are.
  - `types` takes full `type/subtype` names and throws a `TypeError` for JSON, urlencoded, multipart,
    and `text/plain`. The first three already have readers; `text/plain` is sent by a browser from any
    site without a preflight.
  - A decoder's own limits (nesting depth, alias expansion) are not covered: configure the decoder you
    pass for untrusted input.

  `bodyParser` and `multipartBody` compose in either order, and two `bodyParser` wraps each read their
  own types; the outer one wins a type both name. `multipartBody` now hands a body that is not
  multipart to a reader the schema already carried instead of answering `415` itself.

  feat(schema): `toOpenAPI` and `toOpenAPIFromEvidence` list each media type a `bodyParser` schema
  reads as its own entry under the operation's `requestBody.content`, in a fixed order, next to the
  JSON or multipart entry. `reflectSchema` reports them as `mediaTypes`, and a project evidence
  snapshot carries them, so a document built from a stored snapshot matches the live one.

- 3b090de: feat(core): a route schema takes `cookies`, validated before the handler like `headers` and `query`.

  ```ts
  import { server } from "@nifrajs/core/server";
  import { t } from "@nifrajs/schema";

  export const app = server().get(
    "/dashboard",
    {
      cookies: t.cookies({
        session: t.string(),
        page: t.optional(t.integer()),
      }),
    },
    (c) => ({ session: c.cookies.session, page: c.cookies.page ?? 1 })
  );
  ```

  The schema checks the cookies parsed from the `Cookie` header (URL-decoded values, the first of a
  repeated name) and its output types `c.cookies`. A request that fails it is a `422`, and
  `onValidationError` receives the kind `"cookies"`; code that lists that parameter's kinds by hand
  needs the new member. `defineContract` operations take `cookies` too. Route reflection, contract
  snapshots and diffs, project evidence and the OpenAPI document carry the schema, and OpenAPI lists
  each declared field as an `in: cookie` parameter.

  `t.cookies` builds the schema for this slot. Like `t.query` it coerces declared number and boolean
  fields from text and lets undeclared cookies through, since a browser sends every cookie the site
  has set.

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

- 7bfa25e: feat(schema): a route body can be a `multipart/form-data` form with file fields. `@nifrajs/schema/form`
  exports a `t` that is the `@nifrajs/schema` builder plus `t.file` and `t.form`; text fields and files
  are validated before the handler runs and typed in `c.body`.

  ```ts
  import { t } from "@nifrajs/schema/form";

  app.post(
    "/avatars",
    {
      body: t.form({
        avatar: t.file({
          maxBytes: 5_000_000,
          accept: ["image/png", "image/jpeg"],
        }),
        caption: t.optional(t.string({ maxLength: 200 })),
      }),
      bodyLimit: 6_000_000,
    },
    (c) => ({ bytes: c.body.avatar.size })
  );
  ```

  `@nifrajs/schema`

  - `t.file({ maxBytes?, accept? })` validates a `File`. The size is checked before a byte is read.
    `accept` takes exact types and `type/*` wildcards and is matched against the file's leading bytes,
    never the type the client claimed; the validated file then carries the detected type. An `accept`
    entry no signature can prove (`text/csv`, `image/svg+xml`, `*/*`) throws when the schema is built.
  - `t.form(fields, options?)` is a route `body` as is. Text fields are coerced from their string form,
    a repeated field is a list, and an undeclared field fails validation unless `additionalProperties`
    is set. `options` also takes the body limits below.
  - `t.array(file)` and `t.optional(file)` work with either `t`. `t.object`, `t.looseObject`, `t.query`,
    `t.union`, `t.record`, and `t.paginated` throw when handed a file field.
  - A zero-byte file part, or an empty text part in a file field, counts as no file. A required list
    field with no entries is `[]`.
  - A form with no required file also accepts `application/json` and
    `application/x-www-form-urlencoded` bodies.
  - `toOpenAPI` emits a body with a file field as `multipart/form-data` unless `requestContentType`
    says otherwise.
  - `@nifrajs/schema` now depends on `@nifrajs/uploads`.

  `@nifrajs/core`

  - `@nifrajs/core/multipart` exports `multipartBody(schema, limits?)`, which marks any Standard Schema
    as a form body, and the `MultipartLimits` and `MultipartValue` types. The route reads the form under
    its `bodyLimit` and hands the schema a record of strings and `File`s; a repeated name is an array.
  - Limits: `maxFields` (default 100), `maxFiles` (10), `maxFieldBytes` (65536), `maxFileBytes`
    (unbounded below `bodyLimit`).
  - Responses: `415 unsupported_media_type` for another content type, `400 invalid_multipart` for a
    body that is not a well-formed form or ends before its closing delimiter, and `413` with
    `payload_too_large`, `too_many_parts`, `too_many_fields`, `too_many_files`, `field_too_large`, or
    `file_too_large`.
  - File names have path separators and control characters removed. Field names follow the server's
    `protoPoisoning` policy.

  `@nifrajs/uploads`

  - `DETECTABLE_MIME_TYPES` and `FILE_TYPE_PREFIX_BYTES` are exported, and `@nifrajs/uploads/detect`
    exports them with `detectFileType` and `FileType` on their own.

  `@nifrajs/client`

  - A body that holds a `File` or `Blob` is sent as `multipart/form-data`. An array value is sent as a
    repeated field, `null` and `undefined` values are left out, and a caller-set `content-type` is
    dropped so the generated boundary is used. A `FormData` body is sent as is. A nested object or list
    cannot be a form field.
  - `inProcessClient` and `testClient` send a `FormData` body with its `content-length`.

  `@nifrajs/edge`

  - A route whose body is a `t.form` or a `multipartBody` schema reads the form, with the same limits
    and responses as the full server.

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

- 4b8d8de: feat(schema): `t.deferred` and `t.declassified`

  `t.deferred(schema)` describes a loader value marked with `defer()`: `@nifrajs/web` projects and
  validates what it resolves to by `schema` before it streams. `t.declassified(reason, schema)` allows a
  field with a sensitive name (`token`, `password`, `apiKey`, ...) in an output schema and records why
  it may reach the browser. `DeferredValue<T>` is the type of a deferred value.

### Patch Changes

- cfd86b3: A 422 validation response lists at most the first 100 issues, and `t` schemas stop collecting issues at 100, so a large invalid body cannot produce a response many times its own size.
- f56b6a8: The built-in `email` format checks in linear time on any input, and rejects a domain with an empty label (`ada@example..com`, `ada@.example.com`).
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
- Updated dependencies [6d20355]
- Updated dependencies [6907cbe]
- Updated dependencies [b64c3ee]
- Updated dependencies [bda9637]
- Updated dependencies [81c720e]
- Updated dependencies [ed60b23]
- Updated dependencies [3bb014f]
- Updated dependencies [3f8fa2b]
- Updated dependencies [a158b74]
- Updated dependencies [ff25d68]
  - @nifrajs/core@4.0.0
  - @nifrajs/uploads@4.0.0

## 3.5.0

### Minor Changes

- 82c3018: Add content-free dead-letter projections (`toDeadLetterView`, `toQueueHealth`) for queue triage without exposing payloads or error text; an OpenAPI 3.x inventory importer (`importOpenAPI`, `diffOpenApiInventory`) so export/import roundtrips prove the route table survives in CI; and a seeded hostile prediction/projection lab (`runPredictionLab`, `assertPredictionLab`) covering stale versions, expiry, prototype-grafting and non-atomic patches, commit conflicts, rollback paths, and WebMCP/MCP projection parity. `nifra check` also flags hand-rolled `EventSource`/`WebSocket` to the app's own API under the existing typed-client rule.

## 3.4.0

### Patch Changes

- 719d82e: Centralize release-facing evidence and certification seams so generated views, runtime adapters, and
  consumer checks stay aligned.

## 3.3.0

## 3.2.0

### Patch Changes

- e88c23a: Infer typed status responses across lifecycle hooks and contract-first routes, preserve precise
  success and error narrowing in the client, and optionally include supported response types in
  build-time OpenAPI output. Unsupported TypeScript types remain opaque and explicit runtime schemas
  remain authoritative.

## 3.1.0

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

## 2.14.1

## 2.14.0

## 2.13.0

## 2.12.1

## 2.12.0

### Minor Changes

- 9a9346e: Routes and contract operations accept a `headers` schema, validated at the boundary alongside
  `body`, `query`, and `params`. Field names are materialized lower-case onto a null-prototype record
  before validation, so a hostile field name (`__proto__`, `constructor`) cannot reach
  `Object.prototype`, and repeated fields arrive already comma-joined by the platform. The validated
  result is available to the handler as typed data instead of ad-hoc `c.req.header(...)` reads, and a
  failure answers the same flat `400` as any other input-validation failure.

  The section flows through the rest of the surface: contract diffs report `headers` as its own
  breaking-change section, and OpenAPI generation emits the schema as `in: header` parameters.

## 2.11.0

## 2.10.0

## 2.9.1

## 2.9.0

### Patch Changes

- b006d07: Faster typed client, validation, and Node serving:

  - `@nifrajs/client`: in-process clients (`inProcessClient`/`testClient`) read same-process response
    bodies through the native path while still enforcing the same byte cap (identical error), reuse
    shared codec registries and retry/signal defaults instead of rebuilding them per call, and memoize
    static route-proxy segments - a typed in-process call is measured ~7x faster end to end.
  - `@nifrajs/schema`: `coerce` validation replays a per-schema conversion plan for flat scalar
    objects (the shape of real query schemas) instead of an interpretive schema walk per request,
    with property-test-pinned parity. Also fixes a correctness bug: a schema carrying a backslash in
    a property key or string literal now validates correctly (such schemas take the eval-free
    checker, where previously the compiled checker could silently reject valid input).
  - `@nifrajs/middleware`: header-only response middleware (`cors`, `securityHeaders`, `poweredBy`,
    static `cacheControl`, `language`) is rebuilt on the new portable `onResponseHeaders` hook - one
    implementation per middleware, applied on Node's direct writer and mutated in place on the Web
    paths (the previous clone-per-response is gone there too). `rateLimit` (with the built-in key
    derivation) and `logger` ship full native twins instead, carrying per-request state on the native
    context's stable identity; the cookie parser is shared with core. `language` now derives its
    match from the request header on every path, so its `Content-Language` also covers unrouted
    responses. `etag`, `prettyJson`, and `compression` move to the portable `onResponseBody` payload
    tier: they receive the final framework-serialized bytes on every runtime (nothing drained, the
    Node direct writer stays engaged, and compressed responses now carry a known `Content-Length`).
    All three now ALSO handle raw responses through the new raw tier: `compression` gzips streamed
    and proxied responses (buffering up to its threshold peek, honoring `Accept-Encoding` q-values so
    `gzip;q=0` is respected), `etag` hashes and can `304` raw buffered bodies up to a size cap, and
    `prettyJson` re-indents raw JSON bodies - while framework-serialized payloads stay on the payload
    tier and Node's direct writer. `prettyJson`'s `enabled` predicate receives the portable request
    view (`{ method, url, header(name) }`) instead of a `Request`.
  - `@nifrajs/node`: response headers are written with a single native `setHeaders` call (repeated
    `Set-Cookie` values stay un-joined), a hook-supplied `Content-Type` is preserved on buffered JSON
    writes, `Content-Length` is always declared for buffered bodies so responses never fall back to
    chunked framing, and the per-response header normalization copy is skipped when every name is
    already lowercase (the common case - wire output is unchanged). `serve()` also activates Node's
    async-context tracking before listening: activation is otherwise triggered lazily by the first
    connection teardown, after V8 has optimized the event-loop tick path against the inactive
    bookkeeping, and that mid-traffic switch costs about 11% of per-request CPU for the life of the
    process on Node 24+. When a full `onResponse` hook
    forces the Web path, the buffered outcome is now bridged through a lazy spec-shaped Response
    (srvx's `FastResponse`, a real `instanceof Response` via prototype chaining) that materializes
    headers and body machinery only when a hook touches them - measured ~20% more throughput on that
    path. Building a Web `Request` also fills its header list once from a plain record instead of
    copying a prebuilt `Headers` twice.

## 2.8.2

## 2.8.1

## 2.8.0

## 2.7.1

## 2.7.0

## 2.6.1

## 2.6.0

## 2.5.0

## 2.4.0

## 2.3.0

## 2.2.0

## 2.1.0

## 2.0.0

### Minor Changes

- 1522d06: Path params can now be validated + coerced at the boundary, and query scalars have a coercing constructor - closing the two input slots that lagged behind `body`.

  - **`params` schema slot.** A route (or contract op) can declare `params: t.object({ id: t.string({ format: "uuid" }) })`; a malformed `:id` is now a `422` before the handler runs, exactly like `body`/`query`, instead of an in-handler hand-check. The validated value lands on `c.params` with the schema's output type (a `params` schema can also coerce - use `t.query({ id: t.integer() })` for a numeric path param, and `c.params.id` is a real `number`). Routes without a `params` schema are unchanged: `c.params` stays the path-inferred `Record<name, string>`. The `onValidationError` hook's `kind` gains `"params"`, and params validate first (before body/query). The client's param-call signature is unchanged - a URL segment is still passed as a string.
  - **`t.query(shape)`.** The query-slot analogue of `t.object`, with string->scalar coercion on. Query values always arrive as strings (`?limit=20` -> `"20"`), so a plain `t.object({ limit: t.integer() })` in a `query` slot never validates; `t.query` makes `t.integer()`/`t.number()`/`t.boolean()` fields real numbers/booleans in `c.query`. Open by default (unknown fields such as tracking params are accepted); pass `{ additionalProperties: false }` to enforce a strict allowlist. `t.object` stays the body-slot constructor (a JSON body is already typed - no coercion).

### Patch Changes

- ade0c7a: Add a curated `@nifrajs/core/server` entry for the common HTTP runtime and dedicated subpaths for
  contracts, classification, cookies, logging, routing, Standard Schema, SEO, SSE, and webhooks. The
  package root remains backwards compatible, while new scaffolds and first-party runtime packages avoid
  eagerly parsing opt-in causality, invariant, manifest, reflection, capability, and assurance tooling.
- Updated dependencies [a7b1d60]
- Updated dependencies [eaac3d7]
- Updated dependencies [ade0c7a]
- Updated dependencies [82676e0]
- Updated dependencies [1522d06]
- Updated dependencies [a7b1d60]
- Updated dependencies [a7b1d60]
  - @nifrajs/core@2.0.0

## 1.13.0

## 1.12.0

## 1.11.0

## 1.10.0

## 1.9.1

## 1.9.0

## 1.8.0

## 1.7.0

## 1.6.0

## 1.5.0

### Patch Changes

- bd3433f: Security + correctness hardening: `FileStorage` refuses paths that cross symbolic links (component-wise `lstat` walk + `O_NOFOLLOW` writes; `list()` skips symlinks) so a planted symlink can no longer redirect reads/writes outside the storage root. OTel spans no longer copy raw `Error.message` into exported attributes (exception text routinely carries credentials/URLs); spans record `error.recorded: true` instead. New `onResponseFinalized` terminal observer on the server (`Middleware.onResponseFinalized` / `ResponseFinalization`) runs after every transforming `onResponse` hook and is fail-open - tracing now records the true final status even when a later hook rewrites or throws. OpenAPI generation sanitizes URI-style `$id` values into valid component names/`$ref` pointers (hex-derived, collision-suffixed) and is immune to `__proto__` key pollution.

## 1.4.0

### Patch Changes

- 4d25970: Add one fail-open request-observation lifecycle shared by tracing, agent telemetry, and DevTools; secured development tooling; contract-based mock responses; validator-neutral schema/route reflection; executable render and storage adapter conformance modules; optional storage pagination/signing/copy capabilities; and metadata-preserving local file storage.

## 1.3.1

## 1.3.0

### Minor Changes

- 4a4b1c4: feat: `errors` response contract on routes + typed client error bodies

  A route's `RouteSchema` may now declare `errors` - a `{ status → Standard Schema }` map of its failure modes.
  Like `response`, it's a compile-time + introspection contract (not validated at runtime, zero hot-path cost):
  the declared error bodies flow into OpenAPI as non-2xx `responses` and into the `/llms.txt` context, so
  tooling and coding agents can read the _whole_ contract, not just the happy path.

  The **typed client** now surfaces them: on a failure `Result`, `data` is the parsed error body typed from the
  route's `errors` (a union across declared statuses; `unknown` when none declared), discriminated by `ok`.
  `error` remains the normalized `{ error, issues }` summary. The **decoupled contract client**
  (`client(contract, url)`) gets the same treatment - its failure `data` is typed from the op's non-2xx
  `responses` schemas.

  **Behavior change:** on failure, `data` is now the parsed error response body (previously always `null`) - so
  `const { ok, data } = await api.orders.post(...)` gives you the typed error body in the `!ok` branch. `data`
  is still `null` only on a transport error (status `0`, no response).

## 1.2.2

## 1.2.1

## 1.2.0

## 1.1.0

### Minor Changes

- 17e57c4: feat(schema): cursor pagination - `t.paginated`, `t.pageQuery`, and cursor helpers

  `t.paginated(item)` is the response envelope schema `{ items: T[]; nextCursor: string | null }`, and
  `t.pageQuery({ maxLimit })` the request query schema `{ cursor?: string; limit?: number }` (an over-limit
  value fails validation). Runtime helpers `encodeCursor` / `decodeCursor` (opaque, URL-safe, edge-safe -
  no `Buffer`) and `paginate(rows, limit, cursorOf)` build a page from a `limit + 1` fetch. Cursor
  pagination - not OFFSET - is the production default: stable under concurrent inserts, O(1) per page.

  `t.pageQuery` coerces its `limit`: query values arrive as strings (`?limit=20` → `"20"`), so without
  coercion the integer `limit` could never validate a real request. Adds an opt-in `fromTypeBox(schema,
{ coerce })` (runs TypeBox `Value.Convert` before `Check`) that `t.pageQuery` uses - body/JSON schemas
  stay strict.

## 1.0.0

### Patch Changes

- Updated dependencies [f1f0e18]
- Updated dependencies [3efb7cd]
- Updated dependencies [de9675b]
  - @nifrajs/core@1.0.0

## 1.0.0-beta.4

### Patch Changes

- @nifrajs/core@1.0.0-beta.4

## 1.0.0-beta.3

### Patch Changes

- @nifrajs/core@1.0.0-beta.3

## 0.1.0-beta.2

### Patch Changes

- @nifrajs/core@0.1.0-beta.2
