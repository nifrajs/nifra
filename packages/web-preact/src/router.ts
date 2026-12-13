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
 * `@nifrajs/web-preact/router` - Preact routing bindings over the agnostic `@nifrajs/web` history layer:
 * `useNavigate` (programmatic navigation), `useBlocker` (the unsaved-changes guard), and `useSearch`
 * (the route's typed, validated search). Navigation goes through `@nifrajs/web`'s DOM-free bridges
 * (`getBrowserNavigate` / `registerBlocker`, populated by `installHistory`); `useSearch` reads the value
 * `compose` provides on SSR + client mount alike. Client-safe (no `preact-render-to-string`). No JSX.
 */
import { createContext } from "preact"
import { useContext, useEffect, useMemo, useRef, useState } from "preact/hooks"
import { usePageVisibility } from "./page-visibility.ts"

export { href, rawHref } from "@nifrajs/web/client"
export { onPageHide, onPageShow, usePageVisibility } from "./page-visibility.ts"
export type { RouteSlotController, RouteSlotProps } from "./route-slot.ts"
export { RouteSlot, useRouteSlot } from "./route-slot.ts"
export type { Blocker, BlockerFunction, BlockerState, NavigateFunction, UIMatch }

// Frozen empty search so the default context value has a stable reference.
const EMPTY_SEARCH: Readonly<Record<string, unknown>> = Object.freeze({})

/** The current route's validated search, provided by `compose` on SSR + client mount alike (derived from
 * the URL via the shared `searchOfChain`). `{}` outside a nifra route tree. Read via {@link useSearch}.
 *
 * A `globalThis` singleton: in dev this module is evaluated twice in one process (the app's server
 * code under Bun provides; route modules through Vite's SSR runner read), and Preact matches provider
 * to reader by context object identity - two `createContext` results make `useSearch` SSR-render its
 * empty default in dev. */
const SEARCH_CONTEXT_SLOT = Symbol.for("nifra.web-preact.search-context")
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: store shared Preact search context on globalThis under a package-private symbol
const searchContextSlot = globalThis as {
  [SEARCH_CONTEXT_SLOT]?: ReturnType<typeof createContext<Record<string, unknown>>>
}
export const SearchContext =
  searchContextSlot[SEARCH_CONTEXT_SLOT] ?? createContext<Record<string, unknown>>(EMPTY_SEARCH)
searchContextSlot[SEARCH_CONTEXT_SLOT] = SearchContext

/** The props `compose` rendered the chain with - what {@link useMatches} reads. A `globalThis`
 * singleton for the same reason as {@link SearchContext}. */
const PROPS_CONTEXT_SLOT = Symbol.for("nifra.web-preact.props-context")
// biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: store shared Preact props context on globalThis under a package-private symbol
const propsContextSlot = globalThis as {
  [PROPS_CONTEXT_SLOT]?: ReturnType<typeof createContext<RenderProps | undefined>>
}
export const RenderPropsContext =
  propsContextSlot[PROPS_CONTEXT_SLOT] ?? createContext<RenderProps | undefined>(undefined)
propsContextSlot[PROPS_CONTEXT_SLOT] = RenderPropsContext

const NO_MATCHES: readonly UIMatch[] = Object.freeze([])

/**
 * The rendered chain - each layout, then the page - with the URL prefix, params and loader data each
 * one owns, plus its `handle` export. The same list on the server render and the client mount, so a
 * layout can render breadcrumbs from its children's `handle`s without a hydration mismatch.
 *
 * ```tsx
 * export const handle = { crumb: "Settings" }
 * const crumbs = useMatches().flatMap((m) => (m.handle as { crumb?: string } | undefined)?.crumb ?? [])
 * ```
 */
export function useMatches(): readonly UIMatch[] {
  const props = useContext(RenderPropsContext)
  return useMemo(() => (props === undefined ? NO_MATCHES : chainMatches(props)), [props])
}

// Frozen empty params so a `useParams` outside a nifra route tree has a stable reference.
const EMPTY_PARAMS: Readonly<Record<string, string>> = Object.freeze({})

/**
 * The matched route's decoded path params, typed from the generated route table:
 * `useParams("/users/:id")` is `{ readonly id: string }`. The argument only names the route for the
 * compiler (nothing is read from it at runtime), and a pattern the table does not hold is a compile
 * error. SSR-correct: the same value on the server render and the client mount.
 *
 * ```tsx
 * const { id } = useParams("/users/:id") // id: string
 * ```
 */
export function useParams<K extends RouteFrom>(from: K): ParamsOfFrom<K>
export function useParams(): unknown {
  return useContext(RenderPropsContext)?.params ?? EMPTY_PARAMS
}

/**
 * The route's validated search params - the SAME value the loader received as `ctx.search`,
 * typed from the generated route table: `useSearch("/reports")` is that route's `searchSchema` output.
 * The argument only names the route for the compiler (nothing is read from it at runtime), and a pattern
 * the table does not hold is a compile error. SSR-correct: the value is derived from the URL identically
 * on the server and on each client navigation, so a value rendered from it doesn't flash on hydration.
 * Hostile input already failed closed to the schema's defaults at match time.
 *
 * ```tsx
 * const { page } = useSearch("/reports") // page: number
 * ```
 */
export function useSearch<K extends RouteFrom>(from: K): SearchOfFrom<K>
export function useSearch(): unknown {
  return useContext(SearchContext)
}

/** Get the {@link NavigateFunction} (an `Href` from `href()` or `rawHref()`, or a history delta).
 * Stable across renders; resolves the browser navigate at call time, so it works as soon as
 * `installHistory` has run and no-ops before then / on the server. */
export function useNavigate(): NavigateFunction {
  return navigateNow
}

/**
 * Guard navigation away from a page with unsaved work, confirming with your OWN async UI. Mirrors
 * react-router's `useBlocker`: pass a boolean (`useBlocker(isDirty)`) or a predicate
 * `({ currentLocation, nextLocation }) => boolean`, and get back a {@link Blocker}. When a navigation
 * (an anchor click, `useNavigate`, or a browser back/forward) is intercepted, `blocker.state` becomes
 * `"blocked"` and `proceed`/`reset` go live - render a dialog and call `proceed()` to continue or
 * `reset()` to stay put. It also arms the browser's native "Leave site?" prompt on tab close / reload.
 * Idle (never blocks) on the server, before hydration, and while a `keepAlive` page is hidden.
 */
export function useBlocker(shouldBlock: boolean | BlockerFunction): Blocker {
  const [blocker, setBlocker] = useState<Blocker>(IDLE_BLOCKER)
  // Track the latest predicate in a ref (updated every render) so the single registration always sees
  // current component state without re-registering (which would drop an open prompt).
  const shouldBlockRef = useRef(shouldBlock)
  shouldBlockRef.current = shouldBlock
  const visibleRef = useRef(true)
  visibleRef.current = usePageVisibility()
  useEffect(
    () =>
      registerBlocker((args) => {
        if (!visibleRef.current) return false
        const current = shouldBlockRef.current
        return typeof current === "function" ? current(args) : current
      }, setBlocker),
    [],
  )
  return blocker
}
