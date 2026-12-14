/**
 * The project-INDEPENDENT MCP tools - `nifra_docs`, `nifra_example`, `nifra_types`, `nifra_learn` - as a single factory shared
 * by every transport: the project stdio server ({@link projectTools}), the CLI HTTP server
 * (`nifra docs-mcp`), and the site's Cloudflare-Pages worker (`/mcp`). The corpus source is injected as
 * loaders, so the SAME tool definitions work whether the corpus comes from disk (`Bun.file`, on the
 * CLI) or a cached same-origin fetch (on the edge, no filesystem). One source → the tools can never be
 * described differently across surfaces.
 */

import { renderDocsResult } from "./docs-search.ts"
import { type Example, renderExamplesResult } from "./examples.ts"
import { renderFrontendResult, selectFrontendGuidance } from "./frontend-guidance.ts"
import { renderLearnResult } from "./learn.ts"
import type { McpTool } from "./mcp-protocol.ts"
import { renderRuntimeResult, selectRuntimeDifferences } from "./runtime-differences.ts"
import { renderTypesResult, type TypeEntry } from "./types-search.ts"

/** Clamp optional MCP pagination input to a safe, deterministic range. */
const clamp = (n: number | undefined, lo: number, hi: number, dflt: number): number =>
  Math.min(Math.max(typeof n === "number" ? n : dflt, lo), hi)

