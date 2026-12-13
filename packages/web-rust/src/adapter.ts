/**
 * `@nifrajs/web-rust` RenderAdapter for `@nifrajs/web`.
 *
 * Bridges Nifra's framework-agnostic `RenderAdapter` seam (`packages/web/src/render-seam.ts`)
 * with Rust SSR (`crates/nifra-ui-ssr` via N-API or portable WASM) and provides a zero-dependency
 * auto-escaping fallback composer so routes run identically across Bun, Node, Deno, and Edge.
 */

import type { RenderAdapter, RenderProps, RenderStreamOptions } from "@nifrajs/web"

const ENCODER = new TextEncoder()

/** Trusted pre-escaped HTML fragment produced by Rust SSR or `html` tagged templates. */
export class SafeHtml {
  readonly html: string
  constructor(html: string) {
    this.html = html
  }
}

/** Named `x-nifra-swap` slot wrapper captured by `renderSlot`. */
export class NamedSlot {
  readonly name: string
  readonly content: RustRenderResult
  constructor(name: string, content: RustRenderResult) {
    this.name = name
    this.content = content
  }
}

export type RustRenderResult =
  | SafeHtml
  | NamedSlot
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly RustRenderResult[]

export type RustComponentProps = RenderProps & {
  readonly children?: RustRenderResult
}

export type RustComponent = (props: RustComponentProps) => RustRenderResult

/** Optional native N-API or WASM Rust SSR engine (`crates/nifra-ui-ssr`). */
export interface RustSsrEngine {
  renderChain(
    chain: readonly unknown[],
    props: RenderProps,
    options?: RenderStreamOptions,
  ): Uint8Array | string
  renderSlot?(chain: readonly unknown[], props: RenderProps, name: string): string | undefined
  renderFragment?(
    ui: () => unknown,
    options: { readonly idPrefix?: string; readonly hydrates?: boolean },
  ): string
}

export interface RustAdapterOptions {
  /** Optional native/WASM Rust SSR engine. When omitted, uses the built-in auto-escaping composer. */
  readonly engine?: RustSsrEngine
  /** Optional WASM module URL preloaded in `<head>` via `hydrationHead()`. */
  readonly wasmUrl?: string
}

/** Marks a trusted, pre-escaped HTML string (for example output from `crates/nifra-ui-ssr`). */
export function raw(html: string): SafeHtml {
  return new SafeHtml(html)
}

/** Marks a named `x-nifra-swap` slot inside a component render result. */
export function slot(name: string, content: RustRenderResult): NamedSlot {
  return new NamedSlot(name, content)
}

/** Escapes HTML text (`&`, `<`, `>`). */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>]/g, (ch) => (ch === "&" ? "&amp;" : ch === "<" ? "&lt;" : "&gt;"))
}

