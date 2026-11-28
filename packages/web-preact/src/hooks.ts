/**
 * Native Preact `useSyncExternalStore` and shallow `memo` built directly on `preact` and
 * `preact/hooks` so the client router, query cache, keep-alive, and fetcher runtime do not pull in
 * `preact/compat` or its global `options` vnode hooks.
 */
import {
  Component,
  type ComponentClass,
  type FunctionComponent,
  h,
  type RenderableProps,
} from "preact"
import { useEffect, useState } from "preact/hooks"

function shallowEqual<P extends object>(a: Readonly<P>, b: Readonly<P>): boolean {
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
): ComponentClass<P> {
  return class MemoWrapper extends Component<P> {
    override shouldComponentUpdate(nextProps: Readonly<P>): boolean {
      return !(compare ?? shallowEqual)(this.props, nextProps)
    }

    override render(props: RenderableProps<P>) {
      return h(component, props)
    }
  }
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
