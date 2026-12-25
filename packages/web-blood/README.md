# `@nifrajs/web-blood`

Experimental native-HTML Blood/WASM frontend adapter, `@nifrajs/schema` → Blood contract codegen, and hardened 3-lane binary DOM bridge for `@nifrajs/web`.

> **Pre-alpha notice:** [Blood (`anomalyco/blood`)](https://github.com/anomalyco/blood) is early pre-alpha with no backward compatibility before 1.0, known ownership-checker gaps, and unaudited cryptography/TLS. `@nifrajs/web-blood` keeps Nifra in control of HTTP routing, auth, CSRF, rate limits, body caps, and SSR while sandboxing Blood to minimal-capability `.wasm` islands and compute kernels.

**Trust boundary:** load only modules you built or fully trust. The bridge parses a module's template HTML into the live page, so inline event handlers in it run; a CSP without `'unsafe-inline'` in `script-src` blocks them.

Agent reference: [`LLM.md`](https://github.com/nifrajs/nifra/blob/main/packages/web-blood/LLM.md) and [`llms-full.txt`](https://github.com/nifrajs/nifra/blob/main/llms-full.txt).

## Install

Experimental releases are published under the `experimental` dist-tag, so name it:

```sh
bun add @nifrajs/web-blood@experimental
```

## Subpath Exports

| Import | Purpose |
| --- | --- |
| `@nifrajs/web-blood` | `bloodAdapter`, `createBloodAdapter`, `html`, `raw`, `slot`, plus re-exports |
| `@nifrajs/web-blood/bridge` | Shared 3-lane bounds-checked binary DOM bridge (`createBridge`) |
| `@nifrajs/web-blood/opcodes` | Binary opcode & path-walk constants shared with Blood `nifra_ui` |
| `@nifrajs/web-blood/islands` | `bloodIsland` SSR helper + `hydrateBloodIslands` lazy `@nifrajs/island-trigger` loader |
| `@nifrajs/web-blood/contracts` | `generateBloodRouteContracts` + `schemaToBlood` (`@nifrajs/schema` → Blood `@derive(std.Json, Eq)`) |
| `@nifrajs/web-blood/handlers` | `loadBloodHandlers`: run route logic written in Blood on the server |
| `@nifrajs/web-blood/plugin` | `buildBloodWasmCommand`, `bloodBunPlugin`, `bloodVitePlugin` planning isolated release `--db` stores |
| `@nifrajs/web-blood/client` | Browser entry helpers (`hydrate`, `mountRouter`, `loadWasmBridge`) |
| `@nifrajs/web-blood/security` | `isAllowedWasmUrl`, `validatePropsPayload`, `auditBloodBrowserEffects` |

## Guest ABI

What a Blood module built with `--target wasm32-unknown-unknown --emit cdylib` exchanges with the loader (checked against Blood 0.0.23; [`examples/web-blood`](https://github.com/nifrajs/nifra/tree/main/examples/web-blood) is a working island):

| Direction | Name | Notes |
| --- | --- | --- |
| import | `env.nifra_flush`, `env.nifra_init_strings` | declared with `extern service`; needs `ld_flags: ["--allow-undefined"]` |
| export | `nifra_init_props(json: [u8])` | receives the island props |
| export | `on_evt(event, handler, key, mods) -> i32` | a non-zero result prevents the default action |
| export | `blood_alloc`, `blood_free` | emitted by Blood; the loader places strings with them |

Blood has no mutable globals, so an island keeps its state in what it binds, such as handler ids.

Input and change events call `on_str_evt`. A guest that exports `scratch_ptr(len)` gets the value in that buffer and is called with `(event, handler, len)`. Any other, such as Blood, is called with `(event, handler, ptr, len)`, which in Blood is `on_str_evt(event: u32, handler: u32, value: [u8]) -> i32`.

Blood has no mutable globals, so the loader keeps state for it: `env.nifra_save(ptr, len)` stores up to `maxPropsBytes`, and `env.nifra_load(ptr, len)` returns the stored length, writing it only when it fits. Each island has its own.

[`examples/web-blood-search`](https://github.com/nifrajs/nifra/tree/main/examples/web-blood-search) filters a list and checks a form with both. The DOM encoder ships as `@nifrajs/web-blood/nifra_ui.blood`; a build script copies it into the island's `src/`.

## Server handlers

Route logic can be written in Blood and run as WebAssembly. Nifra keeps routing, validation and auth;
database access and jobs stay in TypeScript. [`examples/blood-handlers`](https://github.com/nifrajs/nifra/tree/main/examples/blood-handlers)
is a working route, checked against Blood 0.0.23.

```ts
const pricing = await loadBloodHandlers(await Bun.file("pricing.wasm").bytes())
const quote = pricing.json<QuoteInput, QuoteOutput>("quote")

server().post("/quote", { body: QuoteSchema }, (c) => quote(c.body))
```

A handler is `@export("quote") pub fn quote(input: [u8], mut out: [u8]) -> i32`:

| Return | Meaning |
| --- | --- |
| `n >= 0` | the reply is `n` bytes, written only when it fits `out`; a longer one is asked for again |
| `-400` to `-599` | the request is rejected with that status |

- The module may import nothing, so a handler has no network, disk, database, clock or randomness.
- A handler must be pure: it can run twice for one call.
- **A handler is not preempted.** It runs on the server's thread, so a loop that does not end stops the server. Load only modules you built or trust.
- Calls share one instance, and freed memory is not cleared: a handler with a memory bug could put one request's bytes into another's reply. The instance is replaced after a trap.
- On Cloudflare Workers, pass the imported `.wasm` module instead of bytes.
- The `json` type arguments are not checked at run time. `schemaToBlood` generates the Blood structs from the schemas.

## Security Controls

- **Minimal WASM imports:** Only the `init_strings` and `flush` DOM functions are exposed, as `nifra_dom.*` and as `env.nifra_*`; all linear-memory offsets, alignments, and `scratch_ptr` returns are bounds-checked.
- **Same-origin `.wasm` guard:** `bloodIsland`, `createBloodAdapter`, and `hydrateBloodIslands` reject disallowed URLs unless an HTTPS origin is explicitly allowlisted.
- **Hash DoS & prototype-pollution guard:** `validatePropsPayload` rejects `__proto__`/`constructor`/`prototype`, enforces a byte cap (default 256 KiB), depth cap (32), and total key cap (512) before JSON enters Blood's `std.Map`.
- **Isolated `.blood/` store:** `buildBloodWasmCommand` plans release builds with an isolated `--db` directory; `dbPath` overrides it. The plugins do not run the compiler, so your build script must execute the planned `checkArgs` and `buildArgs`.
- **Tracked store check:** in a Blood project, `nifra check` fails on git-tracked `.blood/` files.
- **Browser effect audit:** `auditBloodBrowserEffects`, run from your build script, catches forbidden `needs { ... }` host-I/O or unaudited crypto/TLS capabilities in browser-targeted `.blood` modules.

## License

MIT
