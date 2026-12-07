/** Follow only eager JavaScript imports. Dynamic imports for other routes stay lazy. */
export function clientPreloads(
  entry: string,
  routes: Readonly<Record<string, readonly string[]>>,
  assets: readonly string[],
  imports: ReadonlyMap<string, readonly string[]>,
): Readonly<Record<string, readonly string[]>> {
  const available = new Set(assets)
  const visit = (pending: string[], found: Set<string>): void => {
    for (const script of pending) {
      if (found.has(script) || !available.has(script) || !/\.[cm]?js$/.test(script)) continue
      found.add(script)
      for (const dependency of imports.get(script) ?? []) pending.push(dependency)
    }
  }
  const bootstrap = new Set<string>()
  visit([entry], bootstrap)
  return Object.fromEntries(
    Object.entries(routes).map(([id, roots]) => {
      const scripts = new Set(bootstrap)
      visit([...roots], scripts)
      scripts.delete(entry)
      return [id, [...scripts]]
    }),
  )
}
