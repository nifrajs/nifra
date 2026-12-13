/** MCP adapter for the public Nifra typed tool contract. */

import { toCatalogEntry } from "@nifrajs/core/tool-catalog"
import { executeTool, type ToolCallOptions, type ToolContract } from "@nifrajs/core/tool-contract"
import type { McpContentBlock, McpTool } from "./protocol.ts"

export interface McpToolContractOptions extends Omit<ToolCallOptions, "signal" | "ledger"> {
  readonly capabilities?: readonly string[]
}

/** Adapt a contract to MCP without creating a second validation or enforcement path. */
export function toMcpTool<Input, Output>(
  tool: ToolContract<Input, Output>,
  options: McpToolContractOptions = {},
): McpTool {
  const entry = toCatalogEntry(tool)
  const annotations: {
    title?: string
    readOnlyHint?: boolean
    destructiveHint?: boolean
    idempotentHint?: boolean
    openWorldHint?: boolean
  } = {
    idempotentHint:
      entry.annotations.idempotentHint === undefined
        ? entry.idempotent
        : entry.annotations.idempotentHint,
  }
  if (entry.annotations.title !== undefined) annotations.title = entry.annotations.title
  if (entry.annotations.readOnlyHint !== undefined) {
    annotations.readOnlyHint = entry.annotations.readOnlyHint
  }
  if (entry.annotations.destructiveHint !== undefined) {
    annotations.destructiveHint = entry.annotations.destructiveHint
  }
  if (entry.annotations.openWorldHint !== undefined) {
    annotations.openWorldHint = entry.annotations.openWorldHint
  }
  return {
    name: entry.name,
    description: entry.description,
    inputSchema: entry.inputSchema,
    annotations,
    handler: async (args, context) =>
      mcpResult(await executeTool(tool, args, { ...options, signal: context.signal })),
  }
}

function mcpResult(
  result: Awaited<ReturnType<typeof executeTool>>,
): string | { readonly content: readonly McpContentBlock[]; readonly isError?: true } {
  const value: Record<string, unknown> = result.ok
    ? { ok: true, dryRun: result.dryRun, evidence: result.evidence }
    : { ok: false, error: result.error, dryRun: result.dryRun, evidence: result.evidence }
  if (result.ok && result.output !== undefined) value.output = result.output
  const response: { content: readonly McpContentBlock[]; isError?: true } = {
    content: [{ type: "text", text: JSON.stringify(value) }],
  }
  if (!result.ok) response.isError = true
  return response
}

export type { ToolCallOptions, ToolContract }
