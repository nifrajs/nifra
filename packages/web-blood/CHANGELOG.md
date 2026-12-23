# @nifrajs/web-blood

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
