/**
 * Browser entry for `examples/web-rust`.
 *
 * Hydrates both:
 * - Native-HTML `<nifra-rust-island>` hosts (counter, 100k-row VirtualList grid)
 * - Hybrid GPU/Canvas `<nifra-rust-canvas>` hosts (10k-cell market heatmap)
 * lazily according to each host's `data-strategy` (`load`, `idle`, `visible`, `interaction`, `media:...`).
 */
import { hydrateRustCanvases } from "@nifrajs/web-rust/canvas"
import { hydrateRustIslands } from "@nifrajs/web-rust/islands"

hydrateRustIslands(document)
hydrateRustCanvases(document)
