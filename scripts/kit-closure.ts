import { readFileSync } from "node:fs"
import { join, relative } from "node:path"
import { buildImportGraph } from "./mutate.ts"

/** Compute the original runtime closure before installing any rehearsal forwarding modules. */
export function kitClosure(root: string) {
  const source = join(root, "packages/core/src")
  const entries = ["edge-kit", "router/router", "router/pattern"].map((name) =>
    join(source, `${name}.ts`),
  )
  const files = [...buildImportGraph(root, entries).keys()]
    .map((file) => relative(source, file))
    .sort()
  if (files.length !== 29 || files.some((file) => file.startsWith("..")))
    throw Error(`Review changed kit closure: ${files.join(", ")}`)
  return files
}

/** Collect the registry keys and binding names, including adapter keys defined in the marker table. */
export function kitSymbols(source: string, files: readonly string[]) {
  const symbols: string[] = []
  for (const file of files) {
    const code = readFileSync(join(source, file), "utf8")
    for (const match of code.matchAll(
      /\bconst\s+(\w+)(?:\s*:\s*unique symbol)?\s*=\s*Symbol\.for\(([^)]*)\)/g,
    ))
      symbols.push(`${match[1]}=${match[2]}`)
  }
  return symbols.sort()
}
