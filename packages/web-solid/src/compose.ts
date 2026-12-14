import type { RenderProps } from "@nifrajs/web"
import type { JSX } from "@solidjs/web"
import { type Component, createComponent } from "solid-js"
import { RenderPropsContext, SearchContext } from "./router-context.ts"

// Frozen empty search so a render with no search context has a stable provider value.
const EMPTY_SEARCH: Readonly<Record<string, unknown>> = Object.freeze({})

/**
 * Fold a layout chain (outermost layout → page) into a single Solid tree: the page
 * (innermost) receives `props` (the loader data); each layout wraps the child via its
 * `children`. The whole tree is wrapped in a {@link SearchContext} provider carrying an accessor of the
 * validated `search` (threaded through `RenderProps` identically on SSR + client), so `useSearch` reads
 * the same value on both sides - no hydration mismatch. Shared by the server adapter (renderToString) and
 * the client (hydrate).
 */
export function compose(chain: readonly unknown[], props: RenderProps): () => JSX.Element {
  const last = chain.length - 1
  let node: () => JSX.Element = () =>
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: @nifrajs/web passes the page component typed as unknown at chain[last] to stay framework-agnostic.
    createComponent(chain[last] as Component<RenderProps>, props)
  for (let i = last - 1; i >= 0; i--) {
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: @nifrajs/web passes layout components typed as unknown in chain[0..last-1] to stay framework-agnostic.
    const Layout = chain[i] as Component<{ children: JSX.Element }>
    const child = node
    // Each layout receives its own loader data at its own index. Layouts are the chain's leading
    // prefix, so `layoutData[i]` belongs to `chain[i]`; anything past that end (a client-only `_error`
    // boundary marker, the page) reads `undefined` and is unaffected.
    // Read through a getter: on the client `props` are getters over the router snapshot, so a
    // same-route settle that brings new layout data updates the layout in place.
    node = () =>
      createComponent(Layout, {
        get data() {
          return props.layoutData?.[i] ?? null
        },
        get boundaries() {
          return props.boundaries
        },
        children: child(),
      })
  }
  const inner = node
  // The provider `value` is an ACCESSOR reading `props.search` - a getter over the mount's snapshot on
  // the client (so a same-route search change updates in place), a static value on SSR.
  return () =>
    createComponent(SearchContext, {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: props.search is a validated search record (or frozen EMPTY_SEARCH); SearchContext expects Record<string, unknown>.
      value: () => (props.search ?? EMPTY_SEARCH) as Record<string, unknown>,
      get children() {
        return createComponent(RenderPropsContext, {
          value: props,
          get children() {
            return inner()
          },
        })
      },
    })
}
