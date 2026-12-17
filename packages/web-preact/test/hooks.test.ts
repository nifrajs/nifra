import { expect, test } from "bun:test"
import { GlobalWindow } from "happy-dom"
import { h, render } from "preact"
import { act } from "preact/test-utils"
import { memo, useSyncExternalStore } from "../src/hooks.ts"

async function inBrowser(body: (container: Element) => Promise<void> | void): Promise<void> {
  const browser = new GlobalWindow({ url: "http://hooks.test/" })
  const beforeWindow = Object.getOwnPropertyDescriptor(globalThis, "window")
  const beforeDocument = Object.getOwnPropertyDescriptor(globalThis, "document")
  Reflect.set(globalThis, "window", browser)
  Reflect.set(globalThis, "document", browser.document)
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion lint/plugin/noChainedTypeAssertions: happy-dom's element is the DOM surface Preact reads; only its declared type differs.
  const container = browser.document.createElement("div") as unknown as Element
  try {
    await body(container)
  } finally {
    act(() => render(null, container))
    if (beforeWindow) Object.defineProperty(globalThis, "window", beforeWindow)
    else Reflect.deleteProperty(globalThis, "window")
    if (beforeDocument) Object.defineProperty(globalThis, "document", beforeDocument)
    else Reflect.deleteProperty(globalThis, "document")
    browser.happyDOM.abort()
  }
}

test("memo skips equal props, re-renders on changed or removed keys, and honors custom compare", async () => {
  await inBrowser((container) => {
    let renders = 0
    const Child = memo((props: { a: number; b?: string }) => {
      renders++
      return h("span", null, `${props.a}:${props.b ?? "none"}`)
    })

    act(() => render(h(Child, { a: 1, b: "x" }), container))
    expect(renders).toBe(1)

    // Shallowly equal props skip re-render.
    act(() => render(h(Child, { a: 1, b: "x" }), container))
    expect(renders).toBe(1)

    // Changed prop value triggers re-render.
    act(() => render(h(Child, { a: 2, b: "x" }), container))
    expect(renders).toBe(2)

    // Removed prop key triggers re-render (`!(key in b)`).
    act(() => render(h(Child, { a: 2 }), container))
    expect(renders).toBe(3)
    expect(container.textContent).toBe("2:none")

    // Custom comparator overrides shallowEqual.
    let customRenders = 0
    const Custom = memo(
      (props: { id: number; label: string }) => {
        customRenders++
        return h("span", null, `${props.id}:${props.label}`)
      },
      (prev, next) => prev.id === next.id,
    )
    act(() => render(h(Custom, { id: 1, label: "first" }), container))
    act(() => render(h(Custom, { id: 1, label: "second" }), container))
    expect(customRenders).toBe(1)
  })
})

test("useSyncExternalStore updates on store change and forces re-render if getSnapshot throws", async () => {
  await inBrowser((container) => {
    let value = "initial"
    let shouldThrow = false
    const listeners = new Set<() => void>()
    const subscribe = (cb: () => void) => {
      listeners.add(cb)
      return () => {
        listeners.delete(cb)
      }
    }
    const getSnapshot = () => {
      if (shouldThrow) throw new Error("snapshot failed")
      return value
    }

    let renders = 0
    function View() {
      renders++
      const current = useSyncExternalStore(subscribe, getSnapshot)
      return h("span", null, current)
    }

    act(() => render(h(View, null), container))
    expect(container.textContent).toBe("initial")
    expect(renders).toBe(1)

    // Store update triggers re-render.
    value = "updated"
    act(() => {
      for (const cb of listeners) cb()
    })
    expect(container.textContent).toBe("updated")
    expect(renders).toBe(2)

    // Throwing getSnapshot inside subscription callback forces an update rather than dropping it.
    shouldThrow = true
    let caught: unknown
    try {
      act(() => {
        for (const cb of listeners) cb()
      })
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(Error)
    expect(renders).toBe(3)
  })
})
