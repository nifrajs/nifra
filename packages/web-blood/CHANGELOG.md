# @nifrajs/web-blood

## 5.22.0

### Minor Changes

- 7bdffa1: Blood islands handle input and change events: a guest without `scratch_ptr` receives `on_str_evt(event, handler, ptr, len)`, and can keep state between events with `env.nifra_save` / `env.nifra_load`. `@nifrajs/web-blood/nifra_ui.blood` ships the DOM encoder. A module that fails while initializing no longer leaves event listeners on the island root.
- 7e172fe: Add `@nifrajs/web-blood/handlers` (experimental): `loadBloodHandlers` runs route logic written in Blood as WebAssembly, with no host imports, size limits and a fresh instance after a trap.

### Patch Changes

- Updated dependencies [7bdffa1]
  - @nifrajs/web-rust@5.22.0
  - @nifrajs/island-trigger@5.22.0

## 5.21.0

### Minor Changes

- 8ce1f2d: `@nifrajs/web-blood` (experimental, published under the `experimental` npm dist-tag) adds a Blood/WASM render adapter, lazy islands, a schema to Blood
  contract generator and build planning plugins. `nifra check` and `nifra contracts snapshot` refresh
  `.nifra/blood-contracts/contracts.blood` in a Blood project, and `nifra check` fails when `.blood/` is
  tracked in Git.

### Patch Changes

- Updated dependencies [8ce1f2d]
  - @nifrajs/web-rust@5.21.0
  - @nifrajs/island-trigger@5.21.0

## 5.20.0

- Initial experimental Blood/WASM adapter, hardened island loader, `@nifrajs/schema` → Blood contract codegen, and Bun/Vite build plugins.
