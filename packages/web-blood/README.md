# `@nifrajs/web-blood`

Experimental native-HTML Blood/WASM frontend adapter, `@nifrajs/schema` → Blood contract codegen, and hardened 3-lane binary DOM bridge for `@nifrajs/web`.

> **Pre-alpha notice:** [Blood (`anomalyco/blood`)](https://github.com/anomalyco/blood) is early pre-alpha with no backward compatibility before 1.0, known ownership-checker gaps, and unaudited cryptography/TLS. `@nifrajs/web-blood` keeps Nifra in control of HTTP routing, auth, CSRF, rate limits, body caps, and SSR while sandboxing Blood to minimal-capability `.wasm` islands and compute kernels.

**Trust boundary:** load only modules you built or fully trust. The bridge parses a module's template HTML into the live page, so inline event handlers in it run; a CSP without `'unsafe-inline'` in `script-src` blocks them.

Agent reference: [`LLM.md`](./LLM.md) and [`llms-full.txt`](../../llms-full.txt).

## Subpath Exports

| Import | Purpose |
| --- | --- |
| `@nifrajs/web-blood` | `bloodAdapter`, `createBloodAdapter`, `html`, `raw`, `slot`, plus re-exports |
| `@nifrajs/web-blood/bridge` | Shared 3-lane bounds-checked binary DOM bridge (`createBridge`) |
| `@nifrajs/web-blood/opcodes` | Binary opcode & path-walk constants shared with Blood `nifra_ui` |
| `@nifrajs/web-blood/islands` | `bloodIsland` SSR helper + `hydrateBloodIslands` lazy `@nifrajs/island-trigger` loader |
| `@nifrajs/web-blood/contracts` | `generateBloodRouteContracts` + `schemaToBlood` (`@nifrajs/schema` → Blood `@derive(std.Json, Eq)`) |
| `@nifrajs/web-blood/plugin` | `buildBloodWasmCommand`, `bloodBunPlugin`, `bloodVitePlugin` planning isolated release `--db` stores |
| `@nifrajs/web-blood/client` | Browser entry helpers (`hydrate`, `mountRouter`, `loadWasmBridge`) |
| `@nifrajs/web-blood/security` | `isAllowedWasmUrl`, `validatePropsPayload`, `auditBloodBrowserEffects` |

## Security Controls

- **Minimal WASM imports:** Only `nifra_dom.init_strings` and `nifra_dom.flush` are exposed; all linear-memory offsets, alignments, and `scratch_ptr` returns are bounds-checked.
- **Same-origin `.wasm` guard:** `bloodIsland`, `createBloodAdapter`, and `hydrateBloodIslands` reject disallowed URLs unless an HTTPS origin is explicitly allowlisted.
- **Hash DoS & prototype-pollution guard:** `validatePropsPayload` rejects `__proto__`/`constructor`/`prototype`, enforces a byte cap (default 256 KiB), depth cap (32), and total key cap (512) before JSON enters Blood's `std.Map`.
- **Isolated `.blood/` store:** `buildBloodWasmCommand` plans release builds with an isolated `--db` directory; `dbPath` overrides it. The plugins do not run the compiler, so your build script must execute the planned `checkArgs` and `buildArgs`.
- **Tracked store check:** in a Blood project, `nifra check` fails on git-tracked `.blood/` files.
- **Browser effect audit:** `auditBloodBrowserEffects`, run from your build script, catches forbidden `needs { ... }` host-I/O or unaudited crypto/TLS capabilities in browser-targeted `.blood` modules.

## License

MIT
