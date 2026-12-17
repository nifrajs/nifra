import {
  type BoundaryRegistration,
  type BoundaryStates,
  resolveStaticBoundaries,
  type ShellCtx,
} from "../boundary.ts"
import { type Deferred, ndjsonStream, prepareDeferred } from "../deferred.ts"
import { routeTags } from "../isr.ts"
import type { RouteEntry, RouteModule } from "../manifest.ts"
import { searchOfChain } from "../search.ts"
import { constantScriptBodies } from "./head-merge.ts"
import type { LiveEnvelope } from "./live-contract.ts"
import type { ExecutionBase } from "./page-execution-base.ts"
import {
  boundaryFor,
  matchChainOf,
  pathOf,
  resolveChainAndHead,
  searchChainOf,
  serverLeafOf,
  settledLayouts,
} from "./page-execution-helpers.ts"
import {
  type DocumentInput,
  type LayoutChainSource,
  type PageResponse,
  type PageRouteContext,
  swapSlotOf,
} from "./page-execution-shared.ts"
import type { StatusRenderer } from "./page-status.ts"
import { isHole, type PprRequest } from "./ppr/contract.ts"
import { activePrerenderExchanges, prerenderExchanges } from "./prerender-capture.ts"
import {
  isControlFlow,
  type LoadedLayoutModules,
  type RenderAssemblyCache,
  renderPageResult,
  withDuplicateInstanceHint,
} from "./render-document.ts"
import { originFor, urlPartsFor } from "./request-url.ts"
import { DATA_RESPONSE_HEADERS } from "./response-controls.ts"
import { measureRoutePhase, type RouteTiming } from "./route-timing.ts"
import { isStatusSignal } from "./status-page.ts"

