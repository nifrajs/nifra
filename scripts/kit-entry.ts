import { readFileSync, realpathSync } from "node:fs"
import { basename, resolve, sep } from "node:path"
import { isRecord } from "@nifrajs/utils"

/** Resolve the package's own Bun condition even when private workspaces have no node_modules link. */
export function kitEntries(directory: string) {
  const root = realpathSync(directory)
  const manifest: unknown = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"))
  if (
    !isRecord(manifest) ||
    manifest.name !== `@nifrajs/${basename(root)}` ||
    !isRecord(manifest.exports)
  )
    throw new Error(`Invalid package identity or exports in ${root}`)
  const entries = manifest.exports
  return (name: string) => {
    const spec = entries[name]
    if (!isRecord(spec) || typeof spec.bun !== "string")
      throw new Error(`Missing Bun export ${name} in ${root}`)
    const file = realpathSync(resolve(root, spec.bun))
    if (!file.startsWith(root + sep)) throw new Error(`Export outside ${root}: ${name}`)
    return file
  }
}
