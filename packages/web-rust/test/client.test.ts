import { describe, expect, test } from "bun:test"
import type { MountRouterOptions, RenderProps, RouterState } from "../../web/src/index.ts"
import { errorBoundary, hydrate, mountRouter, type RustClientEntry } from "../src/client.ts"

function makeFakeElement(): Element & { textContent: string } {
  return { textContent: "" } as unknown as Element & { textContent: string }
}

describe("@nifrajs/web-rust/client", () => {
  test("mountRouter hydrates first, updates in place on same-route, and disposes on route change", () => {
    const log: string[] = []
    const makeEntry = (name: string): RustClientEntry => ({
      hydrate(_el, props) {
        log.push(`hydrate:${name}:${String(props.data)}`)
        return {
          update(next) {
            log.push(`update:${name}:${String(next.data)}:${String(next.search?.q ?? "")}`)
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

    let state: RouterState = {
      routeId: "users",
      path: "/users?q=init",
      params: { id: "1" },
      data: "v1",
      layoutData: [],
      pending: false,
    } as unknown as RouterState

    const listeners = new Set<() => void>()
    const router = {
      snapshot: () => state,
      subscribe: (fn: () => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    } as unknown as MountRouterOptions["router"]

    const emit = (next: Partial<RouterState>) => {
      state = { ...state, ...next } as RouterState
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

    // 2. Pending tick on same route is skipped (no flicker)
    emit({ pending: true })
    expect(log).toEqual(["hydrate:users:v1"])

    // 3. Settled same-route update updates in place (preserves focus/scroll)
    emit({ pending: false, data: "v2", path: "/users?q=rust" })
    expect(log).toEqual(["hydrate:users:v1", "update:users:v2:rust"])

    // 4. Route transition disposes old Owner scope and mounts new route
    emit({ routeId: "settings", path: "/settings", data: "prefs" })
    expect(log).toEqual([
      "hydrate:users:v1",
      "update:users:v2:rust",
      "dispose:users",
      "mount:settings:prefs",
    ])

    cleanup()
    expect(log[log.length - 1]).toBe("dispose:settings")
  })

  test("errorBoundary catches hydration/update errors and renders fallback", () => {
    const container = makeFakeElement()
    const failingEntry: RustClientEntry = {
      hydrate() {
        throw new TypeError("boom on hydrate")
      },
      mount() {
        return { update() {}, dispose() {} }
      },
    }

    const fallback = ({ data }: { data: { name: string; message: string } }) =>
      `Fallback: ${data.name} - ${data.message}`

    hydrate([errorBoundary(fallback), failingEntry], { data: null } as RenderProps, container)
    expect(container.textContent).toBe("Fallback: TypeError - boom on hydrate")
  })
})
