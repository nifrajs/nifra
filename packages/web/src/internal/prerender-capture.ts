interface PrerenderCapture {
  readonly routeId: string
  capture(response: Response): void
}
interface PrerenderReplay {
  readonly routeId: string
  readonly response: Response
}

// A wrapper can route HTML and data requests differently. Reuse belongs to the original web app.
export const prerenderCompanionApps = new WeakMap<object, unknown>()

// Only synthetic build requests can opt in. The data GET still runs the normal app lifecycle.
export const prerenderExchanges = new WeakMap<Request, PrerenderCapture | PrerenderReplay>()
export let activePrerenderExchanges = 0

export async function fetchPrerenderExchange(
  app: { fetch(request: Request): Response | Promise<Response> },
  req: Request,
  exchange: PrerenderCapture | PrerenderReplay,
): Promise<Response> {
  activePrerenderExchanges++
  prerenderExchanges.set(req, exchange)
  try {
    return await app.fetch(req)
  } finally {
    prerenderExchanges.delete(req)
    activePrerenderExchanges--
  }
}
