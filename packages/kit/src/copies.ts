const COPY_VERSION = "5.19.0"

/** Guard process.env on hosts without Node globals or with permission-gated environment access. */
export const canCheckCopies = typeof process !== "undefined" && !("Deno" in globalThis)

/** Warn once for each physical kit installation, ignoring reloads with a fresh query. */
export function recordKitCopy(): void {
  const COPIES = Symbol.for("nifra.kit.copies")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only kit writes the versioned module URLs at this registry key.
  const registry = globalThis as typeof globalThis & { [COPIES]?: string[] }
  registry[COPIES] ??= []
  const copies = registry[COPIES]
  const here = `${import.meta.url.split("?")[0]} (${COPY_VERSION})`
  if (!copies.includes(here) && copies.push(here) > 1)
    console.warn(`@nifrajs/kit is loaded multiple times\n${copies.join("\n")}`)
}
