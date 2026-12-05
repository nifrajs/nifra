import type { UpgradeRecipe } from "./index.ts"

/**
 * Upgrade recipe for Nifra 5.18.
 *
 * No import or dependency moves and no source rewrites. Each note names a refusal, a limit or a
 * diagnostic an app can observe.
 */
export const recipe: UpgradeRecipe = {
  version: "5.18.0",
  pins: [
    { match: "@nifrajs/", to: "5.18.0" },
    { match: "create-nifra", to: "5.18.0" },
    { match: "nifra", to: "5.18.0" },
  ],
  importMoves: [],
  sourceRewrites: [],
  affects: [
    "@nifrajs/a2a",
    "@nifrajs/ag-ui",
    "@nifrajs/agent",
    "@nifrajs/agent-app",
    "@nifrajs/agent-review",
    "@nifrajs/auth",
    "@nifrajs/cli",
    "@nifrajs/client",
    "@nifrajs/coding-agent",
    "@nifrajs/content",
    "@nifrajs/core",
    "@nifrajs/cron",
    "@nifrajs/deno",
    "@nifrajs/graphql",
    "@nifrajs/i18n",
    "@nifrajs/island-trigger",
    "@nifrajs/mcp-db",
    "@nifrajs/middleware",
    "@nifrajs/node",
    "@nifrajs/node-engine",
    "@nifrajs/node-uws",
    "@nifrajs/otel",
    "@nifrajs/proxy",
    "@nifrajs/storage",
    "@nifrajs/testing",
    "@nifrajs/uploads",
    "@nifrajs/web",
    "@nifrajs/web-preact",
    "@nifrajs/web-react",
    "@nifrajs/web-svelte",
    "@nifrajs/workers",
    "create-nifra",
  ],
  notes: [
    "A form write with no `Origin` header is now judged by the browser's Fetch Metadata headers, and a request with a malformed origin is refused on routes without a body schema too.",
    "Structured logs redact common secret formats in values by default. A log search or test that expects such a value verbatim will no longer find it.",
    "Island bindings block active content and network-path URLs, refuse URL attributes on `script`, `iframe`, `object`, `embed`, `link` and `base`, and refuse every attribute on the SVG animation elements.",
    "`FileStorage.get` reads at most 16 MiB per object and per metadata file and throws a `RangeError` above either. Pass `new FileStorage(root, { maxReadBytes, maxMetadataBytes })` to read larger entries.",
    "Request hooks now count against the local request timeout, and Web hooks' request signals abort on expiry. A slow hook that used to finish can now time out.",
    "A GraphQL `authorize` hook that throws answers a `500` envelope instead of rejecting, and with `introspection: false` validation errors carry no suggestions.",
    "An idempotency key too large for `MemoryIdempotencyStore` is answered `400 idempotency_key_too_large` instead of `500`.",
    "`nifra check` has new warnings: NF-C062 and NF-C063 for accessibility markup, NF-C064 to NF-C066 for islands, and NF-S010 for a TLS-terminating Deno or Bun listener that does not check `Host`. A date-bearing union drafted in a different order may need its output schema regenerated.",
    "`@nifrajs/node-engine` (experimental) ships prebuilt addons per platform. A self-built addon must be rebuilt together with the package; `serve` refuses an older one. Response header values are written as latin-1 and characters above U+00FF are refused.",
  ],
}
