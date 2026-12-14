/**
 * `@nifrajs/web-rust/islands` — SSR + lazy client hydration for Rust/WASM islands inside any
 * Nifra page (React, Solid, Svelte, Vue, Vanilla, or Rust).
 *
 * Uses `@nifrajs/island-trigger` so WASM modules only download and instantiate when the chosen
 * strategy fires (`load`, `idle`, `visible`, `interaction`, or `{ media }`).
 */

import { type IslandStrategy, scheduleTrigger } from "@nifrajs/island-trigger"
import { escapeAttr, html, type RustRenderResult, raw, type SafeHtml } from "./adapter.ts"
import { loadWasmBridge, type NifraWasmInstance } from "./client.ts"

export interface RustIslandOptions {
  /** Stable island identifier (e.g., `"data-grid"`). */
  readonly name: string
  /** Public URL of the compiled `.wasm` module. */
  readonly wasmUrl: string
  /** When to download and hydrate the Rust island (default `"visible"`). */
  readonly strategy?: IslandStrategy
  /** JSON-serializable initial props handed to the Rust island on hydration. */
  readonly props?: unknown
  /** Server-rendered semantic HTML shown immediately before WASM hydrates. */
  readonly children?: RustRenderResult
}

function encodeStrategy(strategy: IslandStrategy): string {
  if (typeof strategy === "string") return strategy
  return `media:${strategy.media}`
}

export function decodeStrategy(rawValue: string | null): IslandStrategy {
  if (
    rawValue === "load" ||
    rawValue === "idle" ||
    rawValue === "visible" ||
    rawValue === "interaction"
  ) {
    return rawValue
  }
  if (rawValue?.startsWith("media:")) {
    return { media: rawValue.slice(6) }
  }
  return "visible"
}

/**
 * Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Rust/WASM island.
 */
export function rustIsland(options: RustIslandOptions): SafeHtml {
  const strategy = encodeStrategy(options.strategy ?? "visible")
  const propsAttr =
    options.props === undefined ? "" : ` data-props="${escapeAttr(JSON.stringify(options.props))}"`
  const inner = html`${options.children}`.html

  return raw(
    `<nifra-rust-island data-island="${escapeAttr(options.name)}" data-wasm="${escapeAttr(options.wasmUrl)}" data-strategy="${escapeAttr(strategy)}"${propsAttr}>${inner}</nifra-rust-island>`,
  )
}

export interface HydrateIslandsOptions {
  /** Custom loader override (defaults to `loadWasmBridge(host, fetch(wasmUrl))`). */
  readonly load?: (
    host: Element,
    meta: { readonly name: string; readonly wasmUrl: string; readonly props: unknown },
  ) => Promise<NifraWasmInstance | undefined> | undefined
}

/**
 * Finds all `<nifra-rust-island>` hosts inside `root` and schedules each one via
 * `@nifrajs/island-trigger`. Returns a disposer cancelling any triggers that have not fired yet
 * and disposing any mounted WASM bridges.
 */
export function hydrateRustIslands(
  root: ParentNode = document,
  options: HydrateIslandsOptions = {},
): () => void {
  const hosts = root.querySelectorAll("nifra-rust-island[data-island][data-wasm]")
  const disposers: Array<() => void> = []
  let disposed = false

  const registerInstance = (inst: NifraWasmInstance | undefined): void => {
    if (inst === undefined) return
    if (disposed) {
      inst.dispose()
    } else {
      disposers.push(() => inst.dispose())
    }
  }

  for (let i = 0; i < hosts.length; i++) {
    const host = hosts[i]
    if (host === undefined) continue
    const name = host.getAttribute("data-island") ?? ""
    const wasmUrl = host.getAttribute("data-wasm") ?? ""
    if (name === "" || wasmUrl === "") continue

    const strategy = decodeStrategy(host.getAttribute("data-strategy"))
    const rawProps = host.getAttribute("data-props")
    let parsedProps: unknown
    if (rawProps !== null && rawProps.length > 0) {
      try {
        parsedProps = JSON.parse(rawProps)
      } catch {
        parsedProps = undefined
      }
    }

    const stop = scheduleTrigger(
      strategy,
      () => {
        if (disposed) return
        if (options.load !== undefined) {
          void Promise.resolve(options.load(host, { name, wasmUrl, props: parsedProps })).then(
            registerInstance,
          )
        } else {
          void loadWasmBridge(host, fetch(wasmUrl), { props: parsedProps }).then(registerInstance)
        }
      },
      { target: host },
    )
    disposers.push(stop)
  }

  return () => {
    if (disposed) return
    disposed = true
    for (const stop of disposers) stop()
  }
}