export function createDocumentRenderer<Env = unknown>(
  base: ExecutionBase<Env>,
  status: StatusRenderer<Env>,
  progressiveActionData: WeakMap<Request, unknown>,
) {
  const { options } = base
  const {
    adapter,
    cacheModules,
    clientEntry,
    api,
    appDocumentOptions,
    i18n,
    localeFor,
    localeOption,
    keepTable,
    slotsFor,
    preloadOf,
    resolveNonce,
    stylesOf,
    deferredLogOf,
  } = base
  const { renderError, renderStatusSignal, reportLoaderError } = status

  const navigationData = (
    req: Request,
    data: unknown,
    layoutData: readonly unknown[] | undefined,
    layoutRetained: readonly number[],
    boundaryStates: BoundaryStates | undefined,
    serverComponents: import("../server-components/types.ts").ComponentState | undefined,
    live: LiveEnvelope | Deferred<LiveEnvelope> | undefined,
  ): Response => {
    const pageSplit = prepareDeferred(data)
    if (
      pageSplit.deferred.length === 0 &&
      layoutData === undefined &&
      boundaryStates === undefined &&
      serverComponents === undefined &&
      live === undefined
    ) {
      return Response.json(pageSplit.forClient ?? null, { headers: DATA_RESPONSE_HEADERS })
    }
    const layoutSplits: Array<ReturnType<typeof prepareDeferred>> = []
    let offset = pageSplit.deferred.length
    for (const entry of layoutData ?? []) {
      const split = prepareDeferred(entry, offset)
      layoutSplits.push(split)
      offset += split.deferred.length
    }
    const deferred = [...pageSplit.deferred, ...layoutSplits.flatMap((split) => split.deferred)]
    const boundarySplit =
      boundaryStates === undefined ? undefined : prepareDeferred(boundaryStates, deferred.length)
    const allDeferred = [
      ...deferred,
      ...(boundarySplit === undefined ? [] : boundarySplit.deferred),
    ]
    // Deferred when holes run: their owners are known only once the last one settles.
    const liveSplit = live === undefined ? undefined : prepareDeferred(live, allDeferred.length)
    if (liveSplit !== undefined) allDeferred.push(...liveSplit.deferred)
    const payload =
      layoutData === undefined &&
      boundarySplit === undefined &&
      serverComponents === undefined &&
      live === undefined
        ? pageSplit.forClient
        : (() => {
            const obj: {
              live?: unknown
              serverComponents?: import("../server-components/types.ts").ComponentState
              boundaries?: unknown
              v: 1
              data: unknown
              layoutData: unknown[]
              retained: readonly number[]
            } = {
              v: 1 as const,
              data: pageSplit.forClient,
              layoutData: layoutSplits.map((split) => split.forClient),
              retained: layoutRetained,
            }
            if (!(boundarySplit === undefined)) obj.boundaries = boundarySplit.forClient
            if (!(serverComponents === undefined)) obj.serverComponents = serverComponents
            if (!(liveSplit === undefined)) obj.live = liveSplit.forClient
            return obj
          })()
    if (allDeferred.length === 0) {
      return Response.json(payload ?? null, { headers: DATA_RESPONSE_HEADERS })
    }
    return new Response(
      ndjsonStream(payload, allDeferred, undefined, req.signal, deferredLogOf(req)),
      {
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          ...DATA_RESPONSE_HEADERS,
        },
      },
    )
  }

  const handleDataOrDocument = (
    req: Request,
    isData: boolean,
    env: Env,
    route: RouteEntry,
    params: Readonly<Record<string, string>>,
    mod: RouteModule,
    data: unknown,
    layoutData: readonly unknown[] | undefined,
    layoutModules: LoadedLayoutModules,
    layoutRetained: readonly number[],
    boundaryStates: BoundaryStates | undefined,
    assemblyCache: RenderAssemblyCache | undefined,
    responseHeaders: Record<string, string> | undefined,
    personalized: boolean,
    serverComponents?: import("../server-components/types.ts").ComponentState,
    live?: LiveEnvelope | Deferred<LiveEnvelope>,
    liveSeed?: LiveEnvelope,
    timing?: RouteTiming,
  ): PageResponse | Promise<PageResponse> => {
    // Every layout loader settled before the page rendered, so a status or error page can reuse them.
    const settled: LayoutChainSource = async (_page, count) =>
      settledLayouts(layoutModules, layoutData, count)
    if (isStatusSignal(data)) return renderStatusSignal(req, env, data, personalized, settled)
    if (isControlFlow(data)) return data
    if (isData) {
      return timing === undefined
        ? navigationData(
            req,
            data,
            layoutData,
            layoutRetained,
            boundaryStates,
            serverComponents,
            live,
          )
        : measureRoutePhase(timing, "serialization", () =>
            navigationData(
              req,
              data,
              layoutData,
              layoutRetained,
              boundaryStates,
              serverComponents,
              live,
            ),
          )
    }

    if (
      activePrerenderExchanges > 0 &&
      options.capturePrerenderData &&
      mod.prerenderData === "reuse" &&
      !personalized &&
      responseHeaders === undefined &&
      layoutData === undefined &&
      boundaryStates === undefined &&
      (route.middlewareIds?.length ?? 0) === 0
    ) {
      const exchange = prerenderExchanges.get(req)
      if (exchange?.routeId === route.id && "capture" in exchange) {
        try {
          const split = prepareDeferred(data)
          if (split.deferred.length === 0) {
            exchange.capture(
              Response.json(split.forClient ?? null, { headers: DATA_RESPONSE_HEADERS }),
            )
          }
        } catch {
          // The original data request owns its own error handling if serialization fails.
        }
      }
    }

    const handleRenderError = (
      err: unknown,
      nonce: string | undefined,
    ): PageResponse | Promise<PageResponse> => {
      if (isStatusSignal(err)) return renderStatusSignal(req, env, err, personalized, settled)
      if (isControlFlow(err)) throw err
      reportLoaderError(route, req, { ...params }, err)
      const errorId = boundaryFor(route, err)
      if (errorId === undefined) throw err
      options.logBoundaryError?.(err, req)
      return renderError(
        req,
        route,
        errorId,
        withDuplicateInstanceHint(err),
        personalized,
        nonce,
        settled,
      )
    }

    const renderWithNonce = (nonce: string | undefined): PageResponse | Promise<PageResponse> => {
      const { chain, head } = resolveChainAndHead(
        layoutModules,
        layoutData,
        mod,
        (() => {
          const obj: {
            nonce?: string
            data: unknown
            pageData: unknown
            params: Readonly<Record<string, string>>
            origin: string
          } = {
            data,
            pageData: data,
            params,
            origin: originFor(req),
          }
          if (!(nonce === undefined)) obj.nonce = nonce
          return obj
        })(),
        serverLeafOf(route, mod),
      )
      try {
        // Optional fields are assigned, not spread in: a conditional spread per field cost every
        // document request about 1us on Bun.
        const page: DocumentInput = {
          adapter,
          chain,
          data,
          head,
          clientEntry,
          routeId: route.id,
          params,
          path: pathOf(req),
          search: searchChainOf(layoutModules, mod, req, cacheModules),
          matchChain: matchChainOf(route.layoutIds, layoutModules, route.id, mod),
          hydrate: mod.hydrate !== false,
          signal: req.signal,
          logError: deferredLogOf(req),
          ...preloadOf(route.id),
          ...stylesOf(route.id),
          ...appDocumentOptions,
          ...localeOption(req),
        }
        if (serverComponents !== undefined) page.serverComponents = serverComponents
        if (liveSeed?.grant !== undefined) page.live = liveSeed
        if (progressiveActionData.has(req)) page.actionData = progressiveActionData.get(req)
        const swapSlot = swapSlotOf(req)
        if (swapSlot !== undefined) page.swapSlot = swapSlot
        if (keepTable !== undefined) Object.assign(page, slotsFor(route.layoutIds, route.id))
        if (layoutData !== undefined) page.layoutData = layoutData
        if (boundaryStates !== undefined) page.boundaries = boundaryStates
        if (responseHeaders !== undefined) page.headers = responseHeaders
        // A response that sets a cookie is one visitor's: it never advertises ISR freshness.
        if (!personalized && options.cacheChannel?.enabled === true) {
          if (mod.revalidate !== undefined) page.revalidate = mod.revalidate
          if (mod.revalidateTags !== undefined) {
            page.revalidateTags = routeTags(
              mod.revalidateTags,
              { params, url: new URL(req.url) },
              route.id,
            )
          }
        }
        if (mod.islandScripts !== undefined)
          Object.assign(page, { islandScripts: mod.islandScripts })
        if (nonce !== undefined) page.nonce = nonce
        if (assemblyCache !== undefined) page.assemblyCache = assemblyCache
        if (timing !== undefined) page.timing = timing
        const rendered = renderPageResult(page)
        return rendered instanceof Promise
          ? rendered.catch((err) => handleRenderError(err, nonce))
          : rendered
      } catch (err) {
        return handleRenderError(err, nonce)
      }
    }

    if (options.nonce === undefined) return renderWithNonce(undefined)
    const nonce = resolveNonce(req, env)
    return typeof nonce === "string" || nonce === undefined
      ? renderWithNonce(nonce)
      : Promise.resolve(nonce).then(renderWithNonce)
  }

  const pprRequestFor = (
    c: PageRouteContext<Env>,
    route: RouteEntry,
    mod: RouteModule,
    layouts: LoadedLayoutModules,
    boundaries: readonly BoundaryRegistration[],
    shellLoader: NonNullable<RouteModule["shellLoader"]>,
    requestApi: unknown,
    draft: boolean,
    search: Record<string, unknown>,
  ): PprRequest => {
    const path = urlPartsFor(c.req).pathname
    const locale = i18n?.localeOf(path)
    const params = c.params
    const shellOrigin = options.ppr?.origin
    const variations =
      options.ppr?.variationsOf(mod.shellVariations, urlPartsFor(c.req).search) ?? {}
    const shellSearch = options.ppr?.variationQuery(variations) ?? ""
    // What a shared entry's tags read: its key's parts, never the Host or an undeclared query, which
    // the first visitor of a key could set so a later purge misses the entry.
    const shellUrl = (): URL => {
      const url = new URL(shellOrigin ?? "http://shell.invalid")
      url.pathname = path
      url.search = shellSearch
      return url
    }
    // The unbound `api`: a shell is built for every visitor, so no visitor's platform reaches it.
    const shellContext: Omit<ShellCtx, "signal"> =
      shellOrigin === undefined
        ? { phase: "shell", params, locale, variations, api }
        : { phase: "shell", params, locale, variations, api, origin: shellOrigin }
    // A Host header is the client's to choose, so a shared shell's meta gets the configured origin.
    const shellMetaArgs = (shellData: unknown) => ({
      data: shellData,
      pageData: shellData,
      params,
      origin: shellOrigin ?? "",
    })
    // The only place a shell's head is resolved: the render and the header of a shell read back from a
    // shared store both go through it, so they cannot disagree about what the head is.
    const shellHeadOf = (shellData: unknown) =>
      resolveChainAndHead(
        layouts,
        undefined,
        mod,
        shellMetaArgs(shellData),
        serverLeafOf(route, mod),
      )
    return {
      routeId: route.id,
      path,
      locale,
      variations,
      request: c.req,
      holes: boundaries.filter(isHole),
      holeContext: { request: c.req, params, api: requestApi, env: c.env, draft, search },
      shellContext,
      revalidate: mod.revalidate,
      waitUntil: c.waitUntil,
      tags: () =>
        mod.revalidateTags === undefined
          ? []
          : routeTags(mod.revalidateTags, { params, url: shellUrl() }, route.id),
      holeTags: (hole) =>
        hole.revalidateTags === undefined
          ? []
          : routeTags(hole.revalidateTags, { params, url: shellUrl() }, `${route.id}#${hole.name}`),
      loadShell: async (signal) => shellLoader({ ...shellContext, signal }),
      constantScripts: (shellData) =>
        resolveChainAndHead(
          layouts,
          undefined,
          mod,
          shellMetaArgs(shellData),
        ).head.constantScript?.map((script) => script.content) ?? [],
      renderShellDocument: async (shellData, states) => {
        // Static and intercepting boundaries both need a state in the document; a hole's comes from `states`.
        const statics = boundaries.some((boundary) => !isHole(boundary))
          ? await resolveStaticBoundaries(
              boundaries,
              { phase: "build" },
              options.staticBoundaryCache,
            )
          : undefined
        const { chain, head } = shellHeadOf(shellData)
        // Nothing here reads the request beyond its pathname: no origin, search, nonce or headers.
        const page: {
          slots?: readonly number[]
          locale?: import("../render-seam.ts").PageLocale
          locales?: import("../render-seam.ts").PageLocales
          title?: string
          csp?: import("../csp.ts").CspPolicy
          copyChunks?: Readonly<Record<string, string>>
          prerenderedPaths?: readonly string[]
          prerenderedListUrl?: string
          styles?: readonly string[]
          cssLoading?: import("../css-contract.ts").CssLoadingMode
          preload?: readonly string[]
          adapter: import("../render-seam.ts").RenderAdapter
          chain: unknown[]
          data: unknown
          head: import("../manifest.ts").Meta
          clientEntry: string
          routeId: string
          params: Record<string, string>
          path: string
          search: Record<string, unknown>
          matchChain: import("../render-seam.ts").MatchChain
          hydrate: boolean
          boundaries: { [x: string]: import("../boundary.ts").BoundaryState }
        } = {
          adapter,
          chain,
          data: shellData,
          head,
          clientEntry,
          routeId: route.id,
          params,
          path,
          search: searchOfChain(
            [...layouts.map((m) => m.searchSchema), mod.searchSchema],
            shellSearch === "" ? "" : `?${shellSearch}`,
          ),
          matchChain: matchChainOf(route.layoutIds, layouts, route.id, mod),
          hydrate: mod.hydrate !== false,
          boundaries: { ...statics, ...states },
          ...preloadOf(route.id),
          ...stylesOf(route.id),
          ...appDocumentOptions,
          ...slotsFor(route.layoutIds, route.id),
        }
        if (!(locale === undefined)) Object.assign(page, localeFor(locale))
        if (mod.islandScripts !== undefined)
          Object.assign(page, { islandScripts: mod.islandScripts })
        const result = await renderPageResult(page)
        // A buffered page hands over its string: a Response round trip to read it back cost more.
        const rendered = result.toNodeBody?.() ?? result.toResponse()
        if (rendered.status !== 200) {
          throw new Error(
            `[nifra/web] ppr: the shell of "${route.id}" rendered status ${rendered.status}`,
          )
        }
        const html =
          rendered instanceof Response
            ? await rendered.text()
            : typeof rendered.body === "string"
              ? rendered.body
              : new TextDecoder().decode(rendered.body)
        return { html, constantScripts: constantScriptBodies(head) }
      },
    }
  }

  return { handleDataOrDocument, pprRequestFor }
}

export type DocumentRenderer<Env = unknown> = ReturnType<typeof createDocumentRenderer<Env>>
