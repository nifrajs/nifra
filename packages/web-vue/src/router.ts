// `import type` + a local re-export, NOT `export type { … } from "@nifrajs/web"`: that form leaves a
// bare `import "@nifrajs/web"` in the output, which pulls the server graph into the browser under
// Vite's dev server. Sourced from the ROOT so the generated `RouteTable` augmentation applies.
import type {
  Blocker,
  BlockerFunction,
  BlockerState,
  NavigateFunction,
  ParamsOfFrom,
  RenderProps,
  RouteFrom,
  SearchOfFrom,
  UIMatch,
} from "@nifrajs/web"
// `/client`, not the root - these are DOM values, and the root's graph carries the
// server, which Vite's dev server evaluates rather than tree-shakes.
import { IDLE_BLOCKER, registerBlocker } from "@nifrajs/web/client"
// Its own subpath, so an app that never calls `useMatches` never bundles it.
import { chainMatches } from "@nifrajs/web/internal/matches-runtime"
import { navigateNow } from "@nifrajs/web/internal/navigate-runtime"
/**
 * `@nifrajs/web-vue/router` - Vue routing bindings over the agnostic `@nifrajs/web` history layer:
 * `useNavigate` (programmatic navigation), `useBlocker` (the unsaved-changes guard), and `useSearch`
 * (the route's typed, validated search, as a reactive ref). Navigation goes through `@nifrajs/web`'s
 * DOM-free bridges (`getBrowserNavigate` / `registerBlocker`, populated by `installHistory`); `useSearch`
 * reads the value `compose` provides on SSR + client mount alike. Imports only `vue`, so it is SSR-safe.
 */
import {
  computed,
  defineComponent,
  inject,
  onScopeDispose,
  provide,
  type Ref,
  type ShallowRef,
  shallowRef,
} from "vue"
import { PAGE_KEY } from "./page-visibility.ts"
import { PROPS_KEY, SEARCH_KEY } from "./route-context.ts"

export { href, rawHref } from "@nifrajs/web/client"
export { onPageHide, onPageShow, usePageVisibility } from "./page-visibility.ts"
export type { RouteSlotController } from "./route-slot.ts"
export { RouteSlot, useRouteSlot } from "./route-slot.ts"
export type { Blocker, BlockerFunction, BlockerState, NavigateFunction, UIMatch }

// Frozen empty search + a stable fallback ref for a `useSearch` used outside a nifra route tree.
const EMPTY_SEARCH: Readonly<Record<string, unknown>> = Object.freeze({})
const EMPTY_SEARCH_REF: Ref<Record<string, unknown>> = shallowRef(EMPTY_SEARCH)

/**
 * Provides `useSearch`'s value to its subtree. It `provide`s a `computed` view of its `value` prop,
 * so as the mount re-renders with each navigation's search the injected ref updates reactively (setup
 * runs once, but the computed keeps tracking the prop). Renders its default slot. `compose` provides the
 * same key through its single route-context component.
 */
export const SearchProvider = defineComponent({
  name: "NifraSearchProvider",
  props: { value: { type: Object, required: true } },
  setup(props, { slots }) {
    provide(
      SEARCH_KEY,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue Object prop provides the search record object from compose()
      computed(() => (props.value ?? EMPTY_SEARCH) as Record<string, unknown>),
    )
    return () => slots.default?.()
  },
})

/** Provides {@link useMatches}' render props to its subtree: a `computed` view of its `value` prop, so
 * the injected ref follows each navigation's props. Renders its default slot. `compose` provides the
 * same key through its single route-context component. */
export const RenderPropsProvider = defineComponent({
  name: "NifraRenderPropsProvider",
  props: { value: { type: Object, required: true } },
  setup(props, { slots }) {
    provide(
      PROPS_KEY,
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: Vue Object prop provides the RenderProps object from compose()
      computed(() => props.value as RenderProps),
    )
    return () => slots.default?.()
  },
})