/** Escapes an HTML attribute value (`&`, `"`, `'`, `<`, `>`). */
export function escapeAttr(input: string): string {
  return input.replace(/[&"'<>]/g, (ch) =>
    ch === "&"
      ? "&amp;"
      : ch === '"'
        ? "&quot;"
        : ch === "'"
          ? "&#39;"
          : ch === "<"
            ? "&lt;"
            : "&gt;",
  )
}

/** Tracks whether static template text ends inside a quoted HTML attribute (`"..."` or `'...'`). */
function advanceHtmlQuoteState(
  chunk: string,
  state: { inTag: boolean; quote: '"' | "'" | null },
): void {
  for (let i = 0; i < chunk.length; i++) {
    const ch = chunk[i]
    if (state.quote !== null) {
      if (ch === state.quote) state.quote = null
    } else if (state.inTag) {
      if (ch === '"' || ch === "'") state.quote = ch
      else if (ch === ">") state.inTag = false
    } else if (ch === "<") {
      state.inTag = true
    }
  }
}

/** Auto-escaping HTML tagged template for Rust-adapter layouts and hybrid routes. */
export function html(
  strings: TemplateStringsArray,
  ...values: readonly RustRenderResult[]
): SafeHtml {
  const state: { inTag: boolean; quote: '"' | "'" | null } = { inTag: false, quote: null }
  let out = ""
  for (let i = 0; i < strings.length; i++) {
    const chunk = strings[i] ?? ""
    out += chunk
    advanceHtmlQuoteState(chunk, state)
    if (i < values.length) {
      out += serializeValue(values[i], undefined, state.quote !== null)
    }
  }
  return new SafeHtml(out)
}

interface SlotCapture {
  readonly target: string
  captured: string | undefined
}

let activeSlotCapture: SlotCapture | undefined

function serializeValue(value: unknown, capture: SlotCapture | undefined, inAttr = false): string {
  if (value === null || value === undefined || value === false || value === true) return ""
  if (value instanceof SafeHtml) return value.html
  if (value instanceof NamedSlot) {
    const targetCapture = capture ?? activeSlotCapture
    const inner = serializeValue(value.content, targetCapture, inAttr)
    if (
      targetCapture !== undefined &&
      targetCapture.target === value.name &&
      targetCapture.captured === undefined
    ) {
      targetCapture.captured = inner
    }
    return inner
  }
  if (typeof value === "string") return inAttr ? escapeAttr(value) : escapeHtml(value)
  if (typeof value === "number") return String(value)
  if (Array.isArray(value)) {
    let out = ""
    for (let i = 0; i < value.length; i++) {
      out += serializeValue(value[i], capture, inAttr)
    }
    return out
  }
  return ""
}

function composeChain(
  chain: readonly unknown[],
  props: RenderProps,
  options: RenderStreamOptions | undefined,
  capture: SlotCapture | undefined,
): string {
  const keepAliveSlots = options?.slots
  let child: RustRenderResult = null

  for (let i = chain.length - 1; i >= 0; i--) {
    const entry = chain[i]
    if (typeof entry !== "function") continue
    const isLayout = i < chain.length - 1
    const layoutData = isLayout ? props.layoutData?.[i] : props.data
    const entryProps: RustComponentProps = {
      ...props,
      data: layoutData,
      children: child,
    }
    const rendered = Reflect.apply(entry, undefined, [entryProps])
    const serialized = serializeValue(rendered, capture)
    const wrapped = keepAliveSlots?.includes(i)
      ? `<slot data-nifra-entry><slot data-nifra-page>${serialized}</slot></slot>`
      : serialized
    child = new SafeHtml(wrapped)
  }

  return serializeValue(child, capture)
}

/** Creates a `@nifrajs/web` `RenderAdapter` backed by `crates/nifra-ui-ssr` or the built-in composer. */
export function createRustAdapter(config: RustAdapterOptions = {}): RenderAdapter {
  const { engine, wasmUrl } = config

  const renderHtml = (
    chain: readonly unknown[],
    props: RenderProps,
    options?: RenderStreamOptions,
  ): string => {
    if (engine !== undefined) {
      const out = engine.renderChain(chain, props, options)
      return typeof out === "string" ? out : new TextDecoder().decode(out)
    }
    return composeChain(chain, props, options, undefined)
  }

  return {
    renderToString(
      chain: readonly unknown[],
      props: RenderProps,
      options?: RenderStreamOptions,
    ): string {
      return renderHtml(chain, props, options)
    },

    renderToStream(
      chain: readonly unknown[],
      props: RenderProps,
      options?: RenderStreamOptions,
    ): ReadableStream<Uint8Array> {
      const bytes =
        engine !== undefined
          ? (() => {
              const out = engine.renderChain(chain, props, options)
              return typeof out === "string" ? ENCODER.encode(out) : out
            })()
          : ENCODER.encode(composeChain(chain, props, options, undefined))

      return new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      })
    },

    hydrationHead(nonce?: string): string {
      if (wasmUrl === undefined || wasmUrl === "") return ""
      const nonceAttr = nonce ? ` nonce="${escapeAttr(nonce)}"` : ""
      return `<link rel="preload" href="${escapeAttr(wasmUrl)}" as="fetch" type="application/wasm" crossorigin${nonceAttr}>`
    },

    renderFragment(
      ui: () => unknown,
      options: { readonly idPrefix?: string; readonly hydrates?: boolean },
    ): string {
      if (engine?.renderFragment !== undefined) {
        return engine.renderFragment(ui, options)
      }
      const body = serializeValue(ui(), undefined)
      if (!options.hydrates) return body
      const hk = options.idPrefix ? `${escapeAttr(options.idPrefix)}-0` : "0"
      return `<div data-hk="${hk}">${body}</div>`
    },

    renderSlot(chain: readonly unknown[], props: RenderProps, name: string): string | undefined {
      if (engine?.renderSlot !== undefined) {
        return engine.renderSlot(chain, props, name)
      }
      const capture: SlotCapture = { target: name, captured: undefined }
      const prev = activeSlotCapture
      activeSlotCapture = capture
      try {
        composeChain(chain, props, undefined, capture)
      } finally {
        activeSlotCapture = prev
      }
      return capture.captured
    },
  }
}

/** Default `@nifrajs/web-rust` render adapter for `@nifrajs/web`'s `renderPage` / `createWebApp`. */
export const rustAdapter: RenderAdapter = createRustAdapter()
