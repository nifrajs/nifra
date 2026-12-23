/**
 * `@nifrajs/web-blood` RenderAdapter for `@nifrajs/web`.
 *
 * Reuses Nifra's zero-dependency auto-escaping HTML composer and `RenderAdapter` conformance
 * seam with Blood-specific options and CSP-nonce WASM preloading.
 */

import type { RenderAdapter } from "@nifrajs/web"
import {
  createRustAdapter,
  escapeAttr,
  escapeHtml,
  html,
  NamedSlot,
  type RustAdapterOptions,
  type RustComponent,
  type RustComponentProps,
  type RustRenderResult,
  type RustSsrEngine,
  raw,
  SafeHtml,
  slot,
} from "@nifrajs/web-rust"
import { isAllowedWasmUrl, type WasmUrlOptions } from "./security.ts"

export type BloodRenderResult = RustRenderResult
export type BloodComponentProps = RustComponentProps
export type BloodComponent = RustComponent
export type BloodSsrEngine = RustSsrEngine

export interface BloodAdapterOptions extends RustAdapterOptions, WasmUrlOptions {}

export { escapeAttr, escapeHtml, html, NamedSlot, raw, SafeHtml, slot }

/**
 * Creates a `@nifrajs/web` `RenderAdapter` for Blood/WASM applications.
 * Validates `wasmUrl` (if provided) before emitting `<link rel="preload">` in `hydrationHead()`.
 */
export function createBloodAdapter(config: BloodAdapterOptions = {}): RenderAdapter {
  if (
    config.wasmUrl !== undefined &&
    config.wasmUrl !== "" &&
    !isAllowedWasmUrl(config.wasmUrl, { allowedOrigins: config.allowedOrigins })
  ) {
    throw new Error(
      `@nifrajs/web-blood: rejected disallowed wasmUrl "${config.wasmUrl}" in createBloodAdapter`,
    )
  }
  return createRustAdapter(config)
}

/** Default `@nifrajs/web-blood` render adapter for `@nifrajs/web`'s `renderPage` / `createWebApp`. */
export const bloodAdapter: RenderAdapter = createBloodAdapter()
