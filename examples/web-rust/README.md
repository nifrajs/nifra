# `@nifrajs/web-rust` Full-Stack Example & Benchmarks

This example showcases a complete Nifra + Rust/WASM application combining native HTML SSR, lazy-hydrated islands, a 100,000-row `VirtualList`, a 10,000-cell zero-copy Canvas heatmap island, and `@nifrajs/schema` → Rust `serde` contracts.

## Files

- `server.ts` — Full-stack Nifra server with `/` (Counter Island), `/market` (100k-Row Market Explorer + 10k-Cell Heatmap), `/assets/nifra_web_rust_counter.wasm`, and `/api/contracts.rs`.
- `client.ts` — Browser entry calling `hydrateRustIslands(document)` and `hydrateRustCanvases(document)`.
- `contracts.ts` — Shared `@nifrajs/schema` route schemas for `home` and `market` emitting Rust `serde` types.
- `counter-crate/` — Real `wasm32-unknown-unknown` Rust crate using `nifra-ui-macro::template!`, `nifra-ui-reactive`, and `nifra-ui-dom` (`VirtualList`, 3-lane `MutationBuffer`, LIS `reconcile_keyed`, and 10k-cell RGBA heatmap).
- `live-app.html` — Standalone zero-CORS `file://` interactive webpage (100k-row HTML grid + 10k-cell Canvas heatmap + live Rust `.wasm` vs. Vanilla JS race).
- `browser-bench.html` — Standalone zero-CORS `file://` browser benchmark suite measuring script + real layout/paint timing.
- `wasm-bench.ts` — Node head-to-head benchmark running the real compiled `.wasm` binary against Vanilla JS.

## Commands

### 1. Build the Rust `.wasm` crate
```bash
cd examples/web-rust/counter-crate
cargo build --release --target wasm32-unknown-unknown
```

### 2. Run the full-stack Nifra server
```bash
bun examples/web-rust/server.ts
# Open http://localhost:3000/ and http://localhost:3000/market
```

### 3. Open the standalone interactive webpage & browser benchmark (no server needed)
```bash
open examples/web-rust/live-app.html
open examples/web-rust/browser-bench.html
```

To regenerate either standalone HTML file after rebuilding the `.wasm`:
```bash
node examples/web-rust/build-live-app.ts
node examples/web-rust/build-browser-bench.ts
```

### 4. Run the Node compiled-WASM benchmark & contract codegen
```bash
node examples/web-rust/wasm-bench.ts
bun examples/web-rust/contracts.ts
```
