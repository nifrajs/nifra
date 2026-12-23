# `@nifrajs/web-blood` Example

Reference Blood/WASM island setup for Nifra.

## Files

- `src/nifra_ui.blood` — Zero-allocation Blood 3-lane binary DOM encoder matching `@nifrajs/web-blood/opcodes`.
- `src/counter.blood` — Pure browser-safe Blood counter island (zero host-I/O `needs`).
- `server.ts` — Full-stack Nifra server rendering `<nifra-blood-island>` with CSP-safe preloading and validated props.

## Local Blood Toolchain Check

```sh
# Install Blood (macOS 15+ Apple Silicon or Linux glibc 2.27+ / Clang 16+) + wasm-ld
blood --json check
blood test
```
