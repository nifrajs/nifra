import type { RenderProps } from "@nifrajs/web"
import { type ComponentChildren, type ComponentType, createElement, h, type VNode } from "preact"
import { RenderPropsContext, SearchContext } from "./router.ts"

// Frozen empty search so a render with no search context has a stable provider value.
const EMPTY_SEARCH: Readonly<Record<string, unknown>> = Object.freeze({})

// Preact's `createElement` overloads drop a typed `Context.Provider`'s required `value` under
// exactOptionalPropertyTypes (same issue i18n's provider hits); invoke it through a precisely-typed
// factory that states the real `{ value }` + children contract rather than scatter `any`.
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact createElement overloads drop Context.Provider's required value under exactOptionalPropertyTypes
const createSearchProvider = createElement as (
  type: typeof SearchContext.Provider,
  props: { value: Record<string, unknown> },
  children?: ComponentChildren,
) => VNode
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact createElement overloads drop Context.Provider's required value under exactOptionalPropertyTypes
const createPropsProvider = createElement as (
  type: typeof RenderPropsContext.Provider,
  props: { value: RenderProps },
  children?: ComponentChildren,
) => VNode

/**
 * Fold a layout chain (outermost layout → page) into a single Preact tree: the page (innermost)
 * receives `props` (the loader data); each layout wraps the child via its `children` (Preact passes
 * the 3rd `h` arg as `props.children`). The whole tree is wrapped in a {@link SearchContext} provider
 * carrying the validated `search` (threaded through `RenderProps` identically on SSR + client), so
 * `useSearch` reads the same value on both sides - no hydration mismatch. Shared by the server adapter
 * (renderToReadableStream) and the client (hydrate / mountRouter) - the Preact analogue of React's `compose`.
 */
export function compose(chain: readonly unknown[], props: RenderProps): VNode {
  const last = chain.length - 1
  // The chain holds opaque framework components; cast at this plumbing boundary. The page gets the
  // loader props (typed via ComponentType<RenderProps>), then we widen `h`'s VNode<Attributes &
  // RenderProps> to the uniform VNode the fold accumulates into. Preact's VNode<P> is invariant in P
  // under exactOptionalPropertyTypes, so the widen needs the explicit `as VNode` (a comparability
  // cast - Attributes & RenderProps is assignable to {}, so this is not an unsafe coercion).
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route chain entries are Preact components erased to unknown by web-core
  const page = chain[last] as ComponentType<RenderProps>
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact VNode<P> is invariant in P under exactOptionalPropertyTypes; widens to VNode<{}>
  let node: VNode = h(page, props) as VNode
  for (let i = last - 1; i >= 0; i--) {
    // children passed as the 3rd arg - Preact's canonical form (mirrors the React adapter).
    // Each layout receives its own loader data at its own index. Layouts are the chain's leading
    // prefix, so `layoutData[i]` belongs to `chain[i]`; anything past that end (a client-only `_error`
    // boundary marker, the page) reads `undefined` and is unaffected.
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: route chain entries are Preact components erased to unknown by web-core
    const layout = chain[i] as ComponentType<{
      data: unknown
      boundaries?: RenderProps["boundaries"]
    }>
    const layoutProps: { data: unknown; boundaries?: RenderProps["boundaries"] } = {
      data: props.layoutData?.[i] ?? null,
    }
    if (props.boundaries !== undefined) layoutProps.boundaries = props.boundaries
    // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Preact VNode<P> is invariant in P under exactOptionalPropertyTypes; widens to VNode<{}>
    node = h(layout, layoutProps, node) as VNode
  }
  return withRouteContext(props, node)
}

/** `node` inside the search and render-props providers for `props`, as {@link compose} wraps the chain. */
export function withRouteContext(props: RenderProps, node: ComponentChildren): VNode {
  return createSearchProvider(
    SearchContext.Provider,
    { value: props.search ?? EMPTY_SEARCH },
    createPropsProvider(RenderPropsContext.Provider, { value: props }, node),
  )
}
