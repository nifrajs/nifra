import { describe, expect, test } from "bun:test"
import type { MountRouterOptions, RenderProps, RouterState } from "../../web/src/index.ts"
import { html } from "../src/adapter.ts"
import {
  errorBoundary,
  hydrate,
  loadWasmBridge,
  mountRouter,
  type RustClientEntry,
} from "../src/client.ts"

function testCast<T>(value: unknown): T {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: test mock satisfies expected DOM/router interface
  return value as T
}

function makeFakeElement(): Element & { textContent: string; innerHTML: string } {
  return testCast<Element & { textContent: string; innerHTML: string }>({
    textContent: "",
    innerHTML: "",
  })
}

describe("@nifrajs/web-rust/client", () => {
  test("mountRouter hydrates first, forwards pending ticks, updates in place, and disposes on route change", () => {
    const log: string[] = []
    const makeEntry = (name: string): RustClientEntry => ({
      hydrate(_el, props) {
        log.push(`hydrate:${name}:${String(props.data)}`)
        return {
          update(next) {
            log.push(
              `update:${name}:${String(next.data)}:${String(next.search?.q ?? "")}:${String(next.pending ?? false)}:${String(next.pendingPath ?? "")}`,
            )
          },
          dispose() {
            log.push(`dispose:${name}`)
          },
        }
      },
      mount(_el, props) {
        log.push(`mount:${name}:${String(props.data)}`)
        return {
          update(next) {
            log.push(`update:${name}:${String(next.data)}`)
          },
          dispose() {
            log.push(`dispose:${name}`)
          },
        }
      },
    })

    let state = testCast<RouterState>({
      routeId: "users",
      path: "/users?q=init",
      params: { id: "1" },
      data: "v1",
      layoutData: [],
      pending: false,
    })

    const listeners = new Set<() => void>()
    const router = testCast<MountRouterOptions["router"]>({
      snapshot: () => state,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    })

    const emit = (next: Partial<RouterState>) => {
      state = testCast<RouterState>({ ...state, ...next })
      for (const fn of listeners) fn()
    }

    const cleanup = mountRouter({
      router,
      routes: {
        users: [makeEntry("users")],
        settings: [makeEntry("settings")],
      },
      container: makeFakeElement(),
    })

    // 1. Initial SSR hydration
    expect(log).toEqual(["hydrate:users:v1"])

    // 2. Pending tick on same route forwards pending + pendingPath to active route
    emit({ pending: true, pendingPath: "/users?q=rust" })
    expect(log).toEqual(["hydrate:users:v1", "update:users:v1:init:true:/users?q=rust"])

    // 3. Settled same-route update updates in place (preserves focus/scroll)
    emit({ pending: false, pendingPath: undefined, data: "v2", path: "/users?q=rust" })
    expect(log).toEqual([
      "hydrate:users:v1",
      "update:users:v1:init:true:/users?q=rust",
      "update:users:v2:rust:false:",
    ])

    // 4. Route transition disposes old Owner scope and mounts new route
    emit({ routeId: "settings", path: "/settings", data: "prefs" })
    expect(log).toEqual([
      "hydrate:users:v1",
      "update:users:v1:init:true:/users?q=rust",
      "update:users:v2:rust:false:",
      "dispose:users",
      "mount:settings:prefs",
    ])

    // 5. Missing route disposes active cleanly
    emit({ routeId: "missing", path: "/missing", data: null })
    expect(log.at(-1)).toBe("dispose:settings")

    cleanup()
  })

  test("mountRouter supports RustComponent function entries and retries after failed mount", () => {
    const container = makeFakeElement()
    let failFirst = true
    const FlakyEntry: RustClientEntry = {
      hydrate() {
        if (failFirst) {
          failFirst = false
          throw new Error("transient failure")
        }
        return { update() {}, dispose() {} }
      },
      mount() {
        return { update() {}, dispose() {} }
      },
    }
    const PageFn = ({ data }: { data: unknown }) => html`<p>Hello ${String(data)}</p>`

    let state = testCast<RouterState>({
      routeId: "fn",
      path: "/fn",
      params: {},
      data: "World",
      layoutData: [],
      pending: false,
    })
    const listeners = new Set<() => void>()
    const router = testCast<MountRouterOptions["router"]>({
      snapshot: () => state,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    })
    const emit = (next: Partial<RouterState>) => {
      state = testCast<RouterState>({ ...state, ...next })
      for (const fn of listeners) fn()
    }

    const cleanup = mountRouter({
      router,
      routes: {
        fn: [PageFn],
        flaky: [FlakyEntry],
      },
      container,
    })
    expect(container.innerHTML).toBe("<p>Hello World</p>")

    // Same-route update re-renders function component
    emit({ data: "Rust" })
    expect(container.innerHTML).toBe("<p>Hello Rust</p>")

    // Failed transition does not poison mountedRouteId
    expect(() => emit({ routeId: "flaky", path: "/flaky", data: "x" })).not.toThrow()
    cleanup()
  })

  test("errorBoundary renders plain text via textContent and SafeHtml via innerHTML", () => {
    const container = makeFakeElement()
    const failingEntry: RustClientEntry = {
      hydrate() {
        throw new TypeError("boom on hydrate")
      },
      mount() {
        return { update() {}, dispose() {} }
      },
    }

    const textFallback = ({ data }: { data: { name: string; message: string } }) =>
      `Fallback: ${data.name} - ${data.message}`

    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RenderProps fixture for errorBoundary test
    hydrate([errorBoundary(textFallback), failingEntry], { data: null } as RenderProps, container)
    expect(container.textContent).toBe("Fallback: TypeError - boom on hydrate")

    const htmlContainer = makeFakeElement()
    const htmlFallback = ({ data }: { data: { message: string } }) =>
      html`<div role="alert">${data.message}</div>`
    const failingUpdateEntry: RustClientEntry = {
      hydrate() {
        return {
          update() {
            throw "plain string error"
          },
          dispose() {},
        }
      },
      mount() {
        return { update() {}, dispose() {} }
      },
    }
    const mounted = hydrate(
      [errorBoundary(htmlFallback), failingUpdateEntry],
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RenderProps fixture
      { data: null } as RenderProps,
      htmlContainer,
    )
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: minimal RenderProps fixture
    mounted.update({ data: "next" } as RenderProps)
    expect(htmlContainer.innerHTML).toBe('<div role="alert">plain string error</div>')
    mounted.dispose()
  })

  test("loadWasmBridge instantiates WASM, passes props via nifra_init_props, starts, and disposes", async () => {
    // Minimal valid WASM module: exports `memory` (1 page), `scratch_ptr(len)->0`,
    // `nifra_init_props(ptr, len)`, `nifra_start()`, `dispatch_event(h, k)`, `dispatch_event_str(h, k, p, l)`.
    // Using WebAssembly.instantiate with a minimal binary built via standard WASM encoding:
    // (module
    //   (memory (export "memory") 1)
    //   (global $init_len (mut i32) (i32.const 0))
    //   (global $started (mut i32) (i32.const 0))
    //   (func (export "scratch_ptr") (param i32) (result i32) (i32.const 0))
    //   (func (export "nifra_init_props") (param i32 i32) (global.set $init_len (local.get 1)))
    //   (func (export "nifra_start") (global.set $started (i32.const 1)))
    //   (func (export "get_init_len") (result i32) (global.get $init_len))
    //   (func (export "get_started") (result i32) (global.get $started))
    // )
    const wasmBytes = new Uint8Array([
      0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      // Type section: 4 types (18 bytes)
      0x01, 0x12, 0x04, 0x60, 0x01, 0x7f, 0x01, 0x7f, 0x60, 0x02, 0x7f, 0x7f, 0x00, 0x60, 0x00,
      0x00, 0x60, 0x00, 0x01, 0x7f,
      // Function section: 5 funcs
      0x03, 0x06, 0x05, 0x00, 0x01, 0x02, 0x03, 0x03,
      // Memory section: 1 page
      0x05, 0x03, 0x01, 0x00, 0x01,
      // Global section: 2 mutable i32 globals = 0
      0x06, 0x0b, 0x02, 0x7f, 0x01, 0x41, 0x00, 0x0b, 0x7f, 0x01, 0x41, 0x00, 0x0b,
      // Export section: 6 exports (86 bytes)
      0x07, 0x56, 0x06, 0x06, 0x6d, 0x65, 0x6d, 0x6f, 0x72, 0x79, 0x02, 0x00, 0x0b, 0x73, 0x63,
      0x72, 0x61, 0x74, 0x63, 0x68, 0x5f, 0x70, 0x74, 0x72, 0x00, 0x00, 0x10, 0x6e, 0x69, 0x66,
      0x72, 0x61, 0x5f, 0x69, 0x6e, 0x69, 0x74, 0x5f, 0x70, 0x72, 0x6f, 0x70, 0x73, 0x00, 0x01,
      0x0b, 0x6e, 0x69, 0x66, 0x72, 0x61, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x00, 0x02, 0x0c,
      0x67, 0x65, 0x74, 0x5f, 0x69, 0x6e, 0x69, 0x74, 0x5f, 0x6c, 0x65, 0x6e, 0x00, 0x03, 0x0b,
      0x67, 0x65, 0x74, 0x5f, 0x73, 0x74, 0x61, 0x72, 0x74, 0x65, 0x64, 0x00, 0x04,
      // Code section: 5 bodies (30 bytes)
      0x0a, 0x1e, 0x05, 0x04, 0x00, 0x41, 0x00, 0x0b, 0x06, 0x00, 0x20, 0x01, 0x24, 0x00, 0x0b,
      0x06, 0x00, 0x41, 0x01, 0x24, 0x01, 0x0b, 0x04, 0x00, 0x23, 0x00, 0x0b, 0x04, 0x00, 0x23,
      0x01, 0x0b,
    ])

    const root = testCast<Element>({
      addEventListener() {},
      removeEventListener() {},
    })
    const doc = testCast<NonNullable<Parameters<typeof loadWasmBridge>[2]>>({
      createElement: () => ({}),
      createDocumentFragment: () => ({}),
    })

    const inst = await loadWasmBridge(root, wasmBytes, {
      doc: testCast(doc),
      props: { count: 7 },
    })
    const getInitLen = testCast<() => number>(inst.instance.exports.get_init_len)
    const getStarted = testCast<() => number>(inst.instance.exports.get_started)
    expect(getInitLen()).toBe(JSON.stringify({ count: 7 }).length)
    expect(getStarted()).toBe(1)
    inst.dispose()

    // Also test Response path
    const inst2 = await loadWasmBridge(
      root,
      new Response(wasmBytes, { headers: { "content-type": "application/wasm" } }),
      doc,
    )
    inst2.dispose()

    // Test streaming imports (init_strings + flush) and error paths via stubbed instantiateStreaming
    const origStreaming = WebAssembly.instantiateStreaming
    try {
      let capturedImports: WebAssembly.Imports | undefined
      const mem = new WebAssembly.Memory({ initial: 1 })
      WebAssembly.instantiateStreaming = testCast<typeof WebAssembly.instantiateStreaming>(
        async (_src: unknown, imports?: WebAssembly.Imports) => {
          capturedImports = imports
          const domImports = testCast<{
            init_strings: (p: number, l: number) => void
            flush: (o: number, ol: number, s: number, f: number) => void
          }>(imports?.nifra_dom)
          // Calling before bridge is ready must throw
          expect(() => domImports.init_strings(0, 0)).toThrow("before bridge is ready")
          expect(() => domImports.flush(0, 0, 0, 0)).toThrow("before bridge is ready")
          return {
            instance: testCast<WebAssembly.Instance>({
              exports: {
                memory: mem,
                nifra_start() {
                  domImports.init_strings(0, 0)
                  domImports.flush(0, 0, 0, 0)
                },
                on_evt: () => 1,
                on_str_evt: () => 2,
              },
            }),
            module: testCast<WebAssembly.Module>({}),
          }
        },
      )

      const streamed = await loadWasmBridge(
        root,
        new Response(wasmBytes, { headers: { "content-type": "application/wasm" } }),
        { doc: testCast(doc) },
      )
      expect(capturedImports).toBeDefined()
      streamed.dispose()

      // Missing memory throws clear error
      WebAssembly.instantiateStreaming = testCast<typeof WebAssembly.instantiateStreaming>(
        async () => ({
          instance: testCast<WebAssembly.Instance>({ exports: {} }),
          module: testCast<WebAssembly.Module>({}),
        }),
      )
      await expect(
        loadWasmBridge(
          root,
          new Response(wasmBytes, { headers: { "content-type": "application/wasm" } }),
          { doc: testCast(doc) },
        ),
      ).rejects.toThrow("must export `memory`")

      // Missing scratch_ptr throws when props are passed
      WebAssembly.instantiateStreaming = testCast<typeof WebAssembly.instantiateStreaming>(
        async () => ({
          instance: testCast<WebAssembly.Instance>({
            exports: {
              memory: mem,
              nifra_init_props() {},
            },
          }),
          module: testCast<WebAssembly.Module>({}),
        }),
      )
      await expect(
        loadWasmBridge(
          root,
          new Response(wasmBytes, { headers: { "content-type": "application/wasm" } }),
          { doc: testCast(doc), props: { a: 1 } },
        ),
      ).rejects.toThrow("must export `scratch_ptr(byteLen)`")
    } finally {
      WebAssembly.instantiateStreaming = origStreaming
    }
  })
})
