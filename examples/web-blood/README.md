# `@nifrajs/web-blood` Example

A counter island written in [Blood](https://github.com/anomalyco/blood) 0.0.23 that hydrates
server-rendered HTML.

## Files

- `package.blood` - the Blood manifest. `--allow-undefined` leaves the DOM import for the host.
- `src/nifra_ui.blood` - encoder for the binary DOM bridge, copied from `@nifrajs/web-blood` by
  `build.ts`.
- `src/counter.blood` - the island: `nifra_init_props` hydrates, `on_evt` handles clicks.
- `build.ts` - compiles the island and bundles `client.ts` into `target/`.
- `server.ts` - renders the page and serves the bundle and the `.wasm`.

## Run

Needs Blood 0.0.23, Clang 16+ and `wasm-ld`. Set `BLOOD` when `blood` is not on `PATH`.

```sh
bun run build.ts
bun run server.ts
```
