import { readFileSync } from "node:fs"
import { join, resolve } from "node:path"
/** The public specifier a `bunfig.toml` preload must name to arm the runtime. */
export const SINGLE_COPY_REGISTER_SPECIFIER = "@nifrajs/core/single-copy/register"

/** Which unbundled phases have the resolver preloaded. Bundled phases never need it - nifra's build
 * injects the plugin itself. */
export interface SingleCopyRegistration {
  /** `preload` at the top level: covers `bun run` and anything that loads app sources directly. */
  readonly run: boolean
  /** `[test] preload`: covers `bun test`, the surface that runs app sources unbundled. */
  readonly test: boolean
  /**
   * Tables whose `preload` names the registrar although Bun reads it from neither place: below
   * `[install]` the line is `install.preload`, so `bun run` loads every copy while the file looks armed.
   */
  readonly ignored?: readonly string[]
  /** The `bunfig.toml` that was read, if one exists. */
  readonly config?: string
}

/** Every `preload = [...]` assignment, tagged with the section it appears under. */
const PRELOAD_ASSIGNMENT =
  /^\s*(?:\[(?<section>[^\]]+)\]|preload\s*=\s*(?<value>\[[^\]]*\]|.+))\s*$/

/** The exact entries of a `preload` assignment: a single-line array, or one quoted string. */
function preloadEntries(value: string): readonly string[] {
  const closing = value.lastIndexOf("]")
  const inner = value.startsWith("[") && closing !== -1 ? value.slice(1, closing) : value
  const entries: string[] = []
  for (const raw of inner.split(",")) {
    const entry = raw.trim()
    // A TOML string is quoted at both ends with the same quote; two characters is the shortest one.
    if (entry.length < 2) continue
    const quote = entry.charCodeAt(0)
    if (quote !== 34 && quote !== 39) continue
    if (entry.charCodeAt(entry.length - 1) !== quote) continue
    entries.push(entry.slice(1, -1))
  }
  return entries
}

/** Accept the public entry, or a relative source preload that is itself the registrar. */
function isSingleCopyRegistrar(entry: string, cwd: string): boolean {
  if (entry === SINGLE_COPY_REGISTER_SPECIFIER) return true
  if (!entry.startsWith(".")) return false
  let source: string
  try {
    source = readFileSync(resolve(cwd, entry), "utf8")
  } catch {
    return false
  }
  const lines = source
    .replaceAll("\r\n", "\n")
    .split("\n")
    .map((line) => line.trim())
  const importsRegistrar = lines.some((line) => {
    const statement = line.endsWith(";") ? line.slice(0, -1) : line
    return (
      statement === 'import { registerSingleCopy } from "./single-copy"' ||
      statement === "import { registerSingleCopy } from './single-copy'"
    )
  })
  const callsRegistrar = lines.some((line) => {
    const statement = line.endsWith(";") ? line.slice(0, -1) : line
    return statement === "registerSingleCopy()"
  })
  return importsRegistrar && callsRegistrar
}

/** Read the runtime proof out of `bunfig.toml`. */
export function readSingleCopyRegistration(cwd: string): SingleCopyRegistration {
  const config = join(resolve(cwd), "bunfig.toml")
  let text: string
  try {
    text = readFileSync(config, "utf8")
  } catch {
    return { run: false, test: false }
  }
  let section = ""
  let run = false
  let test = false
  const ignored: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const match = PRELOAD_ASSIGNMENT.exec(line)
    if (match?.groups === undefined) continue
    const { section: heading, value } = match.groups
    if (heading !== undefined) {
      section = heading.trim()
      continue
    }
    if (
      value === undefined ||
      !preloadEntries(value).some((entry) => isSingleCopyRegistrar(entry, cwd))
    )
      continue
    if (section === "test") test = true
    else if (section === "") run = true
    else if (!ignored.includes(section)) ignored.push(section)
  }
  return ignored.length === 0 ? { run, test, config } : { run, test, ignored, config }
}
