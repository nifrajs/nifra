import { pathToFileURL } from "node:url"

export function createModuleImporter(): (
  absPath: string,
) => Promise<Record<string, unknown> | undefined> {
  const cache = new Map<string, Record<string, unknown> | undefined>()
  return async (absPath: string) => {
    if (cache.has(absPath)) return cache.get(absPath)
    try {
      // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: ES module namespace objects are always plain records of string export names.
      const mod = (await import(pathToFileURL(absPath).href)) as Record<string, unknown>
      cache.set(absPath, mod)
      return mod
    } catch {
      cache.set(absPath, undefined)
      return undefined
    }
  }
}
