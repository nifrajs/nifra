export const COMPONENT_ADAPTERS = ["react", "vue", "svelte", "solid", "preact"] as const

export type ComponentAdapter = (typeof COMPONENT_ADAPTERS)[number]

// What the browser runs comes from the same build on every runtime; HTTP checks cover each server.
const BROWSER_TARGETS: ReadonlySet<string> = new Set(["vite-development", "node-current"])

/** The adapters of a comma-separated selection, or all of them when there is none. */
export function selectedAdapters(
  selection = process.env.NIFRA_COMPONENT_ADAPTERS,
): readonly ComponentAdapter[] {
  if (selection === undefined || selection === "") return COMPONENT_ADAPTERS
  return selection.split(",").map((name) => {
    const adapter = COMPONENT_ADAPTERS.find((known) => known === name)
    // Skipping it would certify nothing and still pass.
    if (adapter === undefined) throw new Error(`Unknown server-components adapter: "${name}"`)
    return adapter
  })
}

/** Whether a runtime's server also gets the browser, CSP and Trusted Types suites. */
export function runsBrowserSuites(
  target: string,
  fullMatrix = process.env.NIFRA_COMPONENT_FULL_MATRIX === "1",
): boolean {
  return fullMatrix || BROWSER_TARGETS.has(target)
}
