const COPY_VERSION = "5.21.0"

/** Guard process.env on hosts without Node globals or with permission-gated environment access. */
export const canCheckCopies = typeof process !== "undefined" && !("Deno" in globalThis)

/**
 * Identify this physical copy of `@nifrajs/kit` from its own stack frame without module-meta syntax.
 * Avoiding module-meta URLs keeps kit safe inside classic `<script>` bundles and Workers builds.
 */
function kitLocation(): string {
  const stack = new Error().stack
  if (typeof stack !== "string") return "unknown"
  const lines = stack.split("\n")
  // Frame 0 is "Error", frame 1 is `kitLocation`, frame 2 is `recordKitCopy` (both in this file).
  for (let i = 1; i < lines.length && i <= 3; i++) {
    const line = lines[i]?.trim()
    if (!line) continue
    const parenStart = line.lastIndexOf("(")
    const parenEnd = line.lastIndexOf(")")
    let target =
      parenStart !== -1 && parenEnd > parenStart
        ? line.slice(parenStart + 1, parenEnd)
        : line.startsWith("at ")
          ? line.slice(3).trim()
          : line
    const atIndex = target.indexOf("@")
    if (atIndex !== -1 && !target.includes("://")) target = target.slice(atIndex + 1)
    // Strip trailing `:line:col` (or `:line`) while preserving `file://` or Windows drive colons.
    target = target.replace(/:\d+(?::\d+)?$/, "")
    const queryIndex = target.indexOf("?")
    if (queryIndex !== -1) target = target.slice(0, queryIndex)
    if (target.length > 0) return target
  }
  return "unknown"
}

/** Warn once for each physical kit installation, ignoring reloads with a fresh query. */
export function recordKitCopy(): void {
  const COPIES = Symbol.for("nifra.kit.copies")
  // biome-ignore lint/plugin/requireSafetyCommentForTypeAssertion: only kit writes the versioned module URLs at this registry key.
  const registry = globalThis as typeof globalThis & { [COPIES]?: string[] }
  registry[COPIES] ??= []
  const copies = registry[COPIES]
  const here = `${kitLocation()} (${COPY_VERSION})`
  if (!copies.includes(here) && copies.push(here) > 1)
    console.warn(`@nifrajs/kit is loaded multiple times\n${copies.join("\n")}`)
}
