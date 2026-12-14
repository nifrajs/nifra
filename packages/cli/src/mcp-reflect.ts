/**
 * Backend reflection adapters for the project MCP surface.
 *
 * These functions only translate reflected Nifra declarations into MCP descriptors. They do not know
 * about stdio, HTTP, root trust, or project loading, so the reflection seam is independently testable.
 */

import { reflectedRoutesFromEvidence, snapshotProjectEvidence } from "@nifrajs/core/evidence"
import type { ReflectedRoute } from "@nifrajs/core/reflection"
import type {
  McpPrompt,
  McpPromptMessage,
  McpResource,
  McpTool,
  McpToolResult,
} from "./mcp-protocol.ts"

type ToolBackend = {
  readonly routes?: () => readonly unknown[]
  readonly fetch: (req: Request) => Promise<Response>
}

/** Extract tools registered via .tool() routes on the Nifra backend. Exported for the test that proves a
 * `server().tool()` route surfaces in `tools/list` and executes through `tools/call`. */
export function extractBackendTools(backend: unknown): McpTool[] {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ToolBackend | null per upstream guard/contract
  const b = backend as ToolBackend | null
  if (!b || typeof b.routes !== "function") return []
  const routes = reflectedRoutesFromEvidence(snapshotProjectEvidence(b))

  return routes
    .filter(
      (
        r,
      ): r is ReflectedRoute & {
        schema: NonNullable<ReflectedRoute["schema"]>
        tool: NonNullable<ReflectedRoute["tool"]>
      } => r.schema !== undefined && r.tool !== undefined,
    )
    .map((r) => {
      const toolInfo = r.tool
      const s = r.schema
      const obj: {
        handler: (args: Record<string, unknown>) => Promise<string | McpToolResult>
        annotations?: import("@nifrajs/core").ToolAnnotations
        name: string
        description: string
        inputSchema: Record<string, unknown>
      } = {
        name: toolInfo.name,
        description: toolInfo.description,
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        inputSchema: (s.body?.jsonSchema ?? {
          type: "object",
          properties: {},
        }) as McpTool["inputSchema"],
        handler: async (args): Promise<string | McpToolResult> => {
          const res = await b.fetch(
            new Request(`http://localhost/_nifra/tool/${toolInfo.name}`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(args),
            }),
          )
          if (!res.ok) {
            const text = await res.text()
            throw new Error(`Tool execution failed (${res.status}): ${text}`)
          }
          const body: unknown = await res.json()
          if (typeof body === "string") return body
          if (body && typeof body === "object") {
            if ("content" in body || "structuredContent" in body) {
              // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to McpToolResult per upstream guard/contract
              return body as McpToolResult
            }
            return {
              content: [{ type: "text", text: JSON.stringify(body, null, 2) }],
              // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows validated object value to a string-keyed record for property inspection
              structuredContent: body as Record<string, unknown>,
            }
          }
          return String(body)
        },
      }
      if (toolInfo.annotations !== undefined) obj.annotations = toolInfo.annotations
      return obj
    })
}

/** A resource declared on the backend via `server().resource()`, seen through `mcpResources()`. */
type ResourceDescriptor = {
  readonly uri: string
  readonly name: string
  readonly description?: string
  readonly mimeType?: string
  readonly read: () => unknown | Promise<unknown>
}
type ResourceBackend = { readonly mcpResources?: () => readonly ResourceDescriptor[] }

/** Extract MCP resources registered via `.resource()` on the Nifra backend. Exported for the surfacing test. */
export function extractBackendResources(backend: unknown): McpResource[] {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to ResourceBackend | null per upstream guard/contract
  const b = backend as ResourceBackend | null
  if (!b || typeof b.mcpResources !== "function") return []
  let list: readonly ResourceDescriptor[]
  try {
    list = b.mcpResources()
  } catch {
    return []
  }
  return list.map((r) => {
    const obj: {
      read: () => Promise<{ text: string; mimeType?: never } | { text: string; mimeType: string }>
      mimeType?: string
      description?: string
      uri: string
      name: string
    } = {
      uri: r.uri,
      name: r.name,
      read: async () => {
        const out = await r.read()
        if (typeof out === "string") return { text: out }
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to asserted type per upstream guard/contract
        const o = out as { text: string; mimeType?: string }
        return o.mimeType !== undefined ? { text: o.text, mimeType: o.mimeType } : { text: o.text }
      },
    }
    if (r.description !== undefined) obj.description = r.description
    if (r.mimeType !== undefined) obj.mimeType = r.mimeType
    return obj
  })
}

/** A prompt declared on the backend via `server().prompt()`, seen through `mcpPrompts()`. */
type PromptDescriptor = {
  readonly name: string
  readonly description: string
  readonly arguments?: readonly { name: string; description?: string; required?: boolean }[]
  readonly handler: (args: Record<string, string>) => unknown | Promise<unknown>
}
type PromptBackend = { readonly mcpPrompts?: () => readonly PromptDescriptor[] }

/** Extract MCP prompts registered via `.prompt()` on the Nifra backend. Exported for the surfacing test. */
export function extractBackendPrompts(backend: unknown): McpPrompt[] {
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: runtime value conforms to PromptBackend | null per upstream guard/contract
  const b = backend as PromptBackend | null
  if (!b || typeof b.mcpPrompts !== "function") return []
  let list: readonly PromptDescriptor[]
  try {
    list = b.mcpPrompts()
  } catch {
    return []
  }
  return list.map((p) => {
    const obj: {
      handler: (args: Record<string, unknown>) => Promise<readonly McpPromptMessage[]>
      arguments?: readonly { name: string; description?: string; required?: boolean }[]
      name: string
      description: string
    } = {
      name: p.name,
      description: p.description,
      handler: async (args: Record<string, unknown>) =>
        // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: narrows collection/object to its readonly contract view
        (await p.handler(args as Record<string, string>)) as readonly McpPromptMessage[],
    }
    if (p.arguments !== undefined) obj.arguments = p.arguments
    return obj
  })
}

/** Prefix every tool name and resource URI for a named app in a monorepo. */
