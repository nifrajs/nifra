/**
 * `@nifrajs/web-blood/islands` — SSR + hardened lazy client hydration for Blood/WASM islands
 * inside any Nifra page (React, Solid, Svelte, Vue, Vanilla, Rust, or Blood).
 *
 * Enforces same-origin (or allowlisted HTTPS) `.wasm` URLs and bounded, prototype-pollution-free
 * props payloads before loading and instantiating WASM via `@nifrajs/island-trigger`.
 */

import { type IslandStrategy, scheduleTrigger } from "@nifrajs/island-trigger"
import { escapeAttr, html, type RustRenderResult, raw, type SafeHtml } from "@nifrajs/web-rust"
import { loadWasmBridge, type NifraWasmInstance } from "@nifrajs/web-rust/client"
import { decodeStrategy } from "@nifrajs/web-rust/islands"
import {
  DEFAULT_MAX_PROPS_BYTES,
  isAllowedWasmUrl,
  type PropsValidationOptions,
  validatePropsPayload,
  type WasmUrlOptions,
} from "./security.ts"

export { decodeStrategy }

export interface BloodIslandOptions extends WasmUrlOptions, PropsValidationOptions {
  /** Stable island identifier (e.g. `"counter"`). */
  readonly name: string
  /** Public URL of the compiled Blood `.wasm` module (must pass `isAllowedWasmUrl`). */
  readonly wasmUrl: string
  /** When to download and hydrate the Blood island (default `"visible"`). */
  readonly strategy?: IslandStrategy
  /** JSON-serializable initial props validated before SSR serialization and hydration. */
  readonly props?: unknown
  /** Server-rendered semantic HTML shown immediately before WASM hydrates. */
  readonly children?: RustRenderResult
}

function encodeStrategy(strategy: IslandStrategy): string {
  if (typeof strategy === "string") return strategy
  return `media:${strategy.media}`
}

/**
 * Renders a semantic, zero-JS-fallback SSR wrapper for a lazy-hydrated Blood/WASM island.
 * Throws if `wasmUrl` violates the same-origin/allowlist policy or `props` fails validation.
 */
export function bloodIsland(options: BloodIslandOptions): SafeHtml {
  if (!isAllowedWasmUrl(options.wasmUrl, { allowedOrigins: options.allowedOrigins })) {
    throw new Error(
      `@nifrajs/web-blood: rejected disallowed wasmUrl "${options.wasmUrl}" (must be a root-relative .wasm path or an allowlisted HTTPS origin)`,
    )
  }

  let propsAttr = ""
  if (options.props !== undefined) {
    // The validator reads a string as encoded JSON, so a raw string prop is serialized first.
    let serialized: string | undefined
    try {
      serialized = JSON.stringify(options.props)
    } catch {
      serialized = undefined
    }
    if (serialized === undefined) {
      throw new Error("@nifrajs/web-blood: invalid island props: not JSON-serializable")
    }
    const validated = validatePropsPayload(serialized, {
      maxBytes: options.maxBytes,
      maxKeys: options.maxKeys,
      maxDepth: options.maxDepth,
    })
    if (!validated.ok) {
      throw new Error(`@nifrajs/web-blood: invalid island props: ${validated.reason}`)
    }
    propsAttr = ` data-props="${escapeAttr(JSON.stringify(validated.value))}"`
  }

  const strategy = encodeStrategy(options.strategy ?? "visible")
  const inner = html`${options.children}`.html

  return raw(
    `<nifra-blood-island data-island="${escapeAttr(options.name)}" data-wasm="${escapeAttr(options.wasmUrl)}" data-strategy="${escapeAttr(strategy)}"${propsAttr}>${inner}</nifra-blood-island>`,
  )
}

export interface HydrateBloodIslandsOptions extends WasmUrlOptions, PropsValidationOptions {
  /** Custom loader override (defaults to `loadWasmBridge(host, fetch(wasmUrl))`). */
  readonly load?: (
    host: Element,
    meta: { readonly name: string; readonly wasmUrl: string; readonly props: unknown },
  ) => Promise<NifraWasmInstance | undefined> | undefined
  /** Optional callback invoked when a host is skipped due to a security policy violation. */
  readonly onRejected?: (host: Element, reason: string) => void
  /** Optional callback invoked when fetching or instantiating an island fails. */
  readonly onError?: (host: Element, error: unknown) => void
}

/**
 * Finds all `<nifra-blood-island>` hosts inside `root`, verifies each host's `data-wasm` URL
 * and `data-props` payload against the security policy, and schedules lazy hydration via
 * `@nifrajs/island-trigger`.
 */
export function hydrateBloodIslands(
  root: ParentNode = document,
  options: HydrateBloodIslandsOptions = {},
): () => void {
  const hosts = root.querySelectorAll("nifra-blood-island[data-island][data-wasm]")
  const disposers: Array<() => void> = []
  const stopped = new AbortController()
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

    if (!isAllowedWasmUrl(wasmUrl, { allowedOrigins: options.allowedOrigins })) {
      options.onRejected?.(host, `disallowed wasmUrl "${wasmUrl}"`)
      continue
    }

    const strategy = decodeStrategy(host.getAttribute("data-strategy"))
    const rawProps = host.getAttribute("data-props")
    let parsedProps: unknown
    if (rawProps !== null && rawProps.length > 0) {
      const validated = validatePropsPayload(rawProps, {
        maxBytes: options.maxBytes,
        maxKeys: options.maxKeys,
        maxDepth: options.maxDepth,
      })
      if (!validated.ok) {
        options.onRejected?.(host, validated.reason ?? "invalid props")
        continue
      }
      parsedProps = validated.value
    }

    const maxPropsBytes = options.maxBytes ?? DEFAULT_MAX_PROPS_BYTES
    const handleError = (err: unknown): void => {
      if (!stopped.signal.aborted) options.onError?.(host, err)
    }
    const stop = scheduleTrigger(
      strategy,
      () => {
        if (disposed) return
        if (options.load !== undefined) {
          try {
            void Promise.resolve(options.load(host, { name, wasmUrl, props: parsedProps }))
              .then(registerInstance)
              .catch(handleError)
          } catch (err) {
            handleError(err)
          }
        } else {
          // Neither a redirect nor a `<base href>` may leave the origin `isAllowedWasmUrl` approved.
          const origin = globalThis.location?.origin
          const url = origin === undefined ? wasmUrl : new URL(wasmUrl, origin).href
          const response = fetch(url, { redirect: "error", signal: stopped.signal }).then((res) => {
            if (!res.ok) {
              throw new Error(`@nifrajs/web-blood: failed to fetch ${wasmUrl} (${res.status})`)
            }
            return res
          })
          void loadWasmBridge(host, response, {
            props: parsedProps,
            maxPropsBytes,
            signal: stopped.signal,
          })
            .then(registerInstance)
            .catch(handleError)
        }
      },
      { target: host },
    )
    disposers.push(stop)
  }

  return () => {
    if (disposed) return
    disposed = true
    stopped.abort()
    for (const stop of disposers) stop()
  }
}