/** Build the read-only docs, examples, types, learning, and frontend tools over injected loaders. */
export function docsTools(
  loadDocs: () => Promise<string | undefined>,
  loadExamples: () => Promise<Example[] | undefined>,
  loadTypes: () => Promise<TypeEntry[] | undefined>,
): McpTool[] {
  return [
    // Every tool here reads the package's bundled corpus and nothing else: read-only, closed-world.
    // The annotations state that for MCP hosts (and directory reviews check for them).
    {
      name: "nifra_docs",
      annotations: {
        title: "Search nifra docs",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Search nifra's framework documentation and get back ONLY the matching sections - auth, uploads, ISR, WebSockets, loaders, deployment, anything. Call with no query for the cheap section index; pass query (e.g. \"isr revalidate\") for the top matching sections. Use this instead of reading llms-full.txt (~150 KB) whole. For the EXACT TypeScript of a type/interface/function, call nifra_types instead (don't read .d.ts files).",
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            maxLength: 256,
            description: "Keywords to match against doc sections (omit for the index).",
          },
          limit: { type: "number", description: "Max sections to return (default 3, max 5)." },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const corpus = await loadDocs()
        if (corpus === undefined) {
          return "docs corpus missing - run `bun run gen:llms` in the nifra repo (published builds ship it)."
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { query, limit } = args as { query?: string; limit?: number }
        return renderDocsResult(corpus, query, clamp(limit, 1, 5, 3))
      },
    },
    {
      name: "nifra_example",
      annotations: {
        title: "Get a verified nifra example",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        'Get a verified, copy-pasteable Nifra code example for a task - auth route, file upload, ISR page, loader/action, typed client, SSE, deployment, and more. Every snippet is typechecked against the installed Nifra version, so it compiles as-is. Returns code as text for direct use. Call with no query for the grouped index; pass query (e.g. "protected route", "upload", "isr revalidate") for matching snippets.',
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            maxLength: 256,
            description: "What you want an example of (omit for the index).",
          },
          limit: { type: "number", description: "Max examples to return (default 3, max 5)." },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const corpus = await loadExamples()
        if (corpus === undefined) {
          return "examples corpus missing - run `bun run gen:llms` in the nifra repo (published builds ship it)."
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { query, limit } = args as { query?: string; limit?: number }
        return renderExamplesResult(corpus, query, clamp(limit, 1, 5, 3))
      },
    },
    {
      name: "nifra_types",
      annotations: {
        title: "Look up nifra API types",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        'Get the exact TypeScript declaration of any exported @nifrajs/* symbol - interface, type, class, function, or const. Each signature is generated from the package\'s built .d.ts and returns the complete declaration rather than prose. Pass `name` for an exact symbol (e.g. "RateLimitStore", "RouteSchema", "Context", "rateLimit"); pass `query` to search by keyword; omit both for the per-package index of names. A `name` lookup is always the complete declaration; a `query` returns a one-line summary plus the signature, collapsing an oversized body - pass `full: true` to override.',
      inputSchema: {
        type: "object",
        properties: {
          name: {
            type: "string",
            description:
              "Exact symbol name - returns its literal declaration (e.g. RateLimitStore).",
          },
          query: {
            type: "string",
            maxLength: 256,
            description:
              "Keyword search over names + signatures (when you don't know the exact name).",
          },
          limit: {
            type: "number",
            description: "Max results for a query/search (default 5, max 8).",
          },
          full: {
            type: "boolean",
            description:
              "Query mode only: return whole declarations instead of collapsed ones. Off by default - a search is for picking a symbol, and one match can be tens of thousands of characters.",
          },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        const corpus = await loadTypes()
        if (corpus === undefined) {
          return "types corpus missing - run `bun run build && bun run gen:llms` in the nifra repo (published builds ship it)."
        }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { name, query, limit, full } = args as {
          name?: string
          query?: string
          limit?: number
          full?: boolean
        }
        return renderTypesResult(corpus, name, query, clamp(limit, 1, 8, 5), full === true)
      },
    },
    {
      name: "nifra_learn",
      annotations: {
        title: "Guided nifra learning path",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        "Walk the guided path to build a nifra app end to end - an ORDERED sequence (create → page route → loader → typed API → typed client → auth → background jobs → deploy), not the random-access search of nifra_docs/nifra_example. Call with no args for the step index; pass `step: N` for that step's goal, how to do it (which tool emits the correct artifact), and how to verify it. Use it when scaffolding a new app or learning nifra's flow - each step composes the other nifra_* tools.",
      inputSchema: {
        type: "object",
        properties: {
          step: {
            type: "number",
            description: "1-based step number to expand (omit for the index).",
          },
        },
        additionalProperties: false,
      },
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
      handler: async (args) => renderLearnResult((args as { step?: number }).step),
    },
    {
      name: "nifra_frontend",
      annotations: {
        title: "Frontend footgun guidance",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        'Diagnose a client-side Nifra problem by symptom across every adapter (React, Preact, Solid, Vue, Svelte, and vanilla). Returns the likely cause, a concrete fix, and how to verify it. Covers the Nifra server/client seam, hydration mismatches, duplicated framework runtimes, loader-data typing, and adapter-specific reactivity guidance. Call with no args for the index; pass `symptom` (e.g. "hydration mismatch", "value stopped updating") and/or `adapter` to filter.',
      inputSchema: {
        type: "object",
        properties: {
          symptom: {
            type: "string",
            maxLength: 256,
            description: "What you observe (omit for the index).",
          },
          adapter: {
            type: "string",
            enum: ["react", "preact", "solid", "vue", "svelte", "vanilla"],
            description:
              "Filter to one adapter's entries (plus the adapter-independent seam entries).",
          },
          limit: { type: "number", description: "Max entries to return (default 3, max 5)." },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const { symptom, adapter, limit } = args as {
          symptom?: string
          adapter?: string
          limit?: number
        }
        const input = { symptom, adapter, limit: clamp(limit, 1, 5, 3) }
        return {
          content: [{ type: "text", text: renderFrontendResult(input) }],
          structuredContent: { ...selectFrontendGuidance(input) },
        }
      },
    },
    {
      name: "nifra_runtime",
      annotations: {
        title: "Runtime differences",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      description:
        'Explain a behavior that differs between Bun, Node, Deno and Cloudflare Workers by symptom. These are runtime behaviors, not Nifra\'s: request-target and Host handling, pipelining, JSON content-type, engine error messages, recursion depth, .env loading, and runtime-specific APIs. Returns what each runtime does, the fix (and the Nifra option that decides it when there is one), how to verify it, and the versions it was measured on. Call with no args for the index; pass `symptom` (e.g. "path guard skipped", "env var undefined") and/or `runtime` to filter.',
      inputSchema: {
        type: "object",
        properties: {
          symptom: {
            type: "string",
            maxLength: 256,
            description: "What you observe (omit for the index).",
          },
          runtime: {
            type: "string",
            enum: ["bun", "node", "deno", "workerd"],
            description: "Filter to one runtime's entries.",
          },
          limit: { type: "number", description: "Max entries to return (default 3, max 5)." },
        },
        additionalProperties: false,
      },
      handler: async (args) => {
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: the MCP layer validated args against inputSchema
        const { symptom, runtime, limit } = args as {
          symptom?: string
          runtime?: string
          limit?: number
        }
        const input = { symptom, runtime, limit: clamp(limit, 1, 5, 3) }
        return {
          content: [{ type: "text", text: renderRuntimeResult(input) }],
          structuredContent: { ...selectRuntimeDifferences(input) },
        }
      },
    },
  ]
}
