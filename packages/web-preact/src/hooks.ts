/**
 * Native Preact `useSyncExternalStore` and shallow `memo` built directly on `preact` and
 * `preact/hooks` so the client router, query cache, keep-alive, and fetcher runtime do not pull in
 * `preact/compat` or its global `options` vnode hooks.
 */
import { Component, type FunctionComponent, h, type RenderableProps } from "preact"
import { useEffect, useState } from "preact/hooks"

function shallowEqual(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  for (const key in a) {
    if (key !== "__source" && !(key in b)) return false
  }
  for (const key in b) {
    if (key !== "__source" && !Object.is(a[key], b[key])) return false
  }
  return true
}

/** Lightweight shallow-equality `memo` wrapper without importing `preact/compat`. */
export function memo<P extends object>(
  component: FunctionComponent<P>,
  compare?: (prev: Readonly<P>, next: Readonly<P>) => boolean,
): FunctionComponent<P> {
  function shouldUpdate(this: Component<P>, nextProps: Readonly<P>): boolean {
    if (compare !== undefined) return !compare(this.props, nextProps)
    return !shallowEqual(
      this.props as Record<string, unknown>,
      nextProps as Record<string, unknown>,
    )
  }

  class MemoWrapper extends Component<P> {
    override shouldComponentUpdate(nextProps: Readonly<P>): boolean {
      return shouldUpdate.call(this, nextProps)
    }

    override render(props: RenderableProps<P>) {
      return h(component, props)
    }
  }

  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact renders class components through FunctionComponent-typed wrappers identically.
  return MemoWrapper as unknown as FunctionComponent<P>
}

/** Native `useSyncExternalStore` on `preact/hooks` without importing `preact/compat`. */
export function useSyncExternalStore<T>(
  subscribe: (onStoreChange: () => void) => () => void,
  getSnapshot: () => T,
): T {
  const value = getSnapshot()
  const [{ inst }, forceUpdate] = useState<{ readonly inst: { value: T; getSnapshot: () => T } }>(
    () => ({ inst: { value, getSnapshot } }),
  )
  inst.value = value
  inst.getSnapshot = getSnapshot

  useEffect(() => {
    const check = () => {
      try {
        const next = inst.getSnapshot()
        if (!Object.is(inst.value, next)) {
          inst.value = next
          forceUpdate({ inst })
        }
      } catch {
        forceUpdate({ inst })
      }
    }
    check()
    return subscribe(check)
  }, [subscribe])

  return value
}
