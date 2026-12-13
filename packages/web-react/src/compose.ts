import type { RenderProps } from "@nifrajs/web"
import { createElement, type FunctionComponent, type ReactNode } from "react"
import { RouterContext } from "./router.ts"

// Stable empty params so the provider value's `params` has a fixed reference when a route has none.
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({})

// Stable empty search for the same reason: a render with no search context (or a non-router usage).
const EMPTY_SEARCH: Readonly<Record<string, unknown>> = Object.freeze({})

/**
 * Fold a layout chain (outermost layout → page) into a single React tree: the page
 * (innermost) receives `props` (the loader data); each layout wraps the child via its
 * `children`. Shared by the server adapter (renderToString) and the client (hydrateRoot).
 *
 * The whole tree is wrapped in a {@link RouterContext} provider carrying the matched `params`, the
 * current `path`, the validated `search`, and the client `pending` flag (all threaded through
 * `RenderProps` identically on SSR and client), so the routing hooks
 * (`useParams`/`useLocation`/`useSearch`/`useNavigation`) read the same value on both sides - no
 * hydration mismatch (`pending` is `false` on SSR and on the initial client render).
 * A render with no routing fields (a non-router adapter usage) provides the empty default.
 */
export function compose(chain: readonly unknown[], props: RenderProps): ReactNode {
  const last = chain.length - 1
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route chain entries are React function components erased to unknown by web-core
  const page = chain[last] as FunctionComponent<RenderProps>
  let node: ReactNode = createElement(page, props)
  for (let i = last - 1; i >= 0; i--) {
    // children passed as the 3rd arg (not a `children` prop) - React's canonical form.
    // Each layout receives its own loader data at its own index. Layouts are the chain's leading
    // prefix, so `layoutData[i]` belongs to `chain[i]`; anything past that end (a client-only `_error`
    // boundary marker, the page) reads `undefined` and is unaffected.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route chain entries are React function components erased to unknown by web-core
    const layout = chain[i] as FunctionComponent<{
      data: unknown
      boundaries?: RenderProps["boundaries"]
    }>
    const layoutProps: { data: unknown; boundaries?: RenderProps["boundaries"] } = {
      data: props.layoutData?.[i] ?? null,
    }
    if (props.boundaries !== undefined) layoutProps.boundaries = props.boundaries
    node = createElement(layout, layoutProps, node)
  }
  return withRouterContext(props, node)
}

/** `node` inside the {@link RouterContext} provider for `props`, as {@link compose} wraps the chain. */
export function withRouterContext(props: RenderProps, node: ReactNode): ReactNode {
  return createElement(
    RouterContext.Provider,
    {
      value: {
        params: props.params ?? EMPTY_PARAMS,
        path: props.path ?? "",
        search: props.search ?? EMPTY_SEARCH,
        pending: props.pending ?? false,
        pendingPath: props.pendingPath,
        renderProps: props,
      },
    },
    node,
  )
}
