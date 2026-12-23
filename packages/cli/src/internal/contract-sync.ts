/** Opt-in detection and write-if-changed shared by the Rust and Blood contract generators. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path"

export interface ContractsSyncResult {
  readonly path: string
  readonly written: boolean
  readonly stale: boolean
  readonly routeCount: number
  readonly content: string
}

function readOptionalUtf8(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    if (typeof error === "object" && error !== null && Reflect.get(error, "code") === "ENOENT") {
      return undefined
    }
    throw error
  }
}

/** True when `cwd` holds any of `markers`, or its `package.json` depends on `dependency`. */
export function optsIntoContracts(
  cwd: string,
  markers: readonly string[],
  dependency: string,
): boolean {
  if (markers.some((marker) => existsSync(join(cwd, marker)))) return true
  try {
    const raw = readOptionalUtf8(join(cwd, "package.json"))
    if (raw === undefined) return false
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null) return false
    return ["dependencies", "devDependencies"].some((field) => {
      const deps = Reflect.get(parsed, field)
      return typeof deps === "object" && deps !== null && Reflect.has(deps, dependency)
    })
  } catch {
    return false
  }
}

/** Writes `content` under `cwd` only when it changed; `checkOnly` reports drift without writing. */
export function syncGeneratedContract(
  cwd: string,
  relPath: string,
  content: string,
  routeCount: number,
  checkOnly: boolean,
): ContractsSyncResult {
  const root = resolve(cwd)
  const fullPath = resolve(root, relPath)
  const inside = relative(root, fullPath)
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw new Error(`@nifrajs/cli: outFile "${relPath}" must stay inside project root "${cwd}"`)
  }
  const stale = readOptionalUtf8(fullPath) !== content
  if (!stale || checkOnly) return { path: relPath, written: false, stale, routeCount, content }
  mkdirSync(dirname(fullPath), { recursive: true })
  writeFileSync(fullPath, content, "utf8")
  return { path: relPath, written: true, stale: false, routeCount, content }
}
