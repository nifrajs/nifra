import type { UpgradeRecipe } from "./index.ts"

/**
 * Upgrade recipe for Nifra 5.20.
 *
 * No import or dependency moves and no source rewrites. Each note names a behaviour or an option an
 * app can observe.
 */
export const recipe: UpgradeRecipe = {
  version: "5.20.0",
  pins: [
    { match: "@nifrajs/", to: "5.20.0" },
    { match: "create-nifra", to: "5.20.0" },
    { match: "nifra", to: "5.20.0" },
  ],
  importMoves: [],
  sourceRewrites: [],
  affects: [
    "@nifrajs/cli",
    "@nifrajs/client",
    "@nifrajs/core",
    "@nifrajs/edge",
    "@nifrajs/kit",
    "@nifrajs/node-engine",
    "@nifrajs/web",
  ],
  notes: [
    "`@nifrajs/core` builds its server on the new `@nifrajs/kit`, the request boundary it shares with `@nifrajs/edge`. The public API and subpath exports are unchanged.",
    "`signCookie(name, value, secret)` and `unsignCookie(name, signed, secret)` sign a cookie value together with its name, so a value signed for one cookie does not verify as another that shares the secret. `signValue` and `unsignValue` are unchanged.",
    "The typed client infers path parameters, body inputs and response data from typed edge route chains.",
    "`@nifrajs/node-engine` creates `req.signal` when it is first read and passes request headers across as one string. A buffered request body is copied into the `Request` when first read. `engine.eagerRequestSignal: true` connects each request to its connection as it is built, so a `Request` made with `new Request(req)` aborts when the client leaves; it is off by default.",
    "A route or layout `meta` can declare `constantScript: [{ content }]`, an inline script with a fixed body such as a theme bootstrap. It carries no nonce, and the `createCspPolicy` header lists its sha256. A body that would close the element or a policy holding more than 32 distinct bodies is refused.",
    "`nifra browse` and the `nifra_browse` MCP tool run `goto`, `tap`, `fill`, `press` and `expect` steps in a real browser against a built app and report browser and server errors. A generated `AGENTS.md` names `nifra_run` and `nifra_render` in its MCP section.",
  ],
}
