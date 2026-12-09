import type { UpgradeRecipe } from "./index.ts"

/**
 * Upgrade recipe for Nifra 5.19.
 *
 * No import or dependency moves and no source rewrites. Each note names a behaviour or an option an
 * app can observe.
 */
export const recipe: UpgradeRecipe = {
  version: "5.19.0",
  pins: [
    { match: "@nifrajs/", to: "5.19.0" },
    { match: "create-nifra", to: "5.19.0" },
    { match: "nifra", to: "5.19.0" },
  ],
  importMoves: [],
  sourceRewrites: [],
  affects: [
    "@nifrajs/a2a",
    "@nifrajs/ag-ui",
    "@nifrajs/agent",
    "@nifrajs/cli",
    "@nifrajs/node-engine",
    "@nifrajs/web",
  ],
  notes: [
    "A document now preloads the initial route's eager JavaScript dependencies, and equivalent JSON refreshes share one load. A test that counts preload links or refresh requests may need new expectations.",
    'A prerendered route can export `prerenderData = "reuse"` to build its HTML and navigation JSON from one loader result. Use it only for a loader whose data is public.',
    "The agent, AG-UI and A2A mounts take an opt-in `stateOwner`. Enabling it keys each turn under its owner (`alice/run-1`), so a record stored as `run-1` is not found until it is migrated.",
    "`@nifrajs/node-engine` honors RFC 9218 HTTP/2 stream priorities (the `Priority` header and `PRIORITY_UPDATE` frames) and no longer carries the experimental label in its documentation.",
    "Errors returned by MCP project commands, their input validation, `nifra_verify` and project child prompt requests have secrets redacted.",
  ],
}
