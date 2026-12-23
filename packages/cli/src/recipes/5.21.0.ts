import type { UpgradeRecipe } from "./index.ts"

/**
 * Upgrade recipe for Nifra 5.21.
 *
 * No import or dependency moves and no source rewrites: the new compile errors point at bodies that
 * disagree with their declared schema, and which side is wrong is the app's call. A script that ran
 * `nifra verify` for the feedback plan has to name the checks it wants, which is the app's call too.
 */
export const recipe: UpgradeRecipe = {
  version: "5.21.0",
  pins: [
    { match: "@nifrajs/", to: "5.21.0" },
    { match: "create-nifra", to: "5.21.0" },
    { match: "nifra", to: "5.21.0" },
  ],
  importMoves: [],
  sourceRewrites: [],
  affects: [
    "@nifrajs/cli",
    "@nifrajs/client",
    "@nifrajs/core",
    "@nifrajs/kit",
    "@nifrajs/middleware",
    "@nifrajs/node-engine",
    "@nifrajs/schema",
    "@nifrajs/web",
    "@nifrajs/web-rust",
  ],
  notes: [
    "`nifra verify` and the `nifra_verify` MCP tool now run L5 formal verification. They no longer run your package scripts: call those scripts directly, or use `nifra verify --release` for the release plan.",
    '`cors()` throws for an `origin` array that contains `"*"` when `credentials: true`. List the allowed origins.',
    "The `@nifrajs/web-rust` DOM bridge throws `RangeError` on out-of-bounds memory, unknown ids and oversized counts, and rejects initial props that are not JSON-serializable or exceed `maxPropsBytes` (256 KiB by default).",
    "Replies built with `c.json(body, status)` carry their status and body to the typed client. A route that answers only with `c.json` types `data` as that body; it was `never`.",
    "A body returned at a status that `response`, `errors` or a contract's `responses` declares must match that schema, or the handler does not compile. Fix the body or the schema. A test that sends a wrong body on purpose needs a cast on that value.",
    "A contract's `responses` schemas for non-2xx statuses reach the client's types.",
    "`c.boundedBody()` on `@nifrajs/node-engine` returns the bytes the server holds instead of a copy. Do not write to or transfer them if anything reads the same body again.",
    "`@nifrajs/node-engine` with `compression` enabled gives a client that sends `identity;q=0` a coding for small and non-compressible bodies too, or 406.",
    "`req.socket.remoteAddress` on `@nifrajs/node-engine` is `undefined` when no peer is known; it was `127.0.0.1`.",
    "In `bun compile` executables and on runtimes that forbid `new Function`, `t` schema validation and output contracts run as closures and are faster.",
  ],
}