const NO_MATCHES: readonly UIMatch[] = Object.freeze([])

/**
 * The rendered chain - each layout, then the page - with the URL prefix, params and loader data each
 * one owns, plus its `handle` export, as a reactive ref. The same list on the server render and the
 * client mount, so a layout can render breadcrumbs from its children's `handle`s without a hydration
 * mismatch.
 *
 * ```vue
 * // page: export const handle = { crumb: "Settings" } (a plain <script> block)
 * const matches = useMatches()
 * const crumbs = computed(() => matches.value.flatMap((m) => (m.handle as { crumb?: string } | undefined)?.crumb ?? []))
 * ```
 */
export function useMatches(): Readonly<Ref<readonly UIMatch[]>> {
  const props = inject(PROPS_KEY, undefined)
  return computed(() => (props === undefined ? NO_MATCHES : chainMatches(props.value)))
}

// Frozen empty params for a `useParams` used outside a nifra route tree.
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({})

/**
 * The matched route's decoded path params as a reactive ref, typed from the generated route table:
 * `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the
 * compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile
 * error. SSR-correct: the same value on the server render and the client mount.
 *
 * ```vue
 * const params = useParams("/users/:id") // Ref<{ id: string }>
 * // template: {{ params.id }}
 * ```
 */
export function useParams<K extends RouteFrom>(from: K): Readonly<Ref<ParamsOfFrom<K>>>
export function useParams(): unknown {
  const props = inject(PROPS_KEY, undefined)
  return computed(() => props?.value.params ?? EMPTY_PARAMS)
}

/**
 * The route's validated search params as a reactive ref - the SAME value the loader received as `ctx.search`,
 * typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output.
 * The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern
 * the table does not hold is a compile error. SSR-correct: the value is derived from the URL identically
 * on the server and on each client navigation, so a value rendered from it doesn't flash on hydration.
 * Hostile input already failed closed to the schema's defaults at match time.
 *
 * ```vue
 * const search = useSearch("/reports") // Ref<{ page: number }>
 * // template: {{ search.page }}
 * ```
 */
export function useSearch<K extends RouteFrom>(from: K): Readonly<Ref<SearchOfFrom<K>>>
export function useSearch(): unknown {
  return inject(SEARCH_KEY, EMPTY_SEARCH_REF)
}

/** Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta).
 * Resolves the browser navigate at call time, so it works as soon as `installHistory` has run and no-ops
 * before then / on the server. */
export function useNavigate(): NavigateFunction {
  return navigateNow
}

/**
 * Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors
 * react-router's `useBlocker`: pass a boolean or a `({ currentLocation, nextLocation }) => boolean`
 * predicate, and get back a reactive {@link Blocker} ref. When a navigation (an anchor click,
 * `useNavigate`, or a browser back/forward) is intercepted, `blocker.value.state` becomes `"blocked"`
 * and `proceed`/`reset` go live - render a dialog and call `proceed()` to continue or `reset()` to stay.
 * It also arms the browser's native "Leave site?" prompt on tab close / reload. Idle on the server,
 * before hydration, and while a `keepAlive` page is hidden.
 *
 * `setup` runs once, so to track a CHANGING flag pass a function - `useBlocker(() => form.isDirty)` -
 * not a bare `ref` (which would be truthy and always block). A constant boolean is fine as-is.
 */
export function useBlocker(shouldBlock: boolean | BlockerFunction): Readonly<ShallowRef<Blocker>> {
  const blocker = shallowRef<Blocker>(IDLE_BLOCKER)
  const page = inject(PAGE_KEY, undefined)
  const unregister = registerBlocker(
    (args) =>
      page?.hidden.value !== true &&
      (typeof shouldBlock === "function" ? shouldBlock(args) : shouldBlock),
    (next) => {
      blocker.value = next
    },
  )
  onScopeDispose(unregister)
  return blocker
}
