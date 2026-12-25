# `@nifrajs/web-blood` search and signup

A list filter and a signup form written in [Blood](https://github.com/anomalyco/blood) 0.0.23,
hydrating server-rendered HTML.

## Files

- `package.blood` - the Blood manifest.
- `src/search.blood` - the island: `on_str_evt` takes what was typed, `on_evt` handles the submit.
- `src/nifra_ui.blood` - the DOM encoder, copied from `@nifrajs/web-blood` by `build.ts`.
- `build.ts`, `client.ts`, `server.ts` - build, hydrate, serve.

## Run

Needs Blood 0.0.23, Clang 16+ and `wasm-ld`. Set `BLOOD` when `blood` is not on `PATH`.

```sh
bun run build.ts
bun run server.ts
```
