import type { ListOptions, PagedStorageAdapter } from "./types.ts"

export async function listAll(
  adapter: PagedStorageAdapter,
  options: ListOptions,
): Promise<string[]> {
  const keys: string[] = []
  let cursor: string | undefined
  do {
    const pageOptions: { prefix?: string; limit?: number; cursor?: string } = {}
    if (options.prefix !== undefined) pageOptions.prefix = options.prefix
    if (options.limit !== undefined) pageOptions.limit = options.limit - keys.length
    if (cursor !== undefined) pageOptions.cursor = cursor
    const page = await adapter.listPage(pageOptions)
    keys.push(...page.keys)
    cursor = page.cursor
  } while (cursor !== undefined && (options.limit === undefined || keys.length < options.limit))
  return keys
}
