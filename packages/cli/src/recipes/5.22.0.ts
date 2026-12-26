import type { UpgradeRecipe } from "./index.ts"

/**
 * Upgrade recipe for Nifra 5.22.
 *
 * No import or dependency moves and no source rewrites: whether an app wants method overrides is its
 * own call, and the context type a `getContext()` caller needs is the app's to name.
 */
export const recipe: UpgradeRecipe = {
  version: "5.22.0",
  pins: [
    { match: "@nifrajs/", to: "5.22.0" },
    { match: "create-nifra", to: "5.22.0" },
    { match: "nifra", to: "5.22.0" },
  ],
  importMoves: [],
  sourceRewrites: [],
  affects: [
    "@nifrajs/core",
    "@nifrajs/edge",
    "@nifrajs/kit",
    "@nifrajs/middleware",
    "@nifrajs/node-engine",
    "@nifrajs/node-uws",
    "@nifrajs/proxy",
    "@nifrajs/web",
    "@nifrajs/web-blood",
    "@nifrajs/web-rust",
  ],
  notes: [
    "A method-override header (`x-http-method-override`, `x-method-override`, `x-http-method`) with a value, on any method but `GET` and `HEAD`, is now refused with `400 method_override_not_allowed`. To accept overrides, install `methodOverride()`; to only turn the check off, set `rejectMethodOverride: false`.",
    "`@nifrajs/proxy` no longer forwards the method-override headers upstream. Give an upstream that needs one a fixed value through the `headers` option.",
    "On `@nifrajs/edge/full`, a `beforeHandler()` hook such as the `idempotency` replay now runs after guards registered later.",
    "`getContext()` and `tryGetContext()` default to `PortableContext`. Code that reads `json`, `set`, `cookies` or another core member through them names the type: `getContext<Context>()`.",
    "`@nifrajs/kit/router` no longer exports `matchNode`, and `RouteNode` has a new shape.",
    "`@nifrajs/web`: a visitor change empties everything the query layer holds, finished mutations included.",
    "A `@nifrajs/web-blood` or `@nifrajs/web-rust` guest without `scratch_ptr` receives input and change events as `on_str_evt(event, handler, ptr, len)`.",
    "The `@nifrajs/node-engine` epoll transport orders connections by CPU only with `NIFRA_EPOLL_CPU_ORDER=1`.",
  ],
}
